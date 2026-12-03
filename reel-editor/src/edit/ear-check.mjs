import fs from "node:fs";
import path from "node:path";
import { log, r3, warn, writeJSON } from "../util.mjs";
import { readJSONSafe } from "./shared.mjs";
import { localEngineOf } from "../review.mjs";
import { earWindows, earFindings, applyEarFixes, reconcileFindings, scanRender } from "../ear-check.mjs";
import { rawToClean } from "../review.mjs";
import { hearWindows } from "../hear-windows.mjs";

/** A brief, JSON-safe copy of one finding: enough for scripts/ear-scan.mjs to re-check it later, nothing else. */
const brief = (f) => ({ kind: f.kind, at: f.at, text: f.text, heard: f.heard, cut: f.cut ? { start: f.cut.start, end: f.cut.end, reason: f.cut.reason } : undefined, span: f.span });

/** A stable key for the windows actually heard: the source file's size and mtime, the engine, and every window's
 *  own span and kind. Unchanged between two edits of the same clip (a gate retry that touches other cuts, say),
 *  so the cache hit below means the engine is asked only once. */
function cacheKey(input, engine, windows) {
  let stat = null;
  try { stat = fs.statSync(input); } catch { /* a missing source fails the real hearing just the same */ }
  return JSON.stringify({ input: path.resolve(input), size: stat?.size ?? null, mtimeMs: stat ? Math.round(stat.mtimeMs) : null, engine, windows: windows.map((w) => [w.start, w.end, w.kind]) });
}

/**
 * The ear check step: a short window around every cut edge and every stretched word, heard once, moves an edge
 * outward or cuts out a merged retake when it safely can, and flags everything else for the after-render scan
 * (`earScan`, below) to confirm. Skips quietly (cuts stay exactly as they were) when the preset or
 * `REEL_EAR_CHECK=0` turns it off, cuts are off, there is no audio, or there is nothing worth a listen (fewer than
 * two kept pieces and no stretched words). Never throws: any failure becomes a warning, same as a skip.
 */
export async function earCheckStep({ cuts, cutsOn, dict, input, meta, opts, preset, sourceScenes, svc, words, workDir }) {
  const ear = preset.earCheck || {};
  try {
    const on = ear.enabled === true && process.env.REEL_EAR_CHECK !== "0" && opts.noEarCheck !== true;
    if (!on || !cutsOn || !meta.hasAudio) return { cuts, words };
    const stretchedWord = ear.stretchedWord ?? 1.0;
    const kept = (cuts.segments || []).length;
    const hasStretch = (words || []).some((w) => !w.drop && w.end - w.start >= stretchedWord);
    if (kept < 2 && !hasStretch) return { cuts, words };

    const settings = {
      window: ear.window ?? 1.2,
      maxWindows: ear.maxWindows ?? 24,
      maxSeconds: ear.maxSeconds ?? 60,
      stretchedWord,
      sceneBoundaries: (sourceScenes || []).map((s) => s.start).filter((t) => t > 1e-6),
    };
    const windows = earWindows(cuts, words, meta.duration, settings);
    if (!windows.length) return { cuts, words };

    const engine = localEngineOf(preset);
    const language = preset.transcribe?.language || "en";
    const prompt = (dict?.terms || []).slice(0, 40).join(", ");
    const cacheFile = path.join(workDir, "ear-heard.json");
    const key = cacheKey(input, engine, windows);
    const cached = readJSONSafe(cacheFile);
    const fresh = cached?.key !== key;
    const heardResult = fresh ? await svc.hearWindows(input, windows, { engine, language, prompt }) : cached.heard;
    const isolatedWords = fresh ? {} : { ...(cached.isolated || {}) };

    const findings = earFindings(windows, heardResult.words, words, cuts);
    // Packed windows can mishear a word an isolated window next to it would have heard clean (measured on real
    // footage, src/ear-check.mjs reconcileFindings): before a finding is trusted enough to auto-fix, the one
    // window it came from is re-heard alone, and the fix only stands if that isolated hearing agrees too.
    let seconds = heardResult.seconds || 0;
    for (const idx of new Set(findings.map((f) => f.window))) {
      if (idx in isolatedWords) continue;
      try {
        const iso = await svc.hearWindows(input, [windows[idx]], { engine: heardResult.engine, language, prompt });
        isolatedWords[idx] = iso.words;
        seconds += iso.seconds || 0;
      } catch { isolatedWords[idx] = null; } // the isolated hearing itself failed: trust the packed finding
    }
    writeJSON(cacheFile, { key, heard: heardResult, isolated: isolatedWords });

    const isolatedFindingsByWindow = {};
    for (const [idx, iw] of Object.entries(isolatedWords)) {
      if (iw == null) continue;
      isolatedFindingsByWindow[idx] = earFindings([windows[Number(idx)]], iw.map((w) => ({ ...w, window: 0 })), words, cuts);
    }
    const reconciled = reconcileFindings(findings, isolatedFindingsByWindow);
    const disagreed = findings.filter((f) => !reconciled.includes(f)).map((f) => ({ ...f, note: "a second, isolated hearing of this window did not agree" }));

    const { cuts: fixedCuts, fixed, flagged } = applyEarFixes(cuts, reconciled, words, meta.duration, heardResult.words, { fps: meta.fps || preset.render?.fps || 30, sceneBoundaries: settings.sceneBoundaries });
    flagged.push(...disagreed);
    writeJSON(path.join(workDir, "earcheck.json"), { engine: heardResult.engine, pre: { windows: windows.length, seconds: r3(seconds), fixed: fixed.map(brief), flagged: flagged.map(brief) } });
    if (fixed.length) writeJSON(path.join(workDir, "cuts.json"), { ...fixedCuts, earFixes: fixed.map(brief) });
    log(`ear check: ${windows.length} window${windows.length === 1 ? "" : "s"}, ${fixed.length} fixed, ${flagged.length} flagged, ${r3(seconds)} s (${heardResult.engine}${heardResult.fallbackFrom ? `, ${heardResult.fallbackFrom.engine} failed` : ""})`);
    return { cuts: fixedCuts, words: fixedCuts.words || words };
  } catch (e) {
    warn(`ear check skipped: ${String(e.message).split("\n")[0]}`);
    return { cuts, words };
  }
}

/**
 * After the render: every candidate the edit step could not fix on sight (`pre.flagged`), plus every merged retake
 * it did cut out (`pre.fixed`, kind `merged-retake` — cutting it out is itself worth confirming), re-heard alone
 * at its join on the finished file. Writes the confirmed verdict back into earcheck.json (`post`) and returns
 * `{candidates, confirmed, seconds}`. Never throws: a failure leaves `post` unwritten, the same as no findings.
 */
export async function earScan(workDir, video, deps = {}) {
  const empty = { candidates: 0, confirmed: 0, seconds: 0 };
  try {
    const earcheck = readJSONSafe(path.join(workDir, "earcheck.json"));
    const cuts = readJSONSafe(path.join(workDir, "cuts.json"));
    const plan = readJSONSafe(path.join(workDir, "plan.json"));
    if (!earcheck?.pre || !cuts || !plan) return empty;
    const toRecheck = [...(earcheck.pre.fixed || []).filter((f) => f.kind === "merged-retake"), ...(earcheck.pre.flagged || [])];
    if (!toRecheck.length) { writeJSON(path.join(workDir, "earcheck.json"), { ...earcheck, post: { ...empty, confirmedItems: [] } }); return empty; }
    const engine = earcheck.engine || "faster-whisper";
    const refWords = plan.words || [];
    const hear = deps.hearWindows || hearWindows;
    const isolated = [];
    for (const f of toRecheck) {
      const srcAt = f.kind === "merged-retake" ? (f.span?.start ?? f.at) - 0.05 : f.at;
      const at = rawToClean(srcAt, cuts.segments || []);
      if (at == null) continue; // the content around it is gone entirely; nothing left to mishear
      try {
        const heard = await hear(video, [{ start: Math.max(0, r3(at - 1.5)), end: r3(at + 1.5), kind: f.kind === "merged-retake" ? "stretch" : "edge" }], { engine, language: plan.style?.transcribe?.language || "en" });
        isolated.push({ candidate: { ...f, at: r3(at) }, words: heard.words, seconds: heard.seconds || 0 });
      } catch { /* one candidate's isolated hearing failing drops only that candidate */ }
    }
    const result = scanRender(toRecheck, isolated, refWords);
    writeJSON(path.join(workDir, "earcheck.json"), { ...earcheck, post: result });
    return { candidates: result.candidates, confirmed: result.confirmed, seconds: result.seconds };
  } catch (e) {
    warn(`ear scan skipped: ${String(e.message).split("\n")[0]}`);
    return empty;
  }
}

#!/usr/bin/env node
/**
 * The whisper.cpp week, summed up (Greg 2026-11-28, "Ok do it"; src/engine-trial.mjs records it).
 *
 *   node scripts/engine-trial-report.mjs [trial.jsonl ...] [--since 2026-11-29] [--json]
 *
 * Reads ~/Reels/.engine-trial/trial.jsonl by default; pass the Mini's copy too (scp it first) for both Macs. Rows
 * scored against the main transcript (Scribe, so MacBook reels; the Mini has no ElevenLabs key) decide it. A reel
 * counts once (its latest row), and the first line says how many recordings the scored reels come from: 15 clips of
 * one talk are 15 reels and one recording.
 *
 * The pass bar, set 2026-11-28 from ~/Reels/research/2026-11-28-whisper-metal/RESULTS.md (PASS_BAR):
 *   - enough data: at least 5 scored reels, else "thin";
 *   - words: whisper.cpp's median word error rate the same or better (no more than 0.1 point above faster-whisper's);
 *   - timing: its median cut-point and caption-start distances no larger than faster-whisper's;
 *   - clipped words: no more than faster-whisper's on the same scored reels (a clipped word is a silence cut from an
 *     engine's words taking part of a word that today's cut plan keeps). Until 2026-12-01 the rule was none at all.
 *     On the first 23 scored reels whisper.cpp had 20 and faster-whisper 39, 17 of them at the same words, so zero
 *     was a bar today's engine could not meet either. Greg 2026-12-01: "Yes, change it". No other rule changed.
 *   - failures: whisper.cpp failed on under 5% of all trial reels, both Macs.
 * "pass" means whisper.cpp becomes the local engine in Greg's presets only (pingel-brand `transcribe.localEngine`).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMain } from "../src/util.mjs";

// clippedSlack: how many more clipped words than faster-whisper whisper.cpp may have over the scored reels (none).
export const PASS_BAR = Object.freeze({ minScored: 5, werSlack: 0.001, clippedSlack: 0, maxFailRate: 0.05 });

const median = (xs) => {
  const s = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

/**
 * One row a reel: a work folder edited again (a clip cut again, a transcript made again with --force) writes a new
 * row, and only its latest counts. Rows come back oldest first.
 */
export function latestPerReel(rows) {
  const last = new Map();
  let loose = 0;
  // A row with no work folder (none is written that way) stands alone.
  for (const r of [...rows].sort((a, b) => String(a.at).localeCompare(String(b.at)))) last.set(r.workDir ? `${r.mac}\n${r.workDir}` : `\n${loose++}`, r);
  return [...last.values()].sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export function summarize(rows, { since = null, bar = PASS_BAR } = {}) {
  const use = latestPerReel(rows.filter((r) => r?.schema === 1 && (!since || r.at >= since)));
  const scored = use.filter((r) => r.reference && r.engines?.["whisper-cpp"]?.wer != null && r.engines?.["faster-whisper"]?.wer != null);
  const failed = use.filter((r) => r.engines?.["whisper-cpp"]?.error);
  const pick = (engine, key) => scored.map((r) => {
    const e = r.engines[engine];
    return key === "wer" ? e.wer : key === "seconds" ? e.seconds : e[key]?.medianMs;
  });
  const clipped = (engine) => scored.reduce((n, r) => n + (r.engines[engine].clippedWords?.count ?? 0), 0);
  const side = (engine) => ({ wer: median(pick(engine, "wer")), cutMs: median(pick(engine, "cutPoints")), captionMs: median(pick(engine, "captionStarts")), seconds: median(pick(engine, "seconds")), clippedWords: clipped(engine) });
  const cpp = side("whisper-cpp"), fw = side("faster-whisper");
  const macs = [...new Set(use.map((r) => r.mac))];
  // How many recordings the scored reels come from: the clips of one long recording share its room, mic and voice.
  const recordings = new Set(scored.map((r) => r.from?.recording || r.source)).size;
  const failRate = use.length ? failed.length / use.length : 0;
  // The two counts are compared, so a scored reel needs both.
  const unclipped = scored.filter((r) => !r.engines["whisper-cpp"].clippedWords || !r.engines["faster-whisper"].clippedWords).length;
  const misses = [];
  if (scored.length < bar.minScored) misses.push(`only ${scored.length} scored reel${scored.length === 1 ? "" : "s"} (at least ${bar.minScored} needed)`);
  else {
    if (!(cpp.wer <= fw.wer + bar.werSlack)) misses.push(`more words wrong (${(cpp.wer * 100).toFixed(1)}% vs ${(fw.wer * 100).toFixed(1)}%)`);
    if (!(cpp.cutMs <= fw.cutMs)) misses.push(`cut points further off (${cpp.cutMs} vs ${fw.cutMs} ms)`);
    if (!(cpp.captionMs <= fw.captionMs)) misses.push(`caption starts further off (${cpp.captionMs} vs ${fw.captionMs} ms)`);
    if (!(cpp.clippedWords <= fw.clippedWords + bar.clippedSlack)) misses.push(`more clipped words (${cpp.clippedWords} vs ${fw.clippedWords})`);
    if (unclipped) misses.push(`${unclipped} scored reel${unclipped === 1 ? "" : "s"} without a clipped-word count`);
  }
  if (failRate >= bar.maxFailRate && failed.length) misses.push(`whisper.cpp failed on ${failed.length} of ${use.length} reels`);
  const verdict = scored.length < bar.minScored ? "thin" : misses.length ? "fail" : "pass";
  return { verdict, misses, reels: use.length, scored: scored.length, failed: failed.map((r) => ({ at: r.at, mac: r.mac, why: r.engines["whisper-cpp"].error })), failRate: Math.round(failRate * 1000) / 1000, macs, recordings, backfilled: use.filter((r) => r.backfill).length, whisperCpp: cpp, fasterWhisper: fw, holdsUp: verdict === "pass", from: use[0]?.at || null, to: use.at(-1)?.at || null, bar };
}

export function report(s) {
  const pct = (x) => (x == null ? "?" : `${(x * 100).toFixed(1)}%`);
  const lines = [
    `whisper.cpp week: ${s.reels} reel${s.reels === 1 ? "" : "s"} on ${s.macs.join(" and ") || "no Mac"} (${s.from?.slice(0, 10) || "?"} to ${s.to?.slice(0, 10) || "?"}), ${s.scored} scored against the main transcript${s.scored ? ` (from ${s.recordings} recording${s.recordings === 1 ? "" : "s"})` : ""}${s.backfilled ? `, ${s.backfilled} heard afterwards from saved footage` : ""}`,
    `  words off:      whisper.cpp ${pct(s.whisperCpp.wer)}   faster-whisper ${pct(s.fasterWhisper.wer)}`,
    `  cut points:     whisper.cpp ${s.whisperCpp.cutMs ?? "?"} ms   faster-whisper ${s.fasterWhisper.cutMs ?? "?"} ms (median distance)`,
    `  caption starts: whisper.cpp ${s.whisperCpp.captionMs ?? "?"} ms   faster-whisper ${s.fasterWhisper.captionMs ?? "?"} ms`,
    `  clipped words:  whisper.cpp ${s.whisperCpp.clippedWords}   faster-whisper ${s.fasterWhisper.clippedWords}`,
    `  time:           whisper.cpp ${s.whisperCpp.seconds ?? "?"} s   faster-whisper ${s.fasterWhisper.seconds ?? "?"} s (median per reel)`,
    `  whisper.cpp failed to run: ${s.failed.length} of ${s.reels}${s.failed.length ? ` (${s.failed.map((f) => `${f.at.slice(0, 10)} ${f.mac}: ${f.why}`).join("; ")})` : ""}`,
    s.verdict === "pass" ? "  Verdict: pass. Make whisper.cpp the local engine in Greg's presets only."
      : `  Verdict: ${s.verdict}. Keep faster-whisper: ${s.misses.join("; ")}.`,
  ];
  return lines.join("\n");
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const since = args.includes("--since") ? args[args.indexOf("--since") + 1] : null;
  const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--since");
  const list = files.length ? files : [path.join(os.homedir(), "Reels/.engine-trial/trial.jsonl")];
  const rows = list.flatMap((f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }) : []));
  rows.sort((a, b) => String(a?.at).localeCompare(String(b?.at)));
  const s = summarize(rows, { since });
  console.log(args.includes("--json") ? JSON.stringify(s, null, 1) : report(s));
}

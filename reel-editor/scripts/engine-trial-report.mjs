#!/usr/bin/env node
/**
 * The whisper.cpp week, summed up (Greg 2026-11-28, "Ok do it"; src/engine-trial.mjs records it).
 *
 *   node scripts/engine-trial-report.mjs [trial.jsonl ...] [--since 2026-11-29] [--json]
 *
 * Reads ~/Reels/.engine-trial/trial.jsonl by default; pass the Mini's copy too (scp it first) for both Macs. For
 * every reel scored against the main transcript it compares whisper.cpp with faster-whisper on word error rate, cut
 * points and caption starts, and counts failures. The verdict follows the plan: whisper.cpp holds up when it never
 * failed to run, its median word error rate is no more than half a point above faster-whisper's, and its cut points
 * and caption starts are at least as close. Then it can become the default in Greg's presets (never client kits).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMain } from "../src/util.mjs";

const median = (xs) => {
  const s = xs.filter((x) => x != null && Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};

export function summarize(rows, { since = null } = {}) {
  const use = rows.filter((r) => r?.schema === 1 && (!since || r.at >= since));
  const scored = use.filter((r) => r.reference && r.engines?.["whisper-cpp"]?.wer != null && r.engines?.["faster-whisper"]?.wer != null);
  const failed = use.filter((r) => r.engines?.["whisper-cpp"]?.error);
  const pick = (engine, key) => scored.map((r) => {
    const e = r.engines[engine];
    return key === "wer" ? e.wer : key === "seconds" ? e.seconds : e[key]?.medianMs;
  });
  const side = (engine) => ({ wer: median(pick(engine, "wer")), cutMs: median(pick(engine, "cutPoints")), captionMs: median(pick(engine, "captionStarts")), seconds: median(pick(engine, "seconds")) });
  const cpp = side("whisper-cpp"), fw = side("faster-whisper");
  const macs = [...new Set(use.map((r) => r.mac))];
  const holds = scored.length >= 5 && failed.length === 0 && cpp.wer <= fw.wer + 0.005 && cpp.cutMs <= fw.cutMs && cpp.captionMs <= fw.captionMs;
  return { reels: use.length, scored: scored.length, failed: failed.map((r) => ({ at: r.at, mac: r.mac, why: r.engines["whisper-cpp"].error })), macs, whisperCpp: cpp, fasterWhisper: fw, holdsUp: holds, from: use[0]?.at || null, to: use.at(-1)?.at || null };
}

export function report(s) {
  const pct = (x) => (x == null ? "?" : `${(x * 100).toFixed(1)}%`);
  const lines = [
    `whisper.cpp week: ${s.reels} reel${s.reels === 1 ? "" : "s"} on ${s.macs.join(" and ") || "no Mac"} (${s.from?.slice(0, 10) || "?"} to ${s.to?.slice(0, 10) || "?"}), ${s.scored} scored against the main transcript`,
    `  words off:      whisper.cpp ${pct(s.whisperCpp.wer)}   faster-whisper ${pct(s.fasterWhisper.wer)}`,
    `  cut points:     whisper.cpp ${s.whisperCpp.cutMs ?? "?"} ms   faster-whisper ${s.fasterWhisper.cutMs ?? "?"} ms (median distance)`,
    `  caption starts: whisper.cpp ${s.whisperCpp.captionMs ?? "?"} ms   faster-whisper ${s.fasterWhisper.captionMs ?? "?"} ms`,
    `  time:           whisper.cpp ${s.whisperCpp.seconds ?? "?"} s   faster-whisper ${s.fasterWhisper.seconds ?? "?"} s (median per reel)`,
    `  whisper.cpp failed to run: ${s.failed.length}${s.failed.length ? ` (${s.failed.map((f) => `${f.at.slice(0, 10)} ${f.mac}: ${f.why}`).join("; ")})` : ""}`,
    s.holdsUp ? "  Verdict: it holds up. Make whisper.cpp the default local engine in Greg's presets only." : `  Verdict: not yet${s.scored < 5 ? ` (only ${s.scored} scored reel${s.scored === 1 ? "" : "s"}; at least 5 needed)` : ""}. Keep faster-whisper.`,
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

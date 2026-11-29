import { describeAlignment, savedAlignmentFits } from "../align.mjs";
import { describeFix } from "../correct.mjs";
import fs from "node:fs";
import { log, sha1, warn, writeJSON } from "../util.mjs";
import path from "node:path";
import { readJSONSafe } from "./shared.mjs";

/**
 * Word fix: the caption words checked against the dictionary by Claude (text only; review spots the fix resolves
 * come off the review list), then forced alignment so a fixed word and a faster-whisper word both land on the
 * syllable. Both results are saved in the work folder (the fix by correct.mjs, the alignment in
 * words-aligned.json keyed on the words' text and the source) and reused unless --force. Skipped for an imported
 * transcript. Returns the fixed words; words.json is rewritten when anything changed.
 */
export async function wordFixStep({ dict, dictChanged, input, opts, preset, primaryEngine, reusedWords, review, sourceStat, svc, words, wordsPath, workDir }) {
  // 1c. Caption word fix (Claude, text only, against the dictionary) and forced alignment (ElevenLabs), so a fixed
  // word and a faster-whisper word both land on the syllable. Both are cached in the work folder.
  if (words.length && !opts.transcript) {
    let changed = dictChanged;
    if (preset.transcribe.fix !== false) {
      const before = words;
      const fix = await svc.fixWords({ words, dict, review, workDir, force: !!opts.force, minProb: preset.transcribe.minProb ?? 0.5 });
      (fix.note ? warn : log)(describeFix(fix, before));
      if (fix.edits.length) {
        words = fix.words;
        changed = true;
        // Review spots the fix resolved come off the list.
        if (review?.items?.length) {
          const spans = fix.edits.map((e) => [before[e.i].start - 0.015, before[e.i + e.n - 1].end]);
          review.items = review.items.filter((it) => !spans.some(([s, e]) => it.start >= s && it.start <= e));
        }
      }
    }
    const alignMode = preset.transcribe.align ?? "auto";
    const softTimings = (primaryEngine || "") !== "elevenlabs";
    if (alignMode === "always" || (alignMode === "auto" && (changed || softTimings))) {
      if (!svc.hasAlignment()) log("word timing: ELEVENLABS_API_KEY not set, keeping the engine's timings");
      else {
        const alignedPath = path.join(workDir, "words-aligned.json");
        // Keyed on the audio and the words' text, never their times: the aligned times are saved into words.json,
        // so a key on times changed after every paid alignment and the next edit of the same clip paid again.
        const key = sha1(JSON.stringify(words.map((w) => w.text)));
        const saved = !opts.force && fs.existsSync(alignedPath) ? readJSONSafe(alignedPath) : null;
        let res;
        if (savedAlignmentFits(saved, words, { source: sourceStat, reusedWords })) res = { ...saved.result, cached: true };
        else {
          res = await svc.realignWords(input, words);
          if (!res.error) writeJSON(alignedPath, { key, source: sourceStat, result: res });
        }
        (res.error ? warn : log)(describeAlignment(res, changed ? "after the fix" : softTimings ? "faster-whisper timings" : "requested") + (res.cached ? " (saved)" : ""));
        if (!res.error) { words = res.words; changed = true; }
      }
    }
    if (changed) writeJSON(wordsPath, { source: input, sourceStat, engine: primaryEngine, words });
  }
  return { words };
}

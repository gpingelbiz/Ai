import { applyCorrections } from "../transcribe.mjs";
import { compareTranscripts, engineLabel, localEngineOf, secondEngine } from "../review.mjs";
import fs from "node:fs";
import { hyperframesBin } from "../render.mjs";
import { log, warn } from "../util.mjs";
import path from "node:path";
import { readJSONSafe } from "./shared.mjs";
import { clippedWords, recordTrial } from "../engine-trial.mjs";

/**
 * Second opinion: a different transcription engine hears the same audio, and where the two disagree goes on the
 * review list (review.txt). It uses the transcript the words step started alongside, else the saved
 * words-second.json when the words were reused (unless --force), else runs the other engine now. Off with
 * --no-verify, with an imported transcript, or when the preset does not verify. Returns `review` (null when off).
 */
export async function secondOpinionStep({ dict, early, input, opts, preset, primaryEngine, reusedWords, svc, words, workDir }) {
  let review = null;
  if (preset.transcribe.verify && !opts.transcript && !opts.noVerify && words.length) {
    const local = localEngineOf(preset);
    const other = secondEngine(primaryEngine || local, process.env, local);
    const secondPath = path.join(workDir, "words-second.json");
    let second = null;
    if (early.second) second = await early.second;
    else if (fs.existsSync(secondPath) && !opts.force && reusedWords) second = readJSONSafe(secondPath)?.words || null;
    else if (other) {
      log(`second opinion from ${engineLabel(other, preset.transcribe.verifyModel || preset.transcribe.model)}…`);
      try {
        second = await svc.transcribe(input, {
          engine: other,
          model: preset.transcribe.verifyModel || preset.transcribe.model,
          language: preset.transcribe.language,
          prompt: (dict.terms || []).slice(0, 40).join(", "),
          out: secondPath,
          hyperframesBin: hyperframesBin(),
        });
      } catch (e) {
        warn(`second opinion failed: ${String(e.message).split("\n")[0]}`);
      }
    }
    if (second) second = applyCorrections(second, dict.corrections);
    review = { items: compareTranscripts(words, second, { minProb: preset.transcribe.minProb ?? 0.5 }), primaryEngine, secondEngineName: second ? other || "saved" : null };
  }
  if (early.shadow) await finishTrial({ early, input, primaryEngine, workDir });
  return { review };
}

/**
 * The whisper.cpp week: score whisper.cpp and faster-whisper against the main transcript (when faster-whisper was the
 * second opinion) and record both. faster-whisper's words stay the ones the edit uses. Never throws.
 */
export async function finishTrial({ early, input, primaryEngine, workDir }) {
  try {
    const shadow = await early.shadow;
    const localIsSecond = primaryEngine !== "faster-whisper";
    const localWords = localIsSecond ? await early.second : early.primaryRaw;
    const local = { engine: "faster-whisper", words: localWords || null, seconds: localIsSecond ? early.secondSeconds ?? null : early.primarySeconds ?? null };
    const reference = localIsSecond && early.primaryRaw?.length ? { engine: primaryEngine, words: early.primaryRaw } : null;
    if (reference && early.trialCuts) {
      const envelope = await early.envelope;
      for (const e of [local, shadow]) if (e?.words) e.clipped = clippedWords({ words: e.words, reference: reference.words, envelope, ...early.trialCuts });
    }
    recordTrial({ workDir, source: input, reference, local, shadow, log, warn });
  } catch (e) {
    warn(`engine trial not recorded: ${String(e.message).split("\n")[0]}`);
  }
}

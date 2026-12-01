import { applyCorrections } from "../transcribe.mjs";
import { compareTranscripts, engineLabel, localEngineOf, secondEngine } from "../review.mjs";
import fs from "node:fs";
import { hyperframesBin } from "../render.mjs";
import { log, warn } from "../util.mjs";
import path from "node:path";
import { readJSONSafe } from "./shared.mjs";
import { clippedWords, recordTrial, scorable } from "../engine-trial.mjs";
import { localDetails } from "./words.mjs";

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
 * The whisper.cpp week: score whisper.cpp and faster-whisper against the main transcript and record both. The main
 * transcript is the one made here when faster-whisper was its second opinion, or the words the edit was given (a
 * clip of a long recording), when an engine other than the two made them. The edit's own words never change.
 * Never throws. `extra` goes on the row as it is.
 */
export async function finishTrial({ early, input, primaryEngine, workDir, extra = early.trialExtra || null, now }) {
  try {
    const shadow = await early.shadow;
    let local, reference;
    if (early.trialLocal) {
      local = await early.trialLocal;
      reference = scorable(early.trialReference?.engine) && early.trialReference.words?.length ? early.trialReference : null;
    } else {
      const localIsSecond = primaryEngine !== "faster-whisper";
      const localWords = localIsSecond ? await early.second : early.primaryRaw;
      local = { engine: "faster-whisper", words: localWords || null, seconds: localIsSecond ? early.secondSeconds ?? null : early.primarySeconds ?? null, ...localDetails(path.join(workDir, localIsSecond ? "words-second.json" : "words.json")) };
      reference = localIsSecond && early.primaryRaw?.length ? { engine: primaryEngine, words: early.primaryRaw } : null;
    }
    if (reference && early.trialCuts) {
      const envelope = await early.envelope;
      for (const e of [local, shadow]) if (e?.words) e.clipped = clippedWords({ words: e.words, reference: reference.words, envelope, ...early.trialCuts });
    }
    return recordTrial({ workDir, source: input, reference, local, shadow, extra, log, warn, ...(now ? { now } : {}) });
  } catch (e) {
    warn(`engine trial not recorded: ${String(e.message).split("\n")[0]}`);
    return null;
  }
}

import { applyCorrections, importTranscript } from "../transcribe.mjs";
import { dropInaudibleWords } from "../cuts.mjs";
import fs from "node:fs";
import { hyperframesBin } from "../render.mjs";
import { log, r3, readJSON, warn, writeJSON } from "../util.mjs";
import path from "node:path";
import { readJSONSafe } from "./shared.mjs";
import { resolveEngine, secondEngine } from "../review.mjs";
import { sceneAt } from "../stitch-scenes.mjs";

/**
 * Words: the transcript of the recording. A transcript given with --transcript is imported; a saved words.json from
 * the same source (same path, size and modified time) is reused unless --force; otherwise the recording is
 * transcribed, with the second engine started alongside when the preset verifies. Words too quiet to hear are
 * dropped and the dictionary's corrections applied, then words.json is written.
 * Returns the words and what later steps need: the engine, whether the transcript was reused, the source's stat,
 * whether the dictionary changed any word, and `early` (the second engine's transcript and the audio level, both
 * still running).
 */
export async function wordsStep({ dict, input, meta, opts, preset, sourceScenes, svc, workDir }) {
  const wordsPath = path.join(workDir, "words.json");
  const early = { second: null, envelope: meta.hasAudio ? svc.audioEnvelope(input).catch(() => ({ step: 0.02, db: [] })) : null };
  let words;
  let primaryEngine = null;
  let reusedWords = false;
  if (opts.transcript) {
    words = importTranscript(path.resolve(opts.transcript));
    log(`imported ${words.length} words from ${opts.transcript}`);
  } else if (fs.existsSync(wordsPath) && !opts.force && sameSource(readJSONSafe(wordsPath), input)) {
    const saved = readJSONSafe(wordsPath);
    words = saved.words;
    primaryEngine = saved.engine || null;
    reusedWords = true;
    log(`reusing ${wordsPath} (${words.length} words); pass --force to re-transcribe`);
  } else {
    if (!meta.hasAudio) throw new Error("source has no audio track, nothing to transcribe (pass --transcript to supply words)");
    const eng = resolveEngine(preset.transcribe.engine);
    log(`transcribing with ${eng === "elevenlabs" ? "ElevenLabs Scribe" : `faster-whisper (${preset.transcribe.model})`}…`);
    // The second opinion and the audio level run alongside the first transcript: each decodes the input on its own.
    if (preset.transcribe.verify && !opts.noVerify) {
      const other = secondEngine(eng);
      if (other) {
        log(`second opinion from ${other === "elevenlabs" ? "ElevenLabs Scribe" : `faster-whisper (${preset.transcribe.verifyModel || preset.transcribe.model})`} (alongside)…`);
        early.second = svc.transcribe(input, { engine: other, model: preset.transcribe.verifyModel || preset.transcribe.model, language: preset.transcribe.language, prompt: (dict.terms || []).slice(0, 40).join(", "), out: path.join(workDir, "words-second.json"), hyperframesBin: hyperframesBin() }).catch((e) => { warn(`second opinion failed: ${String(e.message).split("\n")[0]}`); return null; });
      }
    }
    words = await svc.transcribe(input, {
      engine: preset.transcribe.engine,
      model: preset.transcribe.model,
      language: preset.transcribe.language,
      prompt: (dict.terms || []).slice(0, 40).join(", "),
      out: wordsPath,
      hyperframesBin: hyperframesBin(),
    });
    primaryEngine = readJSON(wordsPath).engine || resolveEngine(preset.transcribe.engine);
    log(`${words.length} words`);
  }
  if (sourceScenes) words = words.filter((w) => !sceneAt(sourceScenes, w.start)?.silent);
  // Words nobody can hear (the caller in Greg's earbuds) would keep silent stretches in the reel with captions on them.
  if (meta.hasAudio && words.length && preset.cuts.audioGuard !== false && preset.cuts.inaudible !== false) {
    const heard = dropInaudibleWords(words, await early.envelope);
    if (heard.dropped.length) {
      const secs = heard.dropped.reduce((a, w) => a + Math.max(0, w.end - w.start), 0);
      log(`audio check: dropped ${heard.dropped.length} word${heard.dropped.length === 1 ? "" : "s"} too quiet to hear (under ${heard.cutoff} dB, speech is ${heard.speech} dB, ${r3(secs)} s of talking), so that stretch is cut and gets no captions`);
      words = heard.words;
    }
  }
  const heard = words;
  words = applyCorrections(words, dict.corrections);
  // A dictionary fix changes words, so its timing (split evenly across what it replaced) needs the aligner too.
  const dictChanged = words.length !== heard.length || words.some((w, i) => w.text !== heard[i].text);
  let sourceStat = null;
  try { const st = fs.statSync(input); sourceStat = { size: st.size, mtimeMs: Math.round(st.mtimeMs) }; } catch {}
  writeJSON(wordsPath, { source: input, sourceStat, engine: primaryEngine, words });
  return { dictChanged, early, primaryEngine, reusedWords, sourceStat, words, wordsPath };
}

/** A saved transcript is reused only for the same source file (same path, size and modified time). A work folder
 *  name can repeat for a different clip (IMG_0287 edited in chat, then dropped again), and reusing its words
 *  would caption the new video with the old transcript. Transcripts saved before this check carry only a path. */
export function sameSource(saved, input) {
  if (!saved?.source || path.resolve(saved.source) !== input) {
    if (saved?.source) log(`saved transcript is for ${saved.source}; transcribing this file fresh`);
    return false;
  }
  if (!saved.sourceStat) return true;
  try {
    const st = fs.statSync(input);
    return st.size === saved.sourceStat.size && Math.round(st.mtimeMs) === saved.sourceStat.mtimeMs;
  } catch {
    return false;
  }
}

import { applyCorrections, importTranscript } from "../transcribe.mjs";
import { dropInaudibleWords } from "../cuts.mjs";
import fs from "node:fs";
import { hyperframesBin } from "../render.mjs";
import { log, r3, readJSON, warn, writeJSON } from "../util.mjs";
import path from "node:path";
import { readJSONSafe } from "./shared.mjs";
import { engineLabel, localEngineOf, resolveEngine, secondEngine } from "../review.mjs";
import { sceneAt } from "../stitch-scenes.mjs";
import { alreadyRecorded } from "../engine-trial.mjs";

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
    // The whisper.cpp week on a reel that comes with its words (a clip of a long recording): nothing is transcribed
    // here, so both local engines hear the clip itself and are scored against the words it came with.
    if (meta.hasAudio && words.length && trialOn(preset, opts)) startGivenTrial(early, { dict, input, meta, opts, preset, reference: { engine: transcriptEngine(opts.transcript), words }, svc, workDir });
  } else if (fs.existsSync(wordsPath) && !opts.force && sameSource(readJSONSafe(wordsPath), input)) {
    const saved = readJSONSafe(wordsPath);
    words = saved.words;
    primaryEngine = saved.engine || null;
    reusedWords = true;
    log(`reusing ${wordsPath} (${words.length} words); pass --force to re-transcribe`);
  } else {
    if (!meta.hasAudio) throw new Error("source has no audio track, nothing to transcribe (pass --transcript to supply words)");
    const local = localEngineOf(preset);
    const eng = resolveEngine(preset.transcribe.engine, process.env, local);
    log(`transcribing with ${engineLabel(eng, preset.transcribe.model)}…`);
    const prompt = (dict.terms || []).slice(0, 40).join(", ");
    // The second opinion and the audio level run alongside the first transcript: each decodes the input on its own.
    let other = null;
    if (preset.transcribe.verify && !opts.noVerify) {
      other = secondEngine(eng, process.env, local);
      if (other) {
        log(`second opinion from ${engineLabel(other, preset.transcribe.verifyModel || preset.transcribe.model)} (alongside)…`);
        const t1 = Date.now();
        early.second = svc.transcribe(input, { engine: other, model: preset.transcribe.verifyModel || preset.transcribe.model, language: preset.transcribe.language, prompt, out: path.join(workDir, "words-second.json"), hyperframesBin: hyperframesBin() })
          .then((w) => { early.secondSeconds = secs(t1); return w; })
          .catch((e) => { warn(`second opinion failed: ${String(e.message).split("\n")[0]}`); return null; });
      }
    }
    // The whisper.cpp week: it hears the same audio whenever faster-whisper does, and is only recorded (engine-trial.mjs).
    if (trialOn(preset, opts) && (eng === "faster-whisper" || other === "faster-whisper")) {
      log("engine trial: whisper.cpp hears it too, recorded only (alongside)…");
      early.shadow = startShadow(svc, input, { language: preset.transcribe.language, prompt, out: path.join(workDir, "words-whisper-cpp.json") });
      early.trialCuts = trialCuts(meta, preset, opts);
    }
    const t0 = Date.now();
    words = await svc.transcribe(input, {
      engine: preset.transcribe.engine,
      localEngine: local,
      model: preset.transcribe.model,
      language: preset.transcribe.language,
      prompt: (dict.terms || []).slice(0, 40).join(", "),
      out: wordsPath,
      hyperframesBin: hyperframesBin(),
    });
    primaryEngine = readJSON(wordsPath).engine || eng;
    early.primaryRaw = words;
    early.primarySeconds = secs(t0);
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

const secs = (t) => Math.round((Date.now() - t) / 100) / 10;

/**
 * The whisper.cpp week runs only on a preset that asks for it, never in a client kit, and REEL_ENGINE_TRIAL=0 stops
 * it. Inside the test runner it is off unless a test sets REEL_ENGINE_TRIAL=1, so test edits never land in the week.
 * Every edit asks this, whichever way its words arrive: transcribed here (the reel, B-roll, Runway and stitch
 * folders) or given to it (each clip of a long recording, `reel edit --transcript`). Words reused from an earlier edit
 * of the same file were recorded by that edit.
 */
export function trialOn(preset, opts = {}, env = process.env) {
  if (env.REEL_ENGINE_TRIAL === "0" || env.REEL_CLIENT_MODE === "1" || opts.noVerify) return false;
  if (env.NODE_TEST_CONTEXT && env.REEL_ENGINE_TRIAL !== "1") return false;
  return preset.transcribe?.shadowEngine === "whisper-cpp";
}

/** What the trial needs to cut the reel the way the edit would (src/edit/cut-plan.mjs). */
export const trialCuts = (meta, preset, opts = {}) => ({ duration: meta.duration, cuts: { ...preset.cuts, ...(opts.clipSource ? { endHold: Math.max(preset.cuts?.endHold || 0, 0.5 + 1 / (meta.fps || 30)) } : {}) } });

/** The engine a saved transcript names (words.json, a clip's transcript.json); null for an .srt or a bare word list. */
export function transcriptEngine(file) {
  if (!/\.json$/i.test(String(file))) return null;
  try { return JSON.parse(fs.readFileSync(path.resolve(file), "utf8")).engine || null; } catch { return null; }
}

/**
 * The whisper.cpp week on a reel whose words were given to the edit: whisper.cpp and faster-whisper both start on the
 * footage now, and `reference` ({ engine, words }: the given words and the engine that made them) is what they are
 * scored against in the second-opinion step. A work folder that already recorded this very file is left alone
 * unless --force. Returns whether the engines were started.
 */
export function startGivenTrial(early, { dict = {}, input, meta, opts = {}, preset, reference, svc, workDir }) {
  if (!opts.force && alreadyRecorded(workDir, input)) {
    log("engine trial: this footage is already recorded for the whisper.cpp week");
    return false;
  }
  const prompt = (dict.terms || []).slice(0, 40).join(", ");
  log("engine trial: whisper.cpp and faster-whisper hear this footage too, recorded only (alongside)…");
  early.shadow = startShadow(svc, input, { language: preset.transcribe.language, prompt, out: path.join(workDir, "words-whisper-cpp.json") });
  early.trialLocal = startLocal(svc, input, { model: preset.transcribe.verifyModel || preset.transcribe.model, language: preset.transcribe.language, prompt, out: path.join(workDir, "words-faster-whisper.json") });
  early.trialReference = reference;
  early.trialCuts = trialCuts(meta, preset, opts);
  early.trialExtra = { transcript: "given", givenBy: reference?.engine || null, ...(opts.clipSource ? { from: { recording: opts.clipSource.input, start: opts.clipSource.start, end: opts.clipSource.end } } : {}) };
  return true;
}

/** How faster-whisper ran, from the words file it saved: `{ meta: { prompt, tries, noPunctuation? } }`, or nothing. */
export function localDetails(file) {
  try { const d = JSON.parse(fs.readFileSync(file, "utf8")).fasterWhisper; return d ? { meta: d } : {}; } catch { return {}; }
}

/**
 * faster-whisper alongside, for the trial only, as a promise that always resolves: its words (also saved to `out`) or
 * the reason it failed. It is watched, so a transcriber that writes its words and then hangs cannot hold the edit.
 */
export function startLocal(svc, input, { model, language, prompt, out }) {
  const t = Date.now();
  return Promise.resolve()
    .then(() => svc.transcribe(input, { engine: "faster-whisper", model, language, prompt, out, hyperframesBin: hyperframesBin(), watch: true, timeoutMs: 300000 }))
    .then((words) => ({ engine: "faster-whisper", words, seconds: secs(t), ...localDetails(out) }))
    .catch((e) => ({ engine: "faster-whisper", error: String(e.message).split("\n")[0], seconds: secs(t) }));
}

/** whisper.cpp alongside, as a promise that always resolves: its words (also saved to `out`) or the reason it failed. */
export function startShadow(svc, input, { language, prompt, out }) {
  const t = Date.now();
  return Promise.resolve()
    .then(() => svc.whisperCpp(input, { language, prompt }))
    .then((r) => {
      try { writeJSON(out, { engine: "whisper-cpp", model: r.meta?.model, ...r.meta, words: r.words }); } catch {}
      return { engine: "whisper-cpp", words: r.words, meta: r.meta, seconds: r.meta?.seconds ?? secs(t) };
    })
    .catch((e) => ({ engine: "whisper-cpp", error: String(e.message).split("\n")[0], seconds: secs(t) }));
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

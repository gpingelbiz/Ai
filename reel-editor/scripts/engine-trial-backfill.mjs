#!/usr/bin/env node
/**
 * The whisper.cpp week, for reels that were made without a row (src/engine-trial.mjs). Until 2026-12-01 a clip of a
 * long recording recorded nothing, so the 15 clips of Nov 30 are missing from the week.
 *
 *   node scripts/engine-trial-backfill.mjs <work folder> [...] [--reference-engine elevenlabs] [--preset pingel-pro] [--force] [--dry]
 *
 * A work folder is a `reel clips` folder (every clip-N in it) or one edit's folder. For each reel, whisper.cpp and
 * faster-whisper hear the footage the edit was made from, and are scored against the words the edit was given, the
 * same way and with the same code as a new edit (startGivenTrial, finishTrial). Local only: nothing is sent
 * anywhere, nothing is transcribed by a paid engine, nothing is rendered, and the reel's own files are not touched
 * beyond engine-trial.json and the two engines' word files in its work folder.
 *
 * --reference-engine names the engine that made the saved words when the folder does not say (clips folders made
 * before 2026-12-01 kept no engine). Read it from the run's log ("transcribing with ElevenLabs Scribe…"), never guess:
 * words from a local engine are no yardstick, and the reel is then recorded without a score.
 * Rows carry `backfill: true` and `madeAt` (when the reel was edited); `at` is when it was heard.
 */
import fs from "node:fs";
import path from "node:path";
import { isMain, log, warn } from "../src/util.mjs";
import { EDIT_SERVICES } from "../src/pipeline.mjs";
import { finishTrial } from "../src/edit/second-opinion.mjs";
import { startGivenTrial, trialOn } from "../src/edit/words.mjs";
import { loadDictionary, loadPreset } from "../src/presets.mjs";
import { normalizeWords } from "../src/transcribe.mjs";
import { probe } from "../src/probe.mjs";

const readJSON = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const tryJSON = (f) => { try { return readJSON(f); } catch { return null; } };

/** The reels in a work folder: every clip of a `reel clips` folder, or the one edit a plain work folder holds. */
export function reelsIn(dir, { referenceEngine = null } = {}) {
  dir = path.resolve(dir);
  const clips = tryJSON(path.join(dir, "clips.json"));
  if (clips?.clips) {
    const recording = tryJSON(path.join(dir, "words.json"));
    return clips.clips.map((c, i) => {
      const clipDir = path.join(dir, `clip-${i + 1}`), given = tryJSON(path.join(clipDir, "transcript.json"));
      if (!given?.words?.length || !given.source) return null;
      return {
        label: `${path.basename(dir)} clip ${i + 1}`,
        input: given.source,
        workDir: path.join(clipDir, "edit"),
        reference: { engine: given.engine || recording?.engine || referenceEngine, words: normalizeWords(given) },
        clipSource: { input: clips.source, start: c.start, end: c.end },
      };
    }).filter(Boolean);
  }
  const words = tryJSON(path.join(dir, "words.json"));
  if (!words?.words?.length || !words.source) return [];
  return [{ label: path.basename(dir), input: words.source, workDir: dir, reference: { engine: words.engine || referenceEngine, words: normalizeWords(words) }, clipSource: null }];
}

/** Hear one reel and record it. Returns the row, or null with the reason logged. */
export async function backfillOne(reel, { svc = EDIT_SERVICES, presetName = null, force = false, dry = false, env = process.env, probe: probeFile = probe } = {}) {
  const { input, workDir, reference, clipSource, label } = reel;
  if (!fs.existsSync(input)) { warn(`${label}: the footage is gone (${input}); skipped`); return null; }
  if (!fs.existsSync(workDir)) { warn(`${label}: no edit folder (${workDir}); skipped`); return null; }
  const plan = tryJSON(path.join(workDir, "plan.json"));
  const preset = loadPreset(presetName || plan?.preset || undefined);
  if (!trialOn(preset, {}, env)) { warn(`${label}: the whisper.cpp week is not on for the ${preset.name} look; skipped`); return null; }
  const meta = await probeFile(input);
  if (!meta.hasAudio) { warn(`${label}: no sound in the footage; skipped`); return null; }
  if (dry) { log(`${label}: would hear ${input} (${Math.round(meta.duration)} s) against ${reference.words.length} words from ${reference.engine || "an engine not named"}`); return null; }
  log(`${label}: ${input} (${Math.round(meta.duration)} s)`);
  const early = { envelope: svc.audioEnvelope(input).catch(() => ({ step: 0.02, db: [] })) };
  const opts = { force, ...(clipSource ? { clipSource } : {}) };
  if (!startGivenTrial(early, { dict: loadDictionary(), input, meta, opts, preset, reference, svc, workDir })) return null;
  let madeAt = null;
  try { madeAt = fs.statSync(path.join(workDir, plan ? "plan.json" : "words.json")).mtime.toISOString(); } catch {}
  return finishTrial({ early, input, primaryEngine: null, workDir, extra: { ...early.trialExtra, backfill: true, madeAt } });
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const valued = ["--reference-engine", "--preset"];
  const dirs = args.filter((a, i) => !a.startsWith("--") && !valued.includes(args[i - 1]));
  if (!dirs.length) { console.log("usage: node scripts/engine-trial-backfill.mjs <work folder> [...] [--reference-engine elevenlabs] [--preset pingel-pro] [--force] [--dry]"); process.exit(1); }
  let made = 0, scored = 0, seen = 0;
  for (const dir of dirs) {
    for (const reel of reelsIn(dir, { referenceEngine: value("--reference-engine") })) {
      seen++;
      const row = await backfillOne(reel, { presetName: value("--preset"), force: args.includes("--force"), dry: args.includes("--dry") });
      if (row) { made++; if (row.reference && row.engines?.["whisper-cpp"]?.wer != null && row.engines?.["faster-whisper"]?.wer != null) scored++; }
    }
  }
  console.log(`RESULT ${made} of ${seen} reel${seen === 1 ? "" : "s"} recorded, ${scored} scored against the main transcript`);
}

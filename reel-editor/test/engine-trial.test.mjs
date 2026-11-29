import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scoreWords, agreement, recordTrial, trialLine, tokens } from "../src/engine-trial.mjs";
import { wordsStep, trialOn } from "../src/edit/words.mjs";
import { secondOpinionStep } from "../src/edit/second-opinion.mjs";

const w = (text, start, end) => ({ text, start, end });
// Scribe's words: a sentence, a 0.6 s pause, then a second sentence.
const ref = [w("So", 0.0, 0.2), w("here's", 0.25, 0.5), w("the", 0.55, 0.65), w("thing.", 0.7, 1.0), w("Most", 1.6, 1.9), w("coaches", 1.95, 2.4), w("guess.", 2.45, 2.9)];
const late = ref.map((x) => ({ ...x, start: x.start + 0.4, end: x.end + 0.4 }));
const close = ref.map((x, i) => ({ ...x, text: i === 5 ? "coach's" : x.text, start: x.start + 0.02, end: x.end + 0.02 }));

test("scoring: word error rate, word starts, cut points and caption starts against the main transcript", () => {
  const good = scoreWords(ref, close);
  assert.equal(good.refWords, 7);
  assert.equal(good.wer, 0.1429, "one word of seven differs");
  assert.equal(good.lagMs, 20);
  assert.equal(good.cutPoints.n, 2, "the two edges around the pause");
  assert.equal(good.cutPoints.medianMs, 20);
  assert.equal(good.captionStarts.n, 1, "the start after the full stop and pause");
  const bad = scoreWords(ref, late);
  assert.equal(bad.wer, 0);
  assert.equal(bad.cutPoints.medianMs, 400);
  assert.equal(bad.cutPoints.within100, 0);
  assert.equal(agreement(ref, close), 0.1429);
  assert.deepEqual(tokens([w("50% off-ramp", 0, 1)]).map((t) => t.t), ["50", "percent", "off", "ramp"]);
});

test("the trial records both engines beside the reel and in the week's log, and says so in one line", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, "log", "trial.jsonl");
  const lines = [];
  const row = recordTrial({
    workDir: dir, source: "/v/take.mp4", env: { REEL_ENGINE_TRIAL_LOG: logFile }, host: "mac", now: new Date("2026-11-29T10:00:00Z"), log: (m) => lines.push(m),
    reference: { engine: "elevenlabs", words: ref },
    local: { engine: "faster-whisper", words: late, seconds: 31 },
    shadow: { engine: "whisper-cpp", words: close, seconds: 4.4, meta: { dtw: 1 } },
  });
  assert.equal(row.reference, "elevenlabs");
  assert.equal(row.engines["whisper-cpp"].cutPoints.medianMs, 20);
  assert.equal(row.engines["faster-whisper"].cutPoints.medianMs, 400);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "engine-trial.json"), "utf8")), row);
  assert.equal(fs.readFileSync(logFile, "utf8").trim().split("\n").length, 1);
  assert.match(lines[0], /whisper\.cpp 4\.4 s vs faster-whisper 31 s; words off elevenlabs: 14\.3% vs 0\.0%; cut points 20 vs 400 ms/);
  assert.match(trialLine({ engines: { "faster-whisper": { seconds: 9 }, "whisper-cpp": { error: "not installed" } } }), /whisper\.cpp failed \(not installed\)/);
});

test("the trial never throws: a write failure is a warning", () => {
  const warned = [];
  const row = recordTrial({ workDir: "/nonexistent/dir/for/sure", source: "x", reference: null, local: { engine: "faster-whisper", words: ref }, shadow: null, warn: (m) => warned.push(m), env: { REEL_ENGINE_TRIAL_LOG: "/nonexistent/x.jsonl" } });
  assert.equal(row, null);
  assert.match(warned[0], /engine trial not recorded/);
});

test("the trial runs only on a preset that asks for it, never in a client kit, and can be switched off", () => {
  const p = { transcribe: { shadowEngine: "whisper-cpp" } };
  assert.equal(trialOn(p, {}, {}), true);
  assert.equal(trialOn({ transcribe: {} }, {}, {}), false);
  assert.equal(trialOn(p, {}, { REEL_CLIENT_MODE: "1" }), false);
  assert.equal(trialOn(p, {}, { REEL_ENGINE_TRIAL: "0" }), false);
  assert.equal(trialOn(p, { noVerify: true }, {}), false);
});

function editSetup(t, { shadow } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-edit-")), workDir = path.join(dir, "work"), input = path.join(dir, "take.mp4");
  fs.mkdirSync(workDir); fs.writeFileSync(input, "recording");
  const saved = process.env.REEL_ENGINE_TRIAL_LOG;
  process.env.REEL_ENGINE_TRIAL_LOG = path.join(dir, "trial.jsonl");
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); if (saved == null) delete process.env.REEL_ENGINE_TRIAL_LOG; else process.env.REEL_ENGINE_TRIAL_LOG = saved; });
  const calls = [];
  const svc = {
    transcribe: async (file, { engine, out }) => {
      calls.push(engine);
      const words = engine === "faster-whisper" ? late : ref;
      fs.writeFileSync(out, JSON.stringify({ engine: engine === "faster-whisper" ? "faster-whisper" : "elevenlabs", words }));
      return words;
    },
    whisperCpp: shadow || (async () => { calls.push("whisper-cpp"); return { words: close, meta: { engine: "whisper-cpp", seconds: 1.2 } }; }),
    audioEnvelope: async () => ({ step: 0.02, db: [] }),
  };
  const preset = { transcribe: { engine: "elevenlabs", model: "m", verify: true, shadowEngine: "whisper-cpp" }, cuts: { audioGuard: false } };
  const run = async () => {
    const r = await wordsStep({ dict: { corrections: [] }, input, meta: { hasAudio: true, duration: 3 }, opts: {}, preset, sourceScenes: null, svc, workDir });
    const s = await secondOpinionStep({ dict: { corrections: [] }, early: r.early, input, opts: {}, preset, primaryEngine: r.primaryEngine, reusedWords: r.reusedWords, svc, words: r.words, workDir });
    return { ...r, ...s };
  };
  return { run, calls, workDir, dir };
}

test("on Greg's preset whisper.cpp hears the reel alongside, is recorded, and the edit keeps the same words", async (t) => {
  const { run, calls, workDir, dir } = editSetup(t);
  const { words, review } = await run();
  assert.deepEqual(calls.sort(), ["elevenlabs", "faster-whisper", "whisper-cpp"]);
  assert.deepEqual(words.map((x) => x.text), ref.map((x) => x.text), "the main transcript is untouched");
  assert.equal(review.secondEngineName, "faster-whisper", "faster-whisper stays the second opinion");
  const trial = JSON.parse(fs.readFileSync(path.join(workDir, "engine-trial.json"), "utf8"));
  assert.equal(trial.reference, "elevenlabs");
  assert.equal(trial.engines["whisper-cpp"].cutPoints.medianMs, 20);
  assert.equal(trial.engines["faster-whisper"].cutPoints.medianMs, 400);
  assert.ok(fs.existsSync(path.join(workDir, "words-whisper-cpp.json")) && fs.existsSync(path.join(workDir, "words-second.json")), "both engines' words are kept");
  assert.equal(fs.readFileSync(path.join(dir, "trial.jsonl"), "utf8").trim().split("\n").length, 1);
});

test("a whisper.cpp failure during the trial is recorded and changes nothing else", async (t) => {
  const { run, workDir } = editSetup(t, { shadow: async () => { throw new Error("whisper-cli is not installed (looked in /x)"); } });
  const { words, review } = await run();
  assert.equal(words.length, ref.length);
  assert.equal(review.secondEngineName, "faster-whisper");
  const trial = JSON.parse(fs.readFileSync(path.join(workDir, "engine-trial.json"), "utf8"));
  assert.match(trial.engines["whisper-cpp"].error, /not installed/);
  assert.equal(trial.engines["faster-whisper"].wer, 0);
});

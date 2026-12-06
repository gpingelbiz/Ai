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
  assert.equal(trialOn(p, {}, { NODE_TEST_CONTEXT: "child" }), false, "test runs never land in the week");
  assert.equal(trialOn(p, {}, { NODE_TEST_CONTEXT: "child", REEL_ENGINE_TRIAL: "1" }), true);
});

// details: how faster-whisper ran, as the editor saves it in the words file ({ prompt, tries }).
function editSetup(t, { shadow, transcribe: tx = {}, details = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-edit-")), workDir = path.join(dir, "work"), input = path.join(dir, "take.mp4");
  fs.mkdirSync(workDir); fs.writeFileSync(input, "recording");
  const saved = { log: process.env.REEL_ENGINE_TRIAL_LOG, on: process.env.REEL_ENGINE_TRIAL };
  process.env.REEL_ENGINE_TRIAL_LOG = path.join(dir, "trial.jsonl");
  process.env.REEL_ENGINE_TRIAL = "1";
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (saved.log == null) delete process.env.REEL_ENGINE_TRIAL_LOG; else process.env.REEL_ENGINE_TRIAL_LOG = saved.log;
    if (saved.on == null) delete process.env.REEL_ENGINE_TRIAL; else process.env.REEL_ENGINE_TRIAL = saved.on;
  });
  const calls = [];
  const svc = {
    transcribe: async (file, { engine, out }) => {
      calls.push(engine);
      const words = engine === "faster-whisper" ? late : engine === "whisper-cpp" ? close : ref;
      fs.writeFileSync(out, JSON.stringify({ engine: engine === "faster-whisper" || engine === "whisper-cpp" ? engine : "elevenlabs", words, ...(engine === "faster-whisper" && details ? { fasterWhisper: details } : {}) }));
      return words;
    },
    whisperCpp: shadow || (async () => { calls.push("whisper-cpp"); return { words: close, meta: { engine: "whisper-cpp", seconds: 1.2 } }; }),
    audioEnvelope: async () => ({ step: 0.02, db: [] }),
  };
  const preset = { transcribe: { engine: "elevenlabs", model: "m", verify: true, shadowEngine: "whisper-cpp", ...tx }, cuts: { audioGuard: false } };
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
  assert.equal(trial.engines["whisper-cpp"].clippedWords.count, 0, "the clipped-word count is recorded");
  assert.ok(Number.isInteger(trial.engines["faster-whisper"].clippedWords.count));
});

test("with the switch on, whisper.cpp is the second opinion and the trial stops", async (t) => {
  const { run, calls, workDir } = editSetup(t, { transcribe: { localEngine: "whisper-cpp" } });
  const { review } = await run();
  assert.deepEqual(calls.sort(), ["elevenlabs", "whisper-cpp"], "faster-whisper does not run");
  assert.equal(review.secondEngineName, "whisper-cpp");
  assert.ok(!fs.existsSync(path.join(workDir, "engine-trial.json")), "nothing to compare once it is the engine");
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

import { summarize, report } from "../scripts/engine-trial-report.mjs";
import { clippedWords } from "../src/engine-trial.mjs";
import { localEngineOf, resolveEngine, secondEngine } from "../src/review.mjs";
import { WHISPER_CPP } from "../src/whisper-cpp.mjs";

// Each reel has 2,000 words unless a test says otherwise, so a rate of 0.05 is 100 wrong words.
const trialRow = (at, cpp, fw, extra = {}) => ({ schema: 1, at, mac: "MacBook", reference: "elevenlabs", engines: { "whisper-cpp": { refWords: cpp[4] ?? 2000, wer: cpp[0], cutPoints: { medianMs: cpp[1] }, captionStarts: { medianMs: cpp[2] }, seconds: 4, clippedWords: { count: cpp[3] ?? 0, words: [] } }, "faster-whisper": { refWords: fw[4] ?? 2000, wer: fw[0], cutPoints: { medianMs: fw[1] }, captionStarts: { medianMs: fw[2] }, seconds: 30, clippedWords: { count: fw[3] ?? 0, words: [] } } }, ...extra });

test("the week's report: pass only with 5+ scored reels, words the same or better, timing as tight, no more clipped words than today's engine, few failures", () => {
  const days = ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
  const good = days.map((d) => trialRow(`${d}T10:00:00Z`, [0.05, 60, 50], [0.06, 200, 400, 2]));
  const s = summarize(good);
  assert.equal(s.verdict, "pass");
  assert.match(report(s), /clipped words: +whisper\.cpp 0 +faster-whisper 10/);
  assert.match(report(s), /Verdict: pass/);
  assert.equal(summarize(good.slice(0, 4)).verdict, "thin", "too few reels");
  assert.match(report(summarize(good.slice(0, 4))), /only 4 scored reels/);
  const worse = (patch) => summarize(good.map((r) => ({ ...r, engines: { ...r.engines, "whisper-cpp": { ...r.engines["whisper-cpp"], ...patch } } })));
  assert.equal(worse({ wer: 0.0605 }).verdict, "pass", "within 0.1 point is the same");
  assert.equal(worse({ wer: 0.062 }).verdict, "fail", "more words wrong");
  assert.equal(worse({ cutPoints: { medianMs: 210 } }).verdict, "fail");
  assert.equal(worse({ captionStarts: { medianMs: 450 } }).verdict, "fail");
  assert.equal(worse({ clippedWords: { count: 2, words: [] } }).verdict, "pass", "as many clipped words as today's engine (2 a reel) passes");
  assert.equal(worse({ clippedWords: { count: 3, words: [] } }).verdict, "fail", "more clipped words than today's engine fails it");
  assert.equal(worse({ clippedWords: undefined }).verdict, "fail", "a scored reel needs its clipped-word count");
  const failure = { schema: 1, at: "2026-12-04T10:00:00Z", mac: "Mini", engines: { "whisper-cpp": { error: "not installed" }, "faster-whisper": {} } };
  assert.equal(summarize([...good, failure]).verdict, "fail", "1 failure in 6 reels is over 5%");
  const many = Array.from({ length: 25 }, (_, i) => trialRow(`2026-12-0${1 + (i % 5)}T1${i % 10}:00:00Z`, [0.05, 60, 50], [0.06, 200, 400]));
  assert.equal(summarize([...many, failure]).verdict, "pass", "1 failure in 26 reels is under 5%");
  assert.equal(summarize(good, { since: "2026-12-01" }).scored, 3);
});

test("clipped words: a silence cut from these words that takes part of a word today's plan keeps", () => {
  // Today's plan (from the reference) keeps every word; the other words' plan cuts 1.0 to 1.5 s, inside "this".
  const plan = (w) => ({ removed: w === refWords ? [] : [{ start: 1.0, end: 1.5, reason: "silence" }, { start: 2.0, end: 2.4, reason: "filler" }] });
  const refWords = [w("Hit", 0.5, 0.9), w("this", 1.2, 1.6), w("um", 2.0, 2.4)];
  const r = clippedWords({ words: [w("Hit", 0.5, 0.9), w("this", 1.45, 1.6)], reference: refWords, duration: 3, plan });
  assert.deepEqual(r, { count: 1, words: [{ at: 1.2, word: "this" }] }, "the filler cut does not count");
  assert.equal(clippedWords({ words: [], reference: refWords, duration: 3, plan }), null);
});

test("the local engine switch: whisper-cpp in a preset becomes the local engine, faster-whisper otherwise", () => {
  assert.equal(localEngineOf({ transcribe: { localEngine: "whisper-cpp" } }), "whisper-cpp");
  assert.equal(localEngineOf({ transcribe: {} }), "faster-whisper");
  assert.equal(localEngineOf({ transcribe: { localEngine: "anything" } }), "faster-whisper");
  assert.equal(resolveEngine("auto", {}, "whisper-cpp"), "whisper-cpp", "no ElevenLabs key: the local engine is the main one");
  assert.equal(resolveEngine("auto", { ELEVENLABS_API_KEY: "k" }, "whisper-cpp"), "elevenlabs");
  assert.equal(secondEngine("elevenlabs", {}, "whisper-cpp"), "whisper-cpp", "with Scribe main, the local engine is the second opinion");
  assert.equal(resolveEngine("auto", {}), "faster-whisper");
  assert.equal(secondEngine("elevenlabs", {}), "faster-whisper");
});

test("the MacBook build script pins the same whisper.cpp and model as the adapter", () => {
  const sh = fs.readFileSync(new URL("../scripts/build-whisper-cpp.sh", import.meta.url), "utf8");
  const v = (k) => sh.match(new RegExp(`^${k}=(\\S+)`, "m"))?.[1];
  assert.equal(v("VERSION"), WHISPER_CPP.version);
  assert.equal(v("TAG"), WHISPER_CPP.source.tag);
  assert.equal(v("COMMIT"), WHISPER_CPP.source.commit);
  assert.equal(v("MODEL_FILE"), WHISPER_CPP.model.file);
  assert.equal(v("MODEL_SHA"), WHISPER_CPP.model.sha256);
  assert.equal(v("MODEL_URL"), WHISPER_CPP.model.url);
});

import { alreadyRecorded, scorable } from "../src/engine-trial.mjs";
import { transcriptEngine } from "../src/edit/words.mjs";
import { latestPerReel } from "../scripts/engine-trial-report.mjs";
import { reelsIn, backfillOne } from "../scripts/engine-trial-backfill.mjs";

// A reel that arrives with its words: a clip of a long recording (src/clips.mjs writes transcript.json beside it).
function givenSetup(t, { engine = "elevenlabs", local, shadow, details = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-given-")), workDir = path.join(dir, "clip-1", "edit"), input = path.join(dir, "clip-1", "source.mp4"), transcript = path.join(dir, "clip-1", "transcript.json");
  fs.mkdirSync(workDir, { recursive: true }); fs.writeFileSync(input, "the clip's footage");
  fs.writeFileSync(transcript, JSON.stringify({ source: input, ...(engine ? { engine } : {}), words: ref }));
  const saved = { log: process.env.REEL_ENGINE_TRIAL_LOG, on: process.env.REEL_ENGINE_TRIAL };
  process.env.REEL_ENGINE_TRIAL_LOG = path.join(dir, "trial.jsonl");
  process.env.REEL_ENGINE_TRIAL = "1";
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (saved.log == null) delete process.env.REEL_ENGINE_TRIAL_LOG; else process.env.REEL_ENGINE_TRIAL_LOG = saved.log;
    if (saved.on == null) delete process.env.REEL_ENGINE_TRIAL; else process.env.REEL_ENGINE_TRIAL = saved.on;
  });
  const calls = [];
  const svc = {
    transcribe: local || (async (file, { engine: e, out, watch }) => { calls.push(`${e}${watch ? " watched" : ""}`); fs.writeFileSync(out, JSON.stringify({ engine: e, words: late, ...(details ? { fasterWhisper: details } : {}) })); return late; }),
    whisperCpp: shadow || (async () => { calls.push("whisper-cpp"); return { words: close, meta: { engine: "whisper-cpp", seconds: 1.2 } }; }),
    audioEnvelope: async () => ({ step: 0.02, db: [] }),
  };
  const preset = { name: "pingel-pro", transcribe: { engine: "auto", model: "m", verify: true, shadowEngine: "whisper-cpp" }, cuts: { audioGuard: false } };
  const opts = { transcript, clipSource: { input: "/raw-long/talk.mp4", start: 100, end: 103 } };
  const run = async (more = {}) => {
    const r = await wordsStep({ dict: { corrections: [] }, input, meta: { hasAudio: true, duration: 3, fps: 30 }, opts: { ...opts, ...more }, preset, sourceScenes: null, svc, workDir });
    const s = await secondOpinionStep({ dict: { corrections: [] }, early: r.early, input, opts: { ...opts, ...more }, preset, primaryEngine: r.primaryEngine, reusedWords: r.reusedWords, svc, words: r.words, workDir });
    return { ...r, ...s };
  };
  const rows = () => (fs.existsSync(path.join(dir, "trial.jsonl")) ? fs.readFileSync(path.join(dir, "trial.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  return { run, calls, workDir, dir, input, rows, svc, preset, transcript };
}

test("a clip of a long recording arrives with its words: both local engines hear the clip and are scored against them", async (t) => {
  const { run, calls, workDir, rows, input } = givenSetup(t);
  const { words, review } = await run();
  assert.deepEqual(calls.sort(), ["faster-whisper watched", "whisper-cpp"], "nothing else is transcribed, and faster-whisper cannot hang the edit");
  assert.deepEqual(words, ref, "the clip keeps the words it came with");
  assert.equal(review, null, "an edit given its words has no second opinion, as before");
  const [row] = rows();
  assert.equal(rows().length, 1, "the 15 clips of Nov 30 left no row at all");
  assert.equal(row.reference, "elevenlabs");
  assert.deepEqual(row.from, { recording: "/raw-long/talk.mp4", start: 100, end: 103 }, "which recording the clip was cut from");
  assert.equal(row.transcript, "given");
  assert.equal(row.source, input);
  assert.equal(row.engines["whisper-cpp"].cutPoints.medianMs, 20);
  assert.equal(row.engines["faster-whisper"].cutPoints.medianMs, 400);
  assert.equal(row.engines["whisper-cpp"].clippedWords.count, 0, "a scored reel carries its clipped-word count");
  assert.equal(summarize([row, row, row, row, row].map((r, i) => ({ ...r, workDir: `${r.workDir}-${i}` }))).scored, 5, "the week's report counts these rows");
  for (const f of ["engine-trial.json", "words-whisper-cpp.json", "words-faster-whisper.json"]) assert.ok(fs.existsSync(path.join(workDir, f)), f);
  assert.ok(!fs.existsSync(path.join(workDir, "words-second.json")), "the trial's faster-whisper words are not a second opinion");
});

test("given words are a yardstick only when an engine other than the two made them", async (t) => {
  assert.equal(scorable("elevenlabs"), true);
  for (const e of ["faster-whisper", "whisper-cpp", "hyperframes", null, undefined, ""]) assert.equal(scorable(e), false, String(e));
  for (const engine of ["faster-whisper", null]) {
    const { run, rows, transcript } = givenSetup(t, { engine });
    assert.equal(transcriptEngine(transcript), engine);
    await run();
    const [row] = rows();
    assert.equal(row.reference, null, "the Mini's clips (no Scribe key) and a hand-made transcript are recorded without a score");
    assert.equal(row.givenBy, engine);
    assert.equal(row.engines["whisper-cpp"].wer, undefined);
    assert.equal(row.engines["whisper-cpp"].hypWords, close.length);
    assert.equal(row.agreement, 0.1429, "how far the two agree is still kept");
  }
  assert.equal(transcriptEngine("/x/words.srt"), null);
  assert.equal(transcriptEngine("/nowhere/words.json"), null);
});

test("a clip edited again from the same cut is not heard twice; a clip cut again is", async (t) => {
  const { run, calls, rows, input, workDir } = givenSetup(t);
  await run();
  assert.equal(alreadyRecorded(workDir, input), true);
  await run();
  assert.equal(calls.length, 2, "reel clips --only 6 on the same footage starts no engine");
  assert.equal(rows().length, 1);
  await run({ force: true });
  assert.equal(rows().length, 2, "--force hears it again");
  fs.writeFileSync(input, "the clip, cut again, is a different file");
  assert.equal(alreadyRecorded(workDir, input), false);
  await run();
  assert.equal(rows().length, 3);
  assert.equal(latestPerReel(rows()).length, 1, "and the week counts the reel once, by its latest row");
  assert.equal(alreadyRecorded("/nonexistent/dir/for/sure", input), false);
});

test("a failure of either engine on a given-words reel is recorded, never thrown, and a failed run is tried again", async (t) => {
  const a = givenSetup(t, { shadow: async () => { throw new Error("whisper-cli is not installed (looked in /x)"); } });
  const { words } = await a.run();
  assert.equal(words.length, ref.length);
  assert.match(a.rows()[0].engines["whisper-cpp"].error, /not installed/);
  assert.equal(a.rows()[0].engines["faster-whisper"].wer, 0);
  assert.equal(summarize(a.rows()).failed.length, 1, "it counts as a whisper.cpp failure in the week");
  assert.equal(alreadyRecorded(a.workDir, a.input), false, "so the next edit of this clip hears it again");
  const b = givenSetup(t, { local: async () => { throw new Error("python3 exited 1\ntraceback"); } });
  await b.run();
  assert.equal(b.rows()[0].engines["faster-whisper"].error, "python3 exited 1");
  assert.equal(summarize(b.rows()).scored, 0, "a reel with one engine missing is not scored");
  assert.equal(summarize(b.rows()).failed.length, 0, "and is not a whisper.cpp failure");
});

test("given words never start the trial off Greg's preset, in a client kit, with --no-verify or with the switch off", async (t) => {
  for (const [name, change] of [["client preset", (s) => { delete s.preset.transcribe.shadowEngine; }], ["--no-verify", () => ({ noVerify: true })], ["REEL_ENGINE_TRIAL=0", () => { process.env.REEL_ENGINE_TRIAL = "0"; }], ["client kit", () => { process.env.REEL_CLIENT_MODE = "1"; }]]) {
    const s = givenSetup(t);
    const before = process.env.REEL_CLIENT_MODE;
    try {
      const more = change(s) || {};
      await s.run(more);
      assert.deepEqual(s.calls, [], name);
      assert.equal(s.rows().length, 0, name);
    } finally { if (before == null) delete process.env.REEL_CLIENT_MODE; else process.env.REEL_CLIENT_MODE = before; process.env.REEL_ENGINE_TRIAL = "1"; }
  }
});

test("the week's report counts a reel once and says how many recordings the scored reels come from", () => {
  const row = (at, workDir, recording) => ({ ...trialRow(at, [0.05, 60, 50], [0.06, 200, 400]), workDir, ...(recording ? { from: { recording, start: 0, end: 30 } } : { source: `${workDir}/take.mp4` }) });
  const clips = Array.from({ length: 15 }, (_, i) => row(`2026-12-01T10:${String(i).padStart(2, "0")}:00Z`, `/v/talk-clips/clip-${i + 1}/edit`, "/raw-long/talk.mp4"));
  const s = summarize(clips);
  assert.equal(s.scored, 15); assert.equal(s.recordings, 1);
  assert.match(report(s), /15 scored against the main transcript \(from 1 recording\)/);
  const again = { ...clips[5], at: "2026-12-01T12:00:00Z", engines: { ...clips[5].engines, "whisper-cpp": { ...clips[5].engines["whisper-cpp"], clippedWords: { count: 1, words: [] } } } };
  assert.equal(summarize([...clips, again]).reels, 15, "a clip cut again replaces its earlier row");
  assert.equal(summarize([...clips, again]).verdict, "fail", "and the latest row is the one that counts");
  const mixed = summarize([...clips, row("2026-12-02T09:00:00Z", "/v/img-1", null), { ...row("2026-12-02T10:00:00Z", "/v/img-2", null), backfill: true }]);
  assert.equal(mixed.recordings, 3); assert.equal(mixed.backfilled, 1);
  assert.match(report(mixed), /from 3 recordings\), 1 heard afterwards from saved footage/);
});

test("backfill: the reels of a clips folder are heard from their saved footage with the same code as an edit", async (t) => {
  const { svc, calls, dir, workDir, input, rows } = givenSetup(t, { engine: null });
  fs.writeFileSync(path.join(dir, "clips.json"), JSON.stringify({ source: "/raw-long/talk.mp4", clips: [{ start: 100, end: 103 }, { start: 200, end: 230 }] }));
  // Greg's presets left the week on 2026-12-06 (whisper.cpp is their local engine now), so the reel was edited with a
  // preset that still asks for the trial, the way a later client trial would.
  const trialPreset = path.join(dir, "trial-preset.json");
  fs.writeFileSync(trialPreset, JSON.stringify({ name: "trial-test", extends: "pingel-pro", transcribe: { localEngine: "faster-whisper", shadowEngine: "whisper-cpp" } }));
  fs.writeFileSync(path.join(workDir, "plan.json"), JSON.stringify({ preset: trialPreset }));
  const found = reelsIn(dir, { referenceEngine: "elevenlabs" });
  assert.equal(found.length, 1, "clip 2 has no saved words, so it is left out");
  assert.equal(found[0].reference.engine, "elevenlabs", "a folder that names no engine takes the one read from its log");
  assert.equal(found[0].input, input);
  assert.deepEqual(found[0].clipSource, { input: "/raw-long/talk.mp4", start: 100, end: 103 });
  const probeless = { ...svc };
  const row = await backfillOne(found[0], { svc: probeless, env: { REEL_ENGINE_TRIAL: "1" }, probe: async () => ({ hasAudio: true, duration: 3, fps: 30 }) });
  assert.deepEqual(calls.sort(), ["faster-whisper watched", "whisper-cpp"]);
  assert.equal(row.backfill, true);
  assert.ok(row.madeAt, "when the reel was edited");
  assert.equal(row.reference, "elevenlabs");
  assert.equal(row.from.recording, "/raw-long/talk.mp4");
  assert.equal(rows().length, 1);
  assert.equal(await backfillOne(found[0], { svc: probeless, env: { REEL_ENGINE_TRIAL: "1" }, probe: async () => ({ hasAudio: true, duration: 3, fps: 30 }) }), null, "a second pass records nothing new");
  assert.equal(rows().length, 1);
  assert.equal(await backfillOne({ ...found[0], input: path.join(dir, "gone.mp4") }, { svc: probeless, env: { REEL_ENGINE_TRIAL: "1" } }), null, "footage that is gone is skipped");
  // A plain edit folder: its own words.json names the footage and the engine.
  const plain = path.join(dir, "img-1"); fs.mkdirSync(plain);
  fs.writeFileSync(path.join(plain, "words.json"), JSON.stringify({ source: input, engine: "elevenlabs", words: ref }));
  assert.deepEqual(reelsIn(plain).map((r) => [r.workDir, r.reference.engine, r.clipSource]), [[plain, "elevenlabs", null]]);
  assert.deepEqual(reelsIn(path.join(dir, "nothing-here")), []);
});

import { makeClips } from "../src/clips.mjs";

test("a long recording's transcript keeps the engine that made it, for its clips to name", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-clips-")), work = path.join(dir, "talk-clips"), long = path.join(dir, "talk.mp4");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(work); fs.writeFileSync(long, "a long recording");
  const said = Array.from({ length: 8 }, (_, s) => "Most coaches guess their numbers every month.".split(" ").map((text, i) => w(text, 1 + s * 3.4 + i * 0.4, 1.3 + s * 3.4 + i * 0.4))).flat();
  fs.writeFileSync(path.join(work, "clips.json"), JSON.stringify({ source: long, clips: [{ start: 0.75, end: 28.3, hook: "Most coaches guess" }] }));
  const heard = [];
  const deps = {
    probe: async () => ({ duration: 80, width: 1080, height: 1920, fps: 30, hasAudio: true }),
    transcribe: async (file, { out }) => { heard.push(file); fs.writeFileSync(out, JSON.stringify({ engine: "elevenlabs", model: "scribe", words: said })); return said; },
  };
  const first = await makeClips(long, { out: work, planOnly: true, preset: "pingel-pro" }, deps);
  assert.equal(first.clips.length, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(work, "words.json"), "utf8"));
  assert.equal(saved.engine, "elevenlabs", "until 2026-12-01 the engine was dropped when the words were saved");
  assert.equal(saved.words.length, said.length);
  await makeClips(long, { out: work, planOnly: true, preset: "pingel-pro" }, deps);
  assert.deepEqual(heard, [long], "and a second run reuses the saved words");
});

import { PASS_BAR } from "../scripts/engine-trial-report.mjs";

test("clipped words: whisper.cpp may clip no more than today's engine on the same scored reels (Greg 2026-12-01)", () => {
  assert.equal(PASS_BAR.clippedSlack, 0);
  assert.equal(PASS_BAR.maxClipped, undefined, "the rule is no longer zero");
  assert.equal(PASS_BAR.werSlack, 0.001, "the words rule is as it was: within 0.1 point");
  // Five reels, clipped counts per reel for [whisper.cpp, faster-whisper].
  const week = (pairs, wer = [0.05, 0.06]) => summarize(pairs.map(([c, f], i) => ({ ...trialRow(`2026-12-0${i + 1}T10:00:00Z`, [wer[0], 60, 50, c], [wer[1], 200, 400, f]), workDir: `/v/reel-${i}` })));
  assert.equal(week([[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]]).verdict, "pass");
  assert.equal(week([[9, 15], [4, 4], [3, 2], [1, 2], [3, 16]]).verdict, "pass", "20 against 39, the Dec 1 reading, passes this rule");
  assert.equal(week([[5, 0], [0, 5], [0, 0], [0, 0], [0, 0]]).verdict, "pass", "the totals are compared, not each reel");
  const over = week([[5, 0], [0, 4], [0, 0], [0, 0], [0, 0]]);
  assert.equal(over.verdict, "fail");
  assert.deepEqual(over.misses, ["more clipped words (5 vs 4)"]);
  assert.match(report(over), /Keep faster-whisper: more clipped words \(5 vs 4\)/);
  // The other rules still decide: 2.0% of the words wrong against 1.5% is over the 0.1 point limit.
  const words = week([[9, 15], [4, 4], [3, 2], [1, 2], [3, 16]], [0.02, 0.015]);
  assert.equal(words.verdict, "fail");
  assert.deepEqual(words.misses, ["more words wrong (2.0% vs 1.5% of all words)"]);
  // Both counts are needed on a scored reel, and a reel with no yardstick adds nothing to either side.
  const rows = [[0, 3], [0, 0], [0, 0], [0, 0], [0, 0]].map(([c, f], i) => ({ ...trialRow(`2026-12-0${i + 1}T10:00:00Z`, [0.05, 60, 50, c], [0.06, 200, 400, f]), workDir: `/v/reel-${i}` }));
  const noCount = structuredClone(rows); delete noCount[0].engines["faster-whisper"].clippedWords;
  assert.deepEqual(summarize(noCount).misses, ["1 scored reel without a clipped-word count"]);
  const unscored = { ...trialRow("2026-12-06T10:00:00Z", [0.05, 60, 50, 50], [0.06, 200, 400, 0]), workDir: "/v/mini-reel", mac: "Mini", reference: null };
  assert.equal(summarize([...rows, unscored]).verdict, "pass", "a Mini reel (no Scribe key) is not scored, so its counts are not compared");
});

test("words: wrong words are counted over all the words of the scored reels, not as a per-reel median (Greg 2026-12-01)", () => {
  assert.equal(PASS_BAR.werOver, "all words");
  assert.equal(PASS_BAR.werSlack, 0.001, "still within 0.1 point");
  assert.equal(PASS_BAR.clippedSlack, 0, "and no other rule moved");
  assert.equal(PASS_BAR.minScored, 5); assert.equal(PASS_BAR.maxFailRate, 0.05);
  // One row a reel: [words said, whisper.cpp's rate, faster-whisper's rate].
  const week = (reels) => summarize(reels.map(([n, c, f], i) => ({ ...trialRow(`2026-12-01T10:${String(i).padStart(2, "0")}:00Z`, [c, 60, 50, 0, n], [f, 200, 400, 0, n]), workDir: `/v/reel-${i}` })));
  // Four short clips where whisper.cpp has one more word wrong, and one long reel where it has far fewer.
  const ahead = week([[100, 0.03, 0.02], [100, 0.03, 0.02], [100, 0.03, 0.02], [100, 0.03, 0.02], [600, 0.01, 0.03]]);
  assert.equal(ahead.verdict, "pass", "18 wrong words against 26 of 1,000 passes, though its median reel is worse");
  assert.deepEqual([ahead.whisperCpp.wrongWords, ahead.fasterWhisper.wrongWords, ahead.whisperCpp.words], [18, 26, 1000]);
  assert.deepEqual([ahead.whisperCpp.wer, ahead.fasterWhisper.wer], [0.018, 0.026]);
  assert.deepEqual([ahead.whisperCpp.werPerReel, ahead.fasterWhisper.werPerReel], [0.03, 0.02], "the medians stay in the summary");
  assert.match(report(ahead), /words off: +whisper\.cpp 1\.8% \(18\) +faster-whisper 2\.6% \(26\) of all 1,000 words\n/);
  assert.match(report(ahead), /per reel: +whisper\.cpp 3\.0% +faster-whisper 2\.0% \(median words off, for information only\)/);
  // And the other way round: a better median does not carry a worse count.
  const behind = week([[100, 0.01, 0.02], [100, 0.01, 0.02], [100, 0.01, 0.02], [100, 0.01, 0.02], [600, 0.05, 0.02]]);
  assert.equal(behind.verdict, "fail");
  assert.deepEqual(behind.misses, ["more words wrong (3.4% vs 2.0% of all words)"]);
  assert.match(report(behind), /Keep faster-whisper: more words wrong \(3\.4% vs 2\.0% of all words\)/);
  // The limit is 0.1 point of all the words: 1 more wrong word in 1,000 is inside it, 2 more are not.
  const even = [[200, 0.02, 0.02], [200, 0.02, 0.02], [200, 0.02, 0.02], [200, 0.02, 0.02]];
  assert.equal(week([...even, [200, 0.025, 0.02]]).verdict, "pass", "21 against 20 of 1,000");
  assert.equal(week([...even, [200, 0.03, 0.02]]).verdict, "fail", "22 against 20 of 1,000");
  // The 23 reels in the log on Dec 1 (15 clips of the Nov 30 call, 8 of IMG_4766): the reading the rule was changed on.
  const dec1 = week([[151, 0.0132, 0.0132], [169, 0.0296, 0.0237], [156, 0.0385, 0.0449], [157, 0.0127, 0.0064], [225, 0.0489, 0.0489], [190, 0.0211, 0.0053], [138, 0.0145, 0.0145], [158, 0.0253, 0.0253], [143, 0.021, 0.035], [146, 0, 0.0068], [118, 0.0085, 0.0085], [177, 0.0226, 0.0282], [126, 0.0079, 0.0079], [147, 0, 0], [71, 0, 0], [118, 0.0169, 0.0169], [127, 0.0157, 0.0157], [86, 0.0233, 0.0465], [89, 0, 0], [164, 0.0427, 0.0671], [131, 0.0153, 0.0153], [101, 0.0297, 0.0495], [167, 0.0299, 0.0299]]);
  assert.deepEqual([dec1.whisperCpp.wrongWords, dec1.fasterWhisper.wrongWords, dec1.whisperCpp.words], [68, 76, 3255]);
  assert.deepEqual([dec1.whisperCpp.werPerReel, dec1.fasterWhisper.werPerReel], [0.0169, 0.0157], "the medians that missed the old rule by 0.02 point");
  assert.equal(dec1.verdict, "pass");
  assert.match(report(dec1), /words off: +whisper\.cpp 2\.1% \(68\) +faster-whisper 2\.3% \(76\) of all 3,255 words\n/);
  // A scored reel with no word count is left out of the sum and said so; it does not count toward the five.
  const six = [[100, 0.03, 0.02], [100, 0.03, 0.02], [100, 0.03, 0.02], [100, 0.03, 0.02], [600, 0.01, 0.03], [500, 0.2, 0]].map(([n, c, f], i) => ({ ...trialRow(`2026-12-01T11:0${i}:00Z`, [c, 60, 50, 0, n], [f, 200, 400, 0, n]), workDir: `/v/more-${i}` }));
  assert.equal(summarize(six).verdict, "fail", "with its count, the sixth reel fails the week");
  delete six[5].engines["faster-whisper"].refWords;
  const left = summarize(six);
  assert.equal(left.uncounted, 1); assert.equal(left.scored, 6);
  assert.deepEqual([left.whisperCpp.wrongWords, left.whisperCpp.words], [18, 1000], "neither engine's side of that reel is added");
  assert.equal(left.verdict, "pass");
  assert.match(report(left), /of all 1,000 words; 1 scored reel left out, no word count\n/);
  const thin = summarize(six.slice(1));
  assert.equal(thin.verdict, "thin", "four reels with a word count are too few, though five are scored");
  assert.deepEqual(thin.misses, ["only 4 of the 5 scored reels have a word count (at least 5 needed)"]);
  assert.match(report(thin), /Verdict: thin\. Keep faster-whisper: only 4 of the 5 scored reels have a word count/);
});

test("each row keeps the prompt faster-whisper was given, so rows before and after the 2026-12-01 change can be told apart", async (t) => {
  // An edit that transcribes: Scribe is the main transcript, faster-whisper the second opinion.
  const edit = editSetup(t, { details: { prompt: "full-stop", tries: 1 } });
  await edit.run();
  const made = JSON.parse(fs.readFileSync(path.join(edit.dir, "trial.jsonl"), "utf8").trim().split("\n").at(-1));
  assert.deepEqual(made.engines["faster-whisper"].meta, { prompt: "full-stop", tries: 1 });
  assert.ok(made.engines["faster-whisper"].wer != null, "and it is still scored");
  // A clip that arrives with its words: faster-whisper hears it for the trial only.
  const given = givenSetup(t, { details: { prompt: "full-stop", tries: 2, noPunctuation: true } });
  await given.run();
  assert.deepEqual(given.rows().at(-1).engines["faster-whisper"].meta, { prompt: "full-stop", tries: 2, noPunctuation: true });
  // A words file from before the change says nothing, and neither does the row.
  const before = givenSetup(t);
  await before.run();
  assert.equal(before.rows().at(-1).engines["faster-whisper"].meta, undefined);
  // The week's report says how many scored reels each engine heard the new way.
  const row = (i, cpp, fw) => ({ ...trialRow(`2026-12-0${i + 1}T10:00:00Z`, [0.05, 60, 50], [0.06, 200, 400]), workDir: `/v/reel-${i}` });
  const rows = [0, 1, 2, 3, 4, 5].map((i) => row(i));
  for (const i of [3, 4, 5]) rows[i].engines["whisper-cpp"].meta = { prompt: "full-stop", tries: 1 };
  for (const i of [4, 5]) rows[i].engines["faster-whisper"].meta = { prompt: "full-stop", tries: 1 };
  const s = summarize(rows);
  assert.deepEqual(s.prompted, { whisperCpp: 3, fasterWhisper: 2 });
  assert.match(report(s), /prompt ending in a full stop \(since 2026-12-01\): whisper\.cpp 3 of 6 scored reels, faster-whisper 2 of 6\n/);
  assert.equal(s.verdict, "pass", "it is information, not a rule");
});


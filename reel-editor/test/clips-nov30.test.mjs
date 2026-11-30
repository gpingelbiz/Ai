import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readableLetters, mirrorVerdict, readMirror, detectMirrored, mirrorTimes, wordList } from "../src/mirror.mjs";
import { cleanFootageStep } from "../src/edit/clean-footage.mjs";
import { cutWordsFor, keepWords } from "../src/clips.mjs";
import { pickHook, planProHook } from "../src/hook.mjs";
import { mergeMoments } from "../src/moments.mjs";
import { noDashes } from "../src/text.mjs";
import { loadPreset } from "../src/presets.mjs";

// "Nove30 ECM call.mp4" (Nov 30), the first long video through picker v9: 15 clips, three of them left mirrored,
// one hook on screen with a dash, one clip that opened a word late.

const ocr = (lines) => JSON.stringify({ width: 1080, height: 1920, lines: lines.map(([text, confidence]) => ({ text, confidence, box: { x: 0.1, y: 0.5, w: 0.8, h: 0.05 } })) });
const known = new Set(["matter", "how", "many", "times", "fall", "elliott", "army", "won"]);

test("mirror: a poster in capitals reads as letters both ways, but as words only the right way round", () => {
  // What Vision read in one frame of clip 9, as shot and flipped.
  const shot = ocr([["*ITĂM", 0.5], ["WOH", 1], ["YUAM", 0.5], ["NWER !", 0.5], ["vir l", 0.5], ["Tes.", 0.5]]);
  const flipped = ocr([["NO", 1], ["MATTER", 1], ["HOW", 1], ["MANY", 1], ["TIMES I", 1], ["FALL, 1", 1], ["ELLIOTT*ARMY", 1]]);
  assert.equal(readableLetters(shot), 21, "the mirror image still counts as letters");
  assert.equal(readableLetters(shot, { known }), 0, "and as no words at all");
  assert.equal(readableLetters(flipped, { known }), 33);

  // The three clips the old rule missed (29 letters flipped against 12 as shot is 2.4x, under the 2.5x it asks for).
  const clip9 = [{ normal: 12, flipped: 29 }, { normal: 14, flipped: 12 }, { normal: 12, flipped: 29 }];
  assert.equal(mirrorVerdict(clip9), false, "letters alone still miss it");
  const words9 = [{ ...clip9[0], normalWords: 0, flippedWords: 18 }, { ...clip9[1], normalWords: 0, flippedWords: 7 }, { ...clip9[2], normalWords: 0, flippedWords: 29 }];
  assert.equal(mirrorVerdict(words9), true, "real words settle it");
  // Footage that already reads is never flipped, whatever the letter count says.
  assert.equal(mirrorVerdict([{ normal: 6, flipped: 30, normalWords: 6, flippedWords: 0 }, { normal: 8, flipped: 30, normalWords: 8, flippedWords: 3 }]), false);
  // No real words either way (a made-up brand name): letters decide, as before.
  assert.equal(mirrorVerdict([{ normal: 0, flipped: 11, normalWords: 0, flippedWords: 0 }, { normal: 0, flipped: 11, normalWords: 0, flippedWords: 0 }]), true);
  // Many frames need more than a stray word: 12 letters over sixteen frames is not a verdict.
  const stray = Array.from({ length: 16 }, (_, i) => ({ normal: 3, flipped: 3, normalWords: 0, flippedWords: i < 4 ? 3 : 0 }));
  assert.equal(mirrorVerdict(stray), false);
});

test("mirror: the machine's word list is read once and holds plain words", { skip: !fs.existsSync("/usr/share/dict/words") }, () => {
  const list = wordList();
  assert.ok(list.has("matter") && list.has("times") && !list.has("ynam"));
  assert.equal(wordList(), list);
  assert.equal(wordList(["/no/such/list"]), null);
});

test("mirror: a long recording is read once, inside its clips, at the times given", async () => {
  const seen = [];
  const extract = async (video, t, file, flip) => { seen.push(t); fs.writeFileSync(file, flip ? "flipped" : "shot"); };
  const read = async (file) => fs.readFileSync(file, "utf8") === "flipped" ? ocr([["NO MATTER HOW MANY TIMES", 1]]) : ocr([["WOH YNAM", 0.5]]);
  const found = await readMirror("/long.mp4", 2600, { times: [100, 2599.99, 4000], extract, ocr: read, known });
  assert.equal(found.mirrored, true);
  assert.deepEqual([...new Set(seen)], [100, 2599.9], "times are seconds, kept inside the recording");
  assert.deepEqual(found.scores[0], { normal: 7, normalWords: 0, flipped: 18, flippedWords: 18 });
  const plain = await readMirror("/long.mp4", 2600, { times: [100], extract, ocr: async () => ocr([["NO MATTER HOW MANY TIMES", 1]]), known });
  assert.deepEqual([plain.mirrored, plain.scores.length], [false, 1], "a recording that reads comes back not mirrored, with its scores");
  assert.equal(await readMirror("/long.mp4", 2600, { extract: async () => { throw new Error("no ffmpeg"); }, ocr: read }), null, "frames that cannot be read are no verdict");
  assert.equal(await detectMirrored("/long.mp4", 2600, { extract: async () => { throw new Error("no ffmpeg"); }, ocr: read }), false);
});

test("mirror: the frames come from the clips' own kept footage, sixteen at most", () => {
  assert.deepEqual(mirrorTimes([]), []);
  // One clip of two kept ranges (the claim lifted to the front): four frames, each inside a kept range.
  const one = [{ start: 100, end: 160, keeps: [{ start: 140, end: 150 }, { start: 100, end: 130 }] }];
  const t1 = mirrorTimes(one);
  assert.equal(t1.length, 4);
  assert.ok(t1.every((t) => (t >= 140 && t <= 150) || (t >= 100 && t <= 130)), String(t1));
  // Fifteen clips: two frames each would be thirty, thinned to sixteen spread over the whole recording.
  const many = Array.from({ length: 15 }, (_, i) => ({ start: i * 170, end: i * 170 + 50 }));
  const t15 = mirrorTimes(many);
  assert.equal(t15.length, 16);
  assert.ok(t15[0] < 60 && t15.at(-1) > 14 * 170, "from the first clip to the last");
  assert.ok(t15.every((t) => many.some((c) => t > c.start && t < c.end)));
});

test("mirror: a clip takes its recording's verdict and is not read again", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "clips-nov30-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const words = [{ text: "Hit", start: 0.2, end: 0.5 }];
  const meta = { duration: 6, width: 1080, height: 1920, fps: 30, hasAudio: true, rotation: 0, hdr: false };
  const whole = { segments: [{ start: 0, end: 6 }], removed: [], words };
  const run = async (opts, alone) => {
    const calls = [];
    let asked = 0;
    const svc = { detectMirrored: async () => { asked++; return alone; }, toneMapToSdr: async () => false, studioVoice: async () => null, applyCuts: async (input, segments, out, options) => { calls.push(options); }, probe: async () => meta };
    const res = await cleanFootageStep({ cuts: whole, cutsOn: false, early: { envelope: Promise.resolve({ step: 0.02, db: [] }) }, input: "/tmp/clip.mp4", meta, opts, preset: loadPreset("clean"), sourceScenes: null, svc, words, workDir });
    return { res, calls, asked };
  };
  const flipped = await run({ mirrored: true }, false);
  assert.deepEqual([!!flipped.res.mirrored, flipped.calls[0].mirror, flipped.asked], [true, true, 0], "the recording is mirrored: this clip is flipped though it reads fine alone");
  const left = await run({ mirrored: false }, { mirrored: true });
  assert.deepEqual([!!left.res.mirrored, left.asked], [false, 0], "the recording is not mirrored: this clip is left alone");
  const alone = await run({}, { mirrored: true });
  assert.deepEqual([!!alone.res.mirrored, alone.asked], [true, 1], "no verdict handed down: the clip is read alone, as before");
  const off = await run({ mirrored: true, noMirrorCheck: true }, { mirrored: true });
  assert.deepEqual([!!off.res.mirrored, off.asked], [false, 0], "the check turned off stays off");
});

test("hooks: a dash never reaches the screen", () => {
  assert.equal(noDashes("*Traffic isn't real* — it's a decision"), "*Traffic isn't real*, it's a decision");
  assert.equal(noDashes("Month-end is a photograph"), "Month-end is a photograph", "a hyphen inside a word stays");
  assert.equal(noDashes("Calls 9–5 - every day -- no gaps"), "Calls 9 to 5, every day, no gaps");
  assert.equal(noDashes("Stop — now."), "Stop, now.");
  assert.equal(noDashes("It ends here —"), "It ends here");
  assert.equal(noDashes(undefined), "");
  assert.equal(pickHook([], { text: "Traffic isn't real — it's a decision" }).text, "Traffic isn't real, it's a decision");
  const hook = planProHook([], { text: "*Traffic isn't real* — it's a decision", reelDuration: 40, measure: (s) => s.length * 0.4 });
  assert.deepEqual(hook.words.map((w) => w.text), ["Traffic", "isn't", "real,", "it's", "a", "decision"], "no word on screen is a dash");
  // The picker's own hooks are cleaned where the asks are merged.
  const lines = Array.from({ length: 12 }, (_, k) => ({ id: `L${String(k + 1).padStart(3, "0")}`, start: k * 10, end: k * 10 + 8, text: `line ${k + 1}` }));
  const merged = mergeMoments([[{ anchor: "L005", score: 80, hook: "*Traffic isn't real* — it's a decision", why: "" }]], lines, { limit: 5 });
  assert.equal(merged[0].hook, "*Traffic isn't real*, it's a decision");
});

test("clip words: a lead whose first word was timed over a pause keeps that word", () => {
  // Clip 6: "task." ends at 2312.06, "\"I" is timed 2312.06 to 2314.52 and is really said from about 2314.36. The
  // picker fitted it to the sound and started the clip there; the clip's words were cut from the old timings.
  const at = (t) => Math.round((t - 2300) * 1000) / 1000;
  const words = [
    { text: "into", start: at(2311.34), end: at(2311.52) }, { text: "a", start: at(2311.56), end: at(2311.62) }, { text: "task.", start: at(2311.68), end: at(2312.06) },
    { text: "\"I", start: at(2312.06), end: at(2314.52) }, { text: "need", start: at(2314.56), end: at(2314.68) }, { text: "to", start: at(2314.72), end: at(2314.78) },
    { text: "have", start: at(2314.82), end: at(2314.94) }, { text: "a", start: at(2314.98), end: at(2315.0) }, { text: "good", start: at(2315.04), end: at(2315.18) }, { text: "month\"", start: at(2315.22), end: at(2315.4) },
  ];
  const step = 0.02, loud = [[11.3, 12.08], [14.36, 15.42]];
  const env = { step, db: Array.from({ length: Math.round(16 / step) }, (_, i) => (loud.some(([a, b]) => i * step >= a - 1e-6 && i * step < b - 1e-6) ? -18 : -46)) };
  const clips = [{ start: 14.28, end: 15.5, keeps: [{ start: 14.28, end: 15.5 }, { start: 11.2, end: 12.18 }] }];
  const text = (ws) => keepWords(ws, clips[0].keeps).map((w) => w.text).join(" ");
  assert.equal(text(words), "need to have a good month\" into a task.", "the old cut opened a word late");
  assert.equal(text(cutWordsFor(clips, words, env)), "\"I need to have a good month\" into a task.");
  assert.equal(cutWordsFor(clips, words, null), words, "no sound to read: the transcript's words");
  assert.equal(cutWordsFor([{ start: 14.28, end: 15.5 }], words, env), words, "plain windows were measured on the transcript's words");
});

test("clips --only: the clip numbers to edit again", async () => {
  const { clipNumbers } = await import("../src/clips.mjs");
  assert.deepEqual([...clipNumbers("6,9, 12")], [6, 9, 12]);
  assert.deepEqual([...clipNumbers("14")], [14]);
  assert.equal(clipNumbers(undefined), null);
  assert.equal(clipNumbers("all"), null, "anything that is not a clip number names no clip");
});

test("music: a clip edited again with a new track does not collide with its old neighbours", async (t) => {
  const { recordProMusic, readMusicHistory, pickProTrack } = await import("../src/pro-audio.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clips-nov30-music-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "history.json");
  // Fifteen clips of one call, then clip 9 is started over and picks again against the newest reels.
  const tracks = ["A", "B", "C", "D", "E"].map((name) => ({ name, mood: "lofi" }));
  for (let k = 1; k <= 15; k++) recordProMusic({ reel: `call-${k}`, track: tracks[(k - 1) % 5].name, at: "then" }, file);
  const pick = pickProTrack(tracks, { history: readMusicHistory(file).filter((h) => h.reel !== "call-9"), reel: "call-9" });
  assert.ok(!["C", "D", "E"].includes(pick.name), "the pick avoids the three newest reels");
  // In its old place (between call-8 on C and call-10 on E, with A and B two and three back) either pick collided.
  recordProMusic({ reel: "call-9", track: pick.name, at: "now" }, file);
  const history = readMusicHistory(file);
  assert.equal(history.length, 15, "still one entry a reel");
  assert.deepEqual(history.at(-1), { reel: "call-9", track: pick.name, at: "now" });
  // The stale-pick guard still stands for the newest entry.
  assert.throws(() => recordProMusic({ reel: "call-16", track: pick.name }, file), /history changed/);
});

test("text check: a poster line sharing only a one-letter word with the caption is not our text", async () => {
  const { evaluateTextSamples } = await import("../src/textcheck.mjs");
  const frame = (lines) => JSON.stringify({ width: 1080, height: 1920, faces: [], lines: lines.map(([text, x, y, w, h]) => ({ text, confidence: 1, box: { x, y, w, h } })) });
  const caption = { kind: "caption", id: "caption-24", text: "Why did I buy that?", at: 30.706, duration: 1.2 };
  // Clip 10 at 30.7 s: a punch-in puts the poster's "TIMES I" on the right edge, as tall as the caption lines.
  const poster = evaluateTextSamples([{ ...caption, ocr: frame([["Why did I", 0.3, 0.66, 0.4, 0.04], ["buy that?", 0.32, 0.71, 0.36, 0.04], ["TIMES I", 0.8, 0.53, 0.2, 0.04], ["MANY", 0.8, 0.48, 0.15, 0.04]]) }]);
  assert.deepEqual([poster.verdict, poster.problems.filter((p) => p.code === "text-edge")], ["schedule", []]);
  // A caption line that really runs off the frame is still caught, one-letter word and all.
  const clipped = evaluateTextSamples([{ ...caption, ocr: frame([["Why did I", 0.62, 0.66, 0.38, 0.04], ["buy that?", 0.32, 0.71, 0.36, 0.04]]) }]);
  assert.deepEqual([clipped.verdict, clipped.problems.filter((p) => p.code === "text-edge").length], ["hold", 1]);
});

test("cuts: a quoted line and its answer are not a restart", async () => {
  const { findBadTakes } = await import("../src/cuts.mjs");
  const say = (text) => text.split(" ").map((t, i) => ({ text: t, start: i * 0.2, end: i * 0.2 + 0.15 }));
  // Clip 6's lead: "I need to have" is said twice on purpose, the first time inside a quote that closes.
  const lead = say("\"I need to have a good month\" becomes \"I need to have 11 conversations today.\" Set your floor early.");
  assert.deepEqual(findBadTakes(lead).filter(Boolean), []);
  // The same words with no quote closed between them are still a restart: the first take goes.
  const restart = say("I need to have a I need to have 11 conversations today.");
  assert.deepEqual(findBadTakes(restart).map((d, i) => (d ? restart[i].text : null)).filter(Boolean), ["I", "need", "to", "have", "a"]);
});

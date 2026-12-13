import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeBroll, holdForSplit, picksPrompt, checkPick, checkGraphicPick, PICKS_SCHEMA, MOTION_PICKS_SCHEMA, STILL_PICKS_SCHEMA } from "../src/broll.mjs";
import { MOTION_VERSION, MOTION_SOURCE, isMotionGraphic } from "../src/broll-motion.mjs";
import { loadPreset, mergeOverrides, listPresets } from "../src/presets.mjs";
import { DEFECT_QUESTIONS } from "../src/broll-qc.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "motion-route-tests-"));
process.env.REEL_CACHE = root;
process.env.REEL_BROLL_RECENT = path.join(root, "recent.json");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const folder = () => fs.mkdtempSync(path.join(root, "case-"));
const fail = () => { throw new Error("unexpected network, CLI or paid call"); };

const groups = [
  { start: 0, text: "a day at work" }, { start: 6, text: "my calendar was empty" }, { start: 9, text: "then I kept going" },
].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
const base = { stockQuery: "", stockSynonyms: [], line: 1, shows: "calendar", scene: "A month grid filling up.", kind: "graphic", action: "The days fill in.", need: "a calendar", motion: "", duration: 1.6, file: "", endsAt: { line: 1, wordIndex: 3, text: "empty" }, endsBefore: { line: 2, wordIndex: 0, text: "then" } };
const graphicPick = base;
const filmablePick = { ...base, kind: "action", scene: "A wall calendar with empty squares in daylight.", stockQuery: "calendar page", stockSynonyms: [] };

function fixture(picks = [graphicPick], over = {}) {
  const dir = folder(), calls = { codex: [], prompts: [], schemas: [], searches: 0, motion: 0, logs: [] };
  const env = { REEL_CACHE: dir, REEL_BROLL_LIBRARY: path.join(dir, "broll-library"), REEL_BROLL_RECENT: path.join(dir, "recent.json") };
  const graphicShot = (args) => {
    const file = path.join(args.dir, `motion-${args.pick.line}-${args.shot.start}`, "graphic.mp4");
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "video");
    return { ...args.shot, file, video: true, move: "none", motion: "none", kind: "graphic", action: args.pick.action || "", source: MOTION_SOURCE,
      graphic: { ok: true, check: "pass", version: MOTION_VERSION, idea: "a calendar", visibleText: ["CALENDAR"], numbers: [], project: "p", seen: "a calendar", motion: { mean: 1.8, movingShare: 0.8 }, attempts: 1 } };
  };
  const deps = {
    env, logFn: (s) => calls.logs.push(s), now: () => 1800000000000, hasCodex: () => true, codexPausedUntil: () => 0,
    hasRunway: fail, makeClip: fail, animateStill: fail, makeSound: fail, claudeText: fail, fetchFn: fail,
    codexExec: async (prompt, options) => { calls.codex.push(prompt); calls.prompts.push(prompt); calls.schemas.push(options.schema); return JSON.stringify({ picks }); },
    stockSearch: async () => { calls.searches++; return []; },
    makeMotionGraphic: async (args) => { calls.motion++; calls.motionArgs = args; return graphicShot(args); },
    ...over,
  };
  return { dir, env, calls, deps, graphicShot, run: (settings, extra = {}) => makeBroll({ workDir: dir, groups, duration: 20, settings: { animate: false, library: true, stock: ["pexels"], ...settings }, style: { colors: { bg: "#0B0B0D" } }, caption: { top: 0.62 }, deps, ...extra }) };
}

test("off by default: no graphic is made, the speaker stays, the schema and prompt are today's", async () => {
  const prompts = [];
  for (const settings of [{}, { motionGraphics: false }]) {
    const f = fixture([filmablePick]);
    assert.deepEqual(await f.run(settings), []);
    assert.equal(f.calls.motion, 0);
    assert.ok(f.calls.logs.some((l) => /kept the speaker on screen: no real moving clip passed/.test(l)));
    assert.ok(!f.calls.logs.some((l) => /motion graphic/.test(l)));
    assert.equal(f.calls.schemas[0], PICKS_SCHEMA, "the very same schema object");
    assert.deepEqual(PICKS_SCHEMA.properties.picks.items.properties.kind.enum, ["action", "ambient"]);
    assert.ok(!/kind "graphic"/.test(f.calls.prompts[0]));
    prompts.push(f.calls.prompts[0]);
  }
  assert.equal(prompts[0], prompts[1], "the prompt is identical with the flag absent or false");
  const text = (flag) => picksPrompt({ candidates: [{ i: 1, start: 6, text: "my calendar was empty" }], groups, transcript: "x", count: 1, sourcesFirst: true, ...flag });
  assert.equal(text({}), text({ motionGraphics: false }));
  assert.notEqual(text({}), text({ motionGraphics: true }));
  assert.match(text({ motionGraphics: true }), /kind "graphic"/);
  assert.match(text({ motionGraphics: true }), /Actively prefer these graphic lines: a spoken number, time, date, percentage or count/);
  assert.match(text({ motionGraphics: true }), /use the full count of picks you are given/);
  assert.equal(MOTION_PICKS_SCHEMA.properties.picks.items.properties.kind.enum.join(), "action,ambient,graphic");
  assert.notEqual(MOTION_PICKS_SCHEMA, PICKS_SCHEMA);
  assert.equal(STILL_PICKS_SCHEMA.properties.picks.items.properties.kind.enum.join(), "action,ambient");
});

test("on, with no real clip: a motion graphic is placed in the stock shot shape and the credits say no stock was used", async () => {
  const f = fixture([filmablePick]);
  const shots = await f.run({ motionGraphics: true });
  assert.equal(shots.length, 1);
  const [shot] = shots;
  assert.equal(shot.source, MOTION_SOURCE); assert.equal(shot.video, true); assert.equal(shot.kind, "graphic");
  assert.equal(shot.start, 6.4); assert.equal(shot.duration, 1.2);
  assert.equal(shot.moves, undefined); assert.equal(shot.licence, undefined); assert.equal(shot.stillSource, undefined);
  assert.equal(isMotionGraphic(shot), true);
  assert.ok(shot.pick && shot.spokenWords.length);
  assert.equal(f.calls.motion, 1);
  assert.equal(f.calls.searches, 1, "the real clip was tried first");
  assert.equal(f.calls.motionArgs.settings.motionGraphics, true);
  assert.deepEqual(f.calls.motionArgs.style, { colors: { bg: "#0B0B0D" } });
  assert.deepEqual(f.calls.motionArgs.caption, { top: 0.62 });
  assert.ok(f.calls.logs.some((l) => /b-roll: line 1: placed motion graphic at 6.4s for 1.2s/.test(l)));
  assert.equal(fs.readFileSync(path.join(f.dir, "broll credits.txt"), "utf8"), "No stock or library clips used.\n");
  const plan = JSON.parse(fs.readFileSync(path.join(f.dir, "broll", "broll.json"), "utf8"));
  assert.equal(plan.picks[0].outcome, "placed"); assert.equal(plan.picks[0].reason, "Placed a motion graphic after its own check.");
  assert.equal(plan.shots[0].graphic.ok, true);
  assert.equal(fs.existsSync(path.join(f.dir, "No b-roll this time.txt")), false);
  assert.equal(f.calls.schemas[0], MOTION_PICKS_SCHEMA);
  assert.match(f.calls.prompts[0], /kind "graphic"/);
});

test("a graphic pick never fetches stock or the library", async () => {
  const f = fixture([graphicPick]);
  const shots = await f.run({ motionGraphics: true });
  assert.equal(shots.length, 1);
  assert.equal(f.calls.searches, 0);
  assert.ok(!f.calls.logs.some((l) => /library|stock/.test(l)), JSON.stringify(f.calls.logs));
  assert.equal(f.calls.motion, 1);
  assert.equal(fs.existsSync(path.join(f.dir, "broll-library")), false, "the library was not even opened for a write");
});

test("a graphic pick is checked on its words: the number may be said in words, a mood word is refused", () => {
  const candidate = { i: 1, start: 6.4, text: "my calendar was empty", words: groups[1].words };
  assert.equal(checkGraphicPick(graphicPick, candidate, groups, { len: 1.2 }), null);
  assert.equal(checkPick(graphicPick, candidate, groups, { len: 1.2, stock: true }), null, "no scene noun rule for a graphic");
  assert.match(checkPick({ ...graphicPick, shows: "sunrise", scene: "x" }, candidate, groups, { len: 1.2, stock: true }), /shows word not spoken: sunrise/);
  const money = [{ start: 6, text: "a ten thousand dollar month" }].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
  const c = { i: 0, start: 6.4, text: money[0].text, words: money[0].words };
  assert.equal(checkGraphicPick({ ...graphicPick, line: 0, shows: "$10K", scene: "a counter" }, c, money, { len: 2 }), null);
  assert.match(checkGraphicPick({ ...graphicPick, line: 0, shows: "$50K", scene: "a counter" }, c, money, { len: 2 }), /shows word not spoken/);
  assert.match(checkGraphicPick({ ...graphicPick, scene: "a rope on a hook" }, { i: 1, start: 6.4, text: "x", words: groups[1].words }, groups, { len: 1.2 }), /dark-read word/);
  // A filmable pick keeps its scene noun rule.
  assert.match(checkPick({ ...filmablePick, scene: "a desk" }, candidate, groups, { len: 1.2, stock: true }), /scene does not contain calendar/);
});

test("a rejected graphic keeps the speaker on screen, writes the note and never draws a still", async () => {
  for (const settings of [{ motionGraphics: true }, { motionGraphics: true, stillFallback: true }]) {
    const f = fixture([graphicPick], { makeMotionGraphic: async () => null });
    assert.deepEqual(await f.run(settings), []);
    assert.ok(f.calls.logs.some((l) => /b-roll: line 1: kept the speaker on screen: no real clip and no motion graphic passed/.test(l)));
    assert.equal(f.calls.codex.length, 1, "only the picks call: no still session");
    const note = fs.readFileSync(path.join(f.dir, "No b-roll this time.txt"), "utf8");
    assert.match(note, /^No b-roll this time: .* The speaker stays on screen\./);
    const plan = JSON.parse(fs.readFileSync(path.join(f.dir, "broll", "broll.json"), "utf8"));
    assert.equal(plan.picks[0].outcome, "no-clip"); assert.equal(plan.picks[0].reason, "No real clip passed and the motion graphic failed its check.");
  }
});

test("a second run reuses the saved plan: one Codex call and one graphic in total", async () => {
  const f = fixture([graphicPick]);
  const [first] = await f.run({ motionGraphics: true });
  const again = await f.run({ motionGraphics: true });
  assert.equal(f.calls.codex.length, 1); assert.equal(f.calls.motion, 1);
  assert.equal(again.length, 1); assert.equal(again[0].file, first.file); assert.equal(isMotionGraphic(again[0]), true);
  // With the flag off the saved graphic is not used: the plan is made again.
  const off = await f.run({}).catch((e) => e);
  assert.equal(f.calls.codex.length, 2);
  assert.ok(Array.isArray(off));
});

test("a saved graphic is reused after a re-pick only when the length still matches", async () => {
  const f = fixture([graphicPick]);
  const [first] = await f.run({ motionGraphics: true });
  // A different duration gives a different key, so the plan is remade; the approved graphic is kept only at the same length.
  const same = await f.run({ motionGraphics: true, every: 11 });
  assert.equal(same.length, 1);
  assert.equal(same[0].file, first.file, "same words, same length: the graphic is kept without a new one");
  assert.equal(f.calls.motion, 1);
  const longer = await f.run({ motionGraphics: true, every: 11, duration: 1.2, maxDuration: 1.2 });
  assert.equal(longer.length, 1);
  const flagOff = await f.run({ every: 11, duration: 1.2 });
  assert.ok(flagOff.every((s) => s.source !== MOTION_SOURCE), "no graphic is reused with the flag off");
});

test("a stock or library hit still wins when the flag is on", async () => {
  const dir = folder(), calls = { motion: 0, logs: [] };
  const pexel = { id: 1, url: "https://pexels.test/video/1", user: { name: "Camera Person" }, duration: 6, width: 1080, height: 1920, image: "https://thumb.test/1.jpg", video_files: [
    { link: "https://preview.test/1.mp4", width: 320, height: 568, file_type: "video/mp4" }, { link: "https://clip.test/1.mp4", width: 720, height: 1280, fps: 25, file_type: "video/mp4" }] };
  const verdict = { shows: true, action: true, dark: false, physicsPlausible: true, identityStable: true, artifacts: false, directionPlausible: true, humanFaces: false, readableText: false, eventType: "drop-land", checks: Object.fromEntries(Object.keys(DEFECT_QUESTIONS).map((key) => [key, { yes: false, time: null, why: "absent" }])), defects: [], ok: true, look: "pass", onset: 0.2, contact: 0.6, completion: 1.1 };
  const deps = {
    env: { REEL_CACHE: dir, REEL_BROLL_LIBRARY: path.join(dir, "broll-library"), REEL_BROLL_RECENT: path.join(dir, "recent.json"), PEXELS_API_KEY: "secret" },
    logFn: (s) => calls.logs.push(s), now: () => 1800000000000, hasCodex: () => true, codexPausedUntil: () => 0, hasRunway: fail, makeClip: fail, animateStill: fail, claudeText: fail,
    codexExec: async () => JSON.stringify({ picks: [filmablePick] }),
    fetchFn: async (url) => ({ ok: true, status: 200, headers: new Headers(), json: async () => (String(url).startsWith("https://api.pexels.com") ? { videos: [pexel] } : {}), arrayBuffer: async () => Buffer.from("asset") }),
    measureMotion: async () => ({ mean: 6 }),
    runFn: async (cmd, args) => { if (cmd === "ffprobe") return { out: "6" }; fs.writeFileSync(args.at(-1), "frame"); return {}; },
    claudeLook: async (prompt) => (prompt.includes('"seen":"..."') ? '{"seen":"a calendar page"}' : JSON.stringify({ choice: 1, shows: true, safe: true, humanFaces: false, readableText: false, logos: false, watermarks: false })),
    checkRunwayVideo: async () => verdict,
    trimRunwayClip: async (file, _d, options) => { const full = file.replace(/\.mp4$/, ".full.mp4"); fs.copyFileSync(file, full); return { full, inPoint: options.inPoint ?? 0.05 }; },
    stockContactSheet: async (_c, { dir: where }) => { const file = path.join(where, "candidates.png"); fs.writeFileSync(file, "sheet"); return file; },
    conformStockClip: async (_input, file) => fs.writeFileSync(file, "moving"),
    makeMotionGraphic: async () => { calls.motion++; return null; },
  };
  // A longer line, so the clip's event fits the 1.6 s cut.
  const longer = [{ start: 0, text: "a day at work" }, { start: 6, text: "my calendar was empty for weeks" }, { start: 9, text: "then I kept going" }]
    .map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
  deps.codexExec = async () => JSON.stringify({ picks: [{ ...filmablePick, endsAt: { line: 1, wordIndex: 5, text: "weeks" } }] });
  const [accepted] = await makeBroll({ workDir: dir, groups: longer, duration: 20, settings: { animate: false, library: true, stock: ["pexels"], motionGraphics: true }, deps });
  assert.ok(accepted, JSON.stringify(calls.logs));
  assert.equal(accepted.source, "pexels");
  assert.equal(calls.motion, 0);
});

test("holdForSplit never holds or stretches a graphic", () => {
  const g = (start) => ({ start, duration: 1.2, file: "motion/graphic.mp4", video: true, source: MOTION_SOURCE, graphic: { ok: true } });
  const shots = [g(6), g(20)];
  assert.deepEqual(holdForSplit(shots, { duration: 60, hold: 5, clipSeconds: 5 }), shots);
  // A real clip with room is still held.
  const clip = (start) => ({ start, duration: 1.2, file: "clip.mp4", moves: { ok: true } });
  assert.equal(holdForSplit([clip(6), clip(20)], { duration: 60, hold: 5, clipSeconds: 5 }).filter((s) => s.hold).length, 0, "a clip is not stretched past its own length either");
  assert.equal(holdForSplit([{ start: 6, duration: 1.2, file: "a.png" }, { start: 20, duration: 1.2, file: "b.png" }], { duration: 60, hold: 5 }).filter((s) => s.hold).length, 1, "a still can be held");
});

// Greg 2026-12-13 ("Use motion graphics"): on in his own pingel-pro look only. Every other preset,
// including every look a client kit can ship, stays off with no saved key.
const MOTION_ON = new Set(["pingel-pro"]);

test("the flag is on only in pingel-pro, off in every other preset, and mergeOverrides turns it on", () => {
  assert.equal(mergeOverrides(loadPreset("pingel-brand"), { motionGraphics: true }).broll.motionGraphics, true);
  assert.equal(mergeOverrides(loadPreset("pingel-brand"), {}).broll.motionGraphics, undefined);
  assert.equal(loadPreset("pingel-pro").broll.motionGraphics, true, "pingel-pro has it on");
  for (const name of listPresets()) {
    if (MOTION_ON.has(name)) continue;
    const preset = loadPreset(name);
    assert.ok(!preset.broll?.motionGraphics, `${name} has it off`);
    assert.equal(Object.hasOwn(preset.broll || {}, "motionGraphics"), false, `${name} has no saved key`);
  }
});

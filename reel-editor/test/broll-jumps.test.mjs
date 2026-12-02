import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanStretch, cutAtJumps, jumpTimes, measureJumps, retryRepair, runwayPicksPrompt } from "../src/broll-runway.mjs";
import { loadPreset, mergeOverrides } from "../src/presets.mjs";
import { run } from "../src/util.mjs";

// 2026-12-01, clip 5 of the Nov 30 call, the pro look's first Runway run: the one clip the checks accepted showed a
// hand holding a coil of lights, an empty porch rail, then an arm that had never been in the shot. Three real-looking
// clips of sand pouring into a jar were refused on the same reel, because the pick asked for a jar "filled to the rim".

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-jumps-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const frames = (scores) => scores.map((score, i) => ({ time: i / 24, score }));
const ffmpeg = (...args) => run("ffmpeg", ["-v", "error", "-nostdin", "-y", ...args], { capture: true });
const gradient = (seconds, c0, c1) => ["-f", "lavfi", "-i", `gradients=s=180x320:r=24:d=${seconds}:speed=0.02:c0=${c0}:c1=${c1}`];

test("a jump is a frame far from the one before it; quick real movement and the first frame are not", () => {
  const quiet = Array.from({ length: 72 }, () => 0.003);
  assert.deepEqual(jumpTimes(frames(quiet)), []);
  // The lights clip as measured: 0.099 at 0.708 s and 0.171 at 1.917 s, on a median of 0.003.
  const lights = [...quiet]; lights[17] = 0.099; lights[46] = 0.171;
  assert.deepEqual(jumpTimes(frames(lights)), [{ time: 0.708, score: 0.099 }, { time: 1.917, score: 0.171 }]);
  // The sand clip's snap at 1.958 s scored 0.061; the hand dropping a paper clip peaked at 0.037 and is clean.
  const sand = [...quiet]; sand[47] = 0.061;
  assert.deepEqual(jumpTimes(frames(sand)).map((j) => j.time), [1.958]);
  const paperclip = [...quiet]; paperclip[35] = 0.037;
  assert.deepEqual(jumpTimes(frames(paperclip)), []);
  // ffmpeg scores the first frame against nothing: never a jump.
  const first = [...quiet]; first[0] = 0.9;
  assert.deepEqual(jumpTimes(frames(first)), []);
  // A clip that moves fast all the way through raises its own bar (12 times its median).
  const charge = Array.from({ length: 72 }, () => 0.045); charge[30] = 0.32;
  assert.deepEqual(jumpTimes(frames(charge)), [], "0.32 is 7 times this clip's own movement");
  charge[30] = 0.6;
  assert.equal(jumpTimes(frames(charge)).length, 1);
  assert.deepEqual(jumpTimes(frames(sand), { threshold: 0.07 }), [], "a look can set its own limit");
  assert.deepEqual(jumpTimes([]), []); assert.deepEqual(jumpTimes(null), []);
});

test("the longest stretch with no jump in it, a frame clear of each one", () => {
  assert.deepEqual(cleanStretch([], 3.042), { from: 0, to: 3.042 });
  // The lights clip: 0 to 0.71, 0.75 to 1.83 and 1.96 to 3.04; the middle one is longest, and too short for 1.8 s.
  const lights = cleanStretch([{ time: 0.708 }, { time: 1.917 }], 3.042);
  assert.deepEqual(lights, { from: 0.75, to: 1.834 });
  assert.ok(lights.to - lights.from < 1.8);
  // The sand clip: everything before the snap.
  assert.deepEqual(cleanStretch([{ time: 1.958 }], 3.042), { from: 0, to: 1.875 });
  // A jump near the start leaves the rest.
  assert.deepEqual(cleanStretch([{ time: 0.25 }], 3), { from: 0.292, to: 3 });
});

test("the jump is measured on the real file, and the clip is cut to its clean stretch or left alone", async (t) => {
  const dir = folder(t), jumpy = path.join(dir, "jumpy.mp4"), calm = path.join(dir, "calm.mp4");
  await ffmpeg(...gradient(1.75, "0x203040", "0x8090a0"), ...gradient(1.25, "0xa04020", "0xf0e0a0"),
    "-filter_complex", "[0][1]concat=n=2:v=1[v]", "-map", "[v]", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", jumpy);
  await ffmpeg(...gradient(3, "0x203040", "0x8090a0"), "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", calm);

  const measured = await measureJumps(jumpy);
  assert.deepEqual(measured.jumps.map((j) => j.time), [1.75]);
  assert.ok(Math.abs(measured.duration - 3) < 0.05);
  assert.deepEqual((await measureJumps(calm)).jumps, []);

  // No jump: nothing is touched.
  const calmBytes = fs.readFileSync(calm);
  const none = await cutAtJumps(calm, 2.2);
  assert.deepEqual(none.jumps, []); assert.equal(none.cut, undefined); assert.equal(none.short, undefined);
  assert.ok(fs.readFileSync(calm).equals(calmBytes));

  // The shot needs more than the clean 1.67 s: refused, and the file stays as it was for the record.
  const jumpyBytes = fs.readFileSync(jumpy);
  const short = await cutAtJumps(jumpy, 2.2);
  assert.equal(short.short, true);
  assert.deepEqual([short.from, short.to], [0, 1.667]);
  assert.ok(fs.readFileSync(jumpy).equals(jumpyBytes));

  // A 1.5 s shot fits: the file becomes the clean stretch, with no jump left in it.
  const kept = await cutAtJumps(jumpy, 1.5);
  assert.equal(kept.cut, true); assert.equal(kept.short, undefined);
  assert.equal(kept.duration, 1.667);
  const after = await measureJumps(jumpy);
  assert.deepEqual(after.jumps, []);
  assert.ok(Math.abs(after.duration - 1.667) < 0.09, `the cut file is ${after.duration}s`);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["calm.mp4", "jumpy.mp4"], "no work file is left beside it");
});

test("a clip refused for a jump is retried as one continuous take", () => {
  const lights = { shows: "Christmas lights", action: "The string of lights sways on the rail." };
  const jump = { ok: false, look: "pass", correction: "", defects: ["hard jump inside the clip at 0.708s, 1.917s: no clean stretch of 1.8s is left"] };
  const repair = retryRepair(lights, jump);
  assert.match(repair, /^One continuous take\. The Christmas lights and everything around it stay in place from the first frame to the last/);
  assert.match(repair, /nothing entering or leaving the frame/);
  assert.doesNotMatch(repair, /hard jump|0\.708/, "the measured wording never goes to the model");
});

test("a look's own picker rules are added to the prompt, and the prompt is the same without them", () => {
  const plain = runwayPicksPrompt({ candidates: [], count: 2 });
  assert.doesNotMatch(plain, /Rules for this look/);
  assert.equal(runwayPicksPrompt({ candidates: [], count: 2, guidance: "" }), plain);
  const guided = runwayPicksPrompt({ candidates: [], count: 2, guidance: "ONE small movement already under way." });
  assert.match(guided, /Rules for this look\. Where they differ from the rules above, these win:\nONE small movement already under way\.\n/);
  assert.ok(guided.indexOf("Rules for this look") > guided.indexOf("kind: \"action\""), "after the general rules");
  assert.ok(guided.indexOf("Rules for this look") < guided.indexOf("Whole passage:"), "before the words");
});

test("the pro look's Runway shots: few, short, quiet, jump-checked; every other preset is as it was", () => {
  const pro = mergeOverrides(loadPreset("pingel-pro"), { brollEngine: "runway" }).broll;
  assert.equal(pro.engine, "runway");
  assert.deepEqual([pro.duration, pro.gap, pro.max, pro.maxWithGraphics, pro.every, pro.videoSeconds], [2.2, 5, 3, 3, 12, 3]);
  assert.equal(pro.sfx, false, "no sound effects under a cutaway");
  assert.equal(pro.library, false);
  assert.equal(pro.jumpCheck, true);
  // Real movement can be small (a thermometer's column rising measured 0.6 to 2.1); a frozen clip measures 0.02.
  assert.deepEqual([pro.motionThreshold, pro.continuousMinMotion], [0.3, 0.5]);
  assert.deepEqual([pro.maxCreditsPerReel, pro.hardCreditsPerReel], [220, 320]);
  assert.match(pro.pickGuidance, /already under way in the first frame and still going in the last/);
  assert.match(pro.pickGuidance, /need: the thing itself in plain words/);
  assert.match(pro.pickGuidance, /never a finished result/);
  assert.deepEqual([pro.videoModel, pro.clearStart, pro.tail, pro.layout, pro.cut, pro.runwayFallback], ["gen4.5", 2.5, 3, "full", "hard", "codex"]);

  assert.match(pro.pickGuidance, /the scene sentence uses the shows word itself/);
  // The look's still settings ride along for the reel where Runway places nothing.
  assert.deepEqual([pro.fallbackSettings.engine, pro.fallbackSettings.duration, pro.fallbackSettings.max, pro.fallbackSettings.gap, pro.fallbackSettings.stillModel], ["codex", 1.6, 2, 6, "gpt-6.2-astra"]);
  assert.equal(pro.fallbackSettings.animate, false);
  assert.equal(pro.animate, true, "the Runway timing animates");

  // The pro look on Codex stills (two reels in three) does not change.
  const stills = mergeOverrides(loadPreset("pingel-pro"), {}).broll;
  assert.deepEqual([stills.engine, stills.duration, stills.max, stills.gap], ["codex", 1.6, 2, 6]);
  for (const key of ["jumpCheck", "pickGuidance", "motionThreshold", "continuousMinMotion", "runway"]) assert.equal(stills[key], undefined, key);

  // The Runway folder's own preset, and another look sent through Runway, keep the pingel-runway timing.
  const runway = loadPreset("pingel-runway").broll;
  assert.deepEqual([runway.duration, runway.gap, runway.max, runway.sfx, runway.library], [2.5, 3, 5, true, true]);
  for (const key of ["jumpCheck", "pickGuidance", "motionThreshold", "continuousMinMotion"]) assert.equal(runway[key], undefined, key);
  const brand = mergeOverrides(loadPreset("pingel-brand"), { brollEngine: "runway" }).broll;
  assert.deepEqual([brand.engine, brand.duration, brand.max, brand.sfx], ["runway", 2.5, 5, true]);
  assert.equal(brand.jumpCheck, undefined);
  assert.equal(brand.fallbackSettings, undefined, "a look with no runwayFallback carries none");
});

test("the clip check's wording for a loose look: the subject is required, the written movement is a suggestion", async () => {
  const { clipCheckPrompt } = await import("../src/broll-runway.mjs");
  const groups = [{ start: 10, end: 12, text: "or put up the Christmas lights", words: "or put up the Christmas lights".split(" ").map((text, i) => ({ text, start: 10 + i * 0.3, end: 10.3 + i * 0.3 })) }];
  const args = { seen: "lights on a rail", frames: [{ time: 0 }, { time: 1 }], sheets: ["a.png"], crops: [], shot: { start: 10, duration: 1.8 }, groups,
    pick: { shows: "Christmas lights", kind: "action", action: "the string of lights sways on the rail", need: "a string of Christmas lights on a porch rail" } };
  const strict = clipCheckPrompt(args), loose = clipCheckPrompt({ ...args, loose: true });
  assert.match(strict, /What the viewer must see to understand the words \(required\): "a string of Christmas lights on a porch rail"/);
  assert.doesNotMatch(strict, /quiet cutaways/);
  assert.match(loose, /What the cutaway is for: "a string of Christmas lights on a porch rail"\. In this look the named subject itself, real and unmistakable/);
  assert.match(loose, /The movement in the action hint is a suggestion only/);
  assert.match(loose, /lights coming on, a pour continuing, wind, a slow steady camera drift/);
  assert.match(loose, /Set action=false only when nothing at all moves or changes, or when the shot shows a different thing/);
  assert.match(loose, /This is the used interval\./);
  assert.match(clipCheckPrompt({ ...args, loose: true, selecting: true }), /This is the full source for choosing an in-point\./);
  // The defect questions and the required subject are the same in both.
  for (const p of [strict, loose]) assert.match(p, /Required subject: "Christmas lights"/);
  assert.equal(mergeOverrides(loadPreset("pingel-pro"), { brollEngine: "runway" }).broll.looseAction, true);
  assert.equal(loadPreset("pingel-runway").broll.looseAction, undefined);
});

test("a spoken possessive names the thing itself, so its picture is not refused", async () => {
  // Clip 8 of the Nov 30 call, 2026-12-01: "A cherry's only as good as the cake underneath". The pick for a cherry
  // on a cake was refused with "scene does not contain cherry's", and the reel got no Runway shot.
  const { checkPick, subjectStem } = await import("../src/broll.mjs");
  for (const w of ["cherry's", "cherry’s", "cherry", "cherries"]) assert.equal(subjectStem(w), "cherry", w);
  assert.equal(subjectStem("boss'"), "boss");
  assert.equal(subjectStem("months"), "month", "plurals as before");
  const timed = (text, at) => text.split(" ").map((t, i) => ({ text: t, start: at + i * 0.3, end: at + 0.3 + i * 0.3 }));
  const groups = [
    { start: 1, end: 4, text: "A cherry's only as good as the cake underneath", words: timed("A cherry's only as good as the cake underneath", 1) },
    { start: 4, end: 6, text: "so build the cake", words: timed("so build the cake", 4) },
  ];
  const pick = (shows) => ({ line: 0, shows, kind: "action", scene: "A single glossy red cherry resting on top of a frosted cake on a kitchen counter.", action: "the light shifts", need: "a cherry on a cake" });
  const candidate = { i: 0, ...groups[0] };
  assert.equal(checkPick(pick("cherry's"), candidate, groups), null, "the spoken form");
  assert.equal(checkPick(pick("cherry"), candidate, groups), null, "the plain noun, spoken as a possessive");
  assert.equal(checkPick(pick("cake"), candidate, groups), null);
  assert.equal(checkPick(pick("banana"), candidate, groups), "shows word not spoken: banana", "a word nobody said is still refused");
  assert.equal(checkPick({ ...pick("cherry's"), scene: "A slice of frosted cake on a plate." }, candidate, groups), "scene does not contain cherry's", "and a scene without the thing is still refused");
});

test("a named thing the speaker leaves within a second still gets its cutaway in a look that allows it", async () => {
  // 2026-12-01, the queued reels: pick after pick was refused with "endsBefore limit ... leaves 0.7s; needs 1.2s".
  // An editor lets the shot run a beat into the next words, and opens it a few frames early.
  const { runwayTiming } = await import("../src/broll-runway.mjs");
  const timed = (text, at) => text.split(" ").map((t, i) => ({ text: t, start: +(at + i * 0.34).toFixed(3), end: +(at + 0.3 + i * 0.34).toFixed(3) }));
  const groups = [["you grab your phone", 2], ["and scroll for an hour", 3.4], ["before you even move", 5.2]]
    .map(([text, at], i) => ({ i, start: at, text, words: timed(text, at), end: timed(text, at).at(-1).end }));
  const pick = { line: 0, shows: "phone", scene: "A phone on a nightstand", endsAt: { line: 0, wordIndex: 3, text: "phone" }, endsBefore: { line: 1, wordIndex: 0, text: "and" } };
  const candidate = groups[0], why = [];
  // Every other look: refused, as before.
  assert.equal(runwayTiming(pick, candidate, groups, { len: 2.2, onReject: (w) => why.push(w) }), null);
  assert.match(why[0], /endsBefore limit at 3\.4s leaves 0\.38s from 3\.02s; needs 1\.2s/);
  // Held 0.6 s into the next words is 0.98 s, still short; opened 0.22 s early it is the 1.2 s minimum.
  assert.equal(runwayTiming(pick, candidate, groups, { len: 2.2, overrun: 0.6 }), null);
  const held = runwayTiming(pick, candidate, groups, { len: 2.2, overrun: 0.6, lead: 0.3 });
  assert.ok(Math.abs(held.start - 2.8) < 1e-6 && Math.abs(held.duration - 1.2) < 1e-6, JSON.stringify(held));
  assert.ok(held.start >= candidate.start, "never before its own caption line");
  // Too little even then: refused, and the message still gives the spoken window.
  const short = [];
  assert.equal(runwayTiming(pick, candidate, groups, { len: 2.2, overrun: 0.2, lead: 0.3, onReject: (w) => short.push(w) }), null);
  assert.match(short[0], /leaves 0\.58s from 3\.02s; needs 1\.2s/);
  // A card right after stays a hard limit, and so does one right before.
  const card = [];
  assert.equal(runwayTiming(pick, candidate, groups, { len: 2.2, overrun: 0.6, lead: 0.3, busy: [{ start: 4.6, duration: 2 }], onReject: (w) => card.push(w) }), null);
  assert.match(card[0], /busy\/clear limit/);
  assert.equal(runwayTiming(pick, candidate, groups, { len: 2.2, overrun: 0.6, lead: 0.3, busy: [{ start: 0.2, duration: 1.2 }] }), null, "a card that ended 1.6 s before leaves no room to open early");
  // A long enough idea is placed on the word, with or without the allowance.
  const roomy = { ...pick, endsAt: { line: 1, wordIndex: 4, text: "hour" }, endsBefore: { line: 2, wordIndex: 0, text: "before" } };
  assert.deepEqual(runwayTiming(roomy, candidate, groups, { len: 2.2, overrun: 0.6, lead: 0.3 }), runwayTiming(roomy, candidate, groups, { len: 2.2 }));
  assert.equal(runwayTiming(roomy, candidate, groups, { len: 2.2 }).start, 3.02);
  // A rapid list keeps its own short shots.
  assert.equal(runwayTiming({ ...pick, rapidList: true }, candidate, groups, { len: 2.2, overrun: 0.6, lead: 0.3 }), null);
  const pro = mergeOverrides(loadPreset("pingel-pro"), { brollEngine: "runway" }).broll;
  assert.deepEqual([pro.overrun, pro.leadIn], [0.6, 0.3]);
  assert.equal(loadPreset("pingel-runway").broll.overrun, undefined);
});

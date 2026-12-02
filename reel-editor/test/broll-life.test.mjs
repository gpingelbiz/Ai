import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bringStillsToLife, checkLifeClip, lifeCheckPrompt, lifeMotion, lifeMovePrompt, lifePlan, lifeRepair, lifeTiming, LIFE_VERSION, lifeVerdict, lifeWindow, measureHold } from "../src/broll-life.mjs";
import { planBrollPicks } from "../src/edit/broll.mjs";
import { loadPreset, mergeOverrides } from "../src/presets.mjs";
import { run } from "../src/util.mjs";

// 2026-12-02: six queued reels kept a still because no fresh Runway pick was clean. Bringing each reel's own
// approved still to life, by hand, gave a usable take 5 times in 7. What failed by eye: a desk clock whose hour hand
// swept round, a man who leaned in until his chin was in frame, and steam that grew into smoke.

const folder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-life-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const quiet = (n = 24, level = 2) => Array.from({ length: n }, () => level);
const no = { yes: false, time: null, why: "compared every frame with the still" };
const review = (over = {}) => ({ moves: "the pen writes", checks: { newThing: no, face: no, text: no, impossible: no, hands: no, camera: no, person: no, gone: no, wrong: no, ...over }, alive: true, real: true, why: "reads as real" });

test("the movement: a clock, a screen or a calendar stays a still, and so does anything that asks for steam", () => {
  assert.deepEqual(lifePlan({ seen: "a pen on a page", subject: "pen and agreement", keep: false, move: "The hand moves the pen along the line", why: "" }),
    { keep: false, subject: "pen and agreement", move: "The hand moves the pen along the line." });
  const clock = lifePlan({ seen: "a clock", subject: "desk clock", keep: false, move: "The second hand ticks forward." });
  assert.equal(clock.keep, true);
  assert.match(clock.why, /clock/);
  for (const subject of ["wall calendar", "smartphone", "laptop screen", "paper receipt", "wrist watch"]) assert.equal(lifePlan({ subject, keep: false, move: "It moves." }).keep, true, subject);
  const steam = lifePlan({ subject: "coffee cup", keep: false, move: "Steam rises gently from the cup." });
  assert.equal(steam.keep, true);
  assert.match(steam.why, /steam/);
  assert.equal(lifePlan({ subject: "empty desk", keep: true, move: "", why: "Only a person shifting would move" }).keep, true);
  assert.equal(lifePlan({ subject: "key fob", keep: false, move: "" }).keep, true, "no movement written is a still");
  // The things that worked by hand all pass.
  for (const [subject, move] of [["key fob", "The upper hand lowers the key fob into the open palm."], ["headset", "The hand lifts the headset off its hook."], ["coffee shop", "Tree branches sway outside the window."]]) {
    assert.equal(lifePlan({ subject, keep: false, move }).keep, false, subject);
  }
});

test("the prompts: the writer is told what stays a still, and Runway is told to hold the rest of the picture", () => {
  const ask = lifeMovePrompt({ file: "a.jpg", text: "deals finally sign up", scene: "A hand holds a pen above a signature line." });
  assert.match(ask, /deals finally sign up/);
  assert.match(ask, /clock, watch or timer/);
  assert.match(ask, /Never a movement that could bring a face/);
  assert.doesNotMatch(ask, /car passes/, "a thing that drives into view reads as new to the reviewer");
  const check = lifeCheckPrompt({ still: "still.jpg", sheets: ["timeline-1.png"], frames: [{ time: 0 }, { time: 0.25 }], move: "The pen writes.", text: "deals finally sign up" });
  assert.match(check, /Handwriting, a signature or marks that the movement itself makes are not a defect/);
  assert.match(check, /BEFORE the first yes/);
  assert.match(check, /"person":\{"yes"/);
  assert.match(check, /"gone":\{"yes"/);
  assert.match(check, /"wrong":\{"yes"/);
  assert.match(check, /never where it comes back/);
  assert.doesNotMatch(check, /A different movement from the one asked for is not a defect/);
  assert.doesNotMatch(check, /The main thing in it is/, "no subject given, nothing is said about one");
  const withSubject = lifeCheckPrompt({ still: "still.jpg", sheets: ["timeline-1.png"], frames: [{ time: 0 }], move: "The pen writes.", text: "deals finally sign up", subject: "pen and agreement" });
  assert.match(withSubject, /The main thing in it is "pen and agreement"/);
  const motion = lifeMotion({ move: "The hand moves the pen along the line." });
  assert.equal(motion, "The hand moves the pen along the line. Real-time movement beginning immediately. Everything else in the picture stays exactly where it is. Locked camera.");
  assert.match(lifeMotion({ move: "The hand lifts the headset." }, { repair: "The camera is fixed on a tripod and the background never moves." }), /Locked camera\. The camera is fixed on a tripod/);
});

test("the used stretch is jump-free, ends before the first defect, and sits where the picture moves most", () => {
  const late = [...quiet(12, 0.5), ...quiet(12, 6)];
  assert.deepEqual(lifeWindow({ clean: { from: 0, to: 3 }, changes: late, want: 2, min: 1.4 }), { inPoint: 1, duration: 2, movement: 4.625 });
  // The steering wheel: a visor label with garbled text drifted in at 1.6 s. The first 1.5 s is the shot.
  assert.deepEqual(lifeWindow({ clean: { from: 0, to: 3 }, defectTimes: [1.6], changes: quiet(), want: 2, min: 1.4 }), { inPoint: 0, duration: 1.5, movement: 2 });
  assert.equal(lifeWindow({ clean: { from: 0, to: 3 }, defectTimes: [1.2], changes: quiet(), want: 2, min: 1.4 }), null);
  assert.equal(lifeWindow({ clean: { from: 1.9, to: 3 }, changes: quiet(), want: 2, min: 1.4 }), null, "a clean stretch shorter than the shot is no shot");
});

test("the verdict: clean takes pass; a moving camera, an impossible movement, a face or a frozen picture do not", () => {
  const base = { motion: { cameraSpeed: 0, changes: quiet() }, hold: { fps: 8, shares: quiet(24, 0.12) }, clipDuration: 3, want: 2, min: 1.4 };
  const clean = lifeVerdict({ ...base, check: review() });
  assert.equal(clean.ok, true);
  assert.equal(clean.duration, 2);
  assert.equal(clean.repair, null);

  // Measured on the man who leaned in: 0.177 frame widths a second, which a fresh Runway shot is allowed (0.18).
  const pan = lifeVerdict({ ...base, motion: { cameraSpeed: 0.177, changes: quiet() }, check: review() });
  assert.equal(pan.ok, false);
  assert.match(pan.why, /camera/);
  assert.match(pan.repair, /fixed on a tripod/);

  // The desk clock: nothing measurable is wrong with it. Only the reviewer can say a hand swept round.
  const clock = lifeVerdict({ ...base, check: review({ impossible: { yes: true, time: 0.25, why: "the hour hand sweeps from five to nine" } }) });
  assert.equal(clock.ok, false);
  assert.match(clock.why, /hour hand/);
  assert.match(clock.repair, /Nothing else in the picture changes/);

  // The man at his desk leaned in until his chin and mouth were in frame: no second take is bought for a face.
  const face = lifeVerdict({ ...base, check: review({ face: { yes: true, time: 1.25, why: "chin and mouth enter at the top" } }) });
  assert.equal(face.ok, false);
  assert.equal(face.repair, null);

  const leans = lifeVerdict({ ...base, check: review({ person: { yes: true, time: 0.5, why: "his shoulder and arm travel across the desk" } }) });
  assert.equal(leans.ok, false);
  assert.match(leans.repair, /Nothing else in the picture changes/);

  const frozen = lifeVerdict({ ...base, motion: { cameraSpeed: 0, changes: quiet(24, 0.05) }, check: review() });
  assert.equal(frozen.ok, false);
  assert.match(frozen.why, /nothing moves/);
  assert.match(frozen.repair, /begins in the first frame/);

  const fake = lifeVerdict({ ...base, check: { ...review(), real: false, why: "the steam billows like smoke" } });
  assert.equal(fake.ok, false);
  assert.match(fake.why, /steam billows/);
});

test("the verdict: a late defect costs the tail of the take, not the take", () => {
  const base = { motion: { cameraSpeed: 0, changes: quiet() }, clipDuration: 3, want: 2, min: 1.4 };
  // Most of the picture changes from 1.75 s on (something large swings through): the first 1.6 s is used.
  const swamped = lifeVerdict({ ...base, hold: { fps: 8, shares: [...quiet(14, 0.1), ...quiet(10, 0.7)] }, check: review() });
  assert.equal(swamped.ok, true);
  assert.deepEqual([swamped.inPoint, swamped.duration], [0, 1.65]);
  // Text found by the Mac's own reading of the frames at 1.75 s.
  const label = lifeVerdict({ ...base, hold: { fps: 8, shares: quiet(24, 0.1) }, found: [{ key: "text", time: 1.75, why: "readable text in generated frame" }], check: review() });
  assert.equal(label.ok, true);
  assert.equal(label.duration, 1.65);
  // A hard jump at 1 s and another at 2 s leave no stretch long enough.
  const jumps = lifeVerdict({ ...base, hold: { fps: 8, shares: quiet(24, 0.1) }, jumps: [{ time: 1, score: 0.1 }, { time: 2, score: 0.1 }], check: review() });
  assert.equal(jumps.ok, false);
  assert.match(jumps.why, /hard jump/);
  assert.match(jumps.repair, /One continuous take/);
  assert.equal(lifeRepair({ defects: [{ key: "text", time: 0, why: "letters" }] }), null);
});

test("the verdict: the plate lifted out of the picture", () => {
  // The first real reel: the hand lifted the plate UP and out (asked for down into the tub), the tub sat empty,
  // then the plate came back. No old question caught this before the reviewer's `impossible` guess at 2.233 s.
  const base = { motion: { cameraSpeed: 0, changes: quiet() }, hold: { fps: 8, shares: quiet(24, 0.12) }, clipDuration: 3, want: 2, min: 1.4 };
  const lifted = lifeVerdict({ ...base, check: review({
    wrong: { yes: true, time: 0.233, why: "the hand lifts the plate up and away from the tub instead of down into it" },
    gone: { yes: true, time: 0.6, why: "the plate leaves the top of frame" },
    impossible: { yes: true, time: 2.233, why: "the plate reappears in the hand with no motion getting it there" },
  }) });
  assert.equal(lifted.ok, false);
  assert.match(lifted.why, /wrong at 0\.233s/);
  assert.match(lifted.repair, /stays fully in the picture/);

  // A late exit (1.9 s) costs only the tail of the take, the way a late visor label did.
  const late = lifeVerdict({ ...base, check: review({ gone: { yes: true, time: 1.9, why: "the plate leaves frame near the end" } }) });
  assert.equal(late.ok, true);
  assert.equal(late.duration, 1.799, "1.9 - 0.1 margin, floored to milliseconds by lifeWindow");

  // An early exit (0.5 s) leaves no clean stretch at all: refused, with the new repair line.
  const early = lifeVerdict({ ...base, check: review({ gone: { yes: true, time: 0.5, why: "the plate leaves frame early" } }) });
  assert.equal(early.ok, false);
  assert.equal(early.repair, "The moving thing stays fully in the picture from the first frame to the last and travels only the way described.");

  // Camera still outranks gone/wrong: the tripod line, not the new one.
  const panned = lifeVerdict({ ...base, motion: { cameraSpeed: 0.177, changes: quiet() }, check: review({ wrong: { yes: true, time: 1, why: "goes the wrong way" } }) });
  assert.equal(panned.ok, false);
  assert.match(panned.repair, /fixed on a tripod/);

  // A face still buys no second take, even alongside a wrong-direction answer.
  const faced = lifeVerdict({ ...base, check: review({ face: { yes: true, time: 1, why: "chin enters frame" }, wrong: { yes: true, time: 1.2, why: "goes the wrong way" } }) });
  assert.equal(faced.ok, false);
  assert.equal(faced.repair, null);

  // A version bump would make every older reel buy its Runway takes again on a rebuild: stays life-v1.
  assert.equal(LIFE_VERSION, "life-v1");
});

test("checkLifeClip: an old-shaped reply is retried, and a subject that goes the wrong way is refused", async (t) => {
  const dir = folder(t);
  const prompts = [];
  const oldShaped = { moves: "the hand lifts the plate", checks: { newThing: no, face: no, text: no, impossible: no, hands: no, camera: no, person: no }, alive: true, real: true, why: "old shape, no gone/wrong" };
  const wrongDirection = { moves: "the hand lifts the plate up and out of the tub", checks: { ...review().checks, wrong: { yes: true, time: 0.233, why: "the hand lifts the plate up and away from the tub instead of down into it" } }, alive: true, real: true, why: "wrong direction" };
  let calls = 0;
  const deps = {
    runFn: async (_cmd, args) => { fs.writeFileSync(args.at(-1), "made"); return { out: "" }; },
    measureJumps: async () => ({ jumps: [], duration: 3 }),
    measureMotion: async () => ({ cameraSpeed: 0, changes: quiet(), fps: 8, peakTime: 0, mean: 6 }),
    measureHold: async () => ({ fps: 8, shares: quiet(24, 0.1) }),
    videoFrames: async () => [],
    contactSheet: async () => ({ frames: [{ time: 0 }, { time: 0.233 }, { time: 1 }], sheets: [path.join(dir, "sheet-1.png")] }),
    localClipCheck: async () => ({ ok: true }),
    claudeLook: async (prompt) => { calls++; prompts.push(prompt); return JSON.stringify(calls === 1 ? oldShaped : wrongDirection); },
  };
  const plan = { subject: "plate", move: "The hand sliding plate lowers it into the tub." };
  const verdict = await checkLifeClip({ file: path.join(dir, "clip.mp4"), still: path.join(dir, "still.png"), plan, shot: { text: "the deal lands" }, want: 2, min: 1.4, dir, limits: {}, deps });
  assert.equal(calls, 2, "an old-shaped reply is retried once");
  assert.match(prompts[1], /left out a field/);
  assert.match(prompts[0], /hand sliding plate/);
  assert.equal(verdict.ok, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "verdict.json"), "utf8")).checkVersion, "life-check-v2");
});

test("a moving shot may hold a beat longer than the still, never into a card, the next shot or the ending", () => {
  const still = { start: 10, duration: 1.6 };
  assert.equal(lifeTiming(still, {}), 2);
  assert.equal(lifeTiming(still, { overrun: 0.3 }), 1.9);
  assert.equal(lifeTiming(still, { busy: [{ start: 11.9, duration: 2 }], clear: 0.4 }), 1.6, "a card 0.3 s after the still leaves no room");
  assert.equal(lifeTiming(still, { busy: [{ start: 12.2, duration: 2 }], clear: 0.4 }), 1.8);
  assert.equal(lifeTiming(still, { busy: [{ start: 4, duration: 2 }] }), 2, "a card before the shot does not matter");
  assert.equal(lifeTiming(still, { others: [still, { start: 15.5, duration: 1.6 }], gap: 4 }), 1.6);
  assert.equal(lifeTiming(still, { until: 11.8 }), 1.8);
});

test("measured on real frames: how much of the picture differs from the first frame", async (t) => {
  const dir = folder(t), file = path.join(dir, "half.mp4");
  await run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "color=c=black:s=180x320:r=24:d=1", "-vf", "drawbox=x=90:y=0:w=90:h=320:color=white:t=fill:enable='gte(t,0.5)'", "-pix_fmt", "yuv420p", file], { capture: true });
  const { fps, shares } = await measureHold(file);
  assert.equal(fps, 8);
  assert.equal(shares[0], 0);
  assert.ok(shares[1] < 0.02, `still at the start: ${shares[1]}`);
  assert.ok(Math.abs(shares.at(-1) - 0.5) < 0.05, `half the picture changed by the end: ${shares.at(-1)}`);
  assert.equal(fs.existsSync(`${file}.hold.gray`), false, "no scratch file is left behind");
});

/** A work folder with drawn stills, and stand-ins for Runway, Claude and ffmpeg that record what was asked. */
function reel(t, { stills = [10], writer, verdicts = [{ ok: true, inPoint: 0.5, duration: 2 }], balance = 1000 } = {}) {
  const workDir = folder(t), broll = path.join(workDir, "broll");
  fs.mkdirSync(broll, { recursive: true });
  const shots = stills.map((start, i) => {
    const file = path.join(broll, `broll-${i + 1}-finished.png`);
    fs.writeFileSync(file, `picture ${i + 1}`);
    return { line: i, start, duration: 1.6, text: "deals finally sign up", scene: "A hand holds a pen above a signature line.", shows: "deals", rank: i + 1, motion: "in", camera: "close", file, stillSource: "codex", pick: { scene: "A hand holds a pen above a signature line." } };
  });
  const calls = { look: [], animate: [], check: [], usage: [] };
  const deps = {
    hasRunway: () => true, hasClaude: () => true,
    organization: async () => ({ creditBalance: balance }),
    claudeLook: async (prompt) => { calls.look.push(prompt); return JSON.stringify(writer ? writer(calls.look.length) : { seen: "a hand with a pen", subject: "pen and agreement", keep: false, move: "The hand moves the pen along the line.", why: "" }); },
    animateStill: async ({ mp4, motion, seed, items, journal }) => {
      calls.animate.push({ mp4, motion, seed });
      const taskId = `task-${calls.animate.length}`;
      journal.tasks.push({ taskId, scope: journal.scope, state: "succeeded", credits: 36 }); journal.save();
      items.push({ taskId, service: "runway", model: "gen4.5", kind: "video", seconds: 3, credits: 36, dollars: 0.36, ok: true });
      fs.writeFileSync(mp4, "clip");
      return { mp4, original: mp4.replace(/\.mp4$/, ".original.mp4"), items };
    },
    checkLifeClip: async (args) => { calls.check.push(args); return verdicts[Math.min(calls.check.length, verdicts.length) - 1]; },
    runFn: async (_cmd, args) => { fs.writeFileSync(args.at(-1), "made"); return { out: "" }; },
    recordUsage: (entry) => calls.usage.push(entry),
  };
  const settings = { enabled: true, videoModel: "gen4.5", seconds: 3, duration: 2, overrun: 0.4, minDuration: 1.4, retries: 1, maxCreditsPerReel: 110 };
  const go = (over = {}) => bringStillsToLife({ shots, workDir, duration: 40, cta: null, busy: [], tail: 3, settings, look: { cardClear: 0.4, gap: 6, minDuration: 1.4 }, deps, ...over });
  return { workDir, shots, calls, deps, settings, go };
}

test("a clean take takes the still's place, as a video shot the renderer already knows", async (t) => {
  const { workDir, shots, calls, go } = reel(t);
  const [shot] = await go();
  assert.equal(shot.video, true);
  assert.match(shot.file, /\.mp4$/);
  assert.equal(shot.still, shots[0].file, "the still it came from stays on record");
  assert.equal(shot.move, "none");
  assert.equal(shot.kind, "ambient");
  assert.equal(shot.duration, 2, "it holds the beat the edit had room for");
  assert.equal(shot.inPoint, 0.5);
  assert.equal(shot.start, 10);
  assert.equal(shot.stillSource, "codex", "still an AI picture for the label");
  assert.equal(shot.camera, undefined, "the still's push-in is gone");
  assert.match(shot.motion, /^The hand moves the pen along the line\. Real-time movement/);
  assert.equal(shot.action, "The hand moves the pen along the line.");
  assert.deepEqual(shot.licence, { provider: "runway", taskIds: ["task-1"] });
  assert.equal(shot.life.attempts, 1);
  assert.equal(calls.animate.length, 1);
  assert.equal(calls.check[0].want, 2);
  assert.equal(calls.usage[0].items[0].credits, 36);
  assert.equal(calls.usage[0].reel, path.basename(workDir));
  assert.match(fs.readFileSync(path.join(workDir, "runway usage.txt"), "utf8"), /^Stills brought to life/);
});

test("a still the writer keeps as a still is never sent to Runway", async (t) => {
  const { shots, calls, go } = reel(t, { writer: () => ({ seen: "a desk clock", subject: "desk clock", keep: false, move: "The second hand ticks forward.", why: "" }) });
  assert.deepEqual(await go(), shots);
  assert.equal(calls.animate.length, 0);
  assert.equal(calls.usage.length, 0);
});

test("a refused take gets one more try with the repair named; a face gets none", async (t) => {
  const again = reel(t, { verdicts: [{ ok: false, why: "the camera moves", repair: "The camera is fixed on a tripod and the background never moves." }, { ok: true, inPoint: 0, duration: 1.8 }] });
  const [shot] = await again.go();
  assert.equal(shot.video, true);
  assert.equal(shot.life.attempts, 2);
  assert.equal(shot.duration, 1.8);
  assert.equal(again.calls.animate.length, 2);
  assert.match(again.calls.animate[1].motion, /fixed on a tripod/);
  assert.notEqual(again.calls.animate[0].seed, again.calls.animate[1].seed);
  assert.notEqual(again.calls.animate[0].mp4, again.calls.animate[1].mp4, "a refused take is never overwritten");

  const face = reel(t, { verdicts: [{ ok: false, why: "face at 1.25s", repair: null }] });
  assert.deepEqual(await face.go(), face.shots, "the still stays");
  assert.equal(face.calls.animate.length, 1);

  const twice = reel(t, { verdicts: [{ ok: false, why: "something new", repair: "Nothing else in the picture changes and nothing comes into view." }] });
  assert.deepEqual(await twice.go(), twice.shots);
  assert.equal(twice.calls.animate.length, 2, "two takes, then the still");
});

test("the reel's budget and the account's balance stop the spending, and the still stays", async (t) => {
  const tight = reel(t, { stills: [10, 20] });
  tight.settings.maxCreditsPerReel = 40;
  const out = await tight.go();
  assert.deepEqual(out.map((s) => !!s.video), [true, false]);
  assert.equal(tight.calls.animate.length, 1);

  const broke = reel(t, { balance: 20 });
  assert.deepEqual(await broke.go(), broke.shots);
  assert.equal(broke.calls.animate.length, 0);

  const kept = reel(t, { balance: 100 });
  kept.settings.keepCredits = 80;
  assert.deepEqual(await kept.go(), kept.shots);
});

test("a second build pays nothing: the approved clip and the kept still are both remembered", async (t) => {
  const { calls, go } = reel(t, { stills: [10, 20], writer: (n) => n === 1 ? { seen: "pen", subject: "pen", keep: false, move: "The pen writes.", why: "" } : { seen: "clock", subject: "wall clock", keep: false, move: "It ticks.", why: "" } });
  const first = await go();
  assert.deepEqual(first.map((s) => !!s.video), [true, false]);
  const asked = { look: calls.look.length, animate: calls.animate.length };
  const second = await go();
  assert.deepEqual(second.map((s) => !!s.video), [true, false]);
  assert.equal(second[0].file, first[0].file);
  assert.deepEqual({ look: calls.look.length, animate: calls.animate.length }, asked, "nothing asked or bought again");
  assert.equal(calls.usage.length, 1, "nothing new for the ledger");
});

test("only drawn stills are touched, and only when the look asks and the Mac can", async (t) => {
  const { shots, calls, deps, go } = reel(t);
  const clip = { start: 20, duration: 2, file: "/tmp/clip.mp4", video: true, stillSource: "runway" }, stock = { start: 30, duration: 2, file: "/tmp/stock.mp4", source: "pixabay" };
  const mixed = await go({ shots: [...shots, clip, stock] });
  assert.equal(mixed[0].video, true);
  assert.deepEqual(mixed.slice(1), [clip, stock]);
  const off = reel(t);
  assert.deepEqual(await off.go({ settings: { ...off.settings, enabled: false } }), off.shots);
  assert.deepEqual(await off.go({ deps: { ...off.deps, hasRunway: () => false } }), off.shots);
  assert.equal(off.calls.look.length + off.calls.animate.length, 0);
  assert.ok(calls.look.length && deps);
});

test("a review that cannot be read keeps the still for now, and the next build does not pay twice", async (t) => {
  const { shots, calls, deps, go } = reel(t);
  const broken = { ...deps, checkLifeClip: async () => { throw Object.assign(new Error("the clip review gave no usable answer"), { code: "CHECK_UNAVAILABLE" }); } };
  assert.deepEqual(await go({ deps: broken }), shots);
  assert.equal(calls.animate.length, 1);
  // Next build: Runway's journal already holds the task; the stand-in is asked again but with the same request.
  const [shot] = await go();
  assert.equal(shot.video, true);
  assert.equal(calls.animate[1].mp4, calls.animate[0].mp4, "the same take is picked up, not a new one");
  assert.equal(calls.animate[1].seed, calls.animate[0].seed);
});

test("the edit: stills come back alive from whichever engine drew them, with the look's own spacing", async () => {
  const still = { start: 4, duration: 1.6, file: "/tmp/b.png", stillSource: "codex" };
  const asked = [];
  const life = { enabled: true };
  const deps = { makeBroll: async () => [still], bringStillsToLife: async (args) => { asked.push(args); return [{ ...still, video: true }]; } };
  const groups = [{ text: "pick one number", start: 0, end: 9, words: [] }];
  const base = { workDir: "/tmp/w", groups, duration: 30, cta: null, busy: [{ start: 12, duration: 2 }], tail: 3, life };
  const codex = await planBrollPicks({ ...base, settings: { enabled: true, engine: "codex", cardClear: 0.4, gap: 6 } }, deps);
  assert.equal(codex[0].video, true);
  assert.deepEqual([asked[0].settings, asked[0].look.gap, asked[0].busy, asked[0].tail, asked[0].duration], [life, 6, base.busy, 3, 30]);
  // A Runway reel that placed nothing: the fallback stills are brought to life, spaced the way the look spaces stills.
  let n = 0;
  const fallback = { ...deps, makeBroll: async () => n++ ? [still] : [] };
  await planBrollPicks({ ...base, settings: { enabled: true, engine: "runway", runwayFallback: "codex", gap: 5, fallbackSettings: { gap: 6, cardClear: 0.4 } } }, fallback);
  assert.equal(asked[1].look.gap, 6);
  // No look setting, or no shots: the step is never called.
  await planBrollPicks({ ...base, life: undefined, settings: { enabled: true, engine: "codex" } }, deps);
  await planBrollPicks({ ...base, settings: { enabled: true, engine: "codex" } }, { ...deps, makeBroll: async () => [] });
  assert.equal(asked.length, 2);
});

test("the pro look asks for it; stills asked for by name, or --no-broll-life, never spend Runway credits", () => {
  const pro = loadPreset("pingel-pro");
  assert.equal(pro.brollLife.enabled, true);
  assert.equal(pro.brollLife.videoModel, "gen4.5");
  assert.ok(pro.brollLife.maxCreditsPerReel <= 120, "about three takes a reel at most");
  assert.equal(pro.broll.life, undefined, "kept beside broll, so the saved stills of older edits still match");
  assert.equal(mergeOverrides(pro, {}).brollLife.enabled, true);
  assert.equal(mergeOverrides(pro, { brollEngine: "runway" }).brollLife.enabled, true, "a Runway reel that falls back to stills brings them to life too");
  assert.equal(mergeOverrides(pro, { brollEngine: "codex" }).brollLife, undefined);
  assert.equal(mergeOverrides(pro, { noBrollLife: true }).brollLife, undefined);
  for (const name of ["pingel-brand", "pingel-runway", "clean"]) assert.equal(loadPreset(name).brollLife, undefined, name);
});

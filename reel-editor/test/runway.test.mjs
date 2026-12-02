import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { estimateClip, waitForTask, createImage, createVideo, makeClip, animateStill, makeSound, fitPrompt } from "../src/runway.mjs";
import { makeRunwayBroll, runwayPicksPrompt, runwayTiming, videoMotion, frameChange, measureMotion, checkRunwayVideo, stillPrompt, STILL_STYLE, actionInPoint, trimRunwayClip, placeRunwayBroll, PROMPT_VERSION } from "../src/broll-runway.mjs";
import { DEFECT_QUESTIONS } from "../src/broll-qc.mjs";
import { recordUsage, readUsage, usageReport, reelUsageNote } from "../src/usage.mjs";

const cache = fs.mkdtempSync(path.join(os.tmpdir(), "runway-test-"));
process.env.REEL_BROLL_RECENT = path.join(cache, "recent.json");
process.env.REEL_CACHE = cache;
const realRecent = path.join(os.homedir(), ".cache", "reel-editor", "broll-recent.json");
const snapshot = () => fs.existsSync(realRecent) ? { bytes: fs.readFileSync(realRecent).toString("base64"), mtime: fs.statSync(realRecent).mtimeMs } : null;
const before = snapshot();
const stillPass = { shows: true, dark: false, detailReadable: true, actionAreaVisible: true, captionOcclusion: false, subjectLarge: true };
const frameProbe = { out: JSON.stringify({ frames: Array.from({ length: 600 }, (_, i) => ({ best_effort_timestamp_time: String(i / 120) })) }) };
const timelinePass = { shows: true, action: true, dark: false, physicsPlausible: true, identityStable: true, artifacts: false, directionPlausible: true, humanFaces: false, readableText: false, eventType: "drop-land", onset: 0.1, contact: 0.5, completion: 0.8, checks: Object.fromEntries(Object.keys(DEFECT_QUESTIONS).map((key) => [key, { yes: false, time: null, why: "frames compared; absent" }])), defects: [] };
const timedGroups = (groups) => groups.map((g, i) => ({ ...g, words: g.words?.length ? g.words : String(g.text).split(/\s+/).map((text) => ({ text, start: g.start, end: g.start + 1.9 })), end: g.end ?? g.start + 1.9 }));
const boundedPicks = (picks, groups) => picks.map((p) => ({ ...p, soundRole: p.sound ? "impact" : "none", endsAt: p.endsAt || { line: p.line + 1, wordIndex: 0, text: groups[p.line + 1]?.words[0].text }, endsBefore: p.endsBefore || { line: p.line + 2, wordIndex: 0, text: groups[p.line + 2]?.words[0].text } }));

after(() => {
  assert.deepEqual(snapshot(), before, "the real recent-scene cache must stay untouched");
  fs.rmSync(cache, { recursive: true, force: true });
});

process.env.RUNWAY_API_KEY = "test-key";
const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body, text: async () => JSON.stringify(body), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });

test("runway: cost estimates, task polling, create calls send the documented fields", async () => {
  assert.deepEqual(estimateClip({ seconds: 5 }), { image: 5, video: 25, credits: 30, dollars: 0.3 });
  assert.equal(estimateClip({ seconds: 10, videoModel: "gen4.5" }).credits, 125);
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : null, headers: init?.headers });
    if (url.endsWith("/v1/text_to_image")) return json({ id: "img1", estimatedCost: { credits: 5 } });
    if (url.endsWith("/v1/image_to_video")) return json({ id: "vid1", estimatedCost: { credits: 25 } });
    if (url.includes("/v1/tasks/img1")) return json(calls.filter((c) => c.url.includes("tasks/img1")).length < 2 ? { status: "RUNNING", progress: 0.4 } : { status: "SUCCEEDED", output: ["https://x/img.png"], cost: { credits: 5 } });
    if (url.includes("/v1/tasks/fail")) return json({ status: "FAILED", failureCode: "SAFETY.INPUT.TEXT", failure: "nope", cost: { credits: 5 } });
    throw new Error("unexpected " + url);
  };
  const img = await createImage({ prompt: "a worn glove", fetchFn });
  assert.equal(img.estimatedCredits, 5);
  assert.deepEqual(calls[0].body, { model: "gen4_image", promptText: "a worn glove", ratio: "720:1280", contentModeration: { publicFigureThreshold: "auto" } });
  assert.equal(calls[0].headers["X-Runway-Version"], "2024-11-06");
  assert.match(calls[0].headers.Authorization, /^Bearer test-key$/);
  const vid = await createVideo({ image: "https://x/img.png", prompt: "slow push", fetchFn });
  assert.deepEqual(calls[1].body, { model: "gen4_turbo", promptImage: "https://x/img.png", ratio: "720:1280", duration: 5, contentModeration: { publicFigureThreshold: "auto" }, promptText: "slow push" });
  assert.equal(vid.id, "vid1");
  const t = await waitForTask("img1", { fetchFn, sleepFn: async () => {} });
  assert.equal(t.status, "SUCCEEDED");
  await assert.rejects(waitForTask("fail", { fetchFn, sleepFn: async () => {} }), /SAFETY\.INPUT\.TEXT: nope/);
});

test("runway b-roll: budget checks, picks via Claude, clips made, usage recorded, note written", async () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), "rw-"));
  const usage = path.join(wd, "usage.json");
  const groups = timedGroups(Array.from({ length: 20 }, (_, i) => ({ start: 3 + i * 2, end: 4.8 + i * 2, text: `line ${i} glove coffee`, words: [] })));
  const made = [];
  const runFn = async (_cmd, args) => _cmd === "ffprobe" ? args.includes("-show_frames") ? frameProbe : { out: "5\n" } : fs.writeFileSync(args.at(-1), args.at(-1).endsWith("landing.gray") ? Buffer.alloc(180 * 320 * 48, 220) : args.at(-1).endsWith(".gray") ? Buffer.concat([Buffer.alloc(4096), Buffer.alloc(4096, 10)]) : "frame");
  const deps = {
    runFn,
    localClipCheck: async () => ({ ok: true }),
    claudeLook: async () => JSON.stringify({ seen: "a clear subject moving", contactPoint: { x: 0.5, y: 0.8 }, collar: false, objectPosition: "on sand", ...stillPass, ...timelinePass, why: "clear movement" }),
    hasRunway: () => true,
    hasClaude: () => true,
    claudeText: async (prompt) => { assert.match(prompt, /motion/); return JSON.stringify({ picks: boundedPicks([{line:4,scene:"a worn glove on a step",shows:"glove",motion:"slow push"},{line:12,scene:"a cold coffee",shows:"coffee",motion:"steam drifts"}], groups) }); },
    organization: async () => ({ creditBalance: 100 }),
    makeClip: async ({ dir, name, scene }) => { made.push(scene); fs.writeFileSync(path.join(dir, `${name}.mp4`), "v"); fs.writeFileSync(path.join(dir, `${name}.png`), "p"); return { mp4: path.join(dir, `${name}.mp4`), png: path.join(dir, `${name}.png`), items: [{ kind: "image", credits: 5, dollars: 0.05, ok: true }, { kind: "video", seconds: 5, credits: 25, dollars: 0.25, ok: true }] }; },
    recordUsage: (args) => recordUsage({ ...args, file: usage }),
  };
  const shots = await makeRunwayBroll({ workDir: wd, groups, duration: 50, hook: { start: 0, duration: 3 }, cta: null, settings: { max: 3, every: 12, duration: 4, videoSeconds: 5, maxCreditsPerReel: 150 }, deps });
  assert.equal(shots.length, 2, "two clips (duration 50 s gives 3 slots, the balance of 100 credits pays for 3, Claude picked 2)");
  assert.ok(shots.every((s) => s.file.endsWith(".mp4") && s.move === "none" && fs.existsSync(s.file)));
  assert.match(fs.readFileSync(path.join(wd, "runway usage.txt"), "utf8"), /Runway: 4 generations, 60 credits ≈ \$0\.60/);
  const u = readUsage(usage);
  const m = Object.values(u.months)[0];
  assert.equal(m.credits, 60);
  assert.equal(u.balance.credits, 100);
  // Reuse: nothing bought the second time.
  const again = await makeRunwayBroll({ workDir: wd, groups, duration: 50, hook: { start: 0, duration: 3 }, cta: null, settings: { max: 3, every: 12, duration: 4, videoSeconds: 5, maxCreditsPerReel: 150 }, deps: { ...deps, makeClip: async () => { throw new Error("should not buy"); } } });
  assert.equal(again.length, 2);
  // The build after a --no-render pass writes a hook and regroups the lines; approved clips stay without a purchase.
  const regrouped = timedGroups(groups.flatMap((g) => { const [a, b] = [g.words.slice(0, 2), g.words.slice(2)]; return [{ start: a[0].start, end: a.at(-1).end, text: a.map((w) => w.text).join(" "), words: a }, { start: b[0].start, end: b.at(-1).end, text: b.map((w) => w.text).join(" "), words: b }]; }));
  const kept = await makeRunwayBroll({ workDir: wd, groups: regrouped, duration: 50, hook: { start: 0, duration: 3, text: "a written hook" }, cta: null, settings: { max: 3, every: 12, duration: 4, videoSeconds: 5, maxCreditsPerReel: 150 }, deps: { ...deps, claudeText: async () => JSON.stringify({ picks: [] }), makeClip: async () => { throw new Error("should not buy"); } } });
  assert.deepEqual(kept.map((s) => [s.shows, s.start, s.text]), shots.map((s) => [s.shows, s.start, "glove coffee"]), "both approved clips kept at the same time on the regrouped subject lines");
  assert.ok(kept.every((s) => fs.existsSync(s.file)));
  // Budget: a balance under one clip buys nothing.
  const poor = await makeRunwayBroll({ workDir: fs.mkdtempSync(path.join(os.tmpdir(), "rw2-")), groups, duration: 50, hook: { start: 0, duration: 3 }, cta: null, settings: {}, deps: { ...deps, organization: async () => ({ creditBalance: 10 }) } });
  assert.equal(poor.length, 0);
  const capped = await makeRunwayBroll({ workDir: fs.mkdtempSync(path.join(os.tmpdir(), "rw3-")), groups, duration: 50, hook: { start: 0, duration: 3 }, cta: null, settings: { maxCreditsPerReel: 10 }, deps });
  assert.equal(capped.length, 0, "the per-reel cap under one clip buys nothing");
  assert.match(usageReport(readUsage(usage)), /This month: 4 generations, 60 credits ≈ \$0\.60/);
  assert.match(reelUsageNote([{ kind: "video", seconds: 5, credits: 25, dollars: 0.25 }, { kind: "image", credits: 5, dollars: 0.05, ok: false, error: "SAFETY.INPUT.TEXT: no" }]), /1 generation, 30 credits ≈ \$0\.30 \(1 failed and still charged\)[\s\S]*image: 5 credits \(failed: SAFETY\.INPUT\.TEXT\)/);
  fs.rmSync(wd, { recursive: true, force: true });
});

test("Runway planner uses the synthesis with ranked alternatives, literal subjects and phrase anchors", () => {
  const p = runwayPicksPrompt({ candidates: [{ i: 4, start: 10, text: "a snake" }], count: 3, spacing: 3, duration: 2.5, transcript: "a snake in a jungle", voice: "a garage", recent: [...Array.from({ length: 16 }, (_, i) => `scene-${i}`), "scene-4"] });
  assert.match(p, /Return 3 useful candidates when the passage has that many filmable moments/);
  assert.match(p, /Return fewer only when the passage truly has fewer literal filmable moments/);
  assert.match(p, /3 seconds from one shot's END to the next START/);
  assert.match(p, /A jungle stays a jungle; a snake stays a snake; a coconut stays a coconut/);
  assert.match(p, /Read the whole passage first/);
  assert.match(p, /Preserve the speaker's reactions, conviction, personal admissions and final/);
  assert.doesNotMatch(p, /Greg/, "client edits use this prompt too, so it never names Greg");
  assert.match(p, /across following caption lines/);
  assert.match(p, /1.2 and 2.5 seconds/);
  assert.match(p, /Default for a watched subject: "Locked camera on a tripod/);
  assert.match(p, /"soundRole":"impact"/, "the JSON example must include the role that makes physical sound eligible");
  assert.match(p, /camera move only for a place reveal or travel/);
  assert.match(p, /positive descriptions/);
  assert.match(p, /neck contact, noose-like compositions/);
  assert.match(p, /4: 10.0s a snake/);
  assert.doesNotMatch(p, /a garage|fast push|crash zoom|whip|toward the camera|muted, desaturated|one hard practical light/);
  assert.equal((p.match(/^- scene-/gm) || []).length, 12);
  assert.equal((p.match(/^- scene-4$/gm) || []).length, 1);
  assert.match(runwayPicksPrompt({ candidates: [], count: 1, style: "bright documentary" }), /Optional visual style: bright documentary/);
});

// Real orchestration and HTTP code, with every paid call, CLI and ffmpeg replaced.
function runwayFixture({ checks = [], openChecks = [], videoChecks = [], videoOpenChecks = [], motionLevels = [], actionLevels, picks = [{ line: 4, shows: "snake", scene: "a green snake dropping from a jungle branch" }], cap = 150, imageCredits = 5, failVideos = 0, failCode = "SAFETY.INPUT", reportCosts = true, settings = {}, balance = 1000, groups } = {}) {
  const workDir = fs.mkdtempSync(path.join(cache, "clips-"));
  const images = [], videos = [], sounds = [], looked = [], openLooked = [], videoLooked = [], videoOpenLooked = [], runs = [], pickPrompts = [], tasks = new Map();
  const fetchFn = async (url, init) => {
    if (url.endsWith("/v1/text_to_image")) {
      images.push(JSON.parse(init.body));
      const id = `img-${images.length}`;
      tasks.set(id, { status: "SUCCEEDED", output: [`https://fake/${id}.png`], ...(reportCosts ? { cost: { credits: imageCredits } } : {}) });
      return json({ id });
    }
    if (url.endsWith("/v1/image_to_video")) {
      videos.push(JSON.parse(init.body));
      const id = `vid-${videos.length}`;
      tasks.set(id, videos.length <= failVideos
        ? { status: "FAILED", failureCode: failCode, failure: "refused", ...(reportCosts ? { cost: { credits: 25 } } : {}) }
        : { status: "SUCCEEDED", output: [`https://fake/${id}.mp4`], ...(reportCosts ? { cost: { credits: 25 } } : {}) });
      return json({ id });
    }
    if (url.endsWith("/v1/video_to_audio")) {
      sounds.push(JSON.parse(init.body));
      const id = `sfx-${sounds.length}`;
      tasks.set(id, { status: "SUCCEEDED", output: [`https://fake/${id}.wav`] });
      return json({ id });
    }
    if (url.includes("/v1/tasks/")) {
      const task = tasks.get(url.split("/").at(-1));
      assert.ok(task, `unexpected task ${url}`);
      return json(task);
    }
    if (url.startsWith("https://fake/")) return json({});
    throw new Error(`unexpected fetch ${url}`);
  };
  let measured = 0;
  const runFn = async (cmd, args) => {
    runs.push({ cmd, args });
    if (cmd === "ffprobe") return args.includes("-show_frames") ? frameProbe : { out: String(settings.videoSeconds ?? 5) };
    assert.equal(cmd, "ffmpeg");
    if (args.at(-1).endsWith("landing.gray")) {
      fs.writeFileSync(args.at(-1), Buffer.alloc(180 * 320 * 120, 220));
    } else if (args.at(-1).endsWith(".gray")) {
      const action = args.at(-1).includes("action-");
      const level = action ? 10 : motionLevels[measured++] ?? 10;
      const levels = action && actionLevels ? actionLevels : Array.from({ length: 24 }, (_, i) => i % 2 ? level : 0);
      fs.writeFileSync(args.at(-1), Buffer.concat(levels.map((v) => Buffer.alloc(4096, v))));
    } else fs.writeFileSync(args.at(-1), "conformed video or check frame");
  };
  const io = { fetchFn, sleepFn: async () => {}, runFn };
  const deps = {
    hasRunway: () => true, hasClaude: () => true,
    localClipCheck: async () => ({ ok: true }),
    verifySound: async () => ({ ok: true, volume: 0.1, lane: [] }),
    organization: async () => ({ creditBalance: balance }),
    runFn,
    claudeText: async (prompt) => { pickPrompts.push(prompt); return JSON.stringify({ picks: boundedPicks(picks, actualGroups) }); },
    claudeLook: async (prompt, options) => {
      assert.equal(options.cwd, path.join(workDir, "broll"));
      if (prompt.startsWith("Inspect the landing")) return JSON.stringify({ collar: false, objectPosition: "on sand beside a spray moving away", why: "textured grains disperse away from the base" });
      if (prompt.startsWith("Inspect the timestamped contact sheet")) {
        videoOpenLooked.push({ prompt, ...options });
        const files = [...prompt.matchAll(/"([^"\n]+\.png)"/g)].map((m) => m[1]);
        assert.ok(files.length > 1);
        assert.ok(files.every((file) => fs.existsSync(path.join(options.cwd, file))));
        const result = videoOpenChecks[videoOpenLooked.length - 1] ?? { seen: "subject position changes", contact: 0.5 };
        if (result instanceof Error) throw result;
        return JSON.stringify({ contactPoint: { x: 0.5, y: 0.8 }, ...result });
      }
      if (prompt.startsWith("Used source interval:")) {
        videoLooked.push({ prompt, ...options });
        const result = videoChecks[videoLooked.length - 1] ?? { shows: true, action: true, dark: false, why: "action visible" };
        if (result instanceof Error) throw result;
        return JSON.stringify({ ...timelinePass, ...result });
      }
      const file = prompt.match(/Inspect "([^"]+)"/)[1];
      assert.ok(fs.existsSync(path.join(options.cwd, file)), "the image must be downloaded before looking");
      if (prompt.includes('"seen":"..."')) {
        openLooked.push({ prompt, ...options });
        const result = openChecks[openLooked.length - 1] ?? { seen: "a green snake on a branch" };
        if (result instanceof Error) throw result;
        return JSON.stringify(result);
      }
      looked.push({ prompt, ...options });
      const result = checks[looked.length - 1] ?? { shows: true, dark: false, why: "clear subject" };
      if (result instanceof Error) throw result;
      return JSON.stringify({ ...stillPass, ...result });
    },
    makeClip: (args) => makeClip({ ...args, ...io }),
    animateStill: (args) => animateStill({ ...args, ...io }),
    makeSound: (args) => makeSound({ ...args, ...io }),
    recordUsage: (args) => recordUsage({ ...args, file: path.join(workDir, "usage.json") }),
  };
  const actualGroups = timedGroups(groups ?? Array.from({ length: 20 }, (_, i) => ({ start: 4 + i * 2, text: "a snake a coconut a knife" })));
  const run = (overrides = {}) => makeRunwayBroll({ workDir, groups: actualGroups, duration: 50, voice: "UNRELATED PRIVATE VOICE", settings: { maxCreditsPerReel: cap, hardCreditsPerReel: cap, retrySameModelFirst: false, ...settings }, deps, ...overrides });
  const plan = () => JSON.parse(fs.readFileSync(path.join(workDir, "broll", "broll.json"), "utf8"));
  return { run, plan, images, videos, sounds, looked, openLooked, videoLooked, videoOpenLooked, runs, pickPrompts, workDir, deps, io };
}

test("makeClip CHECK error includes the downloaded still and image usage, with no video bought", async () => {
  const f = runwayFixture();
  const dir = fs.mkdtempSync(path.join(cache, "check-"));
  await assert.rejects(makeClip({ scene: "a snake", dir, name: "still", ...f.io, check: async (png) => {
    assert.ok(fs.existsSync(png));
    return { ok: false, why: "looks like a strap" };
  } }), (e) => {
    assert.equal(e.code, "CHECK");
    assert.match(e.message, /looks like a strap/);
    assert.equal(e.items.length, 1);
    assert.equal(e.items[0].credits, 5);
    assert.equal(e.png, path.join(dir, "still.png"));
    return true;
  });
  assert.equal(f.videos.length, 0);
});

test("Runway checks fail then pass: only the corrected still buys video and metadata records retry-pass", async () => {
  const f = runwayFixture({ checks: [{ shows: false, dark: false, why: "the subject looks like a strap" }, { shows: true, dark: false }] });
  const shots = await f.run();
  assert.equal(f.images.length, 2);
  assert.equal(f.videos.length, 1);
  assert.equal(f.looked.length, 2);
  assert.match(f.images[1].promptText, /Compose a closer, clearly recognizable snake above the caption area/);
  assert.doesNotMatch(f.images[1].promptText, /strap/);
  assert.match(f.looked[0].prompt, /Overlapping captions and spoken words: "a snake a coconut a knife/);
  assert.match(f.looked[0].prompt, /self-harm, death, an attack, weapon use against someone/);
  assert.equal(shots[0].shows, "snake");
  assert.equal(shots[0].check, "retry-pass");
  assert.equal(f.plan().shots[0].check, "retry-pass");
  assert.equal(f.plan().usage.reduce((sum, i) => sum + i.credits, 0), 35);
});

test("two failed still checks drop the shot and buy no video, including a clear but dark image", async () => {
  for (const result of [{ shows: false, dark: false, why: "wrong subject" }, { shows: true, dark: true, why: "reads as danger" }]) {
    const f = runwayFixture({ checks: [result, result] });
    assert.deepEqual(await f.run(), []);
    assert.equal(f.images.length, result.dark ? 1 : 2);
    assert.equal(f.videos.length, 0);
    assert.deepEqual(f.plan().shots, []);
    assert.equal(f.plan().usage.reduce((sum, i) => sum + i.credits, 0), result.dark ? 5 : 10);
  }
});

test("still vision retries unavailable calls and cannot be bypassed by check:false", async () => {
  const transient = runwayFixture({ checks: [new Error("claude timed out")] });
  assert.equal((await transient.run())[0].check, "pass");
  assert.equal(transient.looked.length, 2);
  assert.equal(transient.videos.length, 1);
  for (const field of ["checks", "openChecks"]) {
    const unavailable = runwayFixture({ [field]: [new Error("claude timed out"), new Error("claude timed out")] });
    assert.deepEqual(await unavailable.run(), []);
    assert.equal(unavailable.images.length, 1);
    assert.equal(unavailable.videos.length, 0);
    assert.equal(unavailable[field === "checks" ? "looked" : "openLooked"].length, 2);
    assert.equal(unavailable.plan().usage.reduce((n, i) => n + i.credits, 0), 5);
  }
  const disabled = runwayFixture({ settings: { check: false } });
  assert.equal((await disabled.run())[0].check, "pass");
  assert.equal(disabled.looked.length, 1);
  assert.equal(disabled.videos.length, 1);
  assert.equal(disabled.videoLooked.length, 2, "video vision remains mandatory");
});

test("Runway rejects stand-ins before buying and selects spaced picks by rank", async () => {
  const f = runwayFixture({ cap: 120, picks: [
    { line: 2, shows: "coconut", scene: "packing tape on a shelf" },
    { line: 12, shows: "snake", scene: "a green snake dropping from a branch" },
    { line: 11, shows: "knife", scene: "a knife in a sheath on a log" },
    { line: 4, shows: "coconut", scene: "a coconut landing on the ground" },
  ] });
  const shots = await f.run();
  assert.deepEqual(shots.map((s) => s.line), [4, 12]);
  assert.ok(shots.every((s) => s.check === "pass"));
  assert.equal(f.images.length, 2);
  assert.equal(f.videos.length, 2);
});

test("still retries consume the cap before later clips, and an unaffordable retry buys nothing", async () => {
  const picks = [4, 12].map((line) => ({ line, shows: "snake", scene: "a green snake dropping from a branch" }));
  const f = runwayFixture({ cap: 60, picks, checks: [{ shows: false, dark: false, why: "not a snake" }] });
  assert.equal((await f.run()).length, 1);
  assert.equal(f.images.length, 2);
  assert.equal(f.videos.length, 1);
  assert.equal(f.plan().usage.reduce((sum, i) => sum + i.credits, 0), 35);
  const tight = runwayFixture({ cap: 30, checks: [{ shows: false, dark: false }] });
  assert.deepEqual(await tight.run(), []);
  assert.equal(tight.images.length, 0);
  assert.equal(tight.videos.length, 0);
  const exact = runwayFixture({ cap: 60, checks: [{ shows: false, dark: false }] });
  assert.equal((await exact.run()).length, 1, "the complete reservation permits a corrected still");
  assert.equal(exact.plan().usage.reduce((sum, i) => sum + i.credits, 0), 35);
});

test("actual still charges are checked before video, and 1080 image pricing is budgeted", async () => {
  const f = runwayFixture({ cap: 60, imageCredits: 40 });
  assert.deepEqual(await f.run(), []);
  assert.equal(f.images.length, 1);
  assert.equal(f.videos.length, 0, "40 + 25 would cross the cap");
  const large = runwayFixture({ cap: 30, settings: { imageRatio: "1080:1920" } });
  assert.deepEqual(await large.run(), []);
  assert.equal(large.images.length, 0, "the 33-credit clip cannot start");
});

test("input safety stops unchanged retries while retaining charged usage", async () => {
  const f = runwayFixture({ cap: 60, failVideos: 1, reportCosts: false });
  assert.deepEqual(await f.run(), []);
  assert.equal(f.videos.length, 1);
  assert.equal(f.plan().usage.reduce((sum, i) => sum + i.credits, 0), 30);
  const tight = runwayFixture({ cap: 30, failVideos: 1 });
  assert.deepEqual(await tight.run(), []);
  assert.equal(tight.videos.length, 0, "reserve a complete shot before its first purchase");
});

test("local download and conform failures preserve paid usage for the next budget check", async () => {
  const f = runwayFixture({ reportCosts: false });
  const dir = fs.mkdtempSync(path.join(cache, "local-error-"));
  const cases = [
    { fetchFn: async (url, init) => url.endsWith(".png") ? json({}, false, 503) : f.io.fetchFn(url, init), credits: 5 },
    { runFn: async () => { throw new Error("conform failed"); }, credits: 5 },
  ];
  for (const { credits, ...overrides } of cases) {
    await assert.rejects(makeClip({ scene: "a snake", dir, name: "still", ...f.io, ...overrides }), (e) => {
      assert.equal(e.items.reduce((sum, i) => sum + i.credits, 0), credits);
      return true;
    });
  }
  const png = path.join(dir, "still.png");
  await assert.rejects(animateStill({ png, mp4: path.join(dir, "still.mp4"), ...f.io, runFn: async () => { throw new Error("conform failed"); } }), (e) => {
    assert.deepEqual(e.items, []);
    return true;
  });
});

test("Runway timing uses the first shows word, clamps durations, and ignores later caption boundaries", () => {
  const groups = [
    { start: 10, text: "bring a two by four", words: [{ start: 10, text: "bring" }, { start: 10.2, text: "a" }, { start: 10.5, text: "two" }, { start: 10.7, text: "by" }, { start: 10.9, text: "four" }] },
    { start: 11.4, text: "hold it" }, { start: 12.2, text: "a coconut" },
  ];
  const c = { ...groups[0], i: 0 };
  const p = { shows: "two by four" };
  assert.ok(Math.abs(runwayTiming(p, c, groups).duration - 2.4) < 1e-9);
  assert.equal(runwayTiming(p, c, groups).start, 10.5);
  assert.ok(Math.abs(runwayTiming({ ...p, duration: 0.1 }, c, []).duration - 1.2) < 1e-9);
  assert.equal(runwayTiming({ ...p, duration: 20 }, c, [], { len: 2 }).duration, 2);
  assert.equal(runwayTiming(p, c, [], { len: 2 }).duration, 2, "missing duration defaults to settings.duration");
  assert.equal(runwayTiming({ ...p, duration: "2" }, c, [], { len: 2 }).duration, 2);
  assert.deepEqual(runwayTiming(p, { ...c, words: undefined }, [], { len: 2 }), { start: 10, duration: 2 });
  assert.ok(runwayTiming(p, c, [{}, {}, { start: 11 }]), "later captions do not cap a shot");
  assert.equal(runwayTiming(p, c, [], { until: 11 }), null);
  assert.equal(runwayTiming(p, c, [], { busy: [{ start: 13, duration: 2 }] }), null, "word delay must still clear graphics");
  assert.equal(runwayTiming({ shows: "coconut" }, c, groups), null, "subject must belong to the chosen line");
});

test("variable durations preserve ranked spacing in both time directions", async () => {
  const { placeBroll } = await import("../src/broll.mjs");
  const candidates = [10, 13.2, 16.4].map((start, i) => ({ i, start, text: "a snake" }));
  const picks = [1, 0, 2].map((line, i) => ({ line, scene: "a snake", shows: "snake", duration: 1.2, rank: i + 1 }));
  const shots = placeBroll(picks, candidates, { ranked: true, len: 2.4, gap: 2, timing: (p, c) => runwayTiming(p, c, []) });
  assert.deepEqual(shots.map((s) => s.line), [0, 1, 2]);
  assert.ok(shots.every((s) => s.duration === 1.2));
  picks[0].duration = 2.4;
  assert.deepEqual(placeBroll(picks, candidates, { ranked: true, gap: 2, timing: (p, c) => runwayTiming(p, c, []) }).map((s) => s.line), [0, 1]);
});

test("Runway ignores world and voice, asks open before naming the subject, and keeps the full brief", async () => {
  const pick = { line: 0, shows: "snake", scene: "a green snake on a branch", action: "The snake sways downward", motion: "A quick push. No text, no faces", duration: 1.8 };
  const f = runwayFixture({ picks: [pick], settings: { world: "UNRELATED GARAGE", voice: "UNRELATED VOICE" }, groups: [
    { start: 10, text: "see the snake", words: [{ start: 10, text: "see" }, { start: 10.2, text: "the" }, { start: 10.5, text: "snake" }] },
    { start: 11.5, text: "sways" }, { start: 14, text: "a coconut" },
  ] });
  const [shot] = await f.run();
  assert.doesNotMatch(f.pickPrompts[0], /UNRELATED GARAGE|UNRELATED VOICE|UNRELATED PRIVATE VOICE|speaker's world/);
  assert.doesNotMatch(f.openLooked[0].prompt, /snake|Caption|shows/);
  assert.match(f.looked[0].prompt, /independent description was "a green snake on a branch"/);
  assert.equal(shot.start, 10.5);
  assert.equal(shot.duration, 1.8);
  for (const field of ["scene", "action", "shows"]) assert.equal(shot[field], pick[field]);
  assert.equal(shot.motion, f.videos[0].promptText);
  assert.equal(shot.move, "none");
  assert.equal(shot.video, true);
  assert.equal(shot.rank, 1);
  assert.equal(shot.check, "pass");
  assert.equal(shot.seen, "a green snake on a branch");
  assert.equal(shot.moves.ok, true);
  assert.equal(shot.moves.action, true);
  assert.equal(shot.moves.motion.mean, 10);
  assert.deepEqual(f.plan().shots[0], shot);
  assert.doesNotMatch(shot.motion, /\b(no|never|without)\b/i);
  assert.doesNotMatch(f.images[0].promptText, /\b(no|never|without)\b/i);
  assert.ok(f.images[0].promptText.endsWith(STILL_STYLE));
});

test("generation templates use positive descriptions, daylight and a locked camera by default", () => {
  const pick = { scene: "A coconut on a low rock. No faces; without text", shows: "coconut", action: "The coconut rolls. No people", motion: "fast push; no faces; without text" };
  assert.equal(stillPrompt(pick), `A coconut on a low rock. Vertical photograph. ${STILL_STYLE}`);
  assert.equal(videoMotion(pick), "The coconut rolls. Real-time movement beginning immediately. Locked camera.");
  assert.equal(videoMotion(pick, { retry: true }), videoMotion(pick));
  const scene = "Photographic close view of a coconut, resting on a rock, in daylight.";
  assert.equal(stillPrompt({ scene }), `${scene} Vertical photograph. ${STILL_STYLE}`);
  assert.match(videoMotion({ action: "A hand turns a page, revealing the next page", motion: "A quick push" }), /Locked camera/);
  assert.match(videoMotion({ shows: "snake", action: "no text", motion: "no faces" }), /snake moves.*Locked camera/);
  assert.match(videoMotion({ action: "Leaves sway", motion: "The camera moves forward revealing a jungle clearing" }), /camera moves forward revealing/);
  assert.match(videoMotion({ action: "The vehicle travels forward", motion: "Stable forward-facing camera" }), /Stable forward-facing camera/);
  assert.match(videoMotion({ action: "The vehicle travels forward", motion: "Stable forward-facing camera" }, { retry: true }), /Locked camera/);
});

test("motion measurement compares camera-compensated eighth-second grey samples from only the used duration", async () => {
  assert.deepEqual(frameChange(Buffer.from([0, 10, 2, 6, 4, 2]), 2), { mean: 3, frames: 3 });
  assert.equal(frameChange(Buffer.alloc(4096 * 5)).mean, 0);
  assert.throws(() => frameChange(Buffer.alloc(4097)), /complete motion samples/);
  const dir = fs.mkdtempSync(path.join(cache, "measure-"));
  let called = 0;
  const result = await measureMotion("fake.mp4", 1.8, { dir, runFn: async (cmd, args) => {
    called++;
    assert.equal(cmd, "ffmpeg");
    assert.equal(args[args.indexOf("-vf") + 1], "setpts=PTS-STARTPTS,fps=8:start_time=0:round=near,trim=duration=1.8,scale=360:640:force_original_aspect_ratio=increase,crop=360:640,scale=64:64,format=gray");
    fs.writeFileSync(args.at(-1), Buffer.concat([Buffer.alloc(4096), Buffer.alloc(4096, 8)]));
  } });
  assert.equal(result.mean, 8); assert.equal(result.frames, 2); assert.equal(result.shifts.length, 1);
  assert.equal(called, 1);
  assert.deepEqual(fs.readdirSync(dir), [], "temporary samples are removed");
  await assert.rejects(measureMotion("bad.mp4", 2, { dir, runFn: async () => { throw new Error("decode failed"); } }), /decode failed/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test("video look reads a dense timed sheet of the full event and rechecks the used interval", async () => {
  const f = runwayFixture();
  await f.run();
  const prompt = f.videoLooked[0].prompt;
  assert.match(prompt, /Used source interval: 0 to 5/);
  assert.match(f.videoOpenLooked[0].prompt, /physical changes/);
  assert.match(prompt, /Overlapping words and captions.*a snake a coconut a knife/);
  assert.match(prompt, /intact and recognizable throughout these frames/);
  assert.match(prompt, /establishing a word-fitting event inside this interval/);
  const times = [];
  const dir = fs.mkdtempSync(path.join(cache, "frame-times-"));
  const result = await checkRunwayVideo({ file: "fake.mp4", dir, shot: { start: 10, duration: 2 }, pick: { shows: "snake", action: "snake sways" }, groups: [], deps: {
    runFn: async (_cmd, args) => {
      if (_cmd === "ffprobe") return frameProbe;
      if (args.includes("-vf")) {
        const index = args[args.indexOf("-vf") + 1].match(/select=eq\(n\\,(\d+)\)/)?.[1];
        if (index !== undefined) times.push(Number(index) / 120);
      }
      fs.writeFileSync(args.at(-1), args.at(-1).endsWith("landing.gray") ? Buffer.alloc(180 * 320 * 48, 220) : args.at(-1).endsWith(".gray") ? Buffer.concat([Buffer.alloc(4096), Buffer.alloc(4096, 10)]) : "frame");
    },
    localClipCheck: async () => ({ ok: true }),
    claudeLook: async () => JSON.stringify({ seen: "subject moves", contactPoint: { x: 0.5, y: 0.8 }, collar: false, objectPosition: "on sand", why: "material disperses naturally", ...timelinePass }),
  } });
  assert.equal(result.ok, true);
  assert.ok([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75].every((t) => times.includes(t)));
  assert.ok(result.frames.length > 9);
  assert.ok(fs.existsSync(result.sheet));
});

test("a frozen clip gets one re-animation from the same still, with charged usage", async () => {
  const f = runwayFixture({ cap: 60, motionLevels: [0, 10] });
  const [shot] = await f.run();
  assert.equal(f.images.length, 1);
  assert.equal(f.videos.length, 2);
  assert.match(f.videos[1].promptImage, /^data:image\/jpeg;base64,/);
  assert.match(f.videos[1].promptText, /Real-time movement beginning immediately.*Locked camera/);
  assert.equal(shot.motion, f.videos[1].promptText);
  assert.equal(shot.move, "none");
  assert.equal(shot.moves.ok, true);
  assert.equal(f.plan().usage.reduce((n, i) => n + i.credits, 0), 55);
});

test("frozen, wrong-subject, dark or inactive videos fail closed after one re-animation", async () => {
  for (const options of [
    { motionLevels: [0, 0] },
    ...[{ shows: false, action: true, dark: false }, { shows: true, action: false, dark: false }, { shows: true, action: true, dark: true }].map((result) => ({ videoChecks: [result, result] })),
  ]) {
    const f = runwayFixture({ cap: 60, ...options });
    assert.deepEqual(await f.run(), []);
    assert.equal(f.images.length, 1);
    assert.equal(f.videos.length, options.videoChecks?.[0].dark ? 1 : 2);
    assert.equal(f.plan().usage.reduce((n, i) => n + i.credits, 0), options.videoChecks?.[0].dark ? 30 : 55);
  }
});

test("a full-shot reservation respects the cap and account reserve before spending", async () => {
  for (const options of [{ cap: 30 }, { balance: 40, settings: { keepCredits: 10 } }]) {
    const f = runwayFixture(options);
    assert.deepEqual(await f.run(), []);
    assert.equal(f.videos.length, 0);
    assert.equal(f.images.length, 0);
  }
  const frozen = runwayFixture({ cap: 60, settings: { motionThreshold: 11 } });
  assert.deepEqual(await frozen.run(), []);
  assert.equal(frozen.videos.length, 2);
});

test("continuousMinMotion applies to both the full source and the selected interval", async () => {
  const continuous = { ...timelinePass, eventType: "continuous", contact: null, completion: null };
  for (const [motionLevels, continuousMinMotion, expected] of [[[2, 2], undefined, 0], [[10, 2, 10, 2], undefined, 0], [[2, 2], 2, 1], [[10, 2], 2, 1]]) {
    const f = runwayFixture({ cap: 100, motionLevels, settings: { continuousMinMotion }, videoChecks: Array(4).fill(continuous) });
    const shots = await f.run();
    assert.equal(shots.length, expected, `motion ${motionLevels}, minimum ${continuousMinMotion}`);
    if (expected) assert.equal(shots[0].moves.motion.mean, 2);
    else assert.match(Object.values(f.plan().attempts)[0].review.why, /continuous action motion 2\.000 below minimum 3\.0/);
  }
});

test("Runway reuse requires the prompt version, timings and settings, and never accepts a saved still", async () => {
  const f = runwayFixture();
  await f.run();
  const planPath = path.join(f.workDir, "broll", "broll.json");
  const saved = f.plan();
  assert.equal(saved.promptVersion, PROMPT_VERSION);
  assert.ok(saved.key.startsWith(`${PROMPT_VERSION}|`));
  await f.run();
  assert.equal(f.videos.length, 1, "matching plan reuses its validated clip");
  for (const mutate of [
    (p) => { delete p.promptVersion; },
    (p) => { p.promptVersion = "older-prompt"; },
    (p) => { p.shots[0].file = p.shots[0].still; },
    (p) => { p.key += "changed timings"; },
  ]) {
    const changed = structuredClone(saved);
    mutate(changed);
    fs.writeFileSync(planPath, JSON.stringify(changed));
    const before = f.videos.length;
    await f.run();
    assert.equal(f.videos.length, before, "recheck already paid media after cache invalidation");
  }
});

test("prompt limits count UTF-16 units, drop only the optional style and never submit truncated prose", async () => {
  const warnings = [];
  const required = `${"a".repeat(970)}.`;
  assert.equal(fitPrompt(`${required} ${STILL_STYLE}`, { optionalStyle: STILL_STYLE, warnFn: (s) => warnings.push(s) }), required);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /dropped the optional style sentence/);
  const scene = `${"a".repeat(960)}.`;
  assert.equal(stillPrompt({ scene }), `${scene} Vertical photograph.`);
  assert.equal(fitPrompt("🦍".repeat(500)), "🦍".repeat(500));
  assert.throws(() => fitPrompt(`${"🦍".repeat(500)}.`, { warnFn: (s) => warnings.push(s) }), /1,000 UTF-16/);
  assert.throws(() => fitPrompt(`${"a".repeat(1001)}. ${STILL_STYLE}`, { optionalStyle: STILL_STYLE, warnFn: (s) => warnings.push(s) }), /1,000 UTF-16/);
  let calls = 0;
  const fetchFn = async () => { calls++; return json({ id: "task" }); };
  await assert.rejects(createImage({ prompt: "a".repeat(1001), fetchFn }), /1,000 UTF-16/);
  await assert.rejects(createVideo({ prompt: "a".repeat(1001), image: "https://fake/image.png", fetchFn }), /1,000 UTF-16/);
  assert.equal(calls, 0);
  await createImage({ prompt: "a".repeat(1000), fetchFn });
  assert.equal(calls, 1);
  const f = runwayFixture({ picks: [{ line: 4, shows: "snake", scene: "a snake", action: "a".repeat(1001) }] });
  assert.deepEqual(await f.run(), []);
  assert.equal(f.images.length, 0, "oversized motion is rejected before paying for a still");
});

test("action in-point uses the first above-median eighth-second change, pre-roll and end clamp", () => {
  const samples = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 30, 31, 32, 33]);
  assert.equal(actionInPoint(samples, 1.2, 3, { size: 1 }), 9 / 8 - 0.15);
  assert.equal(actionInPoint(samples, 2.5, 3, { size: 1 }), 0.5);
  assert.equal(actionInPoint(samples, 4, 3, { size: 1 }), 0);
  assert.equal(actionInPoint(Buffer.from([0, 20, 20, 20]), 1.2, 3, { size: 1 }), 0, "early action clamps to zero");
  assert.equal(actionInPoint(Buffer.from([0, 5, 10, 15]), 1.2, 3, { size: 1 }), 0, "uniform motion has no above-median event");
  assert.equal(actionInPoint(Buffer.from([0, 0, 0]), 1.2, 3, { size: 1 }), 0);
  assert.throws(() => actionInPoint(Buffer.alloc(1), 1.2, 3), /complete motion samples/);
});

test("selection preserves the full download, trims with injected ffmpeg, and checks the trimmed file", async () => {
  const levels = Array.from({ length: 24 }, (_, i) => i < 8 ? 0 : 20);
  const f = runwayFixture({ settings: { videoSeconds: 3 }, actionLevels: levels, videoChecks: [{ onset: 1, contact: 1.5, completion: 1.7 }], picks: [{ line: 4, shows: "snake", scene: "a snake on a rock", action: "The snake slides down", duration: 1.2 }] });
  const [shot] = await f.run();
  assert.equal(shot.inPoint, 0.85);
  assert.equal(f.plan().shots[0].inPoint, 0.85);
  assert.ok(shot.full.endsWith("-still0.full.mp4"));
  assert.ok(fs.existsSync(shot.full));
  assert.ok(shot.file.endsWith("-still0.mp4"));
  const trim = f.runs.find((r) => r.args.includes("-ss") && r.args.at(-1) === shot.file);
  assert.equal(trim.args[trim.args.indexOf("-i") + 1], shot.full);
  assert.equal(trim.args[trim.args.indexOf("-ss") + 1], "0.85");
  assert.equal(trim.args[trim.args.indexOf("-t") + 1], "1.2");
  const measure = f.runs.find((r) => r.args.at(-1).endsWith("frames.gray") && r.args[r.args.indexOf("-i") + 1] === shot.file);
  assert.equal(measure.args[measure.args.indexOf("-i") + 1], shot.file);
  assert.match(f.videoOpenLooked[1].prompt, /0.85s/);
  assert.match(f.videoLooked[1].prompt, /Used source interval: 0.85 to 2.05/);
  assert.doesNotMatch(f.videoOpenLooked[0].prompt, /snake|Required subject/);
  assert.match(f.videoLooked[0].prompt, /clip-check-.*timeline-1.png/);
});

test("trim failures retain the full clip and clean temporary sampling files", async () => {
  const dir = fs.mkdtempSync(path.join(cache, "trim-failure-"));
  const file = path.join(dir, "broll-1.mp4");
  fs.writeFileSync(file, "original");
  await assert.rejects(trimRunwayClip(file, 2, { runFn: async () => { throw new Error("probe failed"); } }), /probe failed/);
  assert.deepEqual(fs.readdirSync(dir), ["broll-1.full.mp4"]);
  assert.equal(fs.readFileSync(path.join(dir, "broll-1.full.mp4"), "utf8"), "original");
});

test("three-second Turbo generation is 20 credits and Gen-4.5 retry buys only 36 more", async () => {
  assert.deepEqual(estimateClip({ seconds: 3 }), { image: 5, video: 15, credits: 20, dollars: 0.2 });
  assert.equal(estimateClip({ seconds: 3, videoModel: "gen4.5" }).video, 36);
  const settings = { videoSeconds: 3, retryVideoModel: "gen4.5" };
  const f = runwayFixture({ settings, cap: 61, reportCosts: false, motionLevels: [0, 10] });
  assert.equal((await f.run()).length, 1);
  assert.equal(f.images.length, 1);
  assert.deepEqual(f.videos.map((v) => [v.model, v.duration, v.ratio]), [["gen4_turbo", 3, "720:1280"], ["gen4.5", 3, "720:1280"]]);
  assert.equal(f.plan().usage.reduce((n, i) => n + i.credits, 0), 56);
  assert.equal(f.plan().usage.at(-1).model, "gen4.5");
  for (const options of [{ cap: 55 }, { cap: 180, balance: 65, settings: { ...settings, keepCredits: 10 } }]) {
    const tight = runwayFixture({ settings, reportCosts: false, motionLevels: [0], ...options });
    assert.deepEqual(await tight.run(), []);
    assert.equal(tight.videos.length, 0, "the complete retry reservation must fit before any purchase");
    assert.equal(tight.plan().usage.reduce((n, i) => n + i.credits, 0), 0);
  }
});

test("unavailable clip vision retries once then holds the paid clip without another purchase", async () => {
  const timedOut = new Error("look timed out");
  for (const field of ["videoChecks", "videoOpenChecks"]) {
    const f = runwayFixture({ [field]: [timedOut, timedOut] });
    assert.deepEqual(await f.run(), []);
    assert.equal(Object.values(f.plan().attempts)[0].review.look, "unavailable");
    assert.equal(f[field === "videoChecks" ? "videoLooked" : "videoOpenLooked"].length, 2);
    assert.equal(f.videos.length, 1);
    const frozen = runwayFixture({ cap: 60, [field]: [timedOut, timedOut], motionLevels: [0] });
    assert.deepEqual(await frozen.run(), []);
    assert.equal(frozen.videos.length, 1);
    const transient = runwayFixture({ [field]: [timedOut] });
    assert.equal((await transient.run())[0].moves.look, "pass");
  }
});

test("cross-caption phrases anchor exact ordered words starting in the chosen caption", async () => {
  const groups = [
    { start: 10, text: "Bring a green", words: [{ start: 10, text: "Bring" }, { start: 10.1, text: "a" }, { start: 10.3, text: "green" }] },
    { start: 10.7, text: "jungle snake", words: [{ start: 10.7, text: "jungle" }, { start: 10.9, text: "snake" }] },
    { start: 11.1, text: "and use it" },
  ];
  const c = { ...groups[0], i: 0 }, pick = { line: 0, shows: "green jungle snake", scene: "a green jungle snake", duration: 2.2 };
  assert.equal(runwayTiming(pick, c, groups).start, 10.3);
  assert.ok(Math.abs(runwayTiming(pick, c, groups).duration - 2.2) < 1e-9);
  assert.equal(runwayTiming({ ...pick, shows: "snake green" }, c, groups), null);
  assert.equal(runwayTiming({ ...pick, shows: "jungle snake" }, c, groups), null, "first word must be in candidate caption");
  assert.equal(runwayTiming(pick, c, [groups[0], groups[2], groups[1]]), null);
  groups[1].words[1].end = 12.5;
  groups[2].words = [{ text: "and", start: 13, end: 13.2 }, { text: "use", start: 13.2, end: 13.4 }];
  const f = runwayFixture({ groups, picks: [{ ...pick, endsAt: { line: 1, wordIndex: 1, text: "snake" } }] });
  const [shot] = await f.run();
  assert.equal(shot.start, 10.3);
  assert.equal(shot.duration, 2.2, "later caption changes do not truncate the subject");
  const coconut = { i: 0, start: 31.465, text: "a coconut" };
  assert.ok(runwayTiming({ shows: "coconut", duration: 1.8 }, coconut, [coconut, { start: 32 }, { start: 32.415 }]).duration > 1.79);
});

test("shot duration caps at reel/CTA and reserved cards, retaining the 1.2 second minimum", () => {
  const candidate = { i: 0, start: 10, text: "a coconut" }, pick = { shows: "coconut", duration: 2.5 };
  assert.equal(runwayTiming(pick, candidate, [], { until: 12 }).duration, 2);
  assert.equal(runwayTiming(pick, candidate, [], { until: 11 }), null);
  assert.equal(runwayTiming(pick, candidate, [], { busy: [{ start: 13.5, duration: 2 }] }).duration, 2);
  assert.equal(runwayTiming(pick, candidate, [], { busy: [{ start: 10, duration: 2 }] }), null);
  assert.ok(Math.abs(runwayTiming(pick, candidate, [], { busy: [{ start: 6, duration: 1 }] }).duration - 2.4) < 1e-9);
});

test("ranked placement caps at the next accepted shot with an end-to-start gap in either order", () => {
  const candidates = [10, 14.5].map((start, i) => ({ i, start, text: "a coconut" }));
  const picks = [0, 1].map((line) => ({ line, shows: "coconut", scene: "a coconut", duration: 2.5, rank: line + 1 }));
  const options = { max: 5, gap: 3, timing: (p, c) => runwayTiming(p, c, [], { len: 2.5 }) };
  for (const order of [picks, [...picks].reverse()]) {
    const shots = placeRunwayBroll(order, candidates, options);
    assert.deepEqual(shots.map((s) => [s.start, s.duration]), [[10, 1.5], [14.5, 2.5]]);
  }
  candidates[1].start = 14;
  assert.equal(placeRunwayBroll(picks, candidates, options).length, 1, "drop when the minimum duration and gap cannot fit");
});


test("action orchestration checks matching end identity, routes Kling and adds sound after the used interval passes", async () => {
  const f = runwayFixture({ reportCosts: false, settings: { imageModel: "nano_banana_2.1", actionVideoModel: "kling3.0_standard", lastFrame: true, sfx: true, videoSeconds: 3 },
    picks: [{ line: 0, shows: "coconut", kind: "action", scene: "A coconut above sand", endScene: "The same coconut on sand", action: "The coconut drops onto sand", sound: "A coconut thuds onto sand" }],
  });
  const shots = await f.run();
  assert.equal(shots.length, 1);
  assert.equal(f.images.length, 2);
  assert.equal(f.videos[0].model, "kling3.0_standard");
  assert.equal(f.videos[0].audio, false);
  assert.equal(Array.isArray(f.videos[0].promptImage), true);
  assert.equal(f.openLooked.length, 2);
  assert.match(f.looked[1].prompt, /Compare the same subject/);
  assert.match(f.looked[1].prompt, /camera, daylight and ground plane/);
  assert.match(f.looked[1].prompt, /ending state/);
  assert.equal(f.sounds[0].duration, shots[0].duration);
  assert.equal(f.sounds[0].seed, shots[0].seed);
  assert.equal(shots[0].kind, "action");
  assert.ok(fs.existsSync(shots[0].sfx));
  assert.deepEqual(f.plan().shots, shots);
  assert.equal(f.plan().usage.reduce((s, i) => s + i.credits, 0), 4 + 4 + 27 + shots[0].duration * 2);
  const soundProxy = f.runs.findIndex((r) => r.args.at(-1).endsWith(".sound.mp4"));
  const clipCheck = f.runs.findLastIndex((r) => r.args.at(-1).includes("clip-check-"));
  assert.ok(soundProxy > clipCheck);
});

test("ambient picks use the ambient model and never buy an end still or sound without a sound description", async () => {
  const f = runwayFixture({ reportCosts: false, settings: { videoModel: "gen4_turbo", actionVideoModel: "kling3.0_standard", lastFrame: true, sfx: true, videoSeconds: 3 },
    picks: [{ line: 0, shows: "snake", kind: "ambient", scene: "A snake resting on a branch", endScene: "The same snake resting", action: "The snake gently sways" }],
  });
  const shots = await f.run();
  assert.equal(shots[0].kind, "ambient"); assert.equal(shots[0].videoModel, "gen4_turbo");
  assert.equal(f.images.length, 1); assert.equal(f.sounds.length, 0);
  assert.equal("sfx" in shots[0], false);
  assert.match(f.videoLooked[0].prompt, /sustained setting motion/);
});

test("end identity rejection uses only the approved first still; its credits stay in the reel cap", async () => {
  const f = runwayFixture({ reportCosts: false, cap: 69, checks: [{ shows: true, dark: false }, { shows: false, dark: false, why: "different coconut" }], settings: { actionVideoModel: "kling3.0_standard", lastFrame: true, videoSeconds: 3 },
    picks: [{ line: 0, shows: "coconut", kind: "action", scene: "A coconut above sand", endScene: "The same coconut on sand", action: "The coconut lands" }],
  });
  const shots = await f.run();
  assert.equal(shots.length, 1); assert.equal(shots[0].check, "pass");
  assert.equal(typeof f.videos[0].promptImage, "string");
  assert.equal(f.plan().usage.reduce((s, i) => s + i.credits, 0), 37);
});

test("shot seeds survive redraws and re-animation, and failed synced sound warns but keeps the shot", async () => {
  const f = runwayFixture({ reportCosts: false, checks: [{ shows: false, dark: false }, { shows: true, dark: false }], motionLevels: [0, 12],
    settings: { sfx: true }, picks: [{ line: 0, shows: "coconut", scene: "A coconut above sand", action: "The coconut lands", sound: "A thud" }],
  });
  let called = false;
  f.deps.makeSound = async ({ file, seconds, seed }) => { called = true; assert.ok(fs.existsSync(file)); assert.ok(seconds <= 2.5); assert.equal(seed, f.images[0].seed); throw Object.assign(new Error("sound task failed"), { items: [{ kind: "audio", credits: 2 * seconds, dollars: 0.02 * seconds, ok: false }] }); };
  const shots = await f.run();
  assert.equal(called, true); assert.equal(shots.length, 1); assert.equal("sfx" in shots[0], false);
  assert.equal(f.images.length, 2); assert.equal(f.videos.length, 2);
  assert.equal(f.images[0].seed, f.images[1].seed);
  assert.equal(f.videos[1].seed, (f.videos[0].seed + 1) >>> 0);
  assert.equal(shots[0].seed, f.videos[1].seed);
  assert.equal(f.plan().usage.at(-1).ok, false);
});

test("a sound-enabled shot is skipped when its whole reservation cannot fit", async () => {
  const f = runwayFixture({ cap: 30, settings: { videoSeconds: 3, sfx: true }, picks: [{ line: 0, shows: "coconut", scene: "A coconut above sand", action: "The coconut lands", sound: "A thud" }] });
  const shots = await f.run();
  assert.equal(shots.length, 0); assert.equal(f.sounds.length, 0);
  assert.equal(f.plan().usage.reduce((s, i) => s + i.credits, 0), 0);
});

test("runwayTiming starts on the named word when Claude writes a phrase", async () => {
  const { runwayTiming } = await import("../src/broll-runway.mjs");
  const groups = [
    { start: 19.78, end: 20.58, text: "a snake coming", words: [{ text: "a", start: 19.83 }, { text: "snake", start: 20.05 }, { text: "coming", start: 20.4 }] },
    { start: 20.58, end: 21.5, text: "down grabbing me", words: [{ text: "down", start: 20.63 }, { text: "grabbing", start: 20.9 }, { text: "me", start: 21.3 }] },
    { start: 51.66, end: 52.06, text: "Bring a two", words: [{ text: "Bring", start: 51.7 }, { text: "a", start: 51.9 }, { text: "two", start: 51.97 }] },
    { start: 52.06, end: 52.6, text: "by four", words: [{ text: "by", start: 52.1 }, { text: "four", start: 52.3 }] },
  ];
  const c = (i) => ({ i, start: groups[i].start, text: groups[i].text, words: groups[i].words });
  const snake = runwayTiming({ shows: "a snake coming down", scene: "One green snake slides down a rock.", duration: 1.8 }, c(0), groups, { len: 2.5 });
  assert.equal(snake.start, 20.05);
  assert.ok(Math.abs(snake.duration - 1.8) < 1e-9);
  assert.equal(runwayTiming({ shows: "a two by four", scene: "Hands holding a wooden two by four.", duration: 2 }, c(2), groups, { len: 2.5 }).start, 51.97);
});

test("Nano first still receives the reel daylight frame and phone framing failures block animation", async () => {
  const f = runwayFixture({ reportCosts: false, settings: { imageModel: "nano_banana_2.1", videoModel: "gen4.5", videoSeconds: 3, retrySameModelFirst: true }, checks: [{ subjectLarge: false, captionOcclusion: true, why: "subject too small under caption" }, { subjectLarge: false, why: "still too small" }] });
  assert.deepEqual(await f.run({ footage: "reel.mp4", caption: { top: 0.6, height: 0.2 } }), []);
  assert.equal(f.images.length, 2); assert.equal(f.videos.length, 0);
  assert.equal(f.images[0].referenceImages[0].tag, "daylightlook");
  assert.match(f.images[0].referenceImages[0].uri, /^data:image\/jpeg;base64,/);
  assert.match(f.images[0].promptText, /colour and light reference only, not content/);
  assert.ok(f.runs.some((r) => r.args.some((a) => a.includes("drawbox=x=0:y=384:w=360:h=128"))));
  assert.match(f.looked[0].prompt, /Phone previews:/);
});

test("first motion retry keeps Gen-4.5 with a new seed and correction; only the second model is Kling", async () => {
  const defect = { artifacts: true, directionPlausible: false, defects: ["upward hop and white ring"], why: "upward hop before contact" };
  const f = runwayFixture({ cap: 300, reportCosts: false, settings: { imageModel: "nano_banana_2.1", videoModel: "gen4.5", videoSeconds: 3, retrySameModelFirst: true, retryVideoModel: "kling3.0_standard" }, videoChecks: [defect, defect] });
  const [shot] = await f.run();
  assert.deepEqual(f.videos.map((v) => v.model), ["gen4.5", "gen4.5", "kling3.0_standard"]);
  assert.equal(f.videos[1].seed, (f.videos[0].seed + 1) >>> 0);
  assert.match(f.videos[1].promptText, /falls downward/);
  assert.equal(f.images.length, 1);
  assert.equal(shot.videoModel, "kling3.0_standard");
  assert.equal(f.plan().tasks.filter((t) => t.kind === "video").length, 3);
  const originals = fs.readdirSync(path.join(f.workDir, "broll")).filter((file) => file.endsWith(".original.mp4"));
  assert.equal(originals.length, 3);
  assert.ok(originals.every((file) => fs.readFileSync(path.join(f.workDir, "broll", file)).equals(Buffer.from([1, 2, 3]))));
});

test("a timeout during a paid retry resumes its task after restart, without buying again", async () => {
  const f = runwayFixture({ cap: 150, reportCosts: false, motionLevels: [0, 10] });
  const fetchFn = f.io.fetchFn; let interrupted = false;
  f.deps.animateStill = (args) => animateStill({ ...args, ...f.io, fetchFn: async (url, init) => {
    if (!interrupted && url.includes("/tasks/vid-2")) { interrupted = true; throw new Error("poll connection lost"); }
    return fetchFn(url, init);
  } });
  assert.deepEqual(await f.run(), []);
  assert.equal(f.videos.length, 2);
  assert.equal(f.plan().tasks.find((t) => t.taskId === "vid-2").state, "pending");
  const [shot] = await f.run();
  assert.equal(shot.moves.ok, true);
  assert.equal(f.videos.length, 2);
  assert.equal(f.images.length, 1);
  assert.equal(f.plan().usage.length, 3);
});

test("unavailable review rechecks the already paid picture on restart and the forced rerun keeps spend", async () => {
  const f = runwayFixture({ videoChecks: [new Error("offline"), new Error("offline")] });
  assert.deepEqual(await f.run(), []);
  assert.equal(f.videos.length, 1);
  assert.equal((await f.run()).length, 1);
  assert.equal(f.videos.length, 1);
  assert.equal((await f.run({ force: true })).length, 1);
  assert.equal(f.videos.length, 1);
  assert.equal(f.plan().usage.reduce((n, i) => n + i.credits, 0), 30);
});

test("hard budget funds only retries and never admits an unaffordable new shot", async () => {
  const defect = { artifacts: true, defects: ["white ring"], why: "white ring" };
  const f = runwayFixture({ cap: 60, reportCosts: false, settings: { hardCreditsPerReel: 80, retrySameModelFirst: true }, videoChecks: [defect, defect], picks: [4, 12].map((line) => ({ line, shows: "snake", scene: "A snake on a branch", action: "The snake moves" })) });
  assert.equal((await f.run()).length, 1);
  assert.equal(f.images.length, 1);
  assert.equal(f.videos.length, 3);
  assert.equal(f.plan().usage.reduce((n, i) => n + i.credits, 0), 80);
  assert.equal((await f.run({ force: true })).length, 1);
  assert.equal(f.videos.length, 3);
});

test("out-of-window sound is dropped while the accepted clip stays; ambience is never purchased", async () => {
  const pick = { line: 4, shows: "coconut", scene: "A coconut on a rock", action: "The coconut lands", sound: "A coconut thuds" };
  const f = runwayFixture({ settings: { sfx: true }, picks: [pick] });
  f.deps.verifySound = async () => ({ ok: false, why: "sound peak outside event" });
  const [shot] = await f.run();
  assert.equal(shot.moves.ok, true); assert.equal("sfx" in shot, false); assert.equal(f.sounds.length, 1);
  const ambient = runwayFixture({ settings: { sfx: true }, picks: [{ ...pick, kind: "ambient", sound: "Jungle birds" }] });
  assert.equal((await ambient.run()).length, 1); assert.equal(ambient.sounds.length, 0);
});

test("output safety retries with a softened prompt; a third-party failure waits before its retry", async () => {
  for (const failCode of ["SAFETY.OUTPUT.VIDEO", "THIRD_PARTY.UNAVAILABLE"]) {
    const f = runwayFixture({ failVideos: 1, failCode, reportCosts: false, settings: { retrySameModelFirst: true } });
    const waits = [];
    f.io.sleepFn = async (ms) => waits.push(ms);
    f.deps.sleepFn = f.io.sleepFn;
    const [shot] = await f.run();
    assert.equal(shot.moves.ok, true); assert.equal(f.videos.length, 2);
    assert.equal(f.videos[0].model, f.videos[1].model);
    if (failCode.startsWith("SAFETY.OUTPUT")) assert.match(f.videos[1].promptText, /gentle, harmless/);
    else assert.ok(waits.includes(10000));
  }
});

test("a pending sound resumes its task without buying new picture or sound", async () => {
  const f = runwayFixture({ settings: { sfx: true }, picks: [{ line: 4, shows: "coconut", scene: "A coconut on sand", action: "The coconut lands", sound: "a thud" }] });
  const fetchFn = f.io.fetchFn; let interrupted = false;
  f.deps.makeSound = (args) => makeSound({ ...args, ...f.io, fetchFn: async (url, init) => {
    if (!interrupted && url.includes("/tasks/sfx-1")) { interrupted = true; throw new Error("sound waiter lost connection"); }
    return fetchFn(url, init);
  } });
  const [silent] = await f.run();
  assert.equal(silent.soundPending, true); assert.equal("sfx" in silent, false);
  const [sounded] = await f.run();
  assert.ok(sounded.sfx); assert.equal(sounded.soundPending, undefined);
  assert.equal(f.videos.length, 1); assert.equal(f.sounds.length, 1);
});

test("a crash after the full-file rename recovers the paid original before probing or trimming", async () => {
  const f = runwayFixture();
  const [first] = await f.run();
  fs.rmSync(first.file);
  assert.ok(fs.existsSync(first.full));
  const [recovered] = await f.run();
  assert.equal(recovered.file, first.file); assert.ok(fs.existsSync(recovered.file));
  assert.equal(f.images.length, 1); assert.equal(f.videos.length, 1);
});

test("the next named candidate caps the preceding shot even when ordinary spacing drops it", async () => {
  const f = runwayFixture({ picks: [4, 5].map((line) => ({ line, shows: "snake", scene: "A snake on a rock", action: "The snake moves" })) });
  const [shot] = await f.run();
  assert.equal(shot.start, 12); assert.equal(shot.duration, 2);
  assert.equal(f.videos.length, 1);
});

test("a terminal output-safety failure during re-animation gets one softened remaining attempt", async () => {
  const f = runwayFixture({ cap: 150, motionLevels: [0, 10], settings: { retrySameModelFirst: true } });
  f.deps.animateStill = (args) => animateStill({ ...args, ...f.io, fetchFn: async (url, init) => url.includes("/tasks/vid-2") ? json({ status: "FAILED", failureCode: "SAFETY.OUTPUT.VIDEO", cost: { credits: 0 } }) : f.io.fetchFn(url, init) });
  const [shot] = await f.run();
  assert.equal(shot.moves.ok, true); assert.equal(f.videos.length, 3);
  assert.match(f.videos[2].promptText, /gentle, harmless/);
  assert.equal(f.plan().tasks.find((t) => t.taskId === "vid-2").credits, 0);
});

test("with the jump check on, a clip that jumps is refused before any look and retried as one continuous take", async () => {
  const f = runwayFixture({ cap: 60, settings: { jumpCheck: true } });
  const asked = [];
  f.deps.cutAtJumps = async (file, need, options) => {
    asked.push({ file: path.basename(file), need, threshold: options.threshold });
    return asked.length === 1
      ? { jumps: [{ time: 0.708, score: 0.099 }, { time: 1.917, score: 0.171 }], duration: 3.042, from: 0.75, to: 1.834, short: true }
      : { jumps: [], duration: 3.042 };
  };
  const [shot] = await f.run();
  assert.equal(asked.length, 2, "each download is measured once");
  assert.ok(asked.every((a) => a.need === shot.duration && a.threshold === undefined));
  assert.match(asked[0].file, /still0\.mp4$/); assert.match(asked[1].file, /retry1\.mp4$/);
  assert.equal(f.videos.length, 2);
  assert.match(f.videos[1].promptText, /One continuous take\. The snake and everything around it stay in place from the first frame to the last/);
  // The clip that jumped was never shown to the vision check: the two looks are the retry's full source and its used interval.
  assert.equal(f.videoLooked.length, 2);
  assert.equal(shot.moves.ok, true);
  assert.match(shot.file, /retry1\.mp4$/);
  assert.equal(f.plan().usage.reduce((n, i) => n + i.credits, 0), 55, "one still and two videos, as for any other retry");
});

test("a jump with a clean stretch long enough goes on to the checks, and a second jump ends the shot without a third clip", async () => {
  const kept = runwayFixture({ cap: 60, settings: { jumpCheck: 0.07 } });
  const seen = [];
  kept.deps.cutAtJumps = async (_file, _need, options) => { seen.push(options.threshold); return { jumps: [{ time: 2.6, score: 0.09 }], duration: 2.5, from: 0, to: 2.5, cut: true }; };
  const [shot] = await kept.run();
  assert.deepEqual(seen, [0.07], "a look's own limit is passed on");
  assert.equal(kept.videos.length, 1);
  assert.equal(shot.moves.ok, true);

  const twice = runwayFixture({ cap: 60, settings: { jumpCheck: true } });
  twice.deps.cutAtJumps = async () => ({ jumps: [{ time: 1, score: 0.2 }], duration: 3, from: 1.042, to: 3, short: true });
  assert.deepEqual(await twice.run(), []);
  assert.equal(twice.videos.length, 2);
  assert.equal(twice.videoLooked.length, 0, "no vision check was spent on either clip");
  assert.match(Object.values(twice.plan().attempts)[0].review.why, /hard jump inside the clip at 1s: no clean stretch of [\d.]+s is left/);
});

test("without the jump check nothing measures jumps", async () => {
  const f = runwayFixture({ cap: 60 });
  f.deps.cutAtJumps = async () => { throw new Error("the jump measure ran"); };
  const [shot] = await f.run();
  assert.equal(shot.moves.ok, true);
  assert.equal(f.videos.length, 1);
});

test("a look with looseAction accepts a late or different natural movement; every other look still refuses a late one", async () => {
  // The lights reel, 2026-12-01: real-looking bulbs came on at 1.2 s where the pick had written "sways", and was refused.
  const late = { shows: true, action: true, dark: false, eventType: "continuous", onset: 1.4, contact: null, completion: null, why: "the bulbs light up from 1.4 s" };
  const strict = runwayFixture({ cap: 60, videoChecks: [late, late, late, late], videoOpenChecks: Array(4).fill({ seen: "lights on a rail", contact: null }) });
  assert.deepEqual(await strict.run(), []);
  assert.ok(strict.videoLooked.every((l) => !/This look uses quiet cutaways/.test(l.prompt)));
  assert.match(strict.videoLooked.at(-1).prompt, /Meaningful word-fitting subject action must begin within its first 1 second/);

  const loose = runwayFixture({ cap: 60, settings: { looseAction: true }, videoChecks: [late, late], videoOpenChecks: Array(2).fill({ seen: "lights on a rail", contact: null }) });
  const [shot] = await loose.run();
  assert.equal(shot.moves.ok, true);
  assert.equal(loose.videos.length, 1, "no retry was bought");
  for (const l of loose.videoLooked) {
    assert.match(l.prompt, /Any natural movement or change of the subject or its setting counts/);
    assert.match(l.prompt, /every other defect below still rejects the clip/);
    assert.doesNotMatch(l.prompt, /must begin within its first 1 second/);
  }
  // Nothing moving at all is still refused: the measurement, not the wording, decides that.
  const frozen = runwayFixture({ cap: 60, settings: { looseAction: true }, motionLevels: [0, 0] });
  assert.deepEqual(await frozen.run(), []);
});

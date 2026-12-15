import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { initStudio, loadStudio, readPosts, withDefaults } from "../src/content-studio.mjs";
import { scanPublish, publishSlot, finishPublish, failPublish, claimPublish, beginPublish, beginTrial, beginStory, releasePublish, postInfoFor, publishClaims, publishLedger, INTERRUPTED_PUBLISH } from "../src/studio-publish.mjs";
import { kitTarget, gregTarget, loadTarget } from "../src/poster-target.mjs";
import { reelSlot, trialSlotFor } from "../src/studio-reels.mjs";
import { PKG_ROOT } from "../src/util.mjs";
import { stuckDrops } from "../src/studio-health.mjs";
import { storyStampFile, writeStoryStamp } from "../src/story-clip.mjs";

// Every test uses temp folders and a temp HOME. Nothing here posts, calls Metricool, hosts a file or opens the network.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "poster-wire-home-"));
process.env.HOME = SANDBOX;
delete process.env.REEL_CLIENT_MODE;
delete process.env.REEL_PUBLISH_DIR;
process.env.REEL_FFPROBE = "/usr/bin/false"; // no ffprobe answer unless a test installs a stub
process.on("exit", () => fs.rmSync(SANDBOX, { recursive: true, force: true }));

const now = new Date("2026-11-08T06:00Z");
const GRID = ["13:00", "15:00", "11:00", "09:00"];

function kit(t, { poster, networks = ["instagram", "facebook"], config = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "poster-wire-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "Content Studio");
  initStudio(root, { newKitSlots: [], brandFrom: path.join(PKG_ROOT, "examples/content-studio/brand"), config: { client: "Example", timezone: "UTC", slots: [], metricool: { blogId: "42", connector: "Test", networks }, reels: { rawIntake: false, publisher: "claude", trial: "both" }, ...config } });
  const file = path.join(root, "studio.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  if (poster === null) delete json.poster; else if (poster) json.poster = { ...json.poster, ...poster };
  fs.writeFileSync(file, JSON.stringify(json));
  return { home, ...loadStudio(root) };
}
function reel(s, name = "clip", caption = "A useful caption.", meta = {}) {
  const dir = path.join(s.paths.publish, name); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "clip.mp4"), "v");
  fs.writeFileSync(path.join(dir, "caption.txt"), caption);
  fs.writeFileSync(path.join(dir, ".reel.json"), JSON.stringify(meta));
  fs.utimesSync(path.join(dir, "clip.mp4"), new Date(0), new Date(0));
  return dir;
}
const first = (s, entry) => scanPublish(s).ready.find((r) => r.entry === entry);
const claimAt = (s, entry, date) => claimPublish(s, entry, { date });
function stubProbe(t, json) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "poster-wire-probe-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = path.join(dir, "ffprobe");
  fs.writeFileSync(path.join(dir, "out.json"), JSON.stringify(json));
  fs.writeFileSync(script, `#!/bin/sh\necho called >> "${dir}/calls"\ncat "${dir}/out.json"\n`, { mode: 0o755 });
  const before = process.env.REEL_FFPROBE;
  process.env.REEL_FFPROBE = script;
  t.after(() => { process.env.REEL_FFPROBE = before; });
  return { calls: () => (fs.existsSync(path.join(dir, "calls")) ? fs.readFileSync(path.join(dir, "calls"), "utf8").trim().split("\n").length : 0) };
}
const video = (w, h, seconds) => ({ streams: [{ codec_type: "video", width: w, height: h, codec_name: "h264", pix_fmt: "yuv420p" }], format: { duration: String(seconds), size: "1000" } });
const stubCut = (calls = []) => (file, o) => { calls.push({ file, ...o }); fs.mkdirSync(path.dirname(o.out), { recursive: true }); if (!o.reuse) fs.writeFileSync(o.out, "clip"); return { out: o.out, seconds: 12 }; };

test("poster wire: a kit with no poster block gets today's slot, trial slot and legacy fields (plus the tiktok title)", (t) => {
  const s = kit(t, { poster: null });
  assert.equal(s.config.poster, undefined);
  fs.mkdirSync(s.paths.rawReels, { recursive: true });
  reel(s, "normal", "A useful caption.");
  const r = first(s, "normal");
  assert.deepEqual(r.providers, ["instagram", "facebook"]);
  assert.equal(r.trialCopy, true); assert.equal(r.instagramType, "REEL"); assert.equal(r.blogId, "42");
  assert.equal(r.tiktok.privacyOption, "PUBLIC_TO_EVERYONE"); assert.equal(r.tiktok.title, "clip");
  assert.equal(r.post.story, null); assert.equal(r.short, false); assert.equal(r.noTrial, false);
  const input = { taken: ["2026-11-08"], busy: { "2026-11-09": [12] }, bestByDay: { "2026-11-09": [10, 12, 14] } };
  const slot = publishSlot(s, input, { now });
  const legacy = reelSlot({ now, tz: "UTC", scheduled: [{ day: "2026-11-08", hour: 0, minute: 0, type: "REEL" }, { day: "2026-11-09", hour: 12, minute: 0, type: "POST" }], posts: [], best: input.bestByDay, reels: s.config.reels });
  assert.deepEqual([slot.day, slot.hour, slot.minute, slot.storyAt], [legacy.day, legacy.hour, 0, null]);
  assert.equal(slot.date, `${legacy.day}T${String(legacy.hour).padStart(2, "0")}:00:00+00:00`);
  const trial = publishSlot(s, { ...input, trialCopy: true, notBefore: "2026-11-08" }, { now });
  const legacyTrial = trialSlotFor({ now, tz: "UTC", scheduled: [{ day: "2026-11-08", hour: 0, minute: 0, type: "REEL" }, { day: "2026-11-09", hour: 12, minute: 0, type: "POST" }], posts: [], reels: s.config.reels, from: "2026-11-08" });
  assert.deepEqual([trial.day, trial.hour], [legacyTrial.day, legacyTrial.hour]);
});

test("poster wire: the post block carries the caption prefix and threads rides along without a data block", (t) => {
  const s = kit(t, { networks: ["instagram", "tiktok", "facebook", "linkedin", "threads"], config: { publish: { mode: "schedule", captionPrefix: "Client prefix" } } });
  reel(s, "one", "Body text.");
  const r = first(s, "one");
  const p = r.post.regular;
  assert.match(r.text, /^Client prefix/); assert.equal(p.text, r.text, "the post says what the caption prefix says");
  assert.deepEqual(p.networks, ["instagram", "tiktok", "facebook", "linkedin", "threads"]);
  assert.deepEqual(p.tiktokData.title, "clip"); assert.deepEqual(p.facebookData, { type: "REEL", title: "clip" });
  assert.deepEqual(p.linkedinData, { previewIncluded: true, type: "POST" }); assert.equal(p.threadsData, undefined);
  assert.deepEqual(r.post.dropOrder, ["tiktok", "facebook", "linkedin", "threads"]);
  assert.equal(r.tiktok.title, p.tiktokData.title);
  reel(s, "two #igonly", "Body.");
  assert.deepEqual(first(s, "two #igonly").post.regular.networks, ["instagram"]);
});

test("poster wire: a grid kit fills 13, 15, 11, 9 across scan, slot, claim and done, and a fifth reel goes to the next day", (t) => {
  const s = kit(t, { poster: { reelHours: GRID, reelsPerDay: 4, neverHours: [10] } });
  for (let k = 1; k <= 5; k++) reel(s, `r${k}`, `Caption ${k}.`, { trial: false });
  const got = [];
  for (let k = 1; k <= 5; k++) {
    const entry = scanPublish(s).ready[0].entry;
    const slot = publishSlot(s, { scheduled: [] }, { now });
    got.push(`${slot.day} ${slot.hour}`);
    const claim = claimAt(s, entry, slot.dateTime);
    beginPublish(s, claim.id, claim.owner);
    finishPublish(s, entry, { owner: claim.owner, date: slot.dateTime, id: `m${k}`, networks: "instagram,facebook", storyClipFailed: "no clip made" });
  }
  assert.deepEqual(got, ["2026-11-08 13", "2026-11-08 15", "2026-11-08 11", "2026-11-08 9", "2026-11-09 13"]);
  assert.deepEqual(scanPublish(s).ready, []);
  assert.equal(readPosts(s.paths).filter((p) => p.format === "reel").length, 5);
  // A claim holds its hour while its reel is still being posted.
  reel(s, "r6", "Six.", { trial: false }); reel(s, "r7", "Seven.", { trial: false });
  const a = publishSlot(s, {}, { now });
  const held = claimAt(s, "r6", a.dateTime);
  assert.notEqual(publishSlot(s, {}, { now }).dateTime, held.slot);
});

test("poster wire: Shorts need poster.youtubeShorts, a vertical video under the limit and no #noyoutube", (t) => {
  const probe = stubProbe(t, video(1080, 1920, 30));
  const off = kit(t);
  reel(off, "a");
  assert.equal(first(off, "a").short, false); assert.equal(probe.calls(), 0, "no ffprobe unless Shorts are on");
  const s = kit(t, { poster: { youtubeShorts: true }, networks: ["instagram"] });
  reel(s, "vertical"); reel(s, "no #noyoutube");
  const v = first(s, "vertical");
  assert.equal(v.short, true); assert.equal(v.post.regular.youtubeData.type, "short"); assert.ok(v.post.regular.networks.includes("youtube"));
  assert.deepEqual(v.post.dropOrder, ["youtube"]);
  assert.equal(first(s, "no #noyoutube").post.regular.youtubeData, undefined);
  fs.writeFileSync(path.join(path.dirname(process.env.REEL_FFPROBE), "out.json"), JSON.stringify(video(1920, 1080, 30)));
  assert.equal(first(s, "vertical").short, false); assert.equal(first(s, "vertical").post.regular.youtubeData, undefined);
  fs.writeFileSync(path.join(path.dirname(process.env.REEL_FFPROBE), "out.json"), JSON.stringify(video(1080, 1920, 400)));
  assert.equal(first(s, "vertical").short, false, "too long for a Short");
});

test("poster wire: trial false in .reel.json means no trial copy and done does not ask for one", (t) => {
  const s = kit(t);
  reel(s, "plain", "Plain.", { trial: false }); reel(s, "normal", "Normal.");
  const plain = first(s, "plain"), normal = first(s, "normal");
  assert.equal(plain.noTrial, true); assert.equal(plain.trialCopy, false); assert.equal(plain.post.trial, null);
  assert.equal(normal.noTrial, false); assert.equal(normal.trialCopy, true); assert.equal(normal.post.trial.kind, "TRIAL_REEL");
  const c1 = claimAt(s, "plain", "2026-11-08T10:00:00");
  assert.equal(finishPublish(s, "plain", { owner: c1.owner, date: c1.slot, id: "p1" }).status, "scheduled");
  const c2 = claimAt(s, "normal", "2026-11-08T12:00:00");
  assert.throws(() => finishPublish(s, "normal", { owner: c2.owner, date: c2.slot, id: "p2" }), /trial copy result/);
});

test("poster wire: info drops only the network a rejection names, then goes Instagram only, then stops", (t) => {
  const s = kit(t, { networks: ["instagram", "tiktok", "facebook"], poster: { reelHours: GRID } });
  reel(s, "one", "Caption.");
  const c = claimAt(s, "one", "2026-11-08T13:00:00");
  const media = "https://example.test/video.mp4";
  const base = postInfoFor(s, c.id, { media });
  assert.equal(base.retry, false); assert.equal(base.date, "2026-11-08T13:00:00+00:00");
  assert.deepEqual(base.networks, ["instagram", "tiktok", "facebook"]); assert.equal(base.info.tiktokData.title, "clip");
  assert.deepEqual(base.info.media, [media]); assert.equal(base.info.text, "Caption.");
  const one = postInfoFor(s, c.id, { media, error: "TikTok title is required", dropped: [] });
  assert.deepEqual([one.retry, one.dropped, one.networks], [true, ["tiktok"], ["instagram", "facebook"]]);
  assert.equal(one.info.tiktokData, undefined); assert.ok(one.info.facebookData);
  const two = postInfoFor(s, c.id, { media, error: "Something else went wrong", dropped: "tiktok" });
  assert.deepEqual([two.retry, two.networks, two.dropped], [true, ["instagram"], ["tiktok", "facebook"]]);
  assert.equal(two.info.facebookData, undefined); assert.deepEqual(two.info.providers, [{ network: "instagram" }]);
  const three = postInfoFor(s, c.id, { media, error: "Still wrong", dropped: "tiktok,facebook" });
  assert.deepEqual([three.retry, three.info], [false, null]);
  assert.throws(() => postInfoFor(s, c.id, { media, part: "trial" }), /no trial post|Run trial first/);
  assert.throws(() => postInfoFor(s, "nothing", { media }), /Claim the reel first/);
});

test("poster wire: the trial and story markers are one-shot and done needs their results", (t) => {
  const s = kit(t, { poster: { trialHours: ["09:00", "11:00"], trialsPerDay: 2 } });
  const dir = reel(s, "one", "Caption.");
  const entry = first(s, "one");
  assert.ok(entry.post.trial && entry.post.story);
  const slot = publishSlot(s, {}, { now });
  const c = claimAt(s, "one", slot.dateTime);
  beginPublish(s, c.id, c.owner);
  const trialSlot = publishSlot(s, { trialCopy: true, notBefore: slot.day }, { now });
  assert.equal(trialSlot.hour, 9);
  assert.deepEqual(beginTrial(s, c.id, c.owner, { date: trialSlot.dateTime }), { entry: "one", slot: trialSlot.dateTime });
  assert.throws(() => beginTrial(s, c.id, c.owner, { date: trialSlot.dateTime }), new RegExp(INTERRUPTED_PUBLISH.slice(0, 20)));
  assert.throws(() => beginTrial(s, c.id, "another", { date: trialSlot.dateTime }), /owner/);
  // The open marker keeps its hour from the next trial slot.
  assert.equal(publishSlot(s, { trialCopy: true, notBefore: slot.day }, { now }).hour, 11);
  const cuts = [];
  const story = beginStory(s, c.id, c.owner, { cut: stubCut(cuts) });
  assert.equal(story.seconds, 12); assert.equal(story.date, "2026-11-08T" + String(slot.storyAt.hour).padStart(2, "0") + ":" + String(slot.storyAt.minute).padStart(2, "0") + ":00+00:00");
  assert.equal(story.clip, path.join(s.paths.state, "story-clips", `${c.id}.mp4`)); assert.equal(cuts[0].reuse, false);
  assert.throws(() => beginStory(s, c.id, c.owner, { cut: stubCut() }), /interrupted/);
  const ok = { owner: c.owner, date: c.slot, id: "main" };
  assert.throws(() => finishPublish(s, "one", ok), /trial copy result/);
  assert.throws(() => finishPublish(s, "one", { ...ok, trialCopy: trialSlot.dateTime, trialId: "tr" }), /story clip result/);
  assert.throws(() => finishPublish(s, "one", { ...ok, trialCopy: trialSlot.dateTime, trialId: "tr", storyClip: story.date }), /story clip post id/);
  assert.equal(publishClaims(s).length, 1, "a refused done leaves the reel claimed");
  const done = finishPublish(s, "one", { ...ok, networks: "instagram,facebook", trialCopy: trialSlot.dateTime, trialId: "tr", storyClip: story.date, storyId: "st", storyPlanner: "https://example.test/s", storyFacebookFailed: "Facebook said no" });
  assert.equal(done.status, "scheduled");
  const receipt = JSON.parse(fs.readFileSync(path.join(publishLedger(s), `${c.id}.receipt.json`), "utf8"));
  assert.deepEqual(receipt.story, { id: "st", date: story.date, planner: "https://example.test/s" });
  assert.deepEqual(receipt.networks, ["instagram", "facebook"]); assert.equal(receipt.trial.id, "tr");
  const log = readPosts(s.paths).find((p) => p.format === "story");
  assert.equal(log.status, "scheduled"); assert.match(log.id, /-story$/);
  const note = fs.readFileSync(path.join(receipt.made, "Scheduled.txt"), "utf8");
  assert.match(note, /Also posted to Facebook\./); assert.match(note, /Story clip at 2026-11-08 \d\d:\d\d\./); assert.match(note, /Story clip did not go to Facebook: Facebook said no/);
  assert.equal(fs.existsSync(dir), false);
  // A story result with no marker is an error.
  reel(s, "two", "Two.");
  const c2 = claimAt(s, "two", "2026-11-08T16:00:00");
  assert.throws(() => finishPublish(s, "two", { owner: c2.owner, date: c2.slot, id: "x", trialCopyFailed: "none", storyClip: "2026-11-08T16:30:00", storyId: "s" }), /Run story before/);
  assert.throws(() => finishPublish(s, "two", { owner: c2.owner, date: c2.slot, id: "x", trialCopyFailed: "none", storyClipFailed: "no clip" }), /Run story before/);
});

test("poster wire: a story clip is reused only from a folder with one video, otherwise it is cut into the ledger", (t) => {
  const s = kit(t);
  const one = reel(s, "single", "Caption.", { trial: false });
  fs.writeFileSync(path.join(one, "story-clip.mp4"), "kept");
  writeStoryStamp(path.join(one, "story-clip.mp4"), path.join(one, "clip.mp4"));
  const many = reel(s, "many", "Caption.", { trial: false });
  fs.writeFileSync(path.join(many, "second.mp4"), "v"); fs.utimesSync(path.join(many, "second.mp4"), new Date(0), new Date(0));
  fs.writeFileSync(path.join(many, "story-clip.mp4"), "other");
  const calls = [];
  const a = claimAt(s, "single", "2026-11-08T13:30:00");
  const sa = beginStory(s, "single", a.owner, { cut: stubCut(calls) });
  assert.equal(sa.clip, path.join(one, "story-clip.mp4")); assert.equal(calls[0].reuse, true);
  assert.equal(sa.date, "2026-11-08T14:00:00+00:00", "a reel at :30 lands on the next hour");
  const b = claimAt(s, "many", "2026-11-08T15:00:00");
  const sb = beginStory(s, "many", b.owner, { cut: stubCut(calls) });
  assert.equal(sb.clip, path.join(s.paths.state, "story-clips", `${b.id}.mp4`)); assert.equal(calls[1].reuse, false);
  assert.equal(fs.readFileSync(path.join(many, "story-clip.mp4"), "utf8"), "other");
});

test("poster wire: a kept story clip with a missing or stale stamp is left alone", (t) => {
  const s = kit(t);
  for (const [name, date] of [["missing", "2026-11-08T13:00:00"], ["stale", "2026-11-08T15:00:00"]]) {
    const dir = reel(s, name, "Caption.", { trial: false });
    const kept = path.join(dir, "story-clip.mp4");
    fs.writeFileSync(kept, "kept");
    if (name === "stale") {
      writeStoryStamp(kept, path.join(dir, "clip.mp4"));
      const stamp = JSON.parse(fs.readFileSync(storyStampFile(kept), "utf8"));
      fs.writeFileSync(storyStampFile(kept), JSON.stringify({ ...stamp, size: stamp.size + 1 }));
    }
    const calls = [];
    const claim = claimAt(s, name, date);
    const story = beginStory(s, name, claim.owner, { cut: stubCut(calls) });
    assert.equal(calls[0].reuse, false);
    assert.equal(story.clip, path.join(s.paths.state, "story-clips", `${claim.id}.mp4`));
    assert.equal(fs.readFileSync(kept, "utf8"), "kept");
  }
});

test("poster wire: a run killed after the story marker stays held and a fresh scan offers nothing", async (t) => {
  const s = kit(t);
  reel(s, "one", "Caption.");
  const id = scanPublish(s).ready[0].id;
  const code = `
    import fs from 'node:fs';
    import { loadStudio } from ${JSON.stringify(new URL("../src/content-studio.mjs", import.meta.url).href)};
    import { claimPublish, beginPublish, beginTrial, beginStory } from ${JSON.stringify(new URL("../src/studio-publish.mjs", import.meta.url).href)};
    const s = loadStudio(${JSON.stringify(s.paths.root)});
    const claim = claimPublish(s, ${JSON.stringify(id)}, { date: '2026-11-08T13:00:00' });
    beginPublish(s, claim.id, claim.owner);
    beginTrial(s, claim.id, claim.owner, { date: '2026-11-09T08:00:00' });
    beginStory(s, claim.id, claim.owner, { cut: (v, o) => { fs.writeFileSync(o.out, 'clip'); return { out: o.out, seconds: 9 }; } });
    process.send({ claim }); setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe", "ipc"], env: { ...process.env } });
  let stderr = ""; child.stderr.on("data", (d) => { stderr += d; });
  t.after(() => child.kill("SIGKILL"));
  const msg = await new Promise((resolve, reject) => { child.once("message", resolve); child.once("exit", () => reject(new Error(stderr))); });
  const exited = new Promise((r) => child.once("exit", r));
  child.kill("SIGKILL"); await exited;
  const fresh = loadStudio(s.paths.root);
  assert.deepEqual(scanPublish(fresh).ready, []);
  assert.equal(scanPublish(fresh).held[0].message, INTERRUPTED_PUBLISH);
  assert.throws(() => claimPublish(fresh, id, { date: msg.claim.slot }), /interrupted/);
  assert.throws(() => finishPublish(fresh, id, { owner: msg.claim.owner, date: msg.claim.slot, id: "m" }), /trial copy result/);
  assert.throws(() => finishPublish(fresh, id, { owner: msg.claim.owner, date: msg.claim.slot, id: "m", trialCopyFailed: "none" }), /story clip result/);
  assert.ok(fs.readdirSync(publishLedger(fresh)).some((n) => /\.story\.json$/.test(n)));
  // A person who checks Metricool and says it posted records both open results as uncertain.
  releasePublish(fresh, id, { posted: true });
  const receipt = JSON.parse(fs.readFileSync(path.join(publishLedger(fresh), `${id}.receipt.json`), "utf8"));
  assert.equal(receipt.story.uncertain, true); assert.match(receipt.story.why, /Check the story clip in Metricool before scheduling anything else\./);
  assert.equal(receipt.trial.uncertain, true);
  assert.match(fs.readFileSync(path.join(receipt.made, "Scheduled.txt"), "utf8"), /Story clip not posted: Check the story clip/);
});

test("poster wire: done with --networks needs a reason for every planned network left out", (t) => {
  const s = kit(t, { networks: ["instagram", "tiktok", "facebook"] });
  reel(s, "one", "Caption.", { trial: false });
  const c = claimAt(s, "one", "2026-11-08T13:00:00");
  const base = { owner: c.owner, date: c.slot, id: "m1" };
  assert.throws(() => finishPublish(s, "one", { ...base, networks: "instagram,facebook" }), /--tiktok-failed/);
  assert.throws(() => finishPublish(s, "one", { ...base, networks: "facebook" }), /must include instagram/);
  assert.throws(() => finishPublish(s, "one", { ...base, networks: "instagram,tiktok,facebook,linkedin" }), /LinkedIn was not planned/);
  assert.throws(() => finishPublish(s, "one", { ...base, networks: "instagram,tiktok,facebook", tiktokFailed: "oops" }), /one TikTok result/);
  assert.equal(publishClaims(s).length, 1);
  assert.equal(fs.existsSync(path.join(publishLedger(s), `${c.id}.receipt.json`)), false, "a refused done saves no receipt");
  const done = finishPublish(s, "one", { ...base, networks: "instagram,facebook", tiktokFailed: "TikTok title is required", storyClipFailed: "no clip made" });
  const receipt = JSON.parse(fs.readFileSync(path.join(publishLedger(s), `${c.id}.receipt.json`), "utf8"));
  assert.deepEqual(receipt.failed, { tiktok: "TikTok title is required" });
  const note = fs.readFileSync(path.join(done.made, "Scheduled.txt"), "utf8");
  assert.match(note, /Also posted to Facebook\./); assert.match(note, /TikTok did not take it: TikTok title is required/);
  assert.doesNotMatch(note, /—|–/);
});

function greg(t, { reels = [], ready = true } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "poster-wire-greg-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const target = gregTarget({ folder });
  for (const name of reels) {
    const dir = path.join(folder, name); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "clip.mp4"), "v"); fs.writeFileSync(path.join(dir, "caption.txt"), `Caption for ${name}.`);
    fs.utimesSync(path.join(dir, "clip.mp4"), new Date(0), new Date(0));
  }
  return { folder, target };
}

test("poster wire: Greg's target scans a temp folder as himself, files into Scheduled and sends a failed master check to problems", (t) => {
  const { folder, target } = greg(t, { reels: ["good", "bad"] });
  fs.writeFileSync(path.join(folder, "bad", "master-check.json"), JSON.stringify({ status: "fail", rules: [] }));
  const yt = path.join(folder, "2026-12-01 YouTube 1"); fs.mkdirSync(yt);
  fs.writeFileSync(path.join(yt, "talk.mp4"), "v"); fs.utimesSync(path.join(yt, "talk.mp4"), new Date(0), new Date(0));
  fs.writeFileSync(path.join(yt, "description.txt"), "A talk.\n\nChapters\n0:00 Open\n");
  fs.writeFileSync(path.join(yt, "packaging.txt"), "Pair 1 · Hook · READY\n  Title: The talk (8 characters)\n  Thumbnail: Pair 1 now.jpg · yes\n");
  fs.writeFileSync(path.join(yt, "Pair 1 now.jpg"), "j");
  assert.equal(target.client, false); assert.equal(target.profile, "greg");
  assert.equal(target.config.metricool.blogId, "7372287"); assert.equal(target.config.timezone, "America/Phoenix");
  assert.equal(target.paths.made, path.join(folder, "Scheduled")); assert.equal(fs.existsSync(path.join(folder, ".poster")), false, "nothing is created until something is written");
  const scan = scanPublish(target);
  assert.equal(scan.profile, "greg"); assert.equal(scan.blogId, "7372287");
  assert.deepEqual(scan.poster, { reelHours: GRID, reelsPerDay: 4, trialHours: ["07:00", "08:30", "11:45", "16:30", "21:00"], storyClip: true, youtubeShorts: true, daysAhead: 21 });
  assert.deepEqual(scan.ready.map((r) => r.entry), ["good"]);
  assert.deepEqual(scan.problems.map((p) => p.entry), ["bad"]); assert.match(scan.problems[0].problem, /master check failed/);
  assert.deepEqual(scan.youtube.map((y) => [y.entry, y.title, y.draft]), [["2026-12-01 YouTube 1", "The talk", false]]);
  const r = scan.ready[0];
  assert.deepEqual(r.post.regular.networks, ["instagram", "tiktok", "facebook", "linkedin"]);
  assert.deepEqual(r.post.story.networks, ["instagram", "facebook"]); assert.ok(r.post.trial);
  const greg1 = new Date("2026-12-14T10:00:00Z");
  const slot = publishSlot(target, {}, { now: greg1 });
  assert.deepEqual([slot.day, slot.hour, slot.offset, slot.storyAt.hour, slot.storyAt.minute], ["2026-12-14", 13, "-07:00", 13, 30]);
  assert.equal(publishSlot(target, { youtube: true }, { now: greg1 }).hour, 14);
  const trial = publishSlot(target, { trialCopy: true, notBefore: slot.day }, { now: greg1 });
  assert.deepEqual([trial.day, trial.hour, trial.minute], ["2026-12-15", 7, 0]);
  const c = claimPublish(target, "good", { date: slot.dateTime });
  beginPublish(target, c.id, c.owner);
  assert.throws(() => finishPublish(target, "good", { owner: c.owner, date: slot.dateTime, id: "g1", networks: "instagram,tiktok,facebook,linkedin" }), /trial copy result/);
  const done = finishPublish(target, "good", { owner: c.owner, date: slot.dateTime, id: "g1", networks: "instagram,tiktok,facebook,linkedin", trialCopy: trial.dateTime, trialId: "g2", storyClipFailed: "no clip made" });
  assert.equal(done.made, path.join(folder, "Scheduled", "good"));
  assert.equal(fs.existsSync(path.join(folder, "good")), false);
  assert.ok(fs.existsSync(path.join(folder, "Scheduled", "good", "Scheduled.txt")));
  assert.ok(fs.existsSync(path.join(folder, ".poster", "posts.jsonl"))); assert.ok(fs.existsSync(path.join(folder, ".poster", "ledger", `${c.id}.receipt.json`)));
  assert.equal(fs.existsSync(path.join(folder, "STATUS.txt")), false, "no client status in Greg's folder");
  const again = scanPublish(target);
  assert.deepEqual(again.ready, []); assert.deepEqual(again.problems.map((p) => p.entry), ["bad"]);
  // The next reel takes the next grid hour, counted from the posts log.
  reel_into(folder, "second");
  assert.equal(publishSlot(target, {}, { now: greg1 }).hour, 15);
});
function reel_into(folder, name) {
  const dir = path.join(folder, name); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "clip.mp4"), "v"); fs.writeFileSync(path.join(dir, "caption.txt"), "Second.");
  fs.utimesSync(path.join(dir, "clip.mp4"), new Date(0), new Date(0));
}

test("poster wire: Greg's Trial folder is listed one level down and a claim names it with its folder", (t) => {
  const { folder, target } = greg(t);
  fs.mkdirSync(path.join(folder, "Trial"));
  reel_into(path.join(folder, "Trial"), "tr");
  reel_into(folder, "plain");
  const scan = scanPublish(target);
  assert.deepEqual(scan.ready.map((r) => r.entry).sort(), ["Trial/tr", "plain"]);
  // As on the Mini: a reel in Trial/ still posts as a regular reel and gets its trial copy.
  const tr = scan.ready.find((r) => r.entry === "Trial/tr");
  assert.equal(tr.instagramType, "REEL"); assert.equal(tr.post.regular.instagramData.type, "REEL"); assert.ok(tr.post.trial);
  assert.throws(() => claimPublish(gregTarget({ folder }), "../x", { date: "2026-12-14T13:00:00" }), /Use a reel id/);
  const c = claimPublish(target, "Trial/tr", { date: "2026-12-14T13:00:00" });
  assert.equal(c.entry, "Trial/tr");
});

test("poster wire: a bad poster block is a problem and a STATUS line, and fixing it clears the line", (t) => {
  const s = kit(t, { poster: { reelHours: ["25:00"] } });
  reel(s, "one");
  const scan = scanPublish(s);
  assert.deepEqual(scan.ready, []);
  assert.equal(scan.problems[0].entry, "studio.json"); assert.match(scan.problems[0].problem, /^Posting is paused\. Fix the posting settings in studio\.json: .*25:00/);
  assert.match(fs.readFileSync(path.join(s.paths.root, "STATUS.txt"), "utf8"), /Posting is paused\. Fix the posting settings in studio\.json: .*25:00/);
  const file = path.join(s.paths.root, "studio.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8")); json.poster.reelHours = GRID; fs.writeFileSync(file, JSON.stringify(json));
  assert.equal(scanPublish(loadStudio(s.paths.root)).ready.length, 1);
  assert.match(fs.readFileSync(path.join(s.paths.root, "STATUS.txt"), "utf8"), /Posting settings are fine/);
});

test("poster wire: the old routine's command sequence still works (scan, slot, claim, serve marker, done with a trial copy)", (t) => {
  const s = kit(t, { poster: null });
  reel(s, "clip", "Old routine caption.");
  const ready = scanPublish(s).ready;
  assert.equal(ready.length, 1);
  const r = ready[0];
  for (const key of ["id", "entry", "video", "text", "draft", "coverMs", "trial", "trialCopy", "isAiGenerated", "blogId", "timezone", "providers", "instagramType", "tiktok"]) assert.ok(key in r, key);
  const slot = publishSlot(s, { scheduled: [], taken: [], bestByDay: { "2026-11-08": [10, 12] } }, { now });
  const claim = claimPublish(s, r.entry, { date: slot.dateTime });
  beginPublish(s, claim.id, claim.owner);
  const trial = publishSlot(s, { scheduled: [], trialCopy: true, notBefore: slot.day, bestByDay: {} }, { now });
  const made = finishPublish(s, r.entry, { owner: claim.owner, date: slot.dateTime, planner: "https://example.test/1", id: "1", trialCopy: trial.dateTime, trialPlanner: "https://example.test/2", trialId: "2" });
  assert.equal(made.status, "scheduled");
  assert.deepEqual(readPosts(s.paths).map((p) => p.format), ["reel", "trial"]);
  assert.deepEqual(scanPublish(s).ready, []);
  const receipt = JSON.parse(fs.readFileSync(path.join(publishLedger(s), `${claim.id}.receipt.json`), "utf8"));
  assert.equal(receipt.networks, null); assert.equal(receipt.story, null);
});

test("poster wire: a new studio asks for story clips, an old one and the defaults do not", (t) => {
  const s = kit(t, { poster: undefined });
  assert.equal(JSON.parse(fs.readFileSync(s.paths.config, "utf8")).poster.storyClip, true);
  assert.equal(s.config.poster.storyClip, true);
  assert.equal(withDefaults({}).poster, undefined);
  const file = s.paths.config;
  const json = JSON.parse(fs.readFileSync(file, "utf8")); delete json.poster; fs.writeFileSync(file, JSON.stringify(json));
  initStudio(s.paths.root, {});
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).poster, undefined, "a re-run never switches story clips on for an existing studio");
});

test("poster wire: loadTarget picks the kit or Greg's folder and refuses anything else", (t) => {
  const s = kit(t);
  const k = loadTarget({ studio: s.paths.root });
  assert.deepEqual([k.profile, k.client, k.paths.ledger], ["kit", true, path.join(s.paths.root, "publish", "ledger")]);
  assert.equal(kitTarget(s).poster.blogId, "42");
  const g = loadTarget({ profile: "greg", folder: "/tmp/poster-wire-nowhere" });
  assert.deepEqual([g.profile, g.client, g.paths.publish, g.paths.state], ["greg", false, "/tmp/poster-wire-nowhere", "/tmp/poster-wire-nowhere/.poster"]);
  assert.equal(fs.existsSync("/tmp/poster-wire-nowhere"), false);
  assert.throws(() => loadTarget({ profile: "mini" }), /Use --profile greg, or leave it out for this studio/);
  assert.throws(() => loadTarget({ studio: s.paths.root, folder: "/tmp/x" }), /--profile greg/);
});

test("poster wire: the command line takes --profile greg --folder and refuses an unknown profile", (t) => {
  const { folder } = greg(t, { reels: ["one"] });
  const env = { ...process.env, HOME: SANDBOX, REEL_CLIENT_MODE: "", REEL_CHECKIN: "0" };
  const run = (...args) => spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "studio", "publish", ...args], { encoding: "utf8", env });
  const ok = run("scan", "--profile", "greg", "--folder", folder);
  assert.equal(ok.status, 0, ok.stderr);
  const scan = JSON.parse(ok.stdout);
  assert.deepEqual([scan.profile, scan.ready.map((r) => r.entry)], ["greg", ["one"]]);
  const slot = run("slot", JSON.stringify({ scheduled: [] }), "--profile", "greg", "--folder", folder);
  assert.equal(slot.status, 0, slot.stderr);
  assert.match(JSON.parse(slot.stdout).date, /T\d\d:00:00-07:00$/);
  const bad = run("scan", "--profile", "mini", "--folder", folder);
  assert.notEqual(bad.status, 0); assert.match(bad.stderr, /Use --profile greg, or leave it out for this studio/);
  const info = run("info", "one", "--part", "regular", "--media", "https://example.test/v.mp4", "--profile", "greg", "--folder", folder);
  assert.notEqual(info.status, 0); assert.match(info.stderr, /Claim the reel first/);
});

test("poster wire: on Greg's folder a failure files into Not posted, and a claimed reel stays held without a notification", async (t) => {
  const { folder, target } = greg(t, { reels: ["one", "two"] });
  const { failPublish } = await import("../src/studio-publish.mjs");
  assert.equal(failPublish(target, "one", "Network unavailable").status, "not-posted");
  assert.match(fs.readFileSync(path.join(folder, "Not posted", "one", "Why it did not post.txt"), "utf8"), /Network unavailable/);
  assert.deepEqual(scanPublish(target).ready.map((r) => r.entry), ["two"]);
  const c = claimPublish(target, "two", { date: "2026-12-14T13:00:00" });
  assert.equal(failPublish(target, "two", "No answer", { owner: c.owner }).status, "held");
  assert.deepEqual(scanPublish(target).ready, []);
  assert.equal(scanPublish(target).held[0].entry, "two");
  assert.equal(fs.existsSync(path.join(folder, "STATUS.txt")), false);
});

const G1 = new Date("2026-12-14T10:00:00Z");

test("poster wire: a taken day stays taken on Greg's grid and two real posts at one minute count as two", (t) => {
  const { target } = greg(t);
  assert.equal(publishSlot(target, { taken: ["2026-12-14"] }, { now: G1 }).day, "2026-12-15");
  const row = (hour, type = "REEL") => ({ day: "2026-12-14", hour, minute: 0, type, draft: false });
  const full = publishSlot(target, { scheduled: [row(13), row(13), row(15), row(15)] }, { now: G1 });
  assert.equal(full.day, "2026-12-15", "four real reels fill the day even at two times");
  assert.equal(publishSlot(target, { scheduled: [row(13), row(13), row(15)] }, { now: G1 }).hour, 11, "three reels leave room");
  const tr = (hour, minute) => ({ day: "2026-12-15", hour, minute, type: "TRIAL_REEL", draft: false });
  const trials = [tr(7, 0), tr(7, 0), tr(7, 0), tr(8, 30), tr(8, 30)];
  assert.equal(publishSlot(target, { trialCopy: true, notBefore: "2026-12-14", scheduled: trials }, { now: G1 }).day, "2026-12-16", "five trials fill the day");
});

test("poster wire: the story clip is cut outside Publish and deleted once the reel is done or released", (t) => {
  const s = kit(t);
  const kept = reel(s, "single", "One.", { trial: false });
  fs.writeFileSync(path.join(kept, "story-clip.mp4"), "kept");
  writeStoryStamp(path.join(kept, "story-clip.mp4"), path.join(kept, "clip.mp4"));
  reel(s, "cut", "Two.", { trial: false }); reel(s, "rel", "Three.", { trial: false });
  const a = claimAt(s, "cut", "2026-11-08T13:00:00");
  const st = beginStory(s, "cut", a.owner, { cut: stubCut() });
  assert.ok(st.clip.startsWith(path.join(s.paths.state, "story-clips"))); assert.ok(fs.existsSync(st.clip));
  const done = finishPublish(s, "cut", { owner: a.owner, date: a.slot, id: "x", storyClip: st.date, storyId: "s1" });
  assert.equal(fs.existsSync(st.clip), false, "the cut clip is deleted");
  const stuck = stuckDrops([s.paths.publish], { now: Date.now() + 4 * 3600000, maxAge: 3 * 3600000, byArrival: true });
  assert.deepEqual(stuck.filter((m) => !/Publish\/(single|rel)$/.test(m)), [], "only the two reels still waiting are reported: no ledger folder, no clip");
  assert.ok(done.made);
  const b = claimAt(s, "single", "2026-11-08T15:00:00");
  const sb = beginStory(s, "single", b.owner, { cut: stubCut() });
  assert.equal(sb.clip, path.join(kept, "story-clip.mp4"));
  const doneB = finishPublish(s, "single", { owner: b.owner, date: b.slot, id: "y", storyClip: sb.date, storyId: "s2" });
  assert.equal(fs.readFileSync(path.join(doneB.made, "story-clip.mp4"), "utf8"), "kept", "a kept story-clip.mp4 is never deleted");
  const c = claimAt(s, "rel", "2026-11-08T11:00:00");
  const sc = beginStory(s, "rel", c.owner, { cut: stubCut() });
  releasePublish(s, "rel", { notPosted: true });
  assert.equal(fs.existsSync(sc.clip), false, "release deletes the cut clip too");
});

test("poster wire: with --networks a story clip result is required, without it the old routine still finishes", (t) => {
  const s = kit(t);
  reel(s, "new", "New.", { trial: false }); reel(s, "old", "Old.", { trial: false });
  assert.ok(first(s, "new").post.story);
  const a = claimAt(s, "new", "2026-11-08T13:00:00");
  const args = { owner: a.owner, date: a.slot, id: "n1", networks: "instagram,facebook" };
  assert.throws(() => finishPublish(s, "new", args), /story clip result[\s\S]*--story-clip-failed/);
  assert.equal(finishPublish(s, "new", { ...args, storyClipFailed: "no clip made" }).status, "scheduled");
  const note = fs.readFileSync(path.join(JSON.parse(fs.readFileSync(path.join(publishLedger(s), `${a.id}.receipt.json`), "utf8")).made, "Scheduled.txt"), "utf8");
  assert.match(note, /Story clip not posted: no clip made/);
  const b = claimAt(s, "old", "2026-11-08T15:00:00");
  assert.equal(finishPublish(s, "old", { owner: b.owner, date: b.slot, id: "o1" }).status, "scheduled");
});

test("poster wire: Greg's Scheduled.txt keeps the Mini's warning, reviewer notes and posted text", (t) => {
  const { folder, target } = greg(t, { reels: ["one"] });
  fs.writeFileSync(path.join(folder, "one", "caption.txt"), "Ghost P&L is how we do it.");
  fs.writeFileSync(path.join(folder, "one", ".reel.json"), JSON.stringify({ obvious: "The second caption line is late" }));
  const r = scanPublish(target).ready[0];
  assert.ok(r.warning);
  const slot = publishSlot(target, {}, { now: G1 });
  const c = claimPublish(target, "one", { date: slot.dateTime });
  const done = finishPublish(target, "one", { owner: c.owner, date: slot.dateTime, id: "g1", networks: "instagram,tiktok,facebook,linkedin", trialCopyFailed: "none", storyClipFailed: "no clip made" });
  const note = fs.readFileSync(path.join(done.made, "Scheduled.txt"), "utf8");
  assert.match(note, new RegExp(`Posted with a warning: ${r.warning.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(note, /The render reviewer noted[\s\S]*- The second caption line is late/);
  assert.match(note, /Posted text:\nGhost P&L is how we do it\./);
});

test("poster wire: releasing a reel as not posted frees its trial and story slots, and an unsure skipped trial keeps its slot", (t) => {
  const s = kit(t, { poster: { trialHours: ["09:00", "11:00", "13:00"], trialsPerDay: 3 } });
  reel(s, "one", "One."); reel(s, "two", "Two.");
  const a = claimAt(s, "one", "2026-11-08T13:00:00");
  beginPublish(s, a.id, a.owner);
  const next = () => publishSlot(s, { trialCopy: true, notBefore: "2026-11-08" }, { now }).hour;
  assert.equal(next(), 9);
  beginTrial(s, a.id, a.owner, { date: "2026-11-08T09:00:00" });
  beginStory(s, a.id, a.owner, { cut: stubCut() });
  assert.equal(next(), 11);
  releasePublish(s, a.id, { notPosted: true });
  assert.deepEqual(fs.readdirSync(publishLedger(s)).filter((n) => /\.(trial|story)\.json$/.test(n)), []);
  assert.equal(next(), 9, "the stale markers no longer hold the slot");
  const b = claimAt(s, "two", "2026-11-08T15:00:00");
  beginTrial(s, b.id, b.owner, { date: "2026-11-08T09:00:00" });
  releasePublish(s, b.id, { posted: true });
  const row = readPosts(s.paths).find((p) => p.format === "trial");
  assert.deepEqual([row.status, row.day, row.time], ["trial-skipped", "2026-11-08", "09:00"]);
  assert.equal(next(), 11, "a trial a person has to check still holds its hour");
});

test("poster wire: claim refuses what scan keeps back, and a failed run cannot begin, trial or story again", (t) => {
  const { folder, target } = greg(t, { reels: ["bad"] });
  fs.writeFileSync(path.join(folder, "bad", "master-check.json"), JSON.stringify({ status: "fail", rules: [] }));
  const yt = path.join(folder, "yt"); fs.mkdirSync(yt);
  fs.writeFileSync(path.join(yt, "talk.mp4"), "v"); fs.utimesSync(path.join(yt, "talk.mp4"), new Date(0), new Date(0));
  fs.writeFileSync(path.join(yt, "description.txt"), "A talk."); fs.writeFileSync(path.join(yt, "packaging.txt"), "Pair 1 · Hook · READY\n  Title: Talk (4 characters)\n  Thumbnail: t.jpg · y\n"); fs.writeFileSync(path.join(yt, "t.jpg"), "j");
  assert.throws(() => claimPublish(target, "bad", { date: "2026-12-14T13:00:00" }), /not ready to post/);
  assert.throws(() => claimPublish(target, "yt", { date: "2026-12-14T13:00:00" }), /not ready to post/);
  const s = kit(t);
  reel(s, "one", "One.");
  const c = claimAt(s, "one", "2026-11-08T13:00:00");
  beginPublish(s, c.id, c.owner);
  beginTrial(s, c.id, c.owner, { date: "2026-11-08T16:00:00" });
  const media = "https://example.test/first.mp4";
  assert.throws(() => postInfoFor(s, c.id, { part: "trial", media }), /needs the Metricool media link from the first post/);
  assert.equal(postInfoFor(s, c.id, { part: "trial", media: "https://static.metricool.com/a.mp4" }).info.instagramData.type, "TRIAL_REEL");
  assert.equal(failPublish(s, c.id, "No answer", { owner: c.owner }).status, "held");
  assert.throws(() => beginPublish(s, c.id, c.owner), /interrupted/);
  assert.throws(() => beginTrial(s, c.id, c.owner, { date: "2026-11-08T17:00:00" }), /interrupted/);
  assert.throws(() => beginStory(s, c.id, c.owner, { cut: stubCut() }), /interrupted/);
});

test("poster wire: the settings problem line is worded so the STATUS shows it needs action", (t) => {
  const s = kit(t, { poster: { reelHours: ["25:00"] } });
  reel(s, "one");
  scanPublish(s);
  const entry = JSON.parse(fs.readFileSync(path.join(s.paths.state, "status", "posting.json"), "utf8")).poster;
  assert.match(entry.message, /^Posting is paused\. Fix the posting settings in studio\.json: /);
  assert.notEqual(entry.action, "All good");
  assert.doesNotMatch(entry.message, /[—–]| - /);
});

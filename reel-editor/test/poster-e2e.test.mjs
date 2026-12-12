import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { initStudio, loadStudio, readPosts } from "../src/content-studio.mjs";
import { PKG_ROOT } from "../src/util.mjs";
import { kitTarget, gregTarget } from "../src/poster-target.mjs";
import { publishSlot, beginPublish, beginTrial, beginStory, publishLedger } from "../src/studio-publish.mjs";
import { reelSlot, trialSlotFor } from "../src/studio-reels.mjs";
import { writeRoutine, writeRoutineReceipt, refreshRoutines } from "../src/studio-routine.mjs";
import { ROUTINE_TASKS } from "../src/heartbeat.mjs";

// Everything here uses a temp HOME and temp folders. Nothing posts, calls Metricool, hosts a file or opens a tunnel:
// the serve marker comes from beginPublish and the story clip is cut by the real cutter with ffprobe/ffmpeg stubs.
const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "poster-e2e-home-")));
const STUBS = path.join(SANDBOX, "stubs");
const STUB_LOG = path.join(SANDBOX, "stub-calls.log");
fs.mkdirSync(STUBS, { recursive: true });
const stub = (name, body) => fs.writeFileSync(path.join(STUBS, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
// ffprobe: the duration question (story cutter) gets 30 s, anything else gets the JSON a test put in probe.json.
stub("ffprobe", `for a in "$@"; do [ "$a" = "csv=p=0" ] && { echo 30.0; exit 0; }; done\ncat "${STUBS}/probe.json"`);
// ffmpeg: silencedetect prints one silence, a cut writes the clip to its last argument.
stub("ffmpeg", `for a in "$@"; do case "$a" in silencedetect=*) echo "silence_start: 11.2" >&2; exit 0;; esac; done\nfor last; do :; done\nprintf clip > "$last"`);
for (const name of ["osascript", "pbcopy", "open", "launchctl"]) stub(name, `echo "${name} $*" >> "${STUB_LOG}"`);
const vertical = { streams: [{ codec_type: "video", width: 1080, height: 1920, codec_name: "h264", pix_fmt: "yuv420p" }], format: { duration: "30", size: "1000" } };
const horizontal = { streams: [{ codec_type: "video", width: 1920, height: 1080, codec_name: "h264", pix_fmt: "yuv420p" }], format: { duration: "30", size: "1000" } };
const setProbe = (json) => fs.writeFileSync(path.join(STUBS, "probe.json"), JSON.stringify(json));
setProbe(vertical);

process.env.HOME = SANDBOX;
process.env.PATH = `${STUBS}:${process.env.PATH}`;
process.env.REEL_FFPROBE = path.join(STUBS, "ffprobe");
process.env.REEL_FFMPEG = path.join(STUBS, "ffmpeg");
delete process.env.REEL_CLIENT_MODE;
delete process.env.REEL_PUBLISH_DIR;
process.on("exit", () => fs.rmSync(SANDBOX, { recursive: true, force: true }));

const REEL = path.join(PKG_ROOT, "bin", "reel.mjs");
const env = () => ({ ...process.env, HOME: SANDBOX, REEL_CLIENT_MODE: "", REEL_CHECKIN: "0" });
/** `reel studio publish <args>` as a subprocess; returns the parsed JSON, or the failed run. */
const run = (args, { ok = true } = {}) => {
  const r = spawnSync(process.execPath, [REEL, "studio", "publish", ...args], { encoding: "utf8", env: env(), timeout: 60000 });
  if (!ok) return r;
  assert.equal(r.status, 0, `${args.join(" ")}\n${r.stderr}`);
  return JSON.parse(r.stdout);
};

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/poster/${name}.json`, import.meta.url), "utf8"));
const STATIC = "https://static.metricool.com/";
const TUNNEL = "https://example.test/tunnel/";
const GRID = ["13:00", "15:00", "11:00", "09:00"];
const TRIAL_GRID = ["07:00", "08:30", "11:45", "16:30", "21:00"];

/** What Claude does with a getScheduledPosts answer: {day, hour, minute, type, draft} per post. */
function scheduledFrom(snapshot) {
  return snapshot.data.map((p) => {
    const m = p.publicationDate.dateTime.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/);
    const names = (p.providers || []).map((x) => x.network);
    const igType = p.instagramData?.type;
    const type = igType === "REEL" || igType === "TRIAL_REEL" || igType === "STORY" ? igType
      : names.length === 1 && names[0] === "youtube" && p.youtubeData?.type === "video" ? "YOUTUBE" : "POST";
    return { day: m[1], hour: Number(m[2]), minute: Number(m[3]), type, draft: !!p.draft };
  });
}
/** What Claude reads out of a createScheduledPost answer. */
const created = (result) => ({ id: String(result.data.id), planner: result.data.plannerUrl, media: result.data.media[0] });

function kitStudio(t, { poster, networks = ["instagram", "tiktok", "facebook", "linkedin"], timezone = "America/Phoenix", extra = {} } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "poster-e2e-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "Content Studio");
  initStudio(root, { newKitSlots: [], brandFrom: path.join(PKG_ROOT, "examples/content-studio/brand"), config: { client: "Example", timezone, slots: [], metricool: { blogId: "42", connector: "Test", networks }, reels: { rawIntake: false, publisher: "claude", trial: "both" }, ...extra } });
  const file = path.join(root, "studio.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  if (poster === null) delete json.poster; else json.poster = { ...(poster || {}) };
  fs.writeFileSync(file, JSON.stringify(json));
  return { home, root, studio: loadStudio(root) };
}
function dropReel(folder, name, caption = "A useful caption.", meta = {}) {
  const dir = path.join(folder, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "clip.mp4"), "v");
  fs.writeFileSync(path.join(dir, "caption.txt"), caption);
  fs.writeFileSync(path.join(dir, ".reel.json"), JSON.stringify(meta));
  fs.utimesSync(path.join(dir, "clip.mp4"), new Date(0), new Date(0));
  return dir;
}
const receiptOf = (target, id) => JSON.parse(fs.readFileSync(path.join(publishLedger(target), `${id}.receipt.json`), "utf8"));
const NOW = new Date("2026-12-14T14:00:00Z"); // 07:00 in Phoenix

test("poster e2e: a grid kit goes scan, slot, claim, serve marker, info, trial, story and done, and a second scan offers nothing", (t) => {
  setProbe(vertical);
  const { root, studio } = kitStudio(t, { poster: { reelHours: GRID, reelsPerDay: 4, neverHours: [10], trialHours: TRIAL_GRID, trialsPerDay: 5, trialNextDay: true, storyClip: true, youtubeShorts: true } });
  const publish = studio.paths.publish;
  dropReel(publish, "one", "Line one with  two spaces\n\nP.S. a \"quote\" & more.");
  const target = kitTarget(studio);
  const flags = ["--studio", root];

  // scan
  const scan = run(["scan", ...flags]);
  assert.equal(scan.profile, "kit");
  assert.deepEqual(scan.poster.reelHours, GRID);
  assert.equal(scan.ready.length, 1);
  const reel = scan.ready[0];
  assert.deepEqual(reel.post.regular.networks, ["instagram", "tiktok", "facebook", "youtube", "linkedin"]);
  assert.equal(reel.short, true);
  assert.ok(reel.post.trial && reel.post.story);
  assert.equal(reel.post.title, "clip");

  // The real clock gives a real slot from the CLI (a smoke check); the pipeline itself uses a fixed clock.
  const live = run(["slot", JSON.stringify({ scheduled: [] }), ...flags]);
  assert.match(live.dateTime, /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:00$/);
  assert.ok(GRID.some((g) => Number(g.slice(0, 2)) === live.hour));

  // slot, from the getScheduledPosts snapshot: 13:00 is held, so the reel goes to 15:00
  const scheduled = scheduledFrom(fixture("scheduled-posts"));
  const slot = publishSlot(target, { scheduled }, { now: NOW });
  assert.deepEqual([slot.day, slot.hour, slot.minute, slot.offset], ["2026-12-14", 15, 0, "-07:00"]);
  assert.deepEqual([slot.storyAt.hour, slot.storyAt.minute], [15, 30]);

  // claim, then the serve marker (beginPublish; `serve` itself would start a tunnel)
  const claim = run(["claim", "one", "--date", slot.dateTime, ...flags]);
  assert.equal(claim.slot, slot.dateTime);
  beginPublish(target, claim.id, claim.owner);
  assert.ok(fs.readdirSync(publishLedger(target)).some((n) => /\.serve\.json$/.test(n)));
  assert.throws(() => beginPublish(target, claim.id, claim.owner), /interrupted/i);
  assert.equal(run(["claim", "one", "--date", slot.dateTime, ...flags], { ok: false }).status, 1, "a second claim is refused");

  // info regular, then the create answer from the fixture
  const info = run(["info", "one", "--part", "regular", "--media", `${TUNNEL}clip.mp4`, ...flags]);
  assert.equal(info.retry, false);
  assert.equal(info.date, `${slot.dateTime}-07:00`);
  assert.deepEqual(info.networks, ["instagram", "tiktok", "facebook", "youtube", "linkedin"]);
  assert.equal(info.info.text, reel.text);
  assert.equal(info.info.tiktokData.title, "clip");
  assert.deepEqual(info.info.facebookData, { type: "REEL", title: "clip" });
  const main = created(fixture("create-success"));
  assert.ok(main.media.startsWith(STATIC));

  // trial: slot from the snapshot (07:00 is held, so 08:30 the next day), marker, info with the static link
  const trialSlot = publishSlot(target, { scheduled, trialCopy: true, notBefore: slot.day }, { now: NOW });
  assert.deepEqual([trialSlot.day, trialSlot.hour, trialSlot.minute], ["2026-12-15", 8, 30]);
  const trial = run(["trial", "one", "--owner", claim.owner, "--date", trialSlot.dateTime, ...flags]);
  assert.equal(trial.slot, trialSlot.dateTime);
  assert.equal(run(["trial", "one", "--owner", claim.owner, "--date", trialSlot.dateTime, ...flags], { ok: false }).status, 1, "the trial marker is one-shot");
  assert.equal(run(["info", "one", "--part", "trial", "--media", `${TUNNEL}clip.mp4`, ...flags], { ok: false }).status, 1, "a trial needs the static.metricool.com link");
  const trialInfo = run(["info", "one", "--part", "trial", "--media", main.media, ...flags]);
  assert.equal(trialInfo.info.instagramData.type, "TRIAL_REEL");
  assert.deepEqual(trialInfo.info.providers, [{ network: "instagram" }]);
  assert.equal(trialInfo.info.text, reel.text);
  assert.equal(trialInfo.info.tiktokData, undefined);
  assert.equal(trialInfo.date, `${trialSlot.dateTime}-07:00`);
  const trialCreated = created(fixture("create-trial-success"));

  // story: the real cutter with the ffprobe/ffmpeg stubs, the clip lands in the hidden folder
  const story = beginStory(target, claim.id, claim.owner);
  assert.equal(story.date, "2026-12-14T15:30:00-07:00");
  assert.equal(path.dirname(story.clip), target.paths.clips);
  assert.equal(fs.readFileSync(story.clip, "utf8"), "clip");
  assert.ok(story.clip.startsWith(path.join(studio.paths.state, "story-clips")));
  const storyInfo = run(["info", "one", "--part", "story", "--media", `${TUNNEL}story.mp4`, ...flags]);
  assert.equal(storyInfo.date, story.date);
  assert.equal(storyInfo.info.instagramData.type, "STORY");
  assert.deepEqual(storyInfo.info.providers, [{ network: "instagram" }, { network: "facebook" }]);
  assert.deepEqual(storyInfo.info.facebookData, { type: "STORY" });
  assert.equal(storyInfo.info.text, undefined, "a story clip has no caption");
  // Facebook rejects the story: the retry drops only Facebook
  const rejection = fixture("facebook-story-rejection").error.message;
  const retry = run(["info", "one", "--part", "story", "--media", `${TUNNEL}story.mp4`, "--error", rejection, "--dropped", "", ...flags]);
  assert.deepEqual([retry.retry, retry.networks, retry.dropped], [true, ["instagram"], ["facebook"]]);
  assert.equal(retry.info.facebookData, undefined);
  const storyCreated = created(fixture("create-story-success"));

  // done, with every flag the prompt sends
  const done = run(["done", "one", "--owner", claim.owner, "--date", slot.dateTime, "--planner", main.planner, "--id", main.id,
    "--networks", info.networks.join(","),
    "--trial-copy", trialSlot.dateTime, "--trial-planner", trialCreated.planner, "--trial-id", trialCreated.id,
    "--story-clip", story.date.slice(0, 19), "--story-id", storyCreated.id, "--story-planner", storyCreated.planner, "--story-facebook-failed", rejection, ...flags]);
  assert.equal(done.status, "scheduled");

  const formats = readPosts(studio.paths).map((p) => p.format).sort();
  assert.deepEqual(formats, ["reel", "story", "trial"]);
  const receipt = receiptOf(target, claim.id);
  assert.deepEqual(receipt.networks, ["instagram", "tiktok", "facebook", "youtube", "linkedin"]);
  assert.deepEqual(receipt.failed, {});
  assert.equal(receipt.trial.id, trialCreated.id);
  assert.equal(receipt.story.id, storyCreated.id);
  assert.equal(fs.existsSync(story.clip), false, "the cut clip is deleted after done");
  assert.deepEqual(fs.readdirSync(target.paths.clips), []);
  assert.deepEqual(fs.readdirSync(publishLedger(target)).filter((n) => /\.claim\.json$/.test(n)), []);
  const note = fs.readFileSync(path.join(receipt.made, "Scheduled.txt"), "utf8");
  assert.match(note, /Also posted to TikTok, Facebook, YouTube and LinkedIn\./);
  assert.match(note, /Story clip at 2026-12-14 15:30\./);
  assert.match(note, /Story clip did not go to Facebook: Facebook story/);

  // a second scan offers nothing, and nothing is held
  const again = run(["scan", ...flags]);
  assert.deepEqual(again.ready, []);
  assert.deepEqual(again.held, []);
  assert.deepEqual(again.problems, []);
  // the finished reel's slots now count: the next reel goes to 11:00 (13:00 and 15:00 are used)
  const next = publishSlot(target, { scheduled }, { now: NOW });
  assert.equal(next.hour, 11);
});

test("poster e2e: a TikTok rejection retries without TikTok only, and done needs --tiktok-failed and writes the note", (t) => {
  setProbe(horizontal);
  const { root, studio } = kitStudio(t, { networks: ["instagram", "tiktok", "facebook"], poster: { reelHours: GRID, reelsPerDay: 4, neverHours: [10] } });
  dropReel(studio.paths.publish, "one", "Caption.", { trial: false });
  const target = kitTarget(studio);
  const flags = ["--studio", root];
  const reel = run(["scan", ...flags]).ready[0];
  assert.equal(reel.post.story, null, "no story clip until the poster block asks for one");
  const slot = publishSlot(target, { scheduled: [] }, { now: NOW });
  const claim = run(["claim", "one", "--date", slot.dateTime, ...flags]);
  beginPublish(target, claim.id, claim.owner);
  const media = `${TUNNEL}clip.mp4`;
  const first = run(["info", "one", "--part", "regular", "--media", media, ...flags]);
  assert.deepEqual(first.networks, ["instagram", "tiktok", "facebook"]);

  const rejection = fixture("tiktok-rejection").error.message;
  const retry = run(["info", "one", "--part", "regular", "--media", media, "--error", rejection, "--dropped", "", ...flags]);
  assert.deepEqual([retry.retry, retry.networks, retry.dropped], [true, ["instagram", "facebook"], ["tiktok"]]);
  assert.equal(retry.info.tiktokData, undefined);
  assert.ok(retry.info.facebookData);
  assert.equal(retry.info.text, first.info.text);
  // the same error again after TikTok is gone is not a reason to drop it twice: Instagram only
  const last = run(["info", "one", "--part", "regular", "--media", media, "--error", rejection, "--dropped", "tiktok", ...flags]);
  assert.deepEqual([last.retry, last.networks], [true, ["instagram"]]);
  assert.equal(last.info.facebookData, undefined);
  const stop = run(["info", "one", "--part", "regular", "--media", media, "--error", rejection, "--dropped", "tiktok,facebook", ...flags]);
  assert.deepEqual([stop.retry, stop.info], [false, null]);

  const main = created(fixture("create-success"));
  const args = ["done", "one", "--owner", claim.owner, "--date", slot.dateTime, "--planner", main.planner, "--id", main.id, "--networks", retry.networks.join(",")];
  const refused = run([...args, ...flags], { ok: false });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--tiktok-failed/);
  assert.equal(fs.existsSync(path.join(publishLedger(target), `${claim.id}.receipt.json`)), false);
  run([...args, "--tiktok-failed", rejection, ...flags]);
  const receipt = receiptOf(target, claim.id);
  assert.deepEqual(receipt.networks, ["instagram", "facebook"]);
  assert.deepEqual(receipt.failed, { tiktok: "TikTok title is required" });
  const note = fs.readFileSync(path.join(receipt.made, "Scheduled.txt"), "utf8");
  assert.match(note, /Also posted to Facebook\./);
  assert.match(note, /TikTok did not take it: TikTok title is required/);
  assert.deepEqual(run(["scan", ...flags]).ready, []);
});

test("poster e2e: Greg's profile on a temp folder fills four reels a day in 13, 15, 11, 9 order, a fifth goes to the next day, a taken day is skipped", (t) => {
  setProbe(vertical);
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "poster-e2e-greg-")));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const target = gregTarget({ home: SANDBOX, folder });
  const flags = ["--profile", "greg", "--folder", folder];
  const clock = new Date("2026-12-14T10:00:00Z"); // 03:00 in Phoenix
  assert.equal(publishSlot(target, { taken: ["2026-12-14"] }, { now: clock }).day, "2026-12-15", "a taken day is skipped");
  for (let k = 1; k <= 5; k++) dropReel(folder, `reel ${k}`, `Caption number ${k}.`, { trial: false });

  const got = [];
  for (let k = 1; k <= 5; k++) {
    const scan = run(["scan", ...flags]);
    assert.equal(scan.profile, "greg");
    assert.equal(scan.blogId, "7372287");
    const item = scan.ready[0];
    assert.ok(item.post.regular.networks.includes("youtube"), "a vertical reel under 2:55 also goes to YouTube as a Short");
    const slot = publishSlot(target, { scheduled: [] }, { now: clock });
    got.push(`${slot.day} ${slot.hour}`);
    assert.equal(slot.offset, "-07:00");
    const claim = run(["claim", item.entry, "--date", slot.dateTime, ...flags]);
    beginPublish(target, claim.id, claim.owner);
    const info = run(["info", item.entry, "--part", "regular", "--media", `${TUNNEL}${k}.mp4`, ...flags]);
    assert.equal(info.date, `${slot.dateTime}-07:00`);
    run(["done", item.entry, "--owner", claim.owner, "--date", slot.dateTime, "--planner", `https://app.metricool.com/planner/post/${k}`, "--id", `m${k}`,
      "--networks", info.networks.join(","), "--story-clip-failed", "no clip made", ...flags]);
  }
  assert.deepEqual(got, ["2026-12-14 13", "2026-12-14 15", "2026-12-14 11", "2026-12-14 9", "2026-12-15 13"]);
  assert.deepEqual(run(["scan", ...flags]).ready, []);
  assert.equal(fs.readdirSync(path.join(folder, "Scheduled")).length, 5);
  assert.equal(readPosts(target.paths).filter((p) => p.format === "reel").length, 5);
  // The log keeps those hours: the sixth reel takes the next free hour, and a taken day still moves it on.
  assert.deepEqual(((s) => [s.day, s.hour])(publishSlot(target, {}, { now: clock })), ["2026-12-15", 15]);
  assert.equal(publishSlot(target, { taken: ["2026-12-15"] }, { now: clock }).day, "2026-12-16");
  // 10:00 is never used, and the long YouTube slot is 14:00
  assert.notEqual(publishSlot(target, {}, { now: clock }).hour, 10);
  assert.equal(publishSlot(target, { youtube: true }, { now: clock }).hour, 14);
});

/** A release folder id points at this checkout, as the installed releases do. */
function installLayout(home) {
  const share = path.join(home, ".local", "share", "reel-editor");
  const runtime = path.join(share, "runtime", "rt1");
  fs.mkdirSync(path.join(runtime, "bin"), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(runtime, "bin", "node"));
  fs.mkdirSync(path.join(home, ".reel"), { recursive: true });
  fs.writeFileSync(path.join(home, ".reel", "env.sh"), `export REEL_RUNTIME='${runtime}'\n`);
  fs.mkdirSync(path.join(share, "releases"), { recursive: true });
  const release = (id) => fs.symlinkSync(PKG_ROOT, path.join(share, "releases", id));
  const point = (id) => { const link = path.join(share, "current"); fs.rmSync(link, { force: true }); fs.symlinkSync(path.join(share, "releases", id), link); };
  return { share, runtime, release, point };
}

test("poster e2e: after a simulated update the refreshed routine runs its own scan line through the launcher", (t) => {
  setProbe(horizontal);
  const { home, root, studio } = kitStudio(t, { poster: { reelHours: GRID, reelsPerDay: 4, storyClip: true }, extra: { daily: { publisher: "claude" } } });
  const layout = installLayout(home);
  layout.release("R1");
  layout.point("R1");
  // The routine as an old release wrote it: its command carries that release's own paths.
  const old = { node: path.join(layout.runtime, "bin", "node"), bin: path.join(layout.share, "releases", "R1", "bin", "reel.mjs") };
  const setup = writeRoutine({ ...studio, home }, { home, now: NOW, ...old });
  writeRoutineReceipt(root, { nonce: setup.nonce, tasks: ROUTINE_TASKS.map((x) => ({ ...x, folder: root, enabled: true })), now: NOW });
  const skillFile = path.join(home, ".claude", "scheduled-tasks", "reel-publish", "SKILL.md");
  const before = fs.readFileSync(skillFile, "utf8");
  assert.match(before, /releases\/R1\/bin\/reel\.mjs studio publish scan/);
  // The weekly update: current moves to R2 and the prune deletes R1. The old command now points at nothing.
  layout.release("R2");
  layout.point("R2");
  fs.rmSync(path.join(layout.share, "releases", "R1"), { force: true });
  assert.equal(fs.existsSync(old.bin), false);

  const result = refreshRoutines({ home, studioRoot: root, now: NOW });
  const launcher = path.join(home, ".local", "bin", "reel");
  assert.equal(result.launcher, launcher);
  assert.deepEqual(result.tasks.map((x) => x.status), ["updated", "updated"]);
  const skill = fs.readFileSync(skillFile, "utf8");
  assert.doesNotMatch(skill, /releases\/R1/);
  const scanLine = skill.split("\n").find((l) => l.startsWith(`${launcher} studio publish scan`));
  assert.ok(scanLine, "the prompt has a scan command that starts with the launcher");
  assert.match(scanLine, /--studio /);

  dropReel(studio.paths.publish, "waiting", "A caption.");
  // The line, executed exactly as written, by a shell with only the temp HOME.
  const ran = spawnSync("/bin/sh", ["-c", scanLine], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, REEL_FFPROBE: process.env.REEL_FFPROBE, REEL_CHECKIN: "0" }, timeout: 60000 });
  assert.equal(ran.status, 0, ran.stderr);
  const scan = JSON.parse(ran.stdout);
  assert.equal(scan.profile, "kit");
  assert.equal(scan.blogId, "42");
  assert.deepEqual(scan.ready.map((r) => r.entry), ["waiting"]);
  assert.deepEqual(scan.poster.reelHours, GRID);
  // and a second update changes nothing more
  assert.deepEqual(refreshRoutines({ home, studioRoot: root, now: NOW }).tasks.map((x) => x.status), ["same", "same"]);
});

test("poster e2e: a kit with no poster block keeps today's slots and done without --networks still works", (t) => {
  setProbe(horizontal);
  const { root, studio } = kitStudio(t, { poster: null, networks: ["instagram", "facebook"], timezone: "UTC" });
  assert.equal(studio.config.poster, undefined);
  const target = kitTarget(studio);
  const flags = ["--studio", root];
  dropReel(studio.paths.publish, "old", "Old routine caption.");
  const now = new Date("2026-11-08T06:00:00Z");
  const scan = run(["scan", ...flags]);
  const r = scan.ready[0];
  assert.deepEqual(r.providers, ["instagram", "facebook"]);
  assert.equal(r.trialCopy, true);
  assert.equal(r.instagramType, "REEL");
  assert.equal(r.post.story, null);
  assert.deepEqual(scan.poster.reelHours, []);

  // The slot and the trial slot are exactly today's reelSlot and trialSlotFor.
  const input = { taken: ["2026-11-08"], busy: { "2026-11-09": [12] }, bestByDay: { "2026-11-09": [10, 12, 14] } };
  const slot = publishSlot(target, input, { now });
  const rows = [{ day: "2026-11-08", hour: 0, minute: 0, type: "REEL" }, { day: "2026-11-09", hour: 12, minute: 0, type: "POST" }];
  const legacy = reelSlot({ now, tz: "UTC", scheduled: rows, posts: [], best: input.bestByDay, reels: studio.config.reels });
  assert.deepEqual([slot.day, slot.hour, slot.minute, slot.storyAt], [legacy.day, legacy.hour, 0, null]);
  const trial = publishSlot(target, { ...input, trialCopy: true, notBefore: "2026-11-08" }, { now });
  const legacyTrial = trialSlotFor({ now, tz: "UTC", scheduled: rows, posts: [], reels: studio.config.reels, from: "2026-11-08" });
  assert.deepEqual([trial.day, trial.hour], [legacyTrial.day, legacyTrial.hour]);

  // The old routine's commands: claim, serve marker, trial marker, done with the trial flags and no --networks.
  const claim = run(["claim", "old", "--date", slot.dateTime, ...flags]);
  beginPublish(target, claim.id, claim.owner);
  beginTrial(target, claim.id, claim.owner, { date: trial.dateTime });
  const done = run(["done", "old", "--owner", claim.owner, "--date", slot.dateTime, "--planner", "https://example.test/1", "--id", "1",
    "--trial-copy", trial.dateTime, "--trial-planner", "https://example.test/2", "--trial-id", "2", ...flags]);
  assert.equal(done.status, "scheduled");
  assert.deepEqual(readPosts(studio.paths).map((p) => p.format).sort(), ["reel", "trial"]);
  const receipt = receiptOf(target, claim.id);
  assert.equal(receipt.networks, null);
  assert.equal(receipt.story, null);
  assert.deepEqual(run(["scan", ...flags]).ready, []);
});

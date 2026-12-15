import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
process.env.REEL_WATCH_DONE = fs.mkdtempSync(path.join(os.tmpdir(), "reel-desk-"));
const { readItem, reelProviders } = await import("../src/publish-folder.mjs");
const Y = await import("../src/publish-youtube.mjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "reel-yt-"));
function clip(file, { w, h, seconds }) {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=gray:s=${w}x${h}:d=${seconds}:r=10`, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono",
    "-shortest", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "32k", file], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return file;
}
const jpg = (file) => { fs.writeFileSync(file, Buffer.from("ffd8ffe000104a46494600", "hex")); return file; };

const PACKAGING = `Three title + thumbnail pairs for YouTube's A/B test

Pair 1 · gives a reason to watch now · STATUS1
  Title: What To Do When They Say I Need To Think About It (49 characters)
  Thumbnail: Pair 1 now.jpg · the fix, frame at 2:15 · light bottom band · words: Slow Down
  Phone check (168 x 94): PASS · words: 2

Pair 2 · answers a question a coach has · READY
  Title: What High Ticket Sales Actually Involves (40 characters)
  Thumbnail: Pair 2 answer.jpg · the speaker answering it, frame at 1:32 · dark side panel · words: Learning A Skill

Pair 3 · names a problem a coach recognizes · CHECK
  Title: Watching Sales Content Won't Teach You How To Sell (50 characters)
  Thumbnail: Pair 3 problem.jpg · the sales problem on screen, frame at 2:33
  CHECK: Andy Elliott's brand shows in the picture ("ELLIOTT*ARMY"). No Elliott assets on a thumbnail.
`;

function youtubeFolder(root, { status1 = "READY", seconds = 62, w = 320, h = 180, packaging = true } = {}) {
  const dir = path.join(root, "2026-11-29 YouTube 1");
  fs.mkdirSync(dir, { recursive: true });
  clip(path.join(dir, "Slow down when they stall.mp4"), { w, h, seconds });
  fs.writeFileSync(path.join(dir, "description.txt"), "When a coach hears I need to think about it, slow down.\n\nChapters\n0:00 The stall\n0:20 Slow down\n0:40 The question\n\n#sales #coaching\n");
  fs.writeFileSync(path.join(dir, "titles.txt"), "1. What To Do When They Say I Need To Think About It\n2. What High Ticket Sales Actually Involves\n");
  fs.writeFileSync(path.join(dir, "pinned_comment.txt"), "What do you say when they stall?\n");
  fs.writeFileSync(path.join(dir, "captions.srt"), "1\n00:00:00,000 --> 00:00:02,000\nhello\n");
  fs.writeFileSync(path.join(dir, "endscreen.json"), JSON.stringify({ start: 42, seconds: 20, next: { title: "Follow up after the call" } }));
  if (packaging) {
    fs.writeFileSync(path.join(dir, "packaging.txt"), PACKAGING.replace("STATUS1", status1));
    for (const f of ["Pair 1 now.jpg", "Pair 2 answer.jpg", "Pair 3 problem.jpg"]) jpg(path.join(dir, f));
  }
  return dir;
}

test("youtube: packaging.txt pairs, titles.txt, titles YouTube accepts, and the scorecard line in the description", () => {
  const pairs = Y.parsePackaging(PACKAGING.replace("STATUS1", "READY"));
  assert.deepEqual(pairs.map((p) => [p.n, p.status, p.thumb]), [[1, "ready", "Pair 1 now.jpg"], [2, "ready", "Pair 2 answer.jpg"], [3, "check", "Pair 3 problem.jpg"]]);
  assert.equal(pairs[0].title, "What To Do When They Say I Need To Think About It");
  assert.match(pairs[2].checks[0], /^CHECK: Andy Elliott's brand/);
  assert.deepEqual(Y.parseTitles("1. One\n2. Two\n\n"), ["One", "Two"]);
  assert.equal(Y.youtubeTitle("Close <more> deals"), "Close more deals");
  assert.ok(Y.youtubeTitle("word ".repeat(40)).length <= 100);
  const text = Y.youtubeText("First paragraph.\n\nChapters\n0:00 Open\n");
  assert.equal(text, `First paragraph.\n\n${Y.SCORECARD_LINE}\n\nChapters\n0:00 Open`);
  assert.equal(Y.youtubeText(`Intro\n\n${Y.SCORECARD_LINE}\n`), `Intro\n\n${Y.SCORECARD_LINE}`, "never twice");
  assert.equal(Y.youtubeText("One line only"), `One line only\n\n${Y.SCORECARD_LINE}`);
  assert.match(Y.SCORECARD_URL, /utm_source=youtube&utm_medium=video/);
});

test("youtube: a Short's title comes from the reel's file name, without clip numbers, marks or times", () => {
  assert.equal(Y.shortTitle("Clip 5 - Two years later 'I left the jail'.mp4"), "Two years later 'I left the jail'");
  assert.equal(Y.shortTitle("CHECK FAILED - Clip 2 - Flat stretch @2026-11-16T18 #trial.mp4"), "Flat stretch");
  assert.equal(Y.shortTitle("Reel 3.mp4", "Coaches, I don't fear them not buying.\nMore"), "Coaches, I don't fear them not buying.");
  assert.deepEqual(Y.youtubeData({ type: "short", title: "Own it", isAiGenerated: true }), { title: "Own it", type: "short", privacy: "public", tags: [], category: "EDUCATION", madeForKids: false, isAiGeneratedContent: true });
});

test("youtube: when a master needs the Metricool copy, and when it is too long for 500 MB at all", () => {
  assert.equal(Y.fitReason({ codec: "h264", pixFmt: "yuv420p" }, 100 * 1048576), "");
  assert.match(Y.fitReason({ codec: "h264", pixFmt: "yuv420p" }, 600 * 1048576), /over the 480 MB Metricool limit/);
  assert.match(Y.fitReason({ codec: "hevc", pixFmt: "yuv420p" }, 1), /HEVC/);
  assert.match(Y.fitReason({ codec: "h264", pixFmt: "yuv420p10le" }, 1), /10-bit or HDR/);
  const fifteen = Y.fitPlan({ duration: 15 * 60 });
  assert.ok(fifteen.videoKbps > 3500 && fifteen.videoKbps < 4100, `15 min fits at ~3.8 Mbps, got ${fifteen.videoKbps}`);
  assert.equal(Y.fitPlan({ duration: 5 * 60 }).videoKbps, Y.YT_MAX_VIDEO_KBPS, "short videos keep YouTube's 8 Mbps");
  assert.equal(Y.fitPlan({ duration: 5 * 60, sourceKbps: 3000 }).videoKbps, 3000, "never above the source");
  assert.throws(() => Y.fitPlan({ duration: 40 * 60 }), /upload this one in YouTube Studio/);
});

test("youtube: a broken caption rule in the title or description no longer drafts it, only warns", () => {
  const root = tmp();
  const dir = youtubeFolder(root);
  fs.appendFileSync(path.join(dir, "description.txt"), "\n\nShe made $40,000 last month.\n");
  const item = readItem("2026-11-29 YouTube 1", { root, settle: 0 });
  assert.equal(item.draft, false, item.why);
  assert.match(item.warning, /income claim \(title or description\)/);
});

test("youtube: a dropped YouTube folder posts to YouTube only, with the first READY pair and the description", () => {
  const root = tmp();
  youtubeFolder(root);
  const item = readItem("2026-11-29 YouTube 1", { root, settle: 0 });
  assert.equal(item.kind, "youtube");
  assert.deepEqual(item.providers, ["youtube"]);
  assert.equal(item.draft, false, item.why);
  assert.equal(item.title, "What To Do When They Say I Need To Think About It");
  assert.equal(path.basename(item.thumbnail), "Pair 1 now.jpg");
  assert.equal(item.upload, item.video, "small enough: the master itself uploads");
  assert.equal(item.needsFit, false);
  assert.equal(item.trialCopy, false);
  assert.equal(item.tiktok, null);
  assert.equal(item.youtube.type, "video");
  assert.equal(item.youtube.title, item.title);
  assert.match(item.text, /^When a coach hears/);
  assert.ok(item.text.includes(Y.SCORECARD_LINE));
  assert.match(item.text, /utm_content=slow-down-when-they-stall\b/);
  assert.match(item.text, /0:00 The stall/);
  assert.equal(item.firstComment, "What do you say when they stall?");
  assert.ok(item.studio.some((s) => /A\/B test.*pair 2, pair 3/.test(s)));
  assert.ok(item.studio.some((s) => /captions\.srt/.test(s)));
  assert.ok(item.studio.some((s) => /End screen: set it from 0:42 pointing to Follow up after the call/.test(s)));
  assert.ok(item.studio.some((s) => /Pin the first comment/.test(s)));
});

test("youtube: pair 1 not ready uses the next READY pair; none ready, too short or vertical makes a draft", () => {
  let root = tmp();
  youtubeFolder(root, { status1: "CHECK" });
  let item = readItem("2026-11-29 YouTube 1", { root, settle: 0 });
  assert.equal(item.draft, false);
  assert.equal(item.title, "What High Ticket Sales Actually Involves");
  assert.deepEqual(item.pair, { n: 2, job: "answers a question a coach has" });

  root = tmp();
  const dir = youtubeFolder(root, { status1: "FIX" });
  fs.writeFileSync(path.join(dir, "packaging.txt"), PACKAGING.replace("STATUS1", "FIX").replace("· READY", "· CHECK"));
  item = readItem("2026-11-29 YouTube 1", { root, settle: 0 });
  assert.equal(item.draft, true);
  assert.match(item.why, /no title \+ thumbnail pair is READY \(1 FIX, 2 CHECK, 3 CHECK\)/);

  root = tmp();
  youtubeFolder(root, { packaging: false });
  item = readItem("2026-11-29 YouTube 1", { root, settle: 0 });
  assert.equal(item.draft, true);
  assert.match(item.why, /packaging needs Claude/);
  assert.equal(item.title, "What To Do When They Say I Need To Think About It", "titles.txt still fills the draft");

  root = tmp();
  youtubeFolder(root, { seconds: 30 });
  assert.match(readItem("2026-11-29 YouTube 1", { root, settle: 0 }).why, /may post it as a Short/);

  root = tmp();
  youtubeFolder(root, { w: 180, h: 320 });
  assert.match(readItem("2026-11-29 YouTube 1", { root, settle: 0 }).why, /vertical video/);
});

test("youtube: a master over the limit gets a fitted .metricool.mp4 that then uploads instead", () => {
  const root = tmp();
  const dir = youtubeFolder(root);
  const video = path.join(dir, "Slow down when they stall.mp4");
  const before = Y.readYouTube(dir, fs.readdirSync(dir).filter((f) => !f.startsWith(".")), { maxBytes: 1024 });
  assert.match(before.fitWhy, /over the 0 MB Metricool limit/);
  assert.match(before.problem, /upload this one in YouTube Studio/, "62 s in 1 KB is below the bitrate floor");
  const limit = 64 * 1048576;
  const r = Y.fitVideo(video, path.join(dir, Y.YT_FIT), { duration: 62, maxBytes: limit, info: Y.probe(video) });
  assert.ok(r.bytes <= limit);
  const info = Y.probe(path.join(dir, Y.YT_FIT));
  assert.equal(info.codec, "h264");
  assert.equal(info.pixFmt, "yuv420p");
  // An HEVC master (iPhone footage) needs the copy whatever its size; once a fresh copy is there, the copy uploads.
  const hevc = (f) => ({ ...Y.probe(f), codec: "hevc" });
  const names = () => fs.readdirSync(dir).filter((f) => !f.startsWith("."));
  fs.rmSync(path.join(dir, Y.YT_FIT));
  const needs = Y.readYouTube(dir, names(), { probeFile: hevc });
  assert.match(needs.fitWhy, /HEVC/);
  assert.equal(needs.needsFit, true);
  assert.equal(needs.upload, video);
  Y.fitVideo(video, path.join(dir, Y.YT_FIT), { duration: 62, maxBytes: limit, info: hevc(video) });
  const after = Y.readYouTube(dir, names(), { probeFile: hevc });
  assert.equal(after.upload, path.join(dir, Y.YT_FIT), "the fresh copy uploads");
  assert.equal(after.fitWhy, "");
  assert.equal(after.needsFit, false);
  const t = new Date(Date.now() + 60000); fs.utimesSync(video, t, t);
  assert.equal(Y.readYouTube(dir, names(), { probeFile: hevc }).needsFit, true, "a master edited after the copy needs a new one");
});

test("shorts: a vertical reel under 3 minutes also goes to YouTube as a Short; horizontal, #noyoutube and #igonly don't", () => {
  const root = tmp();
  const reel = (name, { w = 180, h = 320, seconds = 4 } = {}) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    clip(path.join(dir, "Two years later.mp4"), { w, h, seconds });
    fs.writeFileSync(path.join(dir, "caption.txt"), "CAPTION\nCoaches, two years later he left the jail.\n\nHASHTAGS\n#coaching\n");
    return readItem(name, { root, settle: 0 });
  };
  const a = reel("2026-11-29 Reel 1");
  assert.deepEqual(a.providers, ["instagram", "tiktok", "youtube", "linkedin"]);
  assert.deepEqual(a.linkedin, { previewIncluded: true, type: "POST" }, "Greg 2026-12-08: native LinkedIn video");
  assert.deepEqual(a.youtube, { title: "Two years later", type: "short", privacy: "public", tags: [], category: "EDUCATION", madeForKids: false, isAiGeneratedContent: false });
  assert.equal(a.kind, undefined, "still a reel: Instagram first, trial copy and all");
  assert.equal(a.trialCopy, true);
  assert.deepEqual(reel("2026-11-29 Reel 2", { w: 320, h: 180 }).providers, ["instagram", "tiktok", "linkedin"], "a wide video is no Short");
  assert.equal(reel("2026-11-29 Reel 2 wide", { w: 320, h: 180 }).youtube, null);
  assert.deepEqual(reel("2026-11-29 Reel 3 #noyoutube").providers, ["instagram", "tiktok", "linkedin"]);
  assert.deepEqual(reel("2026-11-29 Reel 4 #igonly").providers, ["instagram"]);
  assert.deepEqual(reelProviders({ text: "x", short: true, crossPost: ["tiktok"] }), ["instagram", "tiktok"], "REEL_PUBLISH_CROSSPOST=tiktok keeps YouTube off");
});

test("temporary link speed: reads a range and reports bytes a second", async () => {
  const { linkSpeed } = await import("../src/publish-folder.mjs");
  let asked = null;
  const fetchImpl = async (url, init) => {
    asked = init.headers.Range;
    return { body: (async function* () { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 5)); yield new Uint8Array(1024); } })() };
  };
  const speed = await linkSpeed("https://x.trycloudflare.com/v.mp4", { bytes: 4096, fetchImpl });
  assert.equal(asked, "bytes=0-4095");
  assert.ok(speed > 0 && speed < 4096 / 0.015, `speed ${speed}`);
});

test("YouTube scorecard links carry a lesson slug once", () => {
  const lesson = Y.lessonSlug("Slow down when they stall.mp4");
  assert.equal(lesson, "slow-down-when-they-stall");
  assert.equal(Y.lessonSlug("Écoute ça.mov"), "ecoute-ca");
  assert.equal(Y.lessonSlug(), "");
  assert.match(Y.lessonSlug("A".repeat(80) + ".mp4"), /^[a-z0-9-]{1,34}$/);
  const fixed = `Intro.\n\n${Y.SCORECARD_LINE}\n\nChapters`;
  const tagged = `${Y.SCORECARD_LINE}&utm_content=${lesson}`;
  const text = Y.youtubeText(fixed, { lesson });
  assert.equal(text, `Intro.\n\n${tagged}\n\nChapters`);
  assert.equal(Y.youtubeText(text, { lesson }), text);
  assert.equal(Y.youtubeText("Intro.", { lesson }), `Intro.\n\n${tagged}`);
  const other = "See https://pingelconsulting.com/scorecard/?utm_source=ig";
  assert.equal(Y.youtubeText(other, { lesson }), other);
  assert.equal(Y.youtubeText("Intro."), `Intro.\n\n${Y.SCORECARD_LINE}`);
});

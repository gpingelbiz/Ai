import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pickStoryEnd, cutStoryClip, videoSeconds, cutArgs, storyStampFile, writeStoryStamp, storyClipMatches } from "../src/story-clip.mjs";

const tool = (name) => process.env[`REEL_${name.toUpperCase()}`] || ["/opt/homebrew/bin", "/usr/local/bin"].map((d) => path.join(d, name)).find((f) => fs.existsSync(f)) || name;
const haveFfmpeg = spawnSync(tool("ffmpeg"), ["-version"]).status === 0;
const words = (t) => [{ text: t }];

test("story clip: ends at the caption line end closest to 12 s, keeping the opening lines", () => {
  const plan = { lines: [
    { start: 0, end: 4, words: words("Hook line.") },
    { start: 4.1, end: 9.5, words: words("A middle line") },
    { start: 9.6, end: 11.4, words: words("Almost there.") },
    { start: 11.5, end: 13.8, words: words("Closer to twelve.") },
    { start: 14, end: 18, words: words("Too late.") },
  ] };
  const r = pickStoryEnd({ plan, duration: 30 });
  assert.equal(r.how, "caption line end (sentence)");
  assert.equal(r.end, 11.4 + 0.25, "11.4 is 0.6 from 12, 13.8 is 1.8 away");
});

test("story clip: a line with no punctuation and no pause after it is not a clean stop", () => {
  const plan = { captions: [
    { start: 0, end: 11.9, words: words("creation time down") },
    { start: 11.95, end: 14, words: words("by 30%") },
  ] };
  const r = pickStoryEnd({ plan, duration: 30 });
  assert.equal(r.end, 14 + 0.25, "the last line has nothing after it, so it is a clean stop; the mid-quote one is not");
  const noStrong = pickStoryEnd({ plan: { lines: [{ start: 0, end: 11.9, words: words("a b") }, { start: 11.95, end: 20, words: words("c d") }] }, duration: 30 });
  assert.equal(noStrong.how, "caption line end", "all weak: fall back to the closest line end");
});

test("story clip: no plan uses a silence in 8-15 s, else the target, never past the reel", () => {
  assert.deepEqual(pickStoryEnd({ silences: [3, 11.2, 14.9, 20], duration: 30 }), { end: 11.2 + 0.15, how: "silence" });
  assert.deepEqual(pickStoryEnd({ silences: [3, 20], duration: 30 }), { end: 12, how: "target" });
  assert.deepEqual(pickStoryEnd({ silences: [], duration: 9 }), { end: 9, how: "target" });
  assert.equal(pickStoryEnd({ plan: { lines: [{ start: 0, end: 14.9, words: words("Yes.") }] }, duration: 14.95 }).end, 14.95);
});

test("story clip: the cut fades the sound and the picture at the end", () => {
  const args = cutArgs("in.mp4", "out.mp4", 12);
  assert.ok(args.includes("afade=t=out:st=11.700:d=0.3"));
  assert.ok(args.includes("fade=t=out:st=11.800:d=0.2"));
  assert.equal(args[args.indexOf("-t") + 1], "12.000");
});

test("story clip: the source stamp stops matching after the reel changes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "story-stamp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const video = path.join(dir, "reel.mp4");
  const clip = path.join(dir, "story-clip.mp4");
  fs.writeFileSync(video, "reel");
  fs.writeFileSync(clip, "clip");
  assert.equal(storyClipMatches(clip, video), false);
  writeStoryStamp(clip, video);
  assert.equal(storyClipMatches(clip, video), true);
  fs.writeFileSync(video, "new reel");
  assert.equal(storyClipMatches(clip, video), false);
});

test("story clip: cuts a real clip from a generated test video", { skip: !haveFfmpeg && "ffmpeg is not installed" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "story-clip-"));
  try {
    const video = path.join(dir, "reel.mp4");
    // 20 s of picture and a tone that goes quiet from 11.0 to 12.5 s: the only silence in the 8-15 s window.
    const made = spawnSync(tool("ffmpeg"), ["-nostdin", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=160x284:rate=15:duration=20",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=20",
      "-af", "volume=enable='between(t,11,12.5)':volume=0",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video], { encoding: "utf8" });
    assert.equal(made.status, 0, made.stderr);
    assert.ok(Math.abs(videoSeconds(video) - 20) < 0.5);
    const out = path.join(dir, "story-clip.mp4");
    const r = cutStoryClip(video, { out });
    assert.ok(fs.existsSync(storyStampFile(out)));
    assert.equal(storyClipMatches(out, video), true);
    assert.equal(r.cut_at, "silence");
    assert.equal(r.out, out);
    assert.ok(r.seconds >= 11 && r.seconds <= 11.5, `cut at ${r.seconds}`);
    assert.ok(Math.abs(videoSeconds(out) - r.seconds) < 0.6);
    assert.ok(r.seconds >= 8 && r.seconds <= 15);
    assert.equal(r.reel_seconds, 20);
    // with a plan the cut ends on the caption line end instead
    const plan = path.join(dir, "plan.json");
    fs.writeFileSync(plan, JSON.stringify({ lines: [{ start: 0, end: 9, words: [{ text: "One." }] }, { start: 9.5, end: 13, words: [{ text: "Two." }] }] }));
    const p = cutStoryClip(video, { out: path.join(dir, "plan-clip.mp4"), plan });
    assert.match(p.cut_at, /^caption line end/);
    assert.equal(p.seconds, 13.25);
    // an existing story-clip.mp4 is kept when asked
    assert.equal(cutStoryClip(video, { out, reuse: true }).cut_at, "existing");
    const stamp = JSON.parse(fs.readFileSync(storyStampFile(out), "utf8"));
    fs.writeFileSync(storyStampFile(out), JSON.stringify({ ...stamp, size: stamp.size + 1 }));
    assert.notEqual(cutStoryClip(video, { out, reuse: true }).cut_at, "existing");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

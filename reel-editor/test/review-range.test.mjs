// reel review: one stretch of a built edit, rendered by the pinned HyperFrames' MP4 range path (GitHub scan 11-28).
import test from "node:test";
import assert from "node:assert/strict";
import { parseTime, reviewRange, rangeArgs, newerOrSame, SINGLE_PASS_RANGE } from "../src/review-range.mjs";

test("times are seconds or m:ss", () => {
  assert.equal(parseTime("12"), 12);
  assert.equal(parseTime("12.5"), 12.5);
  assert.equal(parseTime("0:12"), 12);
  assert.equal(parseTime("1:05.5"), 65.5);
  assert.equal(parseTime("soon"), null);
  assert.equal(parseTime("1:75"), null);
});

test("the range stays inside the film and needs a frame rate the range render takes", () => {
  assert.deepEqual(reviewRange({ from: "10", to: "18", duration: 42.2 }), { start: 10, end: 18, fps: 30 });
  assert.deepEqual(reviewRange({ from: "40", duration: 42.2 }), { start: 40, end: 42.2, fps: 30 }, "no --to runs to the end");
  assert.deepEqual(reviewRange({ from: "40", to: "99", duration: 42.2 }).end, 42.2);
  assert.throws(() => reviewRange({ from: "20", to: "10", duration: 42 }), /empty/);
  assert.throws(() => reviewRange({ from: "x", to: "10", duration: 42 }), /seconds or m:ss/);
  assert.throws(() => reviewRange({ from: "1", to: "10", duration: 42, fps: 29.97 }), /24, 25, 30 or 60/);
});

test("the render asks HyperFrames for an MP4 range at the reel's frame rate, GPU on a Mac", () => {
  const args = rangeArgs("p", "o.mp4", { start: 10, end: 18, fps: 30, platform: "darwin", swEncode: false });
  assert.deepEqual(args, ["render", "p", "-o", "o.mp4", "-q", "draft", "-f", "30", "--format", "mp4", "--start", "10", "--end", "18", "--gpu"]);
  assert.ok(!rangeArgs("p", "o.mp4", { start: 0, end: 5, fps: 30, platform: "linux" }).includes("--gpu"));
  assert.equal(rangeArgs("p", "o.mp4", { start: 0, end: 5, fps: 30, quality: "looks", platform: "linux" })[5], "looks");
});

test("the range renders on its own only from the single-pass renderer (0.9.94); an older one cuts it from a full draft", () => {
  assert.equal(SINGLE_PASS_RANGE, "0.9.94");
  assert.equal(newerOrSame("0.9.86", SINGLE_PASS_RANGE), false);
  assert.equal(newerOrSame("0.9.94", SINGLE_PASS_RANGE), true);
  assert.equal(newerOrSame("0.9.104", SINGLE_PASS_RANGE), true);
  assert.equal(newerOrSame("1.0.0", SINGLE_PASS_RANGE), true);
  assert.equal(newerOrSame("0.10.0-beta.1", SINGLE_PASS_RANGE), true);
});

// The moving-footage release test's own pieces (scripts/golden-motion.mjs); the render itself runs in the release.
import test from "node:test";
import assert from "node:assert/strict";
import { onsetAt, movingFootageArgs, renderArgs, motionPlan, CUE, MOTION_FRAMES } from "../scripts/golden-motion.mjs";

test("the cue onset is the first 5 ms window above -30 dBFS after the given time", () => {
  const rate = 8000, s = new Int16Array(rate * 2);
  for (let i = Math.round(1.25 * rate); i < 1.3 * rate; i++) s[i] = 20000 * Math.sin(i / 3);
  assert.ok(Math.abs(onsetAt(s, rate, { from: 1 }) - 1.25) <= 0.006);
  assert.equal(onsetAt(s, rate, { from: 1.4 }), null);
  assert.equal(onsetAt(new Int16Array(rate), rate), null, "silence has no onset");
});

test("the footage changes every frame from a fixed formula (time in the expression), never random noise", () => {
  const a = movingFootageArgs("o.mp4").join(" ");
  assert.match(a, /geq=.*T\*/);
  assert.doesNotMatch(a, /random|gradients|noise/);
});

test("the render is the reel path (MP4, 30 fps, GPU on a Mac), with the capture side-test switches", () => {
  const fast = renderArgs("p", "o.mp4", { platform: "darwin" });
  assert.deepEqual(fast.slice(0, 9), ["render", "p", "-o", "o.mp4", "-q", "looks", "-f", "30", "--format"]);
  assert.ok(fast.includes("--gpu"));
  assert.ok(renderArgs("p", "o.mp4", { capture: "screenshot", platform: "darwin" }).includes("--no-experimental-fast-capture"));
  assert.ok(renderArgs("p", "o.mp4", { capture: "software", platform: "darwin" }).includes("--no-browser-gpu"));
});

test("the plan is the golden composition with one audible card cue on the headline card's entrance", () => {
  const plan = motionPlan("f.mp4");
  assert.equal(plan.audio.tracks.length, 1);
  assert.equal(plan.audio.tracks[0].start, CUE.at);
  assert.ok(plan.graphics.some((g) => g.type === "headline" && Math.abs(g.start - CUE.at) < 0.05));
  assert.ok(MOTION_FRAMES.length === 4);
});

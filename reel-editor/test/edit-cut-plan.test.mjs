import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cutPlanStep } from "../src/edit/cut-plan.mjs";
import { loadPreset } from "../src/presets.mjs";

// Two phrases with a long silence between them.
const say = (text, start) => text.split(" ").map((t, i) => ({ text: t, start: start + i * 0.3, end: start + i * 0.3 + 0.25, prob: 0.99 }));
const words = [...say("Most coaches set the bar too high", 0.2), ...say("Pick one number and hit it this week", 6)];

function setup(t) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-cutplan-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const run = (opts = {}, w = words, duration = 9) => cutPlanStep({ early: { envelope: null }, meta: { duration, fps: 30, hasAudio: false }, opts, preset: loadPreset("clean"), sourceScenes: null, words: w, workDir });
  return { run, workDir };
}

test("cut plan: the long silence comes out, edges land on frames, and cuts.json is written", async (t) => {
  const { run, workDir } = setup(t);
  const { cuts, cutsOn, cleanScenes } = await run();
  assert.equal(cutsOn, true);
  assert.equal(cleanScenes, null);
  assert.ok(cuts.removed.some((r) => r.reason === "silence"), "the gap is cut");
  assert.ok(cuts.keptDuration < 8, `kept ${cuts.keptDuration}s of 9s`);
  for (const s of cuts.segments) for (const edge of [s.start, s.end]) assert.ok(Math.abs(edge * 30 - Math.round(edge * 30)) < 0.02 || edge === 9, `edge ${edge} is on a frame`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(workDir, "cuts.json"), "utf8")).segments, cuts.segments);
});

test("cut plan: --no-cuts keeps every frame", async (t) => {
  const { run } = setup(t);
  const { cuts, cutsOn } = await run({ noCuts: true });
  assert.equal(cutsOn, false);
  assert.deepEqual(cuts.segments, [{ start: 0, end: 9 }]);
});

test("cut plan: a clip that is mostly not talking keeps every frame", async (t) => {
  const { run } = setup(t);
  const { cuts, cutsOn } = await run({}, say("Greg yeah", 10), 25);
  assert.equal(cutsOn, false);
  assert.equal(cuts.keptDuration, 25);
});

test("cut plan: gaps the master gate found are taken out", async (t) => {
  const { run } = setup(t);
  const { cuts } = await run({ cutGaps: [{ start: 2.5, end: 4.5 }] });
  assert.ok(cuts.removed.some((r) => r.reason === "dead-air"));
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanFootageStep } from "../src/edit/clean-footage.mjs";
import { loadPreset } from "../src/presets.mjs";

const words = [{ text: "Hit", start: 0.2, end: 0.4 }, { text: "it", start: 5.2, end: 5.4 }];
const meta = { duration: 6, width: 1080, height: 1920, fps: 30, hasAudio: true, rotation: 0, hdr: false };

function setup(t, { mirrored = false } = {}) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-clean-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const calls = [];
  const svc = {
    detectMirrored: async () => mirrored,
    toneMapToSdr: async () => false,
    studioVoice: async () => null,
    applyCuts: async (input, segments, out, options) => { calls.push({ input, segments, out, options }); },
    probe: async () => ({ ...meta, duration: 1.4 }),
  };
  const run = ({ cuts, cutsOn, preset = loadPreset("clean"), opts = { noMirrorCheck: !mirrored } }) =>
    cleanFootageStep({ cuts, cutsOn, early: { envelope: Promise.resolve({ step: 0.02, db: [] }) }, input: "/tmp/take.mp4", meta, opts, preset, sourceScenes: null, svc, words, workDir });
  return { run, calls, workDir };
}
const whole = { segments: [{ start: 0, end: 6 }], removed: [], words };
const cut = { segments: [{ start: 0, end: 0.7 }, { start: 5, end: 5.7 }], removed: [{ start: 0.7, end: 5, reason: "silence" }], words };

test("clean footage: nothing to change uses the recording as is", async (t) => {
  const { run, calls } = setup(t);
  const preset = loadPreset("clean");
  preset.audio.cleanAudio = false; preset.finish = { enabled: false };
  const res = await run({ cuts: whole, cutsOn: false, preset });
  assert.equal(calls.length, 0);
  assert.equal(res.videoSrc, "/tmp/take.mp4");
  assert.equal(res.duration, 6);
});

test("clean footage: cuts are applied in one pass to clean.mp4 and the words move to its timeline", async (t) => {
  const { run, calls, workDir } = setup(t);
  const res = await run({ cuts: cut, cutsOn: true });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].segments, cut.segments);
  assert.equal(res.videoSrc, path.join(workDir, "clean.mp4"));
  assert.equal(res.duration, 1.4);
  assert.deepEqual(res.cleanWords.map((w) => [w.text, w.start]), [["Hit", 0.2], ["it", 0.9]]);
});

test("clean footage: mirrored footage is flipped back in the clean pass", async (t) => {
  const { run, calls } = setup(t, { mirrored: true });
  const res = await run({ cuts: whole, cutsOn: false });
  assert.equal(res.mirrored, true);
  assert.equal(calls[0].options.mirror, true);
});

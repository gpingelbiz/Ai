import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { captionsHookStep } from "../src/edit/captions-hook.mjs";
import { loadPreset } from "../src/presets.mjs";

const SPOKEN = "Most coaches set their win bar way too high. So they never feel the win. Pick one number you can hit this week and hit it.";
const cleanWords = SPOKEN.split(" ").map((text, i) => ({ text, start: 0.2 + i * 0.32, end: 0.2 + i * 0.32 + 0.26, prob: 0.99 }));
const cleanMeta = { duration: 9, width: 1080, height: 1920, fps: 30, hasAudio: true, rotation: 0 };

function setup(t, presetName, change = (p) => p) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-captions-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const calls = { faces: 0, hook: 0 };
  const svc = {
    detectFaces: async (video, times) => { calls.faces++; return { frames: times.map((t) => ({ t, faces: [{ x: 0.35, y: 0.16, w: 0.3, h: 0.2 }] })) }; },
    askHook: async () => { calls.hook++; return { hook: "Your win bar is set too high" }; },
    makePremise: async () => null,
    makeTimeLabels: async () => [],
    makeCutout: async () => null,
  };
  const run = ({ opts = {}, review = null } = {}) => captionsHookStep({
    cleanMeta, cleanScenes: null, cleanWords, cuts: { segments: [{ start: 0, end: 9 }] }, dict: {}, duration: 9, name: "t",
    opts, preset: change(loadPreset(presetName)), requestedCredits: [], review, svc, videoSrc: "/tmp/clean.mp4", workDir,
  });
  return { run, calls, workDir };
}

test("captions and hook: caption lines cover the words and a given hook is used as is", async (t) => {
  const { run, calls } = setup(t, "clean", (p) => { p.hook.enabled = true; return p; });
  const res = await run({ opts: { hook: "Lower your win bar" } });
  assert.ok(res.shownGroups.length >= 3);
  assert.equal(res.shownGroups.flatMap((g) => g.words).length, cleanWords.length);
  assert.equal(res.hook.text.replace(/\*/g, ""), "Lower your win bar");
  assert.equal(calls.hook, 0, "a given hook never asks Claude");
  assert.deepEqual(res.zooms, [], "zooms are planned later");
});

test("captions and hook: with no hook given, a complete opening line becomes the hook", async (t) => {
  const { run, calls } = setup(t, "pingel-pro");
  const res = await run();
  assert.match(res.hook.text, /win bar/);
  assert.equal(calls.hook, 0);
  assert.ok(calls.faces >= 1, "the face is measured to keep captions and the hook off it");
  assert.ok(Number.isFinite(res.captionTop));
});

test("captions and hook: the review list is written to review.txt", async (t) => {
  const { run, workDir } = setup(t, "clean");
  await run({ opts: { hook: "Lower your win bar" }, review: { items: [{ start: 1, end: 1.2, text: "bar", other: "car" }], primaryEngine: "elevenlabs", secondEngineName: "faster-whisper" } });
  assert.ok(fs.existsSync(path.join(workDir, "review.txt")));
});

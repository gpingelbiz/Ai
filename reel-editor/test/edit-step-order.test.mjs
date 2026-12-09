import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runEdit, EDIT_STEPS } from "../src/pipeline.mjs";

// The order an edit runs its steps in. A skipped, added or reordered step changes this list and fails the test.
const ORDER = ["setup", "words", "secondOpinion", "wordFix", "cutPlan", "earCheck", "cleanFootage", "freezeCheck", "captionsHook", "cards", "broll", "layout", "audioExtras", "finish"];

const SPOKEN = "Most coaches set their win bar way too high. So they never feel the win. Pick one number you can hit this week and hit it.";
const words = SPOKEN.split(" ").map((text, i) => ({ text, start: 0.5 + i * 0.32, end: 0.5 + i * 0.32 + 0.26, prob: 0.99 }));
const face = (times) => ({ frames: times.map((t) => ({ t, faces: [{ x: 0.35, y: 0.18, w: 0.3, h: 0.2 }] })) });
const services = {
  probe: async () => ({ duration: 9, width: 1080, height: 1920, fps: 30, hasAudio: true, rotation: 0, hdr: false }),
  transcribe: async (input, { out }) => { fs.writeFileSync(out, JSON.stringify({ engine: "elevenlabs", words })); return words; },
  audioEnvelope: async () => ({ step: 0.02, db: [] }), fixWords: async ({ words: w }) => ({ words: w, edits: [] }), hasAlignment: () => false,
  toneMapToSdr: async () => false, studioVoice: async () => null, applyCuts: async () => {}, detectMirrored: async () => false,
  detectFaces: async (v, times) => face(times), makeCutout: async () => null, makeCutoutBroll: async ({ broll }) => ({ broll, events: [] }),
  makePopoutSlams: async () => [], makePremise: async () => null, makeTimeLabels: async () => [], makeStructure: async () => null,
  makeProGraphics: async () => [], makeGraphics: async () => [], makeEvidence: async () => [], makeBroll: async () => [],
  askHook: async () => ({ hook: "Your win bar is set too high" }), restyleBold: async (plan) => ({ plan }), composeProject: (plan, dir) => fs.mkdirSync(dir, { recursive: true }),
  chooseMoods: async () => ({ moods: [], none: true }), measureProLoudness: async () => ({ input_i: "-16" }), measureSfxFile: () => ({ peak: 0 }), run: async () => ({ out: "", err: "" }),
  freezeCheck: async () => ({ verdict: "clean", frozen: [] }),
  hearWindows: async () => ({ words: [], packed: [], duration: 0, engine: "faster-whisper", seconds: 0 }),
};

test("an edit runs its steps in order, each exactly once", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-order-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "take.mp4");
  fs.writeFileSync(input, "not a video");
  const ran = [];
  const steps = Object.fromEntries(Object.entries(EDIT_STEPS).map(([name, fn]) => [name, (...args) => { ran.push(name); return fn(...args); }]));
  const { plan } = await runEdit(input, { preset: "clean", out: path.join(dir, "work"), noRender: true, noVerify: true }, { ...services, steps });
  assert.deepEqual(ran, ORDER);
  assert.ok(plan.captions.length);
});

test("the step list names every step the edit runs", () => {
  assert.deepEqual(Object.keys(EDIT_STEPS), ORDER);
  assert.ok(Object.isFrozen(EDIT_STEPS));
});

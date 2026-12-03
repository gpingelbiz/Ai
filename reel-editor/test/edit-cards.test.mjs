import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { captionsHookStep } from "../src/edit/captions-hook.mjs";
import { cardsStep } from "../src/edit/cards.mjs";
import { loadPreset } from "../src/presets.mjs";

const SPOKEN = "Most coaches set their win bar way too high. So they never feel the win. Pick one number you can hit this week and hit it.";
const cleanWords = SPOKEN.split(" ").map((text, i) => ({ text, start: 0.2 + i * 0.32, end: 0.2 + i * 0.32 + 0.26, prob: 0.99 }));
const cleanMeta = { duration: 9, width: 1080, height: 1920, fps: 30, hasAudio: true, rotation: 0 };

async function setup(t, cards) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-cards-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const calls = { cards: 0 };
  const svc = {
    detectFaces: async (video, times) => ({ frames: times.map((t) => ({ t, faces: [{ x: 0.35, y: 0.16, w: 0.3, h: 0.2 }] })) }),
    makePremise: async () => null, makeTimeLabels: async () => [], makeCutout: async () => null, makeStructure: async () => null,
    makeGraphics: async () => { calls.cards++; return cards; }, makeProGraphics: async () => [], makeEvidence: async () => [],
  };
  const preset = loadPreset("clean");
  preset.hook.enabled = true;
  preset.graphics = { ...preset.graphics, enabled: true };
  const base = { cleanMeta, cleanScenes: null, cleanWords, cuts: { segments: [{ start: 0, end: 9 }] }, dict: {}, duration: 9, opts: { hook: "Your win bar is set too high" }, preset, svc, videoSrc: "/tmp/clean.mp4", workDir };
  const ch = await captionsHookStep({ ...base, name: "t", requestedCredits: [], review: null });
  const run = () => cardsStep({ ...base, ...ch, scriptPath: null, words: cleanWords });
  return { run, calls };
}

test("cards: Claude's cards come back in time order and a card that repeats the hook is dropped", async (t) => {
  const { run, calls } = await setup(t, [
    { type: "headline", text: "Pick one number", start: 6, duration: 1.5 },
    { type: "headline", text: "Your win bar is too high", start: 3, duration: 1.5 },
  ]);
  const res = await run();
  assert.equal(calls.cards, 1);
  assert.deepEqual(res.allCards.map((c) => c.text), ["Pick one number"]);
  assert.deepEqual(res.transientCards.map((c) => c.text), ["Pick one number"]);
  assert.deepEqual(res.evidence, []);
  assert.equal(res.proOn, false);
});

test("cards: no cards leaves the reel without any", async (t) => {
  const { run } = await setup(t, []);
  const res = await run();
  assert.deepEqual(res.allCards, []);
  assert.deepEqual(res.allGraphics.filter((g) => g.type !== "progress"), []);
});

test("cards: the pro look passes a cold-reader review into makeProGraphics, REEL_CARD_READER=0 passes none", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-cards-pro-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const calls = [];
  const svc = {
    detectFaces: async (video, times) => ({ frames: times.map((t) => ({ t, faces: [{ x: 0.35, y: 0.16, w: 0.3, h: 0.2 }] })) }),
    makePremise: async () => null, makeTimeLabels: async () => [], makeCutout: async () => null, makeStructure: async () => null,
    makeGraphics: async () => [], makeEvidence: async () => [],
    makeProGraphics: async (opts) => { calls.push(opts); return []; },
  };
  const preset = loadPreset("pingel-pro");
  preset.hook.enabled = true;
  const base = { cleanMeta, cleanScenes: null, cleanWords, cuts: { segments: [{ start: 0, end: 9 }] }, dict: {}, duration: 9, opts: { hook: "Your win bar is set too high" }, preset, svc, videoSrc: "/tmp/clean.mp4", workDir };
  const ch = await captionsHookStep({ ...base, name: "t", requestedCredits: [], review: null });
  const run = () => cardsStep({ ...base, ...ch, scriptPath: null, words: cleanWords });

  await run();
  assert.equal(calls.length, 1);
  assert.equal(typeof calls[0].review, "function", "the cold reader is wired in by default for the pro look");

  const saved = process.env.REEL_CARD_READER;
  process.env.REEL_CARD_READER = "0";
  try { await run(); } finally { if (saved === undefined) delete process.env.REEL_CARD_READER; else process.env.REEL_CARD_READER = saved; }
  assert.equal(calls.length, 2);
  assert.equal(calls[1].review, undefined, "REEL_CARD_READER=0 passes no review");
});

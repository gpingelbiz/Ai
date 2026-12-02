import test from "node:test";
import assert from "node:assert/strict";
import { brollStep } from "../src/edit/broll.mjs";
import { loadPreset } from "../src/presets.mjs";

const shot = (start, extra = {}) => ({ start, duration: 2, file: `/tmp/b-${start}.png`, line: 1, ...extra });
const card = { type: "headline", text: "Pick one number", start: 6, duration: 1.5 };
const groups = [{ text: "Most coaches set the bar high", start: 0, end: 3, words: [] }, { text: "pick one number", start: 3, end: 9, words: [] }];

function setup(answers, brollSettings = {}) {
  const calls = [];
  const svc = {
    makeBroll: async (args) => { calls.push(args); return answers[calls.length - 1] || []; },
    makeCutoutBroll: async ({ broll }) => ({ broll: broll.map((b) => ({ ...b, cutout: true })), events: ["matted"] }),
  };
  const run = ({ duration = 30, cleanScenes = null } = {}) => brollStep({
    cleanScenes, cta: null, duration, evidence: [], hook: { text: "Your win bar", start: 0, duration: 2.4 }, opts: {},
    preset: (() => { const p = loadPreset("clean"); p.broll = { ...p.broll, enabled: true, engine: "codex", layout: undefined, cardClear: undefined, ...brollSettings }; return p; })(), proGraphics: [], shownGroups: groups, svc,
    tail: 0, transientCards: [card], videoSrc: "/tmp/clean.mp4", workDir: "/tmp/w",
  });
  return { run, calls };
}

test("b-roll: shots come from the engine with the card windows kept clear on a longer reel", async () => {
  const { run, calls } = setup([[shot(12)]]);
  const { broll } = await run();
  assert.deepEqual(broll.map((b) => b.start), [12]);
  assert.deepEqual(calls[0].busy, [card], "the card window is busy");
  assert.equal(calls[0].footage, "/tmp/clean.mp4");
});

test("b-roll: a short reel keeps only evidence busy (the legacy full cutaway rule)", async () => {
  const { run, calls } = setup([[]]);
  await run({ duration: 12 });
  assert.deepEqual(calls[0].busy, []);
});

test("b-roll: Runway placing nothing falls back to Codex stills", async () => {
  const { run, calls } = setup([[], [shot(4)]], { engine: "runway", runwayFallback: "codex" });
  const { broll } = await run();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].settings.engine, "codex");
  assert.equal(calls[1].force, true);
  assert.deepEqual(broll.map((b) => b.start), [4]);
});

test("b-roll: the fallback draws stills the look's own way, and never goes back to Runway", async () => {
  // Clip 6 of the Nov 30 call, 2026-12-01: the Runway timing's animate: true rode into the fallback, the "stills"
  // were sent to Runway again, and the reel came out with no B-roll at all.
  const stills = { engine: "codex", duration: 1.6, max: 2, gap: 6, runwayFallback: "codex" };
  const { run, calls } = setup([[], [shot(4)]], { engine: "runway", runwayFallback: "codex", animate: true, duration: 2.2, max: 3, gap: 5, sfx: false, fallbackSettings: stills });
  await run();
  const used = calls[1].settings;
  assert.equal(used.engine, "codex");
  assert.equal(used.animate, false);
  assert.deepEqual([used.duration, used.max, used.gap], [1.6, 2, 6], "the look's still timing, not the Runway timing");
  assert.equal(used.stillFallback, true);
  // A look with no still settings of its own keeps what it has, still with animate off.
  const plain = setup([[], [shot(4)]], { engine: "runway", runwayFallback: "codex", animate: true, duration: 2.5 });
  await plain.run();
  assert.equal(plain.calls[1].settings.animate, false);
  assert.equal(plain.calls[1].settings.duration, 2.5);
});

test("b-roll: the cutout layout mattes the speaker over each shot", async () => {
  const { run } = setup([[shot(12)]], { layout: "cutout" });
  const { broll } = await run();
  assert.equal(broll[0].cutout, true);
});

test("b-roll: in a stitch, a shot that crosses two scenes is dropped", async () => {
  const { run } = setup([[shot(4), shot(12)]]);
  const { broll } = await run({ cleanScenes: [{ start: 0, end: 5 }, { start: 5, end: 30 }] });
  assert.deepEqual(broll.map((b) => b.start), [12]);
});

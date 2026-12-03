import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { earCheckStep, earScan } from "../src/edit/ear-check.mjs";
import { loadPreset } from "../src/presets.mjs";
import { readJSON, writeJSON } from "../src/util.mjs";

function sampleCuts() {
  return {
    segments: [{ start: 0, end: 3 }, { start: 6, end: 12 }, { start: 15, end: 20 }],
    removed: [{ start: 3, end: 6, reason: "silence" }, { start: 12, end: 12.4, reason: "filler" }, { start: 12.4, end: 15, reason: "silence" }],
    words: [],
    originalDuration: 20,
    keptDuration: 14.6,
  };
}
function sampleWords() {
  return [
    { text: "Hi", start: 2.5, end: 2.9 },
    { text: "So", start: 6.0, end: 6.3 },
    { text: "stuff", start: 11.6, end: 12.0 },
    { text: "um", start: 12.0, end: 12.4, drop: "filler" },
    { text: "okay", start: 15.0, end: 15.3 },
    { text: "longggg", start: 16.5, end: 17.7 },
  ];
}

function setup(t) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-earcheck-"));
  const input = path.join(workDir, "take.mp4");
  fs.writeFileSync(input, "not a real video, only its path and mtime matter here");
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const preset = loadPreset("pingel-brand");
  const run = (opts = {}, svc = {}, meta = { duration: 20, fps: 30, hasAudio: true }, cuts = sampleCuts(), words = sampleWords()) =>
    earCheckStep({ cuts, cutsOn: true, dict: { terms: [] }, input, meta, opts, preset, sourceScenes: null, svc, words, workDir });
  return { run, workDir, input, preset };
}

test("ear check step: skips (cuts unchanged) with REEL_EAR_CHECK=0", async (t) => {
  const { run } = setup(t);
  let called = false;
  const saved = process.env.REEL_EAR_CHECK;
  process.env.REEL_EAR_CHECK = "0";
  try {
    const cuts = sampleCuts(), words = sampleWords();
    const result = await run({}, { hearWindows: async () => { called = true; } }, undefined, cuts, words);
    assert.equal(called, false);
    assert.equal(result.cuts, cuts);
    assert.equal(result.words, words);
  } finally {
    if (saved === undefined) delete process.env.REEL_EAR_CHECK; else process.env.REEL_EAR_CHECK = saved;
  }
});

test("ear check step: skips when the preset's switch is off", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-earcheck-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const input = path.join(workDir, "take.mp4");
  fs.writeFileSync(input, "x");
  let called = false;
  const cuts = sampleCuts(), words = sampleWords();
  const result = await earCheckStep({ cuts, cutsOn: true, dict: { terms: [] }, input, meta: { duration: 20, fps: 30, hasAudio: true }, opts: {}, preset: loadPreset("clean"), sourceScenes: null, svc: { hearWindows: async () => { called = true; } }, words, workDir });
  assert.equal(called, false);
  assert.equal(result.cuts, cuts);
});

test("ear check step: skips when cuts are off or there is no audio", async (t) => {
  const { run } = setup(t);
  let called = false;
  const svc = { hearWindows: async () => { called = true; return { words: [], engine: "faster-whisper", seconds: 0 }; } };
  const cuts = sampleCuts(), words = sampleWords();
  const r1 = await run({}, svc, { duration: 20, fps: 30, hasAudio: true }, cuts, words);
  // cutsOn is true above; now force it off through a second call that passes cutsOn: false directly.
  assert.equal(called, true, "sanity: the happy path above does call hearWindows");
  called = false;
  const { workDir, input } = setup(t);
  const r2 = await earCheckStep({ cuts, cutsOn: false, dict: { terms: [] }, input, meta: { duration: 20, fps: 30, hasAudio: true }, opts: {}, preset: loadPreset("pingel-brand"), sourceScenes: null, svc, words, workDir });
  assert.equal(called, false, "cuts off: never hears anything");
  assert.equal(r2.cuts, cuts);
  const r3 = await run({}, svc, { duration: 20, fps: 30, hasAudio: false }, cuts, words);
  assert.equal(called, false, "no audio: never hears anything");
  assert.equal(r3.cuts, cuts);
  void r1;
});

test("ear check step: skips when there are fewer than two kept pieces and no stretched word", async (t) => {
  const { run } = setup(t);
  let called = false;
  const cuts = { segments: [{ start: 0, end: 9 }], removed: [], words: [] };
  const words = [{ text: "hi", start: 1, end: 1.3 }, { text: "there", start: 1.4, end: 1.7 }];
  const result = await run({}, { hearWindows: async () => { called = true; } }, { duration: 9, fps: 30, hasAudio: true }, cuts, words);
  assert.equal(called, false);
  assert.equal(result.cuts, cuts);
});

test("ear check step: hears the windows, fixes a clipped onset once an isolated re-hearing agrees, and writes earcheck.json and cuts.json", async (t) => {
  const { run, workDir } = setup(t);
  let calls = 0;
  const svc = {
    hearWindows: async (input, windows) => {
      calls++;
      // Both the packed call (several windows) and the isolated re-check (one window) hear the same thing here,
      // so the fix is trusted.
      const idx = windows.findIndex((w) => w.start <= 6 && w.end >= 6);
      return { words: [{ text: "So", start: 5.9, end: 6.3, window: idx }], engine: "faster-whisper", seconds: 1.2 };
    },
  };
  const { cuts } = await run({}, svc);
  assert.equal(calls, 2, "the packed hearing, plus one isolated re-check of the window with a finding");
  assert.ok(Math.abs(cuts.segments[1].start - 5.87) < 0.02, `expected close to 5.87, got ${cuts.segments[1].start}`);
  const saved = readJSON(path.join(workDir, "earcheck.json"));
  assert.equal(saved.engine, "faster-whisper");
  assert.equal(saved.pre.windows, 5);
  assert.equal(saved.pre.fixed.length, 1);
  assert.equal(saved.pre.fixed[0].kind, "clipped-onset");
  assert.equal(saved.pre.flagged.length, 0);
  const savedCuts = readJSON(path.join(workDir, "cuts.json"));
  assert.ok(savedCuts.earFixes?.length === 1);
});

test("ear check step: a finding an isolated re-hearing does not agree with is flagged, not fixed", async (t) => {
  const { run, workDir } = setup(t);
  const svc = {
    hearWindows: async (input, windows) => {
      if (windows.length === 1) return { words: [{ text: "something", start: 20, end: 20.2, window: 0 }], engine: "faster-whisper", seconds: 0.4 }; // disagrees entirely
      const idx = windows.findIndex((w) => w.start <= 6 && w.end >= 6);
      return { words: [{ text: "So", start: 5.9, end: 6.3, window: idx }], engine: "faster-whisper", seconds: 1.2 };
    },
  };
  const { cuts } = await run({}, svc);
  assert.equal(cuts.segments[1].start, 6, "the packed finding alone was not enough to move the edge");
  const saved = readJSON(path.join(workDir, "earcheck.json"));
  assert.equal(saved.pre.fixed.length, 0);
  assert.equal(saved.pre.flagged.length, 1);
  assert.equal(saved.pre.flagged[0].kind, "clipped-onset");
});

test("ear check step: when the isolated re-check itself fails, the packed finding is trusted anyway", async (t) => {
  const { run, workDir } = setup(t);
  const svc = {
    hearWindows: async (input, windows) => {
      if (windows.length === 1) throw new Error("ffmpeg could not cut the isolated window");
      const idx = windows.findIndex((w) => w.start <= 6 && w.end >= 6);
      return { words: [{ text: "So", start: 5.9, end: 6.3, window: idx }], engine: "faster-whisper", seconds: 1.2 };
    },
  };
  const { cuts } = await run({}, svc);
  assert.ok(Math.abs(cuts.segments[1].start - 5.87) < 0.02, "a failed isolated check does not lose a packed fix");
  const saved = readJSON(path.join(workDir, "earcheck.json"));
  assert.equal(saved.pre.fixed.length, 1);
});

test("ear check step: a drawn-out word spanning a short silence cut removes the cut once the isolated hearing agrees", async (t) => {
  const { workDir, input } = setup(t);
  const cuts = { segments: [{ start: 0, end: 3 }, { start: 3.5, end: 20 }], removed: [{ start: 3, end: 3.5, reason: "silence" }], words: [] };
  const words = [{ text: "Hi", start: 2.5, end: 2.9 }, { text: "out", start: 3, end: 3.1, drop: "silence" }, { text: "there", start: 4.0, end: 4.3 }];
  const preset = loadPreset("pingel-brand");
  const svc = {
    hearWindows: async (inp, windows) => {
      // Both the packed hearing and the isolated re-check hear "out" the same way, running clean across the whole
      // 0.5 s gap — a drawn-out word, not a real pause.
      const idx = windows.findIndex((w) => w.start <= 3 && w.end >= 3.5);
      return { words: [{ text: "out", start: 2.9, end: 3.6, window: idx }], engine: "faster-whisper", seconds: 0.6 };
    },
  };
  const { cuts: fixedCuts } = await earCheckStep({ cuts, cutsOn: true, dict: { terms: [] }, input, meta: { duration: 20, fps: 30, hasAudio: true }, opts: {}, preset, sourceScenes: null, svc, words, workDir });
  assert.equal(fixedCuts.segments.length, 1, "the two segments either side of the cut merge into one");
  assert.deepEqual(fixedCuts.segments[0], { start: 0, end: 20 });
  assert.deepEqual(fixedCuts.removed, []);
  const saved = readJSON(path.join(workDir, "earcheck.json"));
  assert.equal(saved.pre.fixed.length, 1);
  assert.equal(saved.pre.fixed[0].kind, "stretched-word");
  assert.equal(saved.pre.flagged.length, 0);
});

test("ear check step: a drawn-out word the isolated hearing only confirms part of falls back to the plain tail nudge", async (t) => {
  const { workDir, input } = setup(t);
  const cuts = { segments: [{ start: 0, end: 3 }, { start: 3.5, end: 20 }], removed: [{ start: 3, end: 3.5, reason: "silence" }], words: [] };
  // The transcript's own "out" ends exactly where the cut starts (3), same shape as the real IMG_3058 data: the
  // drop never reaches past the segment edge, so it cannot block the tail's own fix below.
  const words = [{ text: "Hi", start: 2.5, end: 2.9 }, { text: "out", start: 2.9, end: 3.0, drop: "silence" }, { text: "there", start: 4.0, end: 4.3 }];
  const preset = loadPreset("pingel-brand");
  // This fixture has only one gap, so the packed call and the isolated re-check both get exactly one window;
  // tell them apart by call order (packed first), not by window count.
  let calls = 0;
  const svc = {
    hearWindows: async (inp, windows) => {
      calls++;
      if (calls > 1) return { words: [{ text: "out", start: 2.9, end: 3.2, window: 0 }], engine: "faster-whisper", seconds: 0.3 }; // isolated: only the tail, same as the real IMG_3058 case
      const idx = windows.findIndex((w) => w.start <= 3 && w.end >= 3.5);
      return { words: [{ text: "out", start: 2.9, end: 3.6, window: idx }], engine: "faster-whisper", seconds: 0.6 };
    },
  };
  const { cuts: fixedCuts } = await earCheckStep({ cuts, cutsOn: true, dict: { terms: [] }, input, meta: { duration: 20, fps: 30, hasAudio: true }, opts: {}, preset, sourceScenes: null, svc, words, workDir });
  assert.equal(calls, 2, "the packed hearing, plus one isolated re-check");
  // The merged pair never confirms across the whole gap (the isolated hearing only shows the tail), so the cut
  // itself is left in place — but the tail side, confirmed on its own, still gets the plain per-edge nudge,
  // exactly as it would have before the stretched-word pairing existed.
  assert.equal(fixedCuts.segments.length, 2, "the cut stays; only the left edge moves");
  assert.ok(Math.abs(fixedCuts.segments[0].end - 3.4) < 0.02, `expected the tail nudge close to 3.4, got ${fixedCuts.segments[0].end}`);
  assert.ok(Math.abs(fixedCuts.segments[1].start - 3.5) < 0.02, "the far side is untouched");
  const saved = readJSON(path.join(workDir, "earcheck.json"));
  assert.equal(saved.pre.fixed.length, 1);
  assert.equal(saved.pre.fixed[0].kind, "clipped-tail");
  assert.equal(saved.pre.flagged.length, 2, "the unconfirmed onset and the unconfirmed stretched-word note both survive");
  assert.deepEqual(saved.pre.flagged.map((f) => f.kind).sort(), ["clipped-onset", "stretched-word"]);
});

test("ear check step: the cache means the engine is asked only once across two runs on the same source", async (t) => {
  const { run, workDir, input } = setup(t);
  let calls = 0;
  const svc = { hearWindows: async () => { calls++; return { words: [], engine: "faster-whisper", seconds: 0.4 }; } };
  await run({}, svc);
  assert.equal(calls, 1);
  assert.ok(fs.existsSync(path.join(workDir, "ear-heard.json")));
  // A second run against the very same source, cuts and words asks nothing new.
  await run({}, svc);
  assert.equal(calls, 1, "the cache was reused instead of hearing the windows again");
});

test("ear check step: never throws — a failing engine becomes a warning and the cuts stay as they were", async (t) => {
  const { run } = setup(t);
  const cuts = sampleCuts(), words = sampleWords();
  const result = await run({}, { hearWindows: async () => { throw new Error("whisper-cli exploded"); } }, undefined, cuts, words);
  assert.equal(result.cuts, cuts);
  assert.equal(result.words, words);
});

// ---- earScan --------------------------------------------------------------------------------------------------

function scanSetup(t) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-earscan-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  return workDir;
}

test("earScan: nothing saved yet (no earcheck.json) reports nothing and never throws", async (t) => {
  const workDir = scanSetup(t);
  const result = await earScan(workDir, path.join(workDir, "out.mp4"));
  assert.deepEqual(result, { candidates: 0, confirmed: 0, seconds: 0 });
});

test("earScan: re-hears a flagged candidate alone and confirms it when the isolated hearing agrees", async (t) => {
  const workDir = scanSetup(t);
  writeJSON(path.join(workDir, "earcheck.json"), { engine: "faster-whisper", pre: { windows: 1, seconds: 0.5, fixed: [], flagged: [{ kind: "cut-word", at: 4, text: "extra" }] } });
  writeJSON(path.join(workDir, "cuts.json"), { segments: [{ start: 0, end: 20 }], removed: [] });
  writeJSON(path.join(workDir, "plan.json"), { words: [], style: {} });
  let seenWindow = null;
  const deps = { hearWindows: async (video, windows) => { seenWindow = windows[0]; return { words: [{ text: "extra", start: 4.0, end: 4.3 }], engine: "faster-whisper", seconds: 0.8 }; } };
  const result = await earScan(workDir, path.join(workDir, "out.mp4"), deps);
  assert.equal(result.candidates, 1);
  assert.equal(result.confirmed, 1);
  assert.ok(Math.abs(seenWindow.start - 2.5) < 0.01 && Math.abs(seenWindow.end - 5.5) < 0.01, "a 3 s isolated window around the join");
  const saved = readJSON(path.join(workDir, "earcheck.json"));
  assert.equal(saved.post.confirmed, 1);
  assert.equal(saved.post.confirmedItems.length, 1);
});

test("earScan: re-checks a merged retake it already cut out, and a repeat is gone when the isolated hearing agrees it is", async (t) => {
  const workDir = scanSetup(t);
  writeJSON(path.join(workDir, "earcheck.json"), { engine: "faster-whisper", pre: { windows: 1, seconds: 0.5, fixed: [{ kind: "merged-retake", at: 10, span: { start: 10.1, end: 10.3 }, heard: "the the average" }], flagged: [] } });
  writeJSON(path.join(workDir, "cuts.json"), { segments: [{ start: 0, end: 10.1 }, { start: 10.3, end: 20 }], removed: [{ start: 10.1, end: 10.3, reason: "ear-retake" }] });
  writeJSON(path.join(workDir, "plan.json"), { words: [], style: {} });
  const deps = { hearWindows: async () => ({ words: [{ text: "average", start: 10.0, end: 11.5 }], engine: "faster-whisper", seconds: 0.5 }) };
  const result = await earScan(workDir, path.join(workDir, "out.mp4"), deps);
  assert.equal(result.candidates, 1);
  assert.equal(result.confirmed, 0, "a clean single word is not a restart, so the repeat did not survive");
});

test("earScan: nothing to re-check (everything was fixed outright) reports zero candidates", async (t) => {
  const workDir = scanSetup(t);
  writeJSON(path.join(workDir, "earcheck.json"), { engine: "faster-whisper", pre: { windows: 1, seconds: 0.2, fixed: [{ kind: "clipped-onset", at: 6 }], flagged: [] } });
  writeJSON(path.join(workDir, "cuts.json"), { segments: [{ start: 0, end: 20 }], removed: [] });
  writeJSON(path.join(workDir, "plan.json"), { words: [], style: {} });
  const result = await earScan(workDir, path.join(workDir, "out.mp4"), { hearWindows: async () => { throw new Error("should not be called"); } });
  assert.deepEqual(result, { candidates: 0, confirmed: 0, seconds: 0 });
});

test("earScan: never throws, even when the isolated hearing fails", async (t) => {
  const workDir = scanSetup(t);
  writeJSON(path.join(workDir, "earcheck.json"), { engine: "faster-whisper", pre: { windows: 1, seconds: 0.5, fixed: [], flagged: [{ kind: "cut-word", at: 4, text: "extra" }] } });
  writeJSON(path.join(workDir, "cuts.json"), { segments: [{ start: 0, end: 20 }], removed: [] });
  writeJSON(path.join(workDir, "plan.json"), { words: [], style: {} });
  const result = await earScan(workDir, path.join(workDir, "out.mp4"), { hearWindows: async () => { throw new Error("ffmpeg missing"); } });
  assert.equal(result.candidates, 1);
  assert.equal(result.confirmed, 0);
});

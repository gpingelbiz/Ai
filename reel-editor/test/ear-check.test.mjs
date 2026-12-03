import test from "node:test";
import assert from "node:assert/strict";
import { earWindows, earFindings, applyEarFixes, reconcileFindings, confirm, scanRender, earProblems } from "../src/ear-check.mjs";

// ---- earWindows -----------------------------------------------------------------------------------------------

function sampleCuts() {
  return {
    segments: [{ start: 0, end: 3 }, { start: 6, end: 12 }, { start: 15, end: 20 }],
    removed: [{ start: 3, end: 6, reason: "silence" }, { start: 12, end: 12.4, reason: "filler" }, { start: 12.4, end: 15, reason: "silence" }],
  };
}
function sampleWords() {
  return [
    { text: "Hi", start: 2.5, end: 2.9 },
    { text: "So", start: 6.0, end: 6.3 },
    { text: "stuff", start: 11.6, end: 12.0 },
    { text: "um", start: 12.0, end: 12.4, drop: "filler" },
    { text: "okay", start: 15.0, end: 15.3 },
    { text: "longggg", start: 16.5, end: 17.7 }, // a stretched word, 1.2 s
  ];
}

test("earWindows: one merged window per inner cut edge, plus one for the stretched word, in time order", () => {
  const windows = earWindows(sampleCuts(), sampleWords(), 20, { window: 1.2, stretchedWord: 1.0, maxWindows: 24, maxSeconds: 60 });
  assert.equal(windows.length, 5);
  assert.deepEqual(windows.map((w) => w.kind), ["edge", "edge", "edge", "edge", "stretch"]);
  assert.deepEqual(windows.map((w) => [w.start, w.end]), [[1.8, 4.2], [4.8, 7.2], [10.8, 13.6], [13.8, 16.2], [16.5, 17.7]]);
  // The filler (forced) and the silence right after it (12.4) share one merged window, because the two ±1.2 s
  // spans around 12 and 12.4 overlap.
  const mid = windows[2];
  assert.ok(mid.start <= 12 - 1.2 + 0.001 && mid.end >= 12.4 + 1.2 - 0.001);
});

test("earWindows: forced cuts come first, then an edge near a transcript word, then stretched words", () => {
  const windows = earWindows(sampleCuts(), sampleWords(), 20, { window: 1.2, stretchedWord: 1.0, maxWindows: 1, maxSeconds: 60 });
  assert.equal(windows.length, 1);
  assert.ok(windows[0].start <= 12 && windows[0].end >= 12, "the single kept window covers the forced (filler) cut");
});

test("earWindows: a window is clipped to a stitch scene boundary and never crosses it", () => {
  const windows = earWindows(sampleCuts(), sampleWords(), 20, { window: 1.2, stretchedWord: 1.0, sceneBoundaries: [2.5] });
  const first = windows.find((w) => w.start >= 2.4 && w.start <= 2.6);
  assert.ok(first, "a window starts right at the boundary instead of reaching across it");
  assert.ok(windows.every((w) => !(w.start < 2.5 && w.end > 2.5)), "no window straddles the boundary");
});

test("earWindows: at most settings.maxSeconds of window audio is kept", () => {
  const windows = earWindows(sampleCuts(), sampleWords(), 20, { window: 1.2, stretchedWord: 1.0, maxSeconds: 3 });
  const total = windows.reduce((a, w) => a + (w.end - w.start), 0);
  assert.ok(total <= 3 + 1e-6, `${total}s of windows exceeds the 3 s cap`);
});

// ---- earFindings ------------------------------------------------------------------------------------------------

test("earFindings: clipped-onset — a heard word's sound starts before the cut resumes", () => {
  const windows = [{ start: 4.8, end: 7.2, kind: "edge" }];
  const heard = [{ text: "So", start: 5.9, end: 6.3, window: 0 }];
  const words = [{ text: "So", start: 6.0, end: 6.3 }];
  const cuts = { removed: [{ start: 3, end: 6, reason: "silence" }] };
  const findings = earFindings(windows, heard, words, cuts);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "clipped-onset");
  assert.equal(findings[0].at, 6);
  assert.equal(findings[0].heardStart, 5.9);
  assert.equal(findings[0].heardEnd, 6.3);
});

test("earFindings: clipped-tail — a heard word's sound keeps going past where the kept footage ends", () => {
  const windows = [{ start: 1.8, end: 4.2, kind: "edge" }];
  const heard = [{ text: "Hi", start: 2.7, end: 3.2, window: 0 }];
  const words = [{ text: "Hi", start: 2.5, end: 2.9 }];
  const cuts = { removed: [{ start: 3, end: 6, reason: "silence" }] };
  const findings = earFindings(windows, heard, words, cuts);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "clipped-tail");
  assert.equal(findings[0].at, 3);
});

test("earFindings: cut-word — a real word inside the cut the transcript never had", () => {
  const windows = [{ start: 3.5, end: 5.5, kind: "edge" }];
  const heard = [{ text: "extra", start: 4.0, end: 4.3, window: 0 }];
  const words = [];
  const cuts = { removed: [{ start: 3, end: 6, reason: "silence" }] };
  const findings = earFindings(windows, heard, words, cuts);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "cut-word");
  assert.equal(findings[0].text, "extra");
});

test("earFindings: caption-missing — heard inside kept footage, missing from the transcript", () => {
  const windows = [{ start: 6.0, end: 8.0, kind: "edge" }];
  const heard = [{ text: "extra", start: 6.5, end: 6.8, window: 0 }];
  const words = [];
  const cuts = { removed: [] };
  const findings = earFindings(windows, heard, words, cuts);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].kind, "caption-missing");
});

test("earFindings: merged-retake — findBadTakes on the heard words finds a restart the transcript never showed", () => {
  const windows = [{ start: 9.5, end: 12.5, kind: "stretch", word: { start: 10, end: 12 } }];
  const heard = [
    { text: "the", start: 10.1, end: 10.3, window: 0 },
    { text: "the", start: 10.3, end: 10.5, window: 0 },
    { text: "average", start: 10.5, end: 11.8, window: 0 },
  ];
  const words = [{ text: "average", start: 10, end: 12 }];
  const findings = earFindings(windows, heard, words, { removed: [] });
  const retake = findings.find((f) => f.kind === "merged-retake");
  assert.ok(retake);
  assert.equal(retake.at, 10);
  // findBadTakes drops the earlier, abandoned "the" and keeps the later one as real content; the span to cut is
  // only the abandoned word.
  assert.deepEqual(retake.span, { start: 10.1, end: 10.3 });
});

test("earFindings: a heard word within 0.05 s of its own window's edge is ignored", () => {
  const windows = [{ start: 6.0, end: 8.0, kind: "edge" }];
  const heard = [{ text: "edge", start: 6.02, end: 6.3, window: 0 }, { text: "fine", start: 6.5, end: 6.8, window: 0 }];
  const words = [];
  const findings = earFindings(windows, heard, words, { removed: [] });
  assert.deepEqual(findings.map((f) => f.text), ["fine"]);
});

// ---- applyEarFixes ----------------------------------------------------------------------------------------------

test("applyEarFixes: a clipped-onset moves the edge outward, no further than needed", () => {
  const cuts = { segments: [{ start: 0, end: 3 }, { start: 6, end: 20 }], removed: [{ start: 3, end: 6, reason: "silence" }], words: [] };
  const finding = { kind: "clipped-onset", at: 6, cut: { start: 3, end: 6, reason: "silence" }, heardStart: 5.9, heardEnd: 6.3 };
  const { cuts: fixed, fixed: fx, flagged } = applyEarFixes(cuts, [finding], [], 20, []);
  assert.equal(fx.length, 1);
  assert.equal(flagged.length, 0);
  assert.ok(Math.abs(fixed.segments[1].start - 5.87) < 0.02, `expected close to 5.87, got ${fixed.segments[1].start}`);
});

test("applyEarFixes: the outward move never exceeds maxMove (0.4 s)", () => {
  const cuts = { segments: [{ start: 0, end: 3 }, { start: 6, end: 20 }], removed: [{ start: 3, end: 6, reason: "silence" }], words: [] };
  const finding = { kind: "clipped-onset", at: 6, cut: { start: 3, end: 6, reason: "silence" }, heardStart: 5.3, heardEnd: 6.3 };
  const { cuts: fixed } = applyEarFixes(cuts, [finding], [], 20, []);
  assert.ok(Math.abs(fixed.segments[1].start - 5.6) < 0.02, `expected the 0.4 s cap (5.6), got ${fixed.segments[1].start}`);
});

test("applyEarFixes: a dropped word in the way is never crossed — flagged, not fixed", () => {
  const cuts = { segments: [{ start: 0, end: 3 }, { start: 6, end: 20 }], removed: [{ start: 3, end: 6, reason: "silence" }], words: [] };
  const finding = { kind: "clipped-onset", at: 6, cut: { start: 3, end: 6, reason: "silence" }, heardStart: 5.3, heardEnd: 6.3 };
  const words = [{ text: "um", start: 5.5, end: 5.9, drop: "filler" }];
  const { fixed: fx, flagged } = applyEarFixes(cuts, [finding], words, 20, []);
  assert.equal(fx.length, 0);
  assert.equal(flagged.length, 1);
});

test("applyEarFixes: a clipped-tail moves the edge outward on the other side", () => {
  const cuts = { segments: [{ start: 0, end: 3 }, { start: 6, end: 20 }], removed: [{ start: 3, end: 6, reason: "silence" }], words: [] };
  const finding = { kind: "clipped-tail", at: 3, cut: { start: 3, end: 6, reason: "silence" }, heardStart: 2.8, heardEnd: 3.3 };
  const { cuts: fixed, fixed: fx } = applyEarFixes(cuts, [finding], [], 20, []);
  assert.equal(fx.length, 1);
  assert.ok(Math.abs(fixed.segments[0].end - 3.36) < 0.02, `expected close to 3.36, got ${fixed.segments[0].end}`);
});

test("applyEarFixes: a merged retake away from its window's edges is cut out and its words marked", () => {
  const cuts = { segments: [{ start: 0, end: 20 }], removed: [], words: [{ text: "the", start: 10.1, end: 10.3 }, { text: "the", start: 10.3, end: 10.5 }, { text: "average", start: 10.5, end: 11.8 }] };
  const finding = { kind: "merged-retake", at: 10, span: { start: 10.1, end: 10.5 } };
  const { cuts: fixed, fixed: fx, flagged } = applyEarFixes(cuts, [finding], cuts.words, 20, []);
  assert.equal(fx.length, 1);
  assert.equal(flagged.length, 0);
  assert.equal(fixed.segments.length, 2);
  assert.ok(Math.abs(fixed.segments[0].end - 10.1) < 0.02);
  assert.ok(Math.abs(fixed.segments[1].start - 10.5) < 0.02);
  const marked = fixed.words.filter((w) => w.drop === "ear-retake");
  assert.equal(marked.length, 2);
});

test("applyEarFixes: cut-word and caption-missing are always flagged, never fixed", () => {
  const cuts = { segments: [{ start: 0, end: 20 }], removed: [], words: [] };
  const findings = [{ kind: "cut-word", at: 5, text: "extra" }, { kind: "caption-missing", at: 10, text: "other" }];
  const { fixed: fx, flagged } = applyEarFixes(cuts, findings, [], 20, []);
  assert.equal(fx.length, 0);
  assert.equal(flagged.length, 2);
});

// ---- reconcileFindings --------------------------------------------------------------------------------------------

test("reconcileFindings: only a finding an isolated hearing of its own window reproduces survives", () => {
  const findings = [{ kind: "clipped-onset", at: 6, window: 1 }, { kind: "cut-word", at: 4, text: "extra", window: 0 }];
  const isolated = { 1: [{ kind: "clipped-onset", at: 6.1 }], 0: [{ kind: "caption-missing", at: 4 }] };
  const kept = reconcileFindings(findings, isolated);
  assert.deepEqual(kept, [findings[0]]);
});

test("reconcileFindings: a window with no isolated check at all trusts the packed finding", () => {
  const findings = [{ kind: "cut-word", at: 4, window: 2 }];
  assert.deepEqual(reconcileFindings(findings, {}), findings);
  assert.deepEqual(reconcileFindings(findings, new Map()), findings);
});

// ---- confirm / scanRender ----------------------------------------------------------------------------------------

test("confirm: clipped-onset/tail only count when the isolated hearing still straddles the join", () => {
  assert.equal(confirm({ kind: "clipped-onset", at: 6 }, [{ start: 5.9, end: 6.3 }], []), true);
  assert.equal(confirm({ kind: "clipped-onset", at: 6 }, [{ start: 6.0, end: 6.3 }], []), false);
});

test("confirm: merged-retake only counts when the isolated hearing still looks like a restart", () => {
  const stillRetake = [{ text: "the", start: 10.1, end: 10.3 }, { text: "the", start: 10.3, end: 10.5 }, { text: "average", start: 10.5, end: 11.8 }];
  const clean = [{ text: "average", start: 10.1, end: 11.8 }];
  assert.equal(confirm({ kind: "merged-retake", at: 10.3 }, stillRetake, []), true);
  assert.equal(confirm({ kind: "merged-retake", at: 10.3 }, clean, []), false);
});

test("confirm: cut-word/caption-missing only count when the word is heard again and still missing nearby", () => {
  const cand = { kind: "cut-word", at: 4, text: "extra" };
  assert.equal(confirm(cand, [{ text: "extra", start: 4.0, end: 4.3 }], []), true, "heard again, still nowhere in the transcript");
  assert.equal(confirm(cand, [{ text: "extra", start: 4.0, end: 4.3 }], [{ text: "extra", start: 4.1, end: 4.4 }]), false, "the transcript has it after all");
  assert.equal(confirm(cand, [{ text: "something-else", start: 4.0, end: 4.3 }], []), false, "not heard again at all");
});

test("scanRender: counts every candidate, confirms only the ones the isolated hearing agrees with", () => {
  const flagged = [{ kind: "clipped-onset", at: 6 }, { kind: "cut-word", at: 4, text: "extra" }];
  const isolated = [
    { candidate: flagged[0], words: [{ start: 5.9, end: 6.3 }], seconds: 1.1 },
    { candidate: flagged[1], words: [{ text: "something-else", start: 4.0, end: 4.3 }], seconds: 0.9 },
  ];
  const result = scanRender(flagged, isolated, []);
  assert.equal(result.candidates, 2);
  assert.equal(result.confirmed, 1);
  assert.deepEqual(result.confirmedItems, [flagged[0]]);
  assert.ok(Math.abs(result.seconds - 2.0) < 1e-9);
});

// ---- earProblems --------------------------------------------------------------------------------------------

test("earProblems: a confirmed repeat holds and carries a cutSource for the retry", () => {
  const earcheck = { post: { candidates: 1, confirmedItems: [{ kind: "merged-retake", at: 10.3, span: { start: 10.1, end: 10.5 }, heard: "the the average" }] } };
  const problems = earProblems(earcheck);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].code, "ear-retake");
  assert.equal(problems[0].level, "hold");
  assert.deepEqual(problems[0].cutSource, { start: 10.1, end: 10.5 });
});

test("earProblems: a confirmed missing number or negation holds; a confirmed missing ordinary word is a note", () => {
  const holdsOn = (text, at) => earProblems({ post: { candidates: 1, confirmedItems: [{ kind: "cut-word", at, text }] } })[0];
  assert.equal(holdsOn("5", 20).level, "hold", "a number");
  assert.equal(holdsOn("not", 20).level, "hold", "a negation");
  assert.equal(holdsOn("hi", 1.5).level, "hold", "in the first 3 s");
  assert.equal(holdsOn("basically", 20).level, "note", "an ordinary word, well past the start");
});

test("earProblems: an unconfirmed candidate is a note, not a hold", () => {
  const problems = earProblems({ post: { candidates: 3, confirmedItems: [] } });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].level, "note");
  assert.match(problems[0].message, /3 ear-check candidates/);
});

test("earProblems: nothing saved yet means nothing to report", () => {
  assert.deepEqual(earProblems(null), []);
  assert.deepEqual(earProblems({}), []);
});

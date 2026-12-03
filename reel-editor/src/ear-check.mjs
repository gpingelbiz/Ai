import { tokens, alignTokens } from "./engine-trial.mjs";
import { findBadTakes, removeRanges, snapSegments } from "./cuts.mjs";

/**
 * The ear check: hear a short window around every cut edge and every stretched word (src/hear-windows.mjs builds
 * and hears them), then line the heard words up against the main transcript to find what a cut might clip or hide.
 * Pure logic only — no file or process work lives here, so every function here is given plain data and returns
 * plain data; src/edit/ear-check.mjs does the file and process work around it.
 *
 * The method — ground-truth a cut boundary with a short, isolated re-transcription instead of trusting a full-pass
 * engine's own timing, because a full pass can drift seconds and collapse a repeated line into one on retake-heavy
 * or noisy footage — is `louisedesadeleer/cut-video`'s (MIT, commit a5a87a6). See src/CUT-VIDEO-LICENSE.md.
 */

const r3 = (v) => Math.round(v * 1000) / 1000;
// A heard word this close to its own window's edge is ambiguous (the window itself may have clipped it); ignored.
const EDGE_IGNORE = 0.05;
const NEGATIONS = new Set(["not", "no", "never", "dont", "cant", "wont", "isnt"]);
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9']/g, "");

/**
 * Candidate windows: one span of +/-settings.window around each end of every inner cut edge -- every
 * cuts.removed entry that neither opens nor closes the recording, so there is kept footage on both sides of it --
 * plus one per kept word in words at least settings.stretchedWord long (a hidden pause or a whole collapsed
 * retake, the cut-video smoke alarm). A span is clipped to the clip's own edges and to a stitch scene boundary
 * (settings.sceneBoundaries) first; two spans left overlapping by that (a short gap puts both its edges' spans
 * within reach of each other) are merged into one. At most settings.maxWindows windows and settings.maxSeconds of
 * window audio survive, forced cuts kept first, then an edge a transcript word sits within 0.15 s of, then
 * stretched words.
 */
export function earWindows(cuts, words, duration, settings = {}) {
  const { window = 1.2, maxWindows = 24, maxSeconds = 60, stretchedWord = 1.0, sceneBoundaries = [] } = settings;
  const kept = (words || []).filter((w) => !w.drop);
  const nearCut = (t) => kept.some((w) => Math.abs(w.start - t) <= 0.15 || Math.abs(w.end - t) <= 0.15);
  const removed = (cuts?.removed || []).filter((r) => r.start > 1e-6 && r.end < duration - 1e-6);
  const bounds = (t) => {
    let lo = 0, hi = duration;
    for (const b of sceneBoundaries || []) { if (b <= t && b > lo) lo = b; if (b >= t && b < hi) hi = b; }
    return [lo, hi];
  };

  const points = [];
  for (const r of removed) {
    const forced = r.reason !== "silence" && r.reason !== "dead-air";
    for (const at of [r.start, r.end]) {
      const tier = forced ? 0 : nearCut(at) ? 1 : 3;
      const [lo, hi] = bounds(at);
      const start = Math.max(lo, r3(at - window)), end = Math.min(hi, r3(at + window));
      if (end > start) points.push({ start, end, tier, kind: "edge" });
    }
  }
  points.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const p of points) {
    const last = merged[merged.length - 1];
    if (last && p.start <= last.end) { last.end = Math.max(last.end, p.end); last.tier = Math.min(last.tier, p.tier); }
    else merged.push({ ...p });
  }
  for (const w of kept) {
    if (w.end - w.start < stretchedWord) continue;
    const [lo, hi] = bounds(w.start);
    const start = Math.max(lo, w.start), end = Math.min(hi, w.end);
    if (!(end > start)) continue;
    if (merged.some((m) => m.kind === "edge" && start >= m.start - 1e-6 && end <= m.end + 1e-6)) continue;
    merged.push({ start, end, tier: 2, kind: "stretch", word: w });
  }
  const candidates = merged.sort((a, b) => a.tier - b.tier || a.start - b.start);
  const out = [];
  let seconds = 0;
  for (const c of candidates) {
    if (out.length >= maxWindows) break;
    const len = r3(c.end - c.start);
    if (out.length && seconds + len > maxSeconds) continue;
    out.push(c);
    seconds = r3(seconds + len);
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Heard words (already mapped back to source time by `unpackWords`) against the main transcript, one window at a
 * time. Heard words within `EDGE_IGNORE` of their own window's edge are dropped first — the window itself may have
 * clipped them. Six kinds come out:
 * - `clipped-onset` / `clipped-tail`: a heard word's sound crosses a cut edge, so the render will clip its start or
 *   end (`heardStart`/`heardEnd` carry the real span; `cut` is the exact `cuts.removed` entry it crosses).
 * - `stretched-word`: the same heard word sits on both sides of one short (≤1.2 s) silence or breath cut — a
 *   drawn-out word ("coming ouuut of the trees") the silence cutter split down the middle, not a real gap. Added
 *   alongside the `clipped-onset`/`clipped-tail` pair it is built from (not instead of them), so `applyEarFixes`
 *   can remove the whole cut when the pair confirms as one, or fall back to nudging either edge on its own when it
 *   does not; `heardStart`/`heardEnd` cover the whole heard span, `cut` the entry to remove outright.
 * - `cut-word`: a heard word that sits entirely inside a cut and has no match anywhere in the main transcript's
 *   words over that window — a real word the cut would remove that was never on the page.
 * - `caption-missing`: a heard word inside kept footage with no match in the main transcript over that window.
 * - `merged-retake`: inside a stretched-word window, `findBadTakes` on the heard words finds a restart the main
 *   transcript (one long "word") never showed; `span` is the abandoned take's heard extent.
 */
export function earFindings(windows, heard, words, cuts) {
  const removed = cuts?.removed || [];
  const findings = [];
  (windows || []).forEach((win, i) => {
    const h = (heard || [])
      .filter((w) => w.window === i)
      .filter((w) => w.start - win.start > EDGE_IGNORE && win.end - w.end > EDGE_IGNORE)
      .sort((a, b) => a.start - b.start);
    if (!h.length) return;
    if (win.kind === "stretch") {
      const drop = findBadTakes(h);
      if (drop.some(Boolean)) {
        const first = drop.findIndex(Boolean);
        const last = drop.length - 1 - [...drop].reverse().findIndex(Boolean);
        findings.push({ kind: "merged-retake", at: r3(win.word.start), window: i, heard: h.map((w) => w.text).join(" "), span: { start: h[first].start, end: h[last].end } });
      }
    }
    const ref = (words || []).filter((w) => w.end > win.start && w.start < win.end).sort((a, b) => a.start - b.start);
    const refTok = tokens(ref), hypTok = tokens(h);
    const al = refTok.length && hypTok.length ? alignTokens(refTok, hypTok) : null;
    const matched = new Set((al?.pairs || []).map(([, j]) => j));
    hypTok.forEach((tok, j) => {
      const inGap = removed.find((r) => tok.start < r.end - 1e-6 && tok.end > r.start + 1e-6);
      if (inGap) {
        if (tok.start < inGap.end && tok.end > inGap.end) findings.push({ kind: "clipped-onset", at: r3(inGap.end), window: i, text: tok.raw, cut: inGap, heardStart: r3(tok.start), heardEnd: r3(tok.end) });
        if (tok.start < inGap.start && tok.end > inGap.start) findings.push({ kind: "clipped-tail", at: r3(inGap.start), window: i, text: tok.raw, cut: inGap, heardStart: r3(tok.start), heardEnd: r3(tok.end) });
        const fully = tok.start >= inGap.start - 1e-6 && tok.end <= inGap.end + 1e-6;
        if (fully && !matched.has(j)) findings.push({ kind: "cut-word", at: r3(tok.start), window: i, text: tok.raw, cut: inGap });
      } else if (!matched.has(j)) {
        findings.push({ kind: "caption-missing", at: r3(tok.start), window: i, text: tok.raw });
      }
    });
  });
  return pairStretchedWords(findings);
}

/**
 * A drawn-out word can straddle a short silence cut: the same word heard as a clipped tail on one side and a
 * clipped onset on the other. When the cut is a plain pause (≤1.2 s, reason "silence" or "breath" — never a
 * retake or false-start cut) and both sides name the same word, one `stretched-word` finding is added for the
 * pair — the original `clipped-onset`/`clipped-tail` findings stay too, so a cut whose full span cannot be
 * confirmed still falls back to fixing either edge on its own, exactly as it would without the pairing
 * (`applyEarFixes` tries `stretched-word` first). At most one pairing per cut (a cut has one join).
 */
function pairStretchedWords(findings) {
  const byCut = new Map();
  for (const f of findings) {
    if (f.kind !== "clipped-tail" && f.kind !== "clipped-onset") continue;
    if (!byCut.has(f.cut)) byCut.set(f.cut, []);
    byCut.get(f.cut).push(f);
  }
  const stretched = [];
  for (const [cut, list] of byCut) {
    if (cut.end - cut.start > 1.2 || (cut.reason !== "silence" && cut.reason !== "breath")) continue;
    const tails = list.filter((f) => f.kind === "clipped-tail");
    const onsets = list.filter((f) => f.kind === "clipped-onset");
    const used = new Set();
    for (const tail of tails) {
      const onset = onsets.find((o) => !used.has(o) && norm(o.text) === norm(tail.text));
      if (!onset) continue;
      used.add(onset);
      stretched.push({
        kind: "stretched-word", at: r3((cut.start + cut.end) / 2), window: tail.window, text: tail.text, cut,
        heardStart: r3(Math.min(tail.heardStart, onset.heardStart)), heardEnd: r3(Math.max(tail.heardEnd, onset.heardEnd)),
      });
      break; // one pairing per cut is enough; a cut only has one join
    }
  }
  return [...findings, ...stretched];
}

/**
 * Packed windows can mishear a word the isolated window next to it would have heard clean (measured on 5 real
 * stutter-cut edges from `~/Reels/videos/img-3058-runway-v2`: only 60% word agreement against a single isolated
 * hearing of the same 5 edges, two of the five barely agreeing at all). So a finding is only trusted enough to
 * auto-fix once an isolated re-hearing of its own window reproduces it (same kind, `at` within `tolerance`);
 * `isolatedByWindow` is a window index -> that window's isolated findings (or `null`/absent when the isolated
 * hearing itself could not be done, in which case the packed finding is trusted rather than lost).
 */
export function reconcileFindings(findings, isolatedByWindow, { tolerance = 0.2 } = {}) {
  const get = (idx) => (isolatedByWindow instanceof Map ? isolatedByWindow.get(idx) : isolatedByWindow?.[idx]);
  return (findings || []).filter((f) => {
    const iso = get(f.window);
    if (iso == null) return true;
    return iso.some((g) => g.kind === f.kind && Math.abs((g.at ?? 0) - (f.at ?? 0)) <= tolerance);
  });
}

/**
 * Apply what can be fixed outright; flag the rest.
 * - `clipped-onset` / `clipped-tail` only move the segment edge that the crossed `cuts.removed` entry sits flush
 *   against (so an inner removed entry sandwiched between others, which touches no real video cut, is only
 *   flagged), outward by at most `maxMove`, bounded so it never crosses a neighbouring kept segment, a dropped
 *   word, another heard word, or (via the caller's clipped `words`/`heard`) a scene boundary.
 * - `merged-retake` is cut out with `removeRanges(..., "ear-retake")` only (its heard span, by construction, is
 *   already away from its window's edges — the same `EDGE_IGNORE` filter `earFindings` applied).
 * - `stretched-word` is tried first, before any other finding: it removes the whole cut (merging the two
 *   segments it sits between) instead of nudging either edge, but only when the cut sits flush between two kept
 *   segments with nothing else between them and does not reach across a `sceneBoundaries` entry. When it is not
 *   fixed (not reconciled, or the cut does not sit flush), it is flagged — and the `clipped-onset`/`clipped-tail`
 *   findings for the very same join, if they came through reconciled too, still get their own chance right after,
 *   each nudging its own edge independently, exactly as if the pairing had never run.
 * - Everything else (`cut-word`, `caption-missing`, an unfixable onset/tail) is flagged, not fixed.
 * Segment edges are re-snapped to frames and the words a merged-retake fix removed are marked `drop: "ear-retake"`
 * in the returned `cuts.words` (a stretched-word fix drops no word — it keeps the one it was about to clip).
 */
export function applyEarFixes(cuts, findings, words, duration, heard = [], { fps = 30, maxMove = 0.4, onsetPad = 0.03, tailPad = 0.06, sceneBoundaries = [] } = {}) {
  const segs = (cuts.segments || []).map((s) => ({ ...s }));
  const fixed = [], flagged = [], retakeSpans = [], stretchedCuts = [];
  const otherHeard = (exceptStart, exceptEnd) => (heard || []).filter((w) => !(Math.abs(w.start - exceptStart) < 1e-3 && Math.abs(w.end - exceptEnd) < 1e-3));
  // stretched-word first: a cut it resolves outright should never also be nudged as a leftover onset/tail.
  const ordered = [...(findings || []).filter((f) => f.kind === "stretched-word"), ...(findings || []).filter((f) => f.kind !== "stretched-word")];

  for (const f of ordered) {
    if (f.kind === "stretched-word") {
      const i = segs.findIndex((s) => Math.abs(s.end - f.cut.start) < 1e-3);
      const next = i >= 0 ? segs[i + 1] : null;
      const crossesBoundary = sceneBoundaries.some((b) => b > f.cut.start + 1e-6 && b < f.cut.end - 1e-6);
      if (i < 0 || !next || Math.abs(next.start - f.cut.end) > 1e-3 || crossesBoundary) { flagged.push(f); continue; }
      segs[i] = { ...segs[i], end: next.end };
      segs.splice(i + 1, 1);
      stretchedCuts.push(f.cut);
      fixed.push(f);
    } else if (f.kind === "clipped-onset") {
      const i = segs.findIndex((s) => Math.abs(s.start - f.cut.end) < 1e-3);
      if (i < 0 || f.heardStart == null) { flagged.push(f); continue; }
      const floor = i > 0 ? segs[i - 1].end : 0;
      const bounded = r3(Math.max(floor, segs[i].start - maxMove, f.heardStart - onsetPad));
      const crossesWord = (words || []).some((w) => w.drop && w.start < segs[i].start - 1e-6 && w.end > bounded + 1e-6);
      const crossesHeard = otherHeard(f.heardStart, f.heardEnd).some((w) => w.start < segs[i].start - 1e-6 && w.end > bounded + 1e-6);
      if (crossesWord || crossesHeard || bounded >= segs[i].start - 1e-3) { flagged.push(f); continue; }
      segs[i].start = bounded;
      fixed.push(f);
    } else if (f.kind === "clipped-tail") {
      const i = segs.findIndex((s) => Math.abs(s.end - f.cut.start) < 1e-3);
      if (i < 0 || f.heardEnd == null) { flagged.push(f); continue; }
      const ceiling = i < segs.length - 1 ? segs[i + 1].start : duration;
      const bounded = r3(Math.min(ceiling, segs[i].end + maxMove, f.heardEnd + tailPad));
      const crossesWord = (words || []).some((w) => w.drop && w.end > segs[i].end + 1e-6 && w.start < bounded - 1e-6);
      const crossesHeard = otherHeard(f.heardStart, f.heardEnd).some((w) => w.end > segs[i].end + 1e-6 && w.start < bounded - 1e-6);
      if (crossesWord || crossesHeard || bounded <= segs[i].end + 1e-3) { flagged.push(f); continue; }
      segs[i].end = bounded;
      fixed.push(f);
    } else if (f.kind === "merged-retake" && f.span && f.span.end > f.span.start) {
      retakeSpans.push(f.span);
      fixed.push(f);
    } else {
      flagged.push(f);
    }
  }
  // A cut the stretched-word fix already removed leaves nothing for its own clipped-onset/tail to nudge; drop
  // the leftover "could not find that edge" noise they would otherwise add to flagged for the same join.
  const resolvedFlagged = stretchedCuts.length ? flagged.filter((f) => !(f.cut && stretchedCuts.includes(f.cut))) : flagged;
  let next = { ...cuts, segments: snapSegments(segs, fps, duration) };
  if (stretchedCuts.length) next.removed = (next.removed || []).filter((r) => !stretchedCuts.includes(r));
  if (retakeSpans.length) {
    next = removeRanges(next, retakeSpans, "ear-retake");
    next.segments = snapSegments(next.segments, fps, duration);
  }
  const srcWords = next.words || words || [];
  next.words = srcWords.map((w) => {
    if (w.drop) return w;
    const hit = retakeSpans.find((r) => w.start >= r.start - 1e-3 && w.end <= r.end + 1e-3);
    return hit ? { ...w, drop: "ear-retake" } : w;
  });
  return { cuts: next, fixed, flagged: resolvedFlagged };
}

/**
 * A second, isolated hearing of one flagged candidate (reel time, on the finished file) agrees with the first
 * only when it shows the same problem on its own:
 * - `clipped-onset` / `clipped-tail` / `stretched-word`: a heard word's sound still straddles the join
 *   (`candidate.at`) by 20 ms or more on each side — the render really does clip it, not just the packed hearing
 *   (a `stretched-word` only reaches here when it was flagged, never fixed, so the cut it named is still there).
 * - `merged-retake`: a word near the join still looks like a restart on its own (`findBadTakes`).
 * - `cut-word` / `caption-missing`: the same word is heard again, and the main transcript still has nothing like
 *   it within 1.5 s of the join (`refWords`, already in reel time).
 */
export function confirm(candidate, isolatedWords, refWords) {
  const at = candidate.at;
  const heard = (isolatedWords || []).slice().sort((a, b) => a.start - b.start);
  if (candidate.kind === "clipped-onset" || candidate.kind === "clipped-tail" || candidate.kind === "stretched-word") {
    return heard.some((w) => w.start < at - 0.02 && w.end > at + 0.02);
  }
  if (candidate.kind === "merged-retake") {
    const near = heard.filter((w) => Math.abs(w.start - at) <= 2.5 || Math.abs(w.end - at) <= 2.5);
    return findBadTakes(near).some(Boolean);
  }
  const text = norm(candidate.text);
  if (!text) return false;
  if (!heard.some((w) => norm(w.text) === text)) return false;
  return !(refWords || []).some((w) => Math.abs(w.start - at) < 1.5 && norm(w.text) === text);
}

/**
 * The after-render scan: every flagged (not auto-fixed) pre-render candidate, re-heard alone on the finished file.
 * `isolated` is one `{candidate, words, seconds}` per flagged item (src/edit/ear-check.mjs does the hearing).
 * Returns `{candidates, confirmed, confirmedItems, seconds}`.
 */
export function scanRender(flagged, isolated, refWords) {
  const confirmedItems = [];
  let seconds = 0;
  for (const item of isolated || []) {
    seconds = r3(seconds + (item.seconds || 0));
    if (confirm(item.candidate, item.words, refWords)) confirmedItems.push(item.candidate);
  }
  return { candidates: (flagged || []).length, confirmed: confirmedItems.length, confirmedItems, seconds };
}

/** A number, a negation, or anything in the first 3 s of the reel is risky enough to hold on its own. */
function risky(text, at) {
  const t = String(text || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return /^\d+$/.test(t) || NEGATIONS.has(t) || (Number.isFinite(at) && at < 3);
}

/**
 * Gate levels from a saved `earcheck.json` (`{pre, post}`, `post.confirmedItems` from `scanRender`): a confirmed
 * leftover repeat at a join holds and carries `cutSource` for the gate's retry; a confirmed missing word at a join
 * that is a number, a negation, or in the first 3 s holds; everything else is a note.
 */
export function earProblems(earcheck) {
  if (!earcheck?.post) return [];
  const problems = [];
  for (const f of earcheck.post.confirmedItems || []) {
    if (f.kind === "merged-retake") {
      problems.push({ code: "ear-retake", level: "hold", at: f.at, cutSource: f.cut || f.span, message: `a repeat survived a cut at ${f.at.toFixed(2)}s ("${f.heard || f.text || ""}")`.trim() });
    } else if ((f.kind === "cut-word" || f.kind === "caption-missing") && risky(f.text, f.at)) {
      problems.push({ code: "ear-missing-word", level: "hold", at: f.at, message: `"${f.text}" near the cut at ${f.at.toFixed(2)}s may have been lost` });
    } else {
      problems.push({ code: "ear-worth-knowing", level: "note", at: f.at, message: `"${f.text || f.heard}" sits close to a cut at ${f.at.toFixed(2)}s; worth a listen` });
    }
  }
  const unconfirmed = (earcheck.post.candidates || 0) - (earcheck.post.confirmedItems || []).length;
  if (unconfirmed > 0) problems.push({ code: "ear-unconfirmed", level: "note", message: `${unconfirmed} ear-check candidate${unconfirmed === 1 ? "" : "s"} did not repeat on a second hearing` });
  return problems;
}

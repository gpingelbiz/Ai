import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { claudeLook, firstJSON, hasClaude } from "./claude.mjs";
import { lineWidthPx, useDisplayFont, displayCapRatio, prepareCoverAssets, snapshotProject, fontSource, personBinary } from "./cover.mjs";
import { resolveBrandTokens, tokensCSS, contrast, readableOn } from "./brandtokens.mjs";
import { ocrBinary, parseOcrJSON, redactionsFor } from "./evidence.mjs";
import { PACKAGE_JOBS, fmt } from "./chapters.mjs";
import { KILL } from "./proof.mjs";
import { esc } from "./text.mjs";
import { log, warn, run, ensureDir, writeJSON, fontFile, r3 } from "./util.mjs";

/**
 * YouTube packaging (SHORTLIST 2026-11-29 section 2, lanes 02, 03 and 08): three title + thumbnail pairs from real
 * frames of the speaker, each pair with its own job, ready for YouTube Studio's A/B test (Title and thumbnail, up to
 * three, judged by watch time share). Every thumbnail passes a phone-size check (168 x 94) before anyone sees it, and
 * Claude adds craft notes (vague promise, awkward frame, tiny text). Craft notes only: no study shows a model can
 * predict click-through rate, so nothing here scores or ranks by expected clicks. Posting: the folder dropped in Publish
 * goes up through Metricool with the first READY pair (publish-youtube.mjs); the A/B test itself is set in Studio.
 */

export const THUMB = Object.freeze({ w: 1920, h: 1080 });
export const PHONE = Object.freeze({ w: 168, h: 94 });
/** Capital height at phone size. A pilot setting from lane 03 (11 to 14 px at 168 wide), not a YouTube spec. */
export const MIN_CAP_PHONE = 11;
/** Brand Guide v11, YouTube thumbnail: one face, three words max, high contrast. */
export const MAX_WORDS = 3;
/** Where YouTube draws the video length over a thumbnail (bottom right), as shares of the image. */
export const BADGE = Object.freeze({ x: 0.78, y: 0.8, w: 0.2, h: 0.16 });
/** Room kept above the face box (which stops at the eyebrows) for the forehead and hair, as a share of its height. */
export const HEADROOM = 0.45;
/** Face height at phone size below which the face stops reading as a face. */
export const MIN_FACE_PHONE = 18;
/** dHash distance (of 64) at or under which two thumbnails look alike at phone size. */
export const ALIKE = 10;

const GREG_HANDLE = "@officialgregpingel";
export const isGreg = (tokens) => String(tokens?.identity?.handle || "").toLowerCase() === GREG_HANDLE;
/** Andy Elliott's brand (Greg's "ELLIOTT ARMY" shirt reads as "ELLIOTT★ARMY" or "T*ARMY" when cut). */
const isElliott = (t) => /elliott|\barmy\b|\*army\b|★army/i.test(String(t));
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const overlap = (a, b, gap = 0) => !!a && !!b && a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
const badgeBox = (W, H) => ({ x: Math.round(W * BADGE.x), y: Math.round(H * BADGE.y), w: Math.round(W * BADGE.w), h: Math.round(H * BADGE.h) });
const roundBox = (b) => b && { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) };

// ---------------------------------------------------------------------------------------------------------------
// Copy checks (titles and thumbnail words)
// ---------------------------------------------------------------------------------------------------------------

const DASH = /[‒-―−]|\s-\s|--/;
const INCOME = [/\$\s?\d/, /\b\d+(?:\.\d+)?\s?k\b/i, /\b(?:five|six|seven|eight|\d)[ -]figures?\b/i, /\bincome\b/i, /\bmake (?:more )?money\b/i, /\bget rich\b/i, /\bmillions?\b/i];
const STOP = new Set("a an and are at be but by do for from how i if in is it its me my no not of on or so that the their them they this to up we what when where who why with you your".split(" "));
const contentWords = (s) => new Set(String(s || "").toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter((w) => w && !STOP.has(w)));

/** Problems with one title or set of thumbnail words: errors block the pair, warnings are notes. */
export function lintCopy(text, { greg = false, kind = "title" } = {}) {
  const s = String(text ?? "").trim();
  const out = [];
  const err = (msg) => out.push({ level: "error", msg }), note = (msg) => out.push({ level: "warn", msg });
  if (!s) { if (kind === "title") err("no title"); return out; }
  if (/[<>]/.test(s)) err("has < or > (YouTube rejects them)");
  if (kind === "title" && s.length > 100) err(`${s.length} characters (YouTube's limit is 100)`);
  if (kind === "title" && s.length > 70 && s.length <= 100) note(`${s.length} characters: phones may cut it after about 70`);
  if (kind === "thumb" && s.split(/\s+/).length > MAX_WORDS) err(`${s.split(/\s+/).length} words (three max)`);
  for (const re of INCOME) { const m = s.match(re); if (m) { err(`"${m[0]}" reads as an income claim`); break; } }
  if (/!/.test(s)) note("exclamation mark");
  if (greg) {
    if (DASH.test(s)) err("has a dash (Brand Guide v11: no dashes)");
    for (const re of KILL) { const m = s.match(re); if (m) err(`"${m[0]}" is on the Brand Guide v11 kill list`); }
    if (/\bAI\b/.test(s)) err(`the word AI (Brand Guide v11 rule 2: never in a ${kind === "title" ? "title" : "thumbnail"})`);
  }
  return out;
}

/** Checks across the three pairs: titles or thumbnails that say the same thing teach the test nothing. */
export function lintPairs(pairs) {
  const out = [];
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    const tw = contentWords(p.thumb.words.join(" "));
    if (tw.size && [...tw].every((w) => contentWords(p.title).has(w))) out.push({ pair: i + 1, level: "warn", msg: `pair ${i + 1}: the thumbnail words repeat the title (let the picture add something)` });
    for (let j = i + 1; j < pairs.length; j++) {
      const a = contentWords(p.title), b = contentWords(pairs[j].title);
      const shared = [...a].filter((w) => b.has(w)).length, union = new Set([...a, ...b]).size;
      if (union && shared / union >= 0.6) out.push({ pair: i + 1, other: j + 1, level: "warn", msg: `titles ${i + 1} and ${j + 1} say nearly the same thing (the test learns less)` });
      if (p.thumb.words.length && p.thumb.words.join(" ").toLowerCase() === pairs[j].thumb.words.join(" ").toLowerCase()) out.push({ pair: i + 1, other: j + 1, level: "warn", msg: `thumbnails ${i + 1} and ${j + 1} use the same words` });
    }
  }
  return out;
}

/**
 * The pairs to make: the structure's packages, or (an older structure with titles only) its titles as drafts with
 * the promise as the thumbnail words. Empty when there are no titles at all.
 */
export function pairsFromStructure(structure, plan = {}) {
  const pkgs = Array.isArray(structure?.packages) ? structure.packages.filter((p) => p?.title) : [];
  if (pkgs.length) return pkgs.map((p) => ({ ...p, proofText: p.proofText || "", draft: false, thumb: { words: [...(p.thumb?.words || [])], short: [...(p.thumb?.short || [])], gold: p.thumb?.gold || "", at: p.thumb?.at ?? null } }));
  const titles = (structure?.titles || []).filter(Boolean).slice(0, 3);
  if (!titles.length) return [];
  const promise = String(structure?.promise || plan.hook?.text || "").replace(/\*/g, "").split(/\s+/).filter(Boolean);
  const starred = (String(structure?.promise || "").match(/\*([^*]+)\*/) || [])[1];
  const words = promise.length <= MAX_WORDS ? promise : (starred ? starred.split(/\s+/).slice(0, MAX_WORDS) : promise.slice(-MAX_WORDS));
  return titles.map((title, i) => ({ job: PACKAGE_JOBS[i].job, concept: PACKAGE_JOBS[i].concept, title, why: "", proof: null, draft: true, thumb: { words: i === 0 ? words : [], short: [], gold: words.at(-1) || "", at: null } }));
}

// ---------------------------------------------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------------------------------------------

/** Every stretch of the finished video with something drawn over the speaker (hook, cards, b-roll, callouts). */
export function overlayWindows(plan) {
  const out = [];
  const add = (start, dur, kind, extra = {}) => { const s = Number(start); if (Number.isFinite(s)) out.push({ start: r3(s - 0.2), end: r3(s + Math.max(0.5, Number(dur) || 0) + 0.4), kind, ...extra }); };
  if (plan.hook && plan.hook.text) add(plan.hook.start ?? 0, plan.hook.duration ?? 3, "hook");
  if (plan.coldOpen && (plan.coldOpen.duration || plan.coldOpen.enabled)) add(0, plan.coldOpen.duration || 0.6, "cold open");
  for (const g of plan.graphics || []) add(g.start, g.duration ?? 4, "card", { card: g });
  for (const e of plan.evidence || []) add(e.start ?? e.at ?? e.timing?.start, e.duration ?? e.timing?.duration ?? (Number(e.timing?.end) - Number(e.timing?.start)), "evidence", { card: e });
  for (const b of plan.broll || []) add(b.start, b.duration ?? 4, "b-roll");
  for (const s of plan.slams || []) add(s.start ?? s.t, s.duration ?? s.hold ?? 1.2, "callout");
  if (plan.lowerThird && (plan.lowerThird.start ?? plan.lowerThird.at) != null) add(plan.lowerThird.start ?? plan.lowerThird.at, plan.lowerThird.duration ?? 5, "name tag");
  return out.sort((a, b) => a.start - b.start);
}

const inAny = (t, windows) => windows.some((w) => t >= w.start && t <= w.end);

function cardText(card) {
  if (!card) return "";
  const bits = [card.text, card.headline, card.title, card.eyebrow, card.label, card.proves, card.context, ...(Array.isArray(card.items) ? card.items.map((i) => i?.text || i?.value || i) : []), card.outcome?.text || card.outcome];
  return bits.filter((b) => typeof b === "string").join(" ");
}

/**
 * The card or proof on screen that shows the problem: evidence first (a real screenshot), then a content card that
 * shares words with the problem pair, or the one nearest the moment the problem is named. Chapter and re-hook title
 * cards never count.
 */
export function problemCard(plan, pair, { near = 45 } = {}) {
  const want = contentWords(`${pair.title} ${pair.thumb.words.join(" ")}`);
  const anchor = Number.isFinite(pair.thumb.at) ? pair.thumb.at : null;
  const windows = overlayWindows(plan).filter((w) => (w.kind === "evidence" || w.kind === "card") && !["chapter", "headline", "progress"].includes(w.card?.type));
  let best = null;
  for (const w of windows) {
    const words = contentWords(cardText(w.card));
    const shared = [...want].filter((x) => words.has(x)).length;
    const dist = anchor == null ? Infinity : Math.abs((w.start + w.end) / 2 - anchor);
    if (!shared && dist > near) continue;
    const score = (w.kind === "evidence" ? 3 : 0) + shared * 2 + (Number.isFinite(dist) ? Math.max(0, 1 - dist / near) * 2 : 0);
    if (!best || score > best.score) best = { ...w, score, shared };
  }
  if (!best) return null;
  const len = best.end - best.start;
  return { kind: best.kind, start: best.start, end: best.end, t: r3(best.start + Math.max(0.3, Math.min(len - 0.5, len * 0.7))), text: cardText(best.card).slice(0, 140), type: best.card?.type || best.kind };
}

/** Times to score: an even pass over the video plus a dense pass around each pair's moment. */
export function candidateTimes(duration, anchors = []) {
  const set = new Set();
  const add = (t) => { if (t >= 1 && t <= duration - 1) set.add(Math.round(t * 10) / 10); };
  const step = clamp(duration / 90, 1, 6);
  for (let t = 1; t < duration - 1; t += step) add(t);
  for (const a of anchors) if (Number.isFinite(a)) for (let t = a - 2; t <= a + 8; t += 0.4) add(t);
  return [...set].sort((a, b) => a - b);
}

/**
 * One frame per pair. Answer and fix: the best scored face near the pair's moment with nothing drawn over the speaker,
 * at least 15 s from each other when the video allows (6 s at worst). Problem: the card frame when there is one, else
 * a third clean face frame.
 */
export function chooseFrames(pairs, scored, { duration, windows, card = null }) {
  const clean = scored.filter((f) => f.t >= 1 && f.t <= duration - 1 && !inAny(f.t, windows));
  const pool = clean.length ? clean : scored;
  const taken = [];
  const pick = (anchor, minGap) => {
    const ok = (f) => taken.every((t) => Math.abs(t.t - f.t) >= minGap);
    const near = anchor != null ? pool.filter((f) => f.t >= anchor - 2 && f.t <= anchor + 10 && ok(f) && f.face) : [];
    const any = pool.filter((f) => ok(f) && f.face);
    const list = near.length ? near : any;
    return [...list].sort((a, b) => b.score - a.score)[0] || null;
  };
  const out = new Array(pairs.length).fill(null);
  const order = pairs.map((p, i) => i).sort((a, b) => (pairs[a].concept === "problem") - (pairs[b].concept === "problem"));
  for (const i of order) {
    const p = pairs[i];
    if (p.concept === "problem" && card) {
      const f = scored.find((s) => Math.abs(s.t - card.t) < 0.05) || { t: card.t, score: 0, face: null };
      out[i] = { ...f, source: card.kind, card };
      taken.push(out[i]);
      continue;
    }
    const f = pick(p.thumb.at, Math.min(15, duration / 6)) || pick(p.thumb.at, 6) || pick(p.thumb.at, 0);
    out[i] = f ? { ...f, source: "speaker" } : { t: r3(clamp(p.thumb.at ?? duration * (0.25 + 0.25 * i), 1, Math.max(1, duration - 1))), score: 0, face: null, source: "speaker" };
    taken.push(out[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Layout and text fit
// ---------------------------------------------------------------------------------------------------------------

function splits(words, k) {
  if (k === 1) return [[words.join(" ")]];
  if (k >= words.length) return [words.slice()];
  const out = [];
  for (let i = 1; i <= words.length - k + 1; i++) for (const rest of splits(words.slice(i), k - 1)) out.push([words.slice(0, i).join(" "), ...rest]);
  return out;
}

/**
 * The biggest type that fits `box` in at most `maxLines` lines, measured with the brand display font. `fits` is false
 * when even the best split needs a cap height under `minCap`: the same rule as the thumbnail skill's exit 3 (TEXT DID
 * NOT FIT), so crushed text never ships.
 */
export function fitWords(words, box, { maxLines = 2, minCap, maxCap, lineHeight = 1, capRatio = displayCapRatio() } = {}) {
  if (!words.length) return { lines: [], cap: 0, fontPx: 0, blockH: 0, blockW: 0, fits: true };
  let best = null;
  for (let k = 1; k <= Math.min(maxLines, words.length); k++) {
    for (const lines of splits(words, k)) {
      const widest = Math.max(...lines.map((l) => lineWidthPx(l, 100) / 100));
      const cap = Math.floor(Math.min(maxCap, box.w / widest, box.h / (lines.length * lineHeight / capRatio)));
      if (!best || cap > best.cap) best = { lines, cap, widest };
    }
  }
  const fontPx = Math.round(best.cap / capRatio);
  const fits = best.cap >= minCap;
  return { lines: best.lines, cap: best.cap, fontPx, blockH: Math.round(best.lines.length * fontPx * lineHeight), blockW: Math.round(best.widest * best.cap), fits, ...(fits ? {} : { reason: `TEXT DID NOT FIT: "${words.join(" ")}" needs ${best.cap} px capitals (${r3(best.cap * PHONE.w / box.canvasW || 0)} px at phone size, the floor is ${MIN_CAP_PHONE}). Use fewer words.` }) };
}

/** Where the photo goes: scaled so the face is `faceH` of the height, its centre at (cx, cy), never leaving a gap. */
export function placePhoto(face, { W, H, faceH, cx, cy, maxScale = 2.4 }) {
  if (!face || !(face.h > 0)) return { s: 1, tx: 0, ty: 0, face: null };
  const s = clamp(faceH / face.h, 1, maxScale);
  const fcx = (face.x + face.w / 2) * W * s, fcy = (face.y + face.h / 2) * H * s;
  const tx = Math.round(clamp(cx - fcx, W - W * s, 0)), ty = Math.round(clamp(cy - fcy, H - H * s, 0));
  return { s: r3(s), tx, ty, face: roundBox({ x: face.x * W * s + tx, y: face.y * H * s + ty, w: face.w * W * s, h: face.h * H * s }) };
}

function colorsFor(tokens) {
  const c = tokens.colors || {};
  const surface = c.surface || "#0B0B0D", ink = c.ink || "#F5F1E8", accent = c.accent || "#C8A24B";
  const paper = c.paper && c.paper.toLowerCase() !== surface.toLowerCase() ? c.paper : ink;
  return { surface, ink, accent, paper, dark: { fill: surface, text: readableOn(ink, surface), gold: readableOn(accent, surface, 3) }, light: { fill: paper, text: readableOn(surface, paper), gold: readableOn(accent, paper, 4.5) } };
}

/**
 * The three looks, picked to be told apart at a glance (YouTube's test runs longer when options are too similar):
 *  answer  a tight crop on the face and a dark side panel with the words (the side away from the face);
 *  problem the whole frame (the card or screen in view) with a dark chip in the clearer bottom or top corner;
 *  fix     a medium crop with a light band across the bottom (the face kept above it).
 * All type is the brand display font on a solid field (Brand Guide v11: gold sits on a solid field, never on footage).
 */
export function thumbLayout(concept, { face = null, words = [], gold = "", tokens, W = THUMB.w, H = THUMB.h, screenBox = null, wholeFrame = false, boost = 1 } = {}) {
  const cap = tokens.type?.display?.case === "upper";
  const shown = words.map((w) => cap ? w.toUpperCase() : w);
  const goldShown = cap ? String(gold).toUpperCase() : String(gold);
  const lh = Math.max(0.95, Number(tokens.type?.display?.lineHeight) || 1);
  const m = Math.round(W * 0.05);
  const minCap = Math.ceil(MIN_CAP_PHONE * W / PHONE.w);
  const col = colorsFor(tokens);
  const badge = badgeBox(W, H);
  const fitIn = (box, maxLines, maxCap) => fitWords(shown, { ...box, canvasW: W }, { maxLines, minCap, maxCap, lineHeight: lh });
  // The face box stops at the eyebrows: keep room above it for the forehead and hair (HEADROOM of the face height).
  const headCy = (faceH) => faceH * H * (0.5 + HEADROOM) + H * 0.02;
  let photo, panel, rule, text, look;
  if (concept === "answer") {
    const panelW = Math.round(W * 0.44), ruleW = Math.round(W * 0.008);
    const faceCx = face ? face.x + face.w / 2 : 0.5;
    const left = faceCx >= 0.5;
    photo = placePhoto(face, { W, H, faceH: 0.46 * boost, cx: left ? panelW + (W - panelW) / 2 : (W - panelW) / 2, cy: Math.max(H * 0.45, headCy(0.46 * boost)) });
    panel = { x: left ? 0 : W - panelW, y: 0, w: panelW, h: H };
    rule = { x: left ? panelW - ruleW : W - panelW, y: 0, w: ruleW, h: H };
    const tb = { x: panel.x + m, y: m, w: panelW - 2 * m - ruleW, h: (left ? H - m : badge.y - m * 0.4) - m };
    const fit = fitIn(tb, 3, Math.round(H * 0.2));
    text = { ...fit, x: tb.x, y: Math.round(tb.y + (tb.h - fit.blockH) / 2), w: tb.w, h: fit.blockH, color: col.dark.text, gold: col.dark.gold, fill: col.dark.fill, align: "left" };
    look = "dark side panel";
  } else if (concept === "fix") {
    const padY = Math.round(H * 0.055), ruleH = Math.round(H * 0.012);
    const tb = { x: m, w: badge.x - m - Math.round(W * 0.02), h: Math.round(H * 0.3) };
    const fit = fitIn(tb, 2, Math.round(H * 0.2));
    const bandH = Math.max(Math.round(H * 0.3), fit.blockH + 2 * padY);
    const bandTop = H - bandH;
    const faceHpx = 0.36 * boost * H;
    photo = placePhoto(face, { W, H, faceH: 0.36 * boost, cx: W * 0.5, cy: Math.max(headCy(0.36 * boost), Math.min(H * 0.36, bandTop - H * 0.04 - faceHpx / 2)) });
    panel = { x: 0, y: bandTop, w: W, h: bandH };
    rule = { x: 0, y: bandTop, w: W, h: ruleH };
    text = { ...fit, x: tb.x, y: Math.round(bandTop + ruleH + (bandH - ruleH - fit.blockH) / 2), w: tb.w, h: fit.blockH, color: col.light.text, gold: col.light.gold, fill: col.light.fill, align: "left" };
    look = "light bottom band";
  } else {
    photo = wholeFrame || !face ? { s: 1, tx: 0, ty: 0, face: face ? roundBox({ x: face.x * W, y: face.y * H, w: face.w * W, h: face.h * H }) : null } : placePhoto(face, { W, H, faceH: 0.38 * boost, cx: W * 0.6, cy: Math.max(H * 0.38, headCy(0.38 * boost)) });
    const padX = Math.round(W * 0.03), padY = Math.round(H * 0.04), ruleW = Math.round(W * 0.008);
    const tb = { w: Math.round(W * 0.66) - 2 * padX, h: Math.round(H * 0.3) };
    const fit = fitIn(tb, 2, Math.round(H * 0.17));
    const chipW = Math.min(Math.round(W * 0.7), fit.blockW + 2 * padX + ruleW), chipH = fit.blockH + 2 * padY;
    const spots = [{ x: 0, y: H - chipH - Math.round(H * 0.06) }, { x: 0, y: Math.round(H * 0.06) }];
    const cost = (s) => { const box = { x: s.x, y: s.y, w: chipW, h: chipH }; return (overlap(box, photo.face, 24) ? 2 : 0) + (overlap(box, screenBox, 0) ? 1 : 0) + (overlap(box, badge, 0) ? 2 : 0); };
    const spot = spots.sort((a, b) => cost(a) - cost(b))[0];
    panel = { x: spot.x, y: spot.y, w: chipW, h: chipH };
    rule = { x: 0, y: spot.y, w: ruleW, h: chipH };
    text = { ...fit, x: ruleW + padX, y: spot.y + padY, w: chipW - 2 * padX - ruleW, h: fit.blockH, color: col.dark.text, gold: col.dark.gold, fill: col.dark.fill, align: "left" };
    look = wholeFrame ? "whole frame with a dark chip" : "face with a dark chip";
  }
  if (!shown.length) { panel = concept === "problem" ? null : panel; rule = concept === "problem" ? null : rule; }
  return { concept, look, W, H, photo, panel: panel && roundBox(panel), rule: rule && roundBox(rule), text: { ...text, words: shown, goldWord: goldShown }, face: photo.face, badge, minCap };
}

/** The page HyperFrames snapshots into the thumbnail: the real frame, a solid field and the words. */
export function thumbHTML(layout, { frame, tokens }) {
  const { W, H, photo, panel, rule, text } = layout;
  const lines = text.lines.map((line) => `<div class="line">${line.split(" ").map((w) => w === text.goldWord && text.goldWord ? `<span class="k">${esc(w)}</span>` : esc(w)).join(" ")}</div>`).join("");
  const lh = text.lines.length ? r3(text.blockH / text.lines.length / Math.max(1, text.fontPx)) : 1;
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=${W}, height=${H}" /><title>thumbnail</title>
<script src="assets/vendor/gsap.min.js"></script>
<style>
${tokensCSS(tokens)}
html, body { margin: 0; background: ${text.fill}; }
#root { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; background: ${text.fill}; }
#photo { position: absolute; left: ${photo.tx}px; top: ${photo.ty}px; width: ${Math.round(W * photo.s)}px; height: ${Math.round(H * photo.s)}px; object-fit: cover; filter: contrast(1.05) saturate(1.04); }
#panel { position: absolute; ${panel ? `left: ${panel.x}px; top: ${panel.y}px; width: ${panel.w}px; height: ${panel.h}px;` : "display: none;"} background: ${text.fill}; }
#rule { position: absolute; ${rule ? `left: ${rule.x}px; top: ${rule.y}px; width: ${rule.w}px; height: ${rule.h}px;` : "display: none;"} background: var(--brand-accent); }
#words { position: absolute; left: ${text.x}px; top: ${text.y}px; width: ${text.w}px; font-family: var(--brand-display-font); font-weight: var(--brand-display-weight); font-size: ${text.fontPx}px; line-height: ${lh}; letter-spacing: var(--brand-display-tracking); color: ${text.color}; text-align: ${text.align}; }
#words .line { white-space: nowrap; }
#words .k { color: ${text.gold}; }
</style></head>
<body><div id="root" data-composition-id="cover" data-start="0" data-width="${W}" data-height="${H}" data-duration="1" data-fps="30">
  <img id="photo" src="${esc(frame)}" alt="" /><div id="panel"></div><div id="rule"></div>${text.lines.length ? `<div id="words">${lines}</div>` : ""}
</div><script>window.__timelines = window.__timelines || {}; window.__timelines.cover = gsap.timeline({ paused: true });</script></body></html>`;
}

// ---------------------------------------------------------------------------------------------------------------
// The phone-size check
// ---------------------------------------------------------------------------------------------------------------

const letters = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Which intended words the text reader found in the phone-size image (a slip of one letter is allowed on 5+ letters). */
export function wordsRead(words, ocrLines) {
  const seen = ocrLines.flatMap((l) => String(l.text || "").split(/\s+/)).map(letters).filter(Boolean);
  const joined = ocrLines.map((l) => letters(l.text)).join("");
  return words.map((w) => {
    const want = letters(w);
    const ok = !want || joined.includes(want) || seen.some((s) => s === want || (want.length >= 5 && Math.abs(s.length - want.length) <= 1 && editDistance(s, want) <= 1));
    return { word: w, ok };
  });
}

/**
 * Text in the finished picture that is not the thumbnail's own words: a shirt logo, a sign, a screen. Lane 03: no
 * Elliott assets (or anyone else's brand) on a thumbnail without a person deciding.
 */
export function otherText(lines, words) {
  const ours = words.map(letters).filter(Boolean);
  const joined = ours.join("");
  const mine = (x) => ours.includes(x) || (x.length >= 5 && ours.some((w) => Math.abs(w.length - x.length) <= 1 && editDistance(x, w) <= 1));
  return (lines || []).filter((l) => (l.confidence ?? 1) >= 0.5).map((l) => String(l.text || "").replace(/\s+/g, " ").trim()).filter((t) => {
    const all = letters(t);
    if (all.length < 3 || (joined && joined.includes(all))) return false;
    const toks = t.split(/\s+/).map(letters).filter(Boolean);
    return !(toks.length && toks.every(mine));
  });
}

/**
 * Text read in the uncropped frame (a shirt logo is whole there, unlike in a tight crop) that is still visible in the
 * thumbnail: mapped through the photo's scale and shift, minus what the panel covers, at least `minShare` of it.
 */
export function visibleText(layout, lines, { minShare = 0.15 } = {}) {
  const { W, H, photo, panel } = layout;
  const cut = (a, b) => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h); return x2 > x && y2 > y ? { x, y, w: x2 - x, h: y2 - y } : null; };
  const out = [];
  for (const l of lines || []) {
    const b = l.box;
    if (!b) continue;
    const box = { x: b.x * W * photo.s + photo.tx, y: b.y * H * photo.s + photo.ty, w: b.w * W * photo.s, h: b.h * H * photo.s };
    const seen = cut(box, { x: 0, y: 0, w: W, h: H });
    let area = seen ? seen.w * seen.h : 0;
    const hidden = seen && panel ? cut(seen, panel) : null;
    if (hidden) area -= hidden.w * hidden.h;
    if (box.w * box.h > 0 && area / (box.w * box.h) >= minShare) out.push(String(l.text).replace(/\s+/g, " ").trim());
  }
  return out;
}

/**
 * Every thumbnail before Greg sees it, at 168 x 94: three words max, capitals at least 11 px tall, the words on a
 * field with real contrast, a face that still reads as a face, nothing under YouTube's time badge, the words clear of
 * the face, the face whole, and (when the picture text reader is there) every word read back from the small image.
 */
export function phoneCheck(layout, { read = null, needFace = true } = {}) {
  const { W, H, text, face, badge, panel } = layout;
  const k = PHONE.w / W;
  const checks = [];
  const add = (name, ok, value, note = "") => checks.push({ name, ok, value, ...(note ? { note } : {}) });
  const words = text.words || [];
  add("words", words.length <= MAX_WORDS, `${words.length}`, words.length ? "" : "no words on this one");
  if (words.length) {
    const capPhone = r3(text.cap * k);
    add("text size", text.fits !== false && capPhone >= MIN_CAP_PHONE, `${capPhone} px capitals at phone size`, text.fits === false ? text.reason : capPhone < MIN_CAP_PHONE ? `under ${MIN_CAP_PHONE} px` : "");
    const main = r3(contrast(text.color, text.fill)), accent = r3(contrast(text.gold, text.fill));
    add("contrast", main >= 4.5 && accent >= 3, `${main}:1 words, ${accent}:1 gold word`);
    const tb = { x: text.x, y: text.y, w: text.blockW || text.w, h: text.h };
    add("clear of the time badge", !overlap(tb, badge, 0), overlap(tb, badge, 0) ? "words under the bottom-right time badge" : "bottom right kept clear");
    if (face) {
      // The field may touch the chin, never the eyes or mouth (the top 85% of the face box).
      const core = { x: face.x, y: face.y, w: face.w, h: face.h * 0.85 };
      const clear = !overlap(tb, face, Math.round(W * 0.01)) && !overlap(panel, core, 0);
      add("words clear of the face", clear, clear ? "clear" : "the words or their field cover the face");
    }
  }
  if (needFace || face) {
    const faceH = face ? r3(face.h * PHONE.h / H) : 0;
    add("face", !!face && faceH >= MIN_FACE_PHONE, face ? `${faceH} px tall at phone size` : "no face found", !face ? "the frame has no clear face" : faceH < MIN_FACE_PHONE ? `under ${MIN_FACE_PHONE} px` : "");
    if (face) {
      // A crop (not a whole frame, which is as filmed) must leave the top of the head in the picture.
      const cropped = (layout.photo?.s || 1) > 1.001;
      const inFrame = face.x >= -2 && face.y >= -2 && face.x + face.w <= W + 2 && face.y + face.h <= H + 2;
      const head = !cropped || face.y >= face.h * (HEADROOM - 0.05);
      // The badge may sit by the jaw, never over the eyes or mouth (the top 80% of the face box).
      const underBadge = overlap({ ...face, h: face.h * 0.8 }, badge, 0);
      add("face whole", inFrame && head && !underBadge, !inFrame ? "cut by the edge" : !head ? "the top of the head is cut off" : underBadge ? "under the time badge" : "in frame, head and all");
    }
  }
  if (words.length) {
    if (read) {
      const found = wordsRead(words, read);
      const missed = found.filter((f) => !f.ok).map((f) => f.word);
      add("reads at phone size", !missed.length, missed.length ? `could not read ${missed.map((w) => `"${w}"`).join(", ")}` : "every word read back");
    } else add("reads at phone size", true, "skipped", "the picture text reader is not on this machine");
  }
  return { pass: checks.every((c) => c.ok), checks };
}

/** 64-bit difference hash of a 9 x 8 grey image (72 bytes, row by row). */
export function dHash(gray9x8) {
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += gray9x8[y * 9 + x] > gray9x8[y * 9 + x + 1] ? "1" : "0";
  return bits;
}
export const hamming = (a, b) => [...a].reduce((n, bit, i) => n + (bit !== b[i] ? 1 : 0), 0);

/** Pairs of thumbnails too alike at phone size for YouTube's test to tell apart quickly. */
export function alikePairs(hashes) {
  const out = [];
  for (let i = 0; i < hashes.length; i++) for (let j = i + 1; j < hashes.length; j++) if (hashes[i] && hashes[j] && hamming(hashes[i], hashes[j]) <= ALIKE) out.push({ a: i + 1, b: j + 1, distance: hamming(hashes[i], hashes[j]) });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Claude's craft notes
// ---------------------------------------------------------------------------------------------------------------

export const CRAFT_LABEL = "Craft notes from Claude (not a click-through prediction)";
const SCORE_KEYS = ["relevance", "promise", "legibility", "crop", "expression", "together"];
const FLAGS = ["vague promise", "awkward frame", "tiny text"];

export function critiquePrompt(items) {
  return [
    "You are checking three YouTube thumbnail drafts for a channel that teaches coaches how to sell. These are craft notes for the editor only. Nobody can predict click-through rate from a picture: give no click or CTR estimate and do not rank them by expected clicks.",
    "",
    `Step 1. Read ${items.map((i) => `look/${i.label}-phone.png`).join(", ")}. They are shown at phone size (168 x 94 px). For each, write exactly the words you can read and one line on what a viewer sees.`,
    `Step 2. Read ${items.map((i) => `look/${i.label}.jpg`).join(", ")} (full size). Each is shown with this title, and the video backs it with this line:`,
    ...items.map((i) => `${i.label}: title "${i.title}"${i.backed ? ` | backed at ${i.backed}` : ""}`),
    "",
    "For each give:",
    "Another brand in the picture (a logo on a shirt, a sign) is a problem to flag as an awkward frame, never something to show more of.",
    "- scores, 0 fails, 1 revise, 2 clear: relevance (a coach who already sells can place it in a real sales moment), promise (the video backs the title and the picture), legibility (the words and the main subject read at phone size), crop (one focal point, nothing important cut off or under the time badge in the bottom right), expression (natural and fitting, not mid-word or eyes shut), together (the picture adds a reason to watch instead of repeating the title)",
    `- flags: any of ${FLAGS.map((f) => `"${f}"`).join(", ")} that apply`,
    '- biggest: the biggest issue in one sentence, or ""',
    '- edit: one specific change, or ""',
    "Use plain words and no dashes.",
    `Reply with JSON only: {${items.map((i) => `"${i.label}":{"reads":"","sees":"","scores":{${SCORE_KEYS.map((k) => `"${k}":2`).join(",")}},"flags":[],"biggest":"","edit":""}`).join(",")}}`,
  ].join("\n");
}

const tidy = (s) => String(s || "").replace(/\s*[‒-―]\s*/g, ", ").replace(/\s+/g, " ").trim().slice(0, 300);
const noPrediction = (s) => /click.?through|\bCTR\b|more clicks|will (?:get|win|outperform)/i.test(s) ? "(left out: it read as a click prediction)" : s;

/** One pair's notes from the reply, with only the allowed flags and scores, and no click predictions. */
export function parseCritique(reply, label) {
  const r = reply?.[label];
  if (!r || typeof r !== "object") return null;
  const scores = Object.fromEntries(SCORE_KEYS.map((k) => [k, clamp(Math.round(Number(r.scores?.[k])), 0, 2)]).filter(([, v]) => Number.isFinite(v)));
  return {
    reads: tidy(r.reads), sees: noPrediction(tidy(r.sees)), scores,
    flags: (Array.isArray(r.flags) ? r.flags : []).map((f) => String(f).toLowerCase().trim()).filter((f) => FLAGS.includes(f)),
    biggest: noPrediction(tidy(r.biggest)), edit: noPrediction(tidy(r.edit)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The Studio handoff
// ---------------------------------------------------------------------------------------------------------------

const STATUS_NOTE = { ready: "READY", check: "CHECK", fix: "FIX" };

export function pairStatus(pair) {
  if (pair.lint.some((l) => l.level === "error") || (pair.phone && !pair.phone.pass) || !pair.file) return "fix";
  if (pair.personCheck || pair.brandCheck || pair.otherText?.length || pair.draft || pair.lint.some((l) => l.level === "warn") || pair.critique?.flags?.length || Object.values(pair.critique?.scores || {}).some((v) => v === 0)) return "check";
  return "ready";
}

export function packagingText({ pairs, alike = [], pairNotes = [], duration, opening = null, endscreen = null, critique = "" }) {
  const lines = [
    "Three title + thumbnail pairs for YouTube's A/B test",
    "",
    "In YouTube Studio on a computer: open the video > A/B testing (next to Title) > Title and thumbnail > add the pairs in this order. Pair 1 is what YouTube keeps if the test finds no clear winner. Changing the title or thumbnail while it runs stops the test. It can take up to two weeks; YouTube picks by watch time share. To post the video, drop this whole folder in Desktop/Reels/Publish: Metricool posts it with the first READY pair, and you add the other pairs here once it is up.",
    "",
  ];
  if (opening == null) lines.push("Opening: CHECK: no line in the first 30 s confirms the titles. Watch the first 30 s against all three.", "");
  else if (opening > 30) lines.push(`Opening: CHECK: the line that confirms the titles comes at ${fmt(opening)}, after the first 30 s.`, "");
  else lines.push(`Opening: the titles are confirmed at ${fmt(opening)}.`, "");
  pairs.forEach((p, i) => {
    const job = PACKAGE_JOBS.find((j) => j.job === p.job);
    lines.push(`Pair ${i + 1} · ${job ? job.title : p.job}${p.draft ? " (draft from an older structure)" : ""} · ${STATUS_NOTE[p.status] || p.status}`);
    lines.push(`  Title: ${p.title} (${p.title.length} characters)`);
    lines.push(`  Thumbnail: ${p.file ? path.basename(p.file) : "(none made)"} · ${job ? job.thumb : p.concept}${p.frame ? `, frame at ${fmt(p.frame.t)}` : ""} · ${p.layout?.look || ""} · words: ${p.shownWords?.length ? p.shownWords.join(" ") : "(none)"}`);
    if (p.why) lines.push(`  Why a coach clicks: ${p.why}`);
    if (p.proof != null) lines.push(`  The video backs it at ${fmt(p.proof)}${p.proofLine ? `: "${p.proofLine}"` : ""}`);
    if (p.personCheck) lines.push(`  CHECK AT FULL SIZE: ${p.personCheck}`);
    if (p.brandCheck) lines.push(`  CHECK: ${p.brandCheck}`);
    else if (p.otherText?.length) lines.push(`  CHECK: other words in the picture: ${p.otherText.map((t) => `"${t}"`).join(", ")}. Make sure they belong on a thumbnail.`);
    if (p.phone) lines.push(`  Phone check (168 x 94): ${p.phone.pass ? "PASS" : "FAIL"} · ${p.phone.checks.map((c) => `${c.ok ? "" : "FAIL "}${c.name}: ${c.value}${c.note ? ` (${c.note})` : ""}`).join(" · ")}`);
    for (const l of p.lint) lines.push(`  ${l.level === "error" ? "FIX" : "Note"}: ${l.where === "thumb" ? "thumbnail words" : "title"} ${l.msg}`);
    for (const n of p.notes || []) lines.push(`  Note: ${n}`);
    if (p.critique) {
      const c = p.critique;
      lines.push(`  ${CRAFT_LABEL}: ${SCORE_KEYS.filter((k) => k in c.scores).map((k) => `${k} ${c.scores[k]}`).join(", ")}${c.flags.length ? ` · flags: ${c.flags.join(", ")}` : ""}`);
      if (c.reads || c.sees) lines.push(`    At phone size Claude read "${c.reads}" and saw: ${c.sees}`);
      if (c.biggest) lines.push(`    Biggest issue: ${c.biggest}`);
      if (c.edit) lines.push(`    One edit: ${c.edit}`);
    }
    lines.push("");
  });
  for (const n of pairNotes) lines.push(`Note: ${n.msg}`);
  for (const a of alike) lines.push(`CHECK: thumbnails ${a.a} and ${a.b} look alike at phone size (distance ${a.distance} of 64); YouTube's test runs longer when options are too similar.`);
  if (!critique) lines.push(`${CRAFT_LABEL}: skipped (no Claude on this machine or it did not answer).`);
  if (endscreen) lines.push("", `End screen: ${endscreen.start == null ? endscreen.note : `from ${fmt(endscreen.start)} to ${fmt(endscreen.end)}; ${endscreen.next ? `points to the next lesson: ${endscreen.next.url || endscreen.next.title}` : "no next lesson named yet, so Best for viewer (add one with --next)"}`}`);
  lines.push("", `phone-check.png shows all three at 168 x 94 with the title under each, on a light and a dark background, the way a phone lists them (video length ${fmt(duration)}).`, "");
  return lines.join("\n");
}

export function phoneSheetHTML(pairs, { duration, tokens }) {
  const card = (p, i, dark) => `<div class="card"><div class="thumb"><img src="assets/phone-${i + 1}.png" width="168" height="94" alt="" /><span class="badge">${esc(fmt(duration))}</span></div><div class="title" style="color:${dark ? "#F1F1F1" : "#0F0F0F"}">${esc(p.title)}</div><div class="meta" style="color:${dark ? "#AAAAAA" : "#606060"}">Pair ${i + 1} · ${esc(p.job)} · ${p.phone?.pass ? "pass" : "FAIL"}</div></div>`;
  const W = 40 + pairs.length * 200, H = 440;
  return `<!doctype html>
<html lang="en"><head><meta charset="UTF-8" /><meta name="viewport" content="width=${W}, height=${H}" /><title>phone check</title>
<script src="assets/vendor/gsap.min.js"></script>
<style>
${tokensCSS(tokens)}
html, body { margin: 0; }
#root { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; font-family: var(--brand-body-font), system-ui, sans-serif; }
.row { display: flex; gap: 32px; padding: 16px 20px 20px; height: 200px; box-sizing: border-box; }
.card { width: 168px; }
.thumb { position: relative; width: 168px; height: 94px; border-radius: 8px; overflow: hidden; }
.thumb img { display: block; width: 168px; height: 94px; image-rendering: auto; }
.badge { position: absolute; right: 4px; bottom: 4px; background: rgba(0,0,0,.8); color: #fff; font-size: 11px; line-height: 14px; padding: 0 4px; border-radius: 4px; font-weight: 600; }
.title { margin-top: 8px; font-size: 13px; line-height: 17px; font-weight: 600; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.meta { font-size: 11px; line-height: 15px; margin-top: 2px; }
.cap { font-size: 11px; color: #888; padding: 4px 20px 0; height: 16px; }
</style></head>
<body><div id="root" data-composition-id="cover" data-start="0" data-width="${W}" data-height="${H}" data-duration="1" data-fps="30">
  <div style="background:#FFFFFF"><div class="cap">Light, true size (168 x 94)</div><div class="row">${pairs.map((p, i) => card(p, i, false)).join("")}</div></div>
  <div style="background:#0F0F0F"><div class="cap" style="color:#777">Dark, true size (168 x 94)</div><div class="row">${pairs.map((p, i) => card(p, i, true)).join("")}</div></div>
</div><script>window.__timelines = window.__timelines || {}; window.__timelines.cover = gsap.timeline({ paused: true });</script></body></html>`;
}

// ---------------------------------------------------------------------------------------------------------------
// Making it (real tools by default; every one can be swapped in tests)
// ---------------------------------------------------------------------------------------------------------------

async function scoreFrames(video, times, dir) {
  const bin = await personBinary();
  if (!bin || !times.length) return times.map((t) => ({ t, score: 0, face: null }));
  const { out } = await run(bin, [video, ...times.map(String), "--out", path.join(dir, "person.png"), "--frame", path.join(dir, "frame.png")], { capture: true });
  for (const f of ["person.png", "frame.png"]) fs.rmSync(path.join(dir, f), { force: true });
  const j = JSON.parse(out.slice(out.indexOf("{")));
  return (j.frames || []).map((f) => ({ t: Number(f.t), score: Number(f.score) || 0, parts: f.parts || {}, face: f.face && Number(f.face.h) > 0 ? { x: +f.face.x, y: +f.face.y, w: +f.face.w, h: +f.face.h } : null }));
}

const realDeps = {
  score: scoreFrames,
  extract: (video, t, out) => run("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(t), "-i", video, "-frames:v", "1", "-vf", `scale=${THUMB.w}:${THUMB.h}:force_original_aspect_ratio=increase,crop=${THUMB.w}:${THUMB.h}`, out], { quiet: true }),
  render: (project, out) => snapshotProject(project, out),
  toJpg: (png, jpg) => run("ffmpeg", ["-y", "-loglevel", "error", "-i", png, "-q:v", "2", jpg], { quiet: true }),
  scale: (src, out, w, h, flags = "area") => run("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-vf", `scale=${w}:${h}:flags=${flags}`, out], { quiet: true }),
  gray9x8: (file) => execFileSync("ffmpeg", ["-loglevel", "error", "-i", file, "-vf", "scale=9:8:flags=area,format=gray", "-f", "rawvideo", "-"], { maxBuffer: 1 << 20 }),
  ocr: async (file) => { const bin = await ocrBinary(); if (!bin) return null; const { out } = await run(bin, [file], { capture: true }); return parseOcrJSON(out); },
  redact: async (file, boxes, out, color) => { const bin = await ocrBinary(); if (!bin) throw new Error("the picture text reader is missing"); const list = `${out}.boxes.json`; fs.writeFileSync(list, JSON.stringify(boxes)); await run(bin, ["--redact", file, list, out, color, "0"], { capture: true }); fs.rmSync(list, { force: true }); },
  look: (prompt, opts) => claudeLook(prompt, opts),
  hasClaude,
};

function proofLine(plan, t, cited = "") {
  if (cited) return String(cited).slice(0, 160);
  if (!Number.isFinite(t)) return "";
  const words = (plan.words || []).filter((w) => +w.start >= t - 0.05 && +w.start < t + 8).map((w) => String(w.text || "").trim()).filter(Boolean);
  const text = words.join(" ");
  const end = text.search(/[.!?](\s|$)/);
  return (end > 0 ? text.slice(0, end + 1) : text).slice(0, 140);
}

const MONEY = /(?:[$€£]\s?\d[\d,.]*\s?(?:k|m|mm|million|thousand)?\b|\b\d[\d,.]*\s?(?:k|grand)\b|\b\d[\d,.]*\s?(?:dollars|usd)\b)/gi;

/** Money on screen, as line boxes (a dollar figure on a thumbnail reads as an income claim, Brand Guide v11 Part 6). */
function moneyBoxes(ocr, padding = 4) {
  const out = [];
  for (const line of ocr.lines || []) {
    MONEY.lastIndex = 0;
    for (const m of String(line.text).matchAll(MONEY)) {
      const start = m.index, end = m.index + m[0].length;
      const spans = (line.spans || []).filter((sp) => sp.start < end && sp.end > start).map((sp) => sp.box);
      const px = padding / (ocr.width || 1920), py = padding / (ocr.height || 1080);
      const n = Math.max(1, line.text.length);
      const b = spans.length
        ? { x: Math.min(...spans.map((x) => x.x)), y: Math.min(...spans.map((x) => x.y)), w: Math.max(...spans.map((x) => x.x + x.w)) - Math.min(...spans.map((x) => x.x)), h: Math.max(...spans.map((x) => x.y + x.h)) - Math.min(...spans.map((x) => x.y)) }
        : { x: line.box.x + line.box.w * start / n, y: line.box.y, w: line.box.w * (end - start) / n, h: line.box.h };
      out.push({ what: "money", match: "[money]", box: { x: clamp(b.x - px, 0, 1), y: clamp(b.y - py, 0, 1), w: clamp(b.w + 2 * px, 0, 1), h: clamp(b.h + 2 * py, 0, 1) } });
    }
  }
  return out;
}

/**
 * What to black out on a problem frame: the house evidence rules (long digit runs, emails, phones, addresses, extra
 * words, faces) plus money, keeping the speaker's own face.
 */
export function problemRedactions(ocr, { identity = {}, extraWords = [], mainFace = null } = {}) {
  const hits = [...redactionsFor(ocr, { identity, extraWords, padding: 4 }), ...moneyBoxes(ocr)];
  return hits.filter((h) => {
    if (h.what !== "face" || !mainFace) return true;
    const f = h.box, a = mainFace;
    const ix = Math.max(0, Math.min(f.x + f.w, a.x + a.w) - Math.max(f.x, a.x)), iy = Math.max(0, Math.min(f.y + f.h, a.y + a.h) - Math.max(f.y, a.y));
    return !(ix * iy > 0.3 * Math.min(f.w * f.h, a.w * a.h));
  });
}

/**
 * The pairs, their thumbnails, the phone check, the craft notes and packaging.txt, in `<youtube dir>/packaging`.
 * Returns null (and makes nothing) when there are no titles to pair, so the caller keeps the plain frames.
 */
export async function makePackaging(ytDir, plan, output, { deps: over = {}, endscreen = null } = {}) {
  const deps = { ...realDeps, ...over };
  const structure = plan.structure || {};
  const pairs = pairsFromStructure(structure, plan);
  if (!pairs.length) return null;
  const duration = plan.video.duration;
  const dir = ensureDir(path.join(ytDir, "packaging"));
  // A re-run replaces the whole set: an old "Pair 2 problem.jpg" must not sit beside a new "Pair 2 now.jpg".
  for (const f of fs.readdirSync(dir)) if (/^Pair \d .+\.jpg$/.test(f) || ["phone", "look", "render", "phone-check.png", "packaging.txt", "packaging.json"].includes(f)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  const work = ensureDir(path.join(dir, "render"));
  let tokens = plan.style?.brand || resolveBrandTokens({ preset: plan.style || {} });
  useDisplayFont(fontSource(tokens.type?.display?.file) || (() => { try { return fontFile(plan.style, "Anton-Regular.ttf"); } catch { return undefined; } })());
  const greg = isGreg(tokens);
  for (const p of pairs) {
    p.lint = [...lintCopy(p.title, { greg }).map((l) => ({ ...l, where: "title" })), ...lintCopy(p.thumb.words.join(" "), { greg, kind: "thumb" }).map((l) => ({ ...l, where: "thumb" }))];
    if (p.thumb.words.length && p.lint.some((l) => l.where === "thumb" && l.level === "error")) {
      const short = p.thumb.short?.length && !lintCopy(p.thumb.short.join(" "), { greg, kind: "thumb" }).some((l) => l.level === "error") ? p.thumb.short : [];
      p.notes = [`thumbnail words "${p.thumb.words.join(" ")}" broke a rule; ${short.length ? `used "${short.join(" ")}"` : "left the words off"}`];
      p.thumb.words = short;
      p.lint = p.lint.filter((l) => l.where !== "thumb");
    }
    p.proofLine = proofLine(plan, p.proof, p.proofText);
  }
  const windows = overlayWindows(plan);
  const problem = pairs.find((p) => p.concept === "problem");
  const card = problem ? problemCard(plan, problem) : null;
  const times = candidateTimes(duration, [...pairs.map((p) => p.thumb.at), card?.t]);
  if (card && !times.some((t) => Math.abs(t - card.t) < 0.05)) times.push(card.t);
  let scored = [];
  try { scored = await deps.score(output, times.sort((a, b) => a - b), work); }
  catch (e) { warn(`packaging: frame scoring failed (${String(e.message).split("\n")[0]}); using plain times`); scored = times.map((t) => ({ t, score: 0, face: null })); }
  const frames = chooseFrames(pairs, scored, { duration, windows, card });
  tokens = prepareCoverAssets(work, plan, tokens);
  const identity = tokens.identity || {};
  const files = [];
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i], f = frames[i];
    p.notes ||= [];
    p.frame = { t: r3(f.t), source: f.source, score: r3(f.score || 0), ...(f.card ? { card: f.card.type } : {}) };
    const id = `pair-${i + 1}`;
    const framePng = path.join(work, "assets", `frame-${i + 1}.png`);
    try {
      await deps.extract(output, f.t, framePng);
      let screenBox = null, wholeFrame = false, frameOcr = null;
      if (p.concept === "problem" && f.card) {
        let ocr = null;
        try { ocr = await deps.ocr(framePng); } catch (e) { warn(`packaging: text reader failed on the problem frame (${String(e.message).split("\n")[0]})`); }
        if (!ocr) {
          p.notes.push("the picture text reader is missing, so the on-screen card could not be redacted: used a speaker frame instead");
          const alt = chooseFrames([{ ...p, concept: "answer" }], scored.filter((s) => frames.every((o) => Math.abs(o.t - s.t) >= 6)), { duration, windows })[0];
          Object.assign(f, alt, { card: null, source: "speaker" });
          p.frame = { t: r3(f.t), source: "speaker", score: r3(f.score || 0) };
          await deps.extract(output, f.t, framePng);
        } else {
          frameOcr = ocr;
          const boxes = problemRedactions(ocr, { identity, extraWords: plan.style?.evidence?.extraWords || [], mainFace: f.face });
          if (boxes.length) await deps.redact(framePng, boxes.map((b) => b.box), framePng, colorsFor(tokens).surface);
          const kinds = [...new Set(boxes.map((b) => b.what))];
          p.redacted = boxes.map((b) => b.what);
          const textBoxes = ocr.lines.map((l) => l.box);
          if (textBoxes.length) {
            const x = Math.min(...textBoxes.map((b) => b.x)), y = Math.min(...textBoxes.map((b) => b.y));
            screenBox = roundBox({ x: x * THUMB.w, y: y * THUMB.h, w: (Math.max(...textBoxes.map((b) => b.x + b.w)) - x) * THUMB.w, h: (Math.max(...textBoxes.map((b) => b.y + b.h)) - y) * THUMB.h });
          }
          wholeFrame = true;
          p.personCheck = `this frame shows the ${f.card.kind === "evidence" ? "screenshot" : "card"} on screen at ${fmt(f.t)}${f.card.text ? ` ("${f.card.text.slice(0, 60)}")` : ""}. ${boxes.length ? `Blacked out: ${kinds.map((k) => `${boxes.filter((b) => b.what === k).length} ${k === "digits" ? "number" : k === "money" ? "money amount" : k}${boxes.filter((b) => b.what === k).length === 1 ? "" : "s"}`).join(", ")}.` : "Nothing matched the redaction rules."} Look at it full size: no client name, number, face or message may be readable.`;
        }
      }
      if (p.concept === "problem" && !f.card) p.notes.push("no card or screenshot shows the problem in this video, so this pair shows it in words");
      // Text in the whole frame (the card frame's reading is the one before redaction).
      if (!frameOcr) { try { frameOcr = await deps.ocr(framePng); } catch { frameOcr = null; } }
      const frameLines = (frameOcr?.lines || []).filter((l) => (l.confidence ?? 1) >= 0.5 && letters(l.text).length >= 3);
      const shows = (lay) => { const v = visibleText(lay, frameLines); return wholeFrame ? v.filter(isElliott) : v; };
      let boost = 1;
      const build = (words, boost = 1) => {
        const gold = words.find((w) => w.toLowerCase() === String(p.thumb.gold || "").toLowerCase()) || words.at(-1) || "";
        return thumbLayout(p.concept, { face: f.face, words, gold, tokens, screenBox, wholeFrame, boost });
      };
      let words = p.thumb.words;
      let layout = build(words);
      if (words.length && !layout.text.fits && p.thumb.short?.length && p.thumb.short.join(" ") !== words.join(" ")) {
        p.notes.push(`${layout.text.reason} Used "${p.thumb.short.join(" ")}".`);
        words = p.thumb.short; layout = build(words);
      }
      if (words.length && !layout.text.fits) { p.notes.push(`${layout.text.reason} Left the words off.`); words = []; layout = build(words); }
      const renderOne = async (lay) => {
        const project = ensureDir(path.join(work, `${id}-project`));
        const link = path.join(project, "assets");
        fs.rmSync(link, { recursive: true, force: true });
        fs.symlinkSync(path.join(work, "assets"), link);
        fs.writeFileSync(path.join(project, "index.html"), thumbHTML(lay, { frame: `assets/frame-${i + 1}.png`, tokens }));
        const png = path.join(work, `${id}.png`);
        await deps.render(project, png);
        const jpg = path.join(dir, `Pair ${i + 1} ${p.job}.jpg`);
        await deps.toJpg(png, jpg);
        const phone = path.join(dir, "phone", `phone-${i + 1}.png`);
        ensureDir(path.dirname(phone));
        await deps.scale(jpg, phone, PHONE.w, PHONE.h, "area");
        let read = null;
        if (lay.text.words.length) {
          try {
            const big = path.join(work, `${id}-phone-x4.png`);
            await deps.scale(phone, big, PHONE.w * 4, PHONE.h * 4, "lanczos");
            const o = await deps.ocr(big);
            read = o ? o.lines : null;
          } catch (e) { warn(`packaging: phone read failed (${String(e.message).split("\n")[0]})`); }
        }
        let other = [];
        try { const o = await deps.ocr(jpg); other = o ? otherText(o.lines, lay.text.words) : []; } catch {}
        // A card or screenshot frame is meant to show its text; only someone else's brand is worth a word there.
        if (wholeFrame) other = other.filter(isElliott);
        return { jpg, phone, check: phoneCheck(lay, { read, needFace: p.concept !== "problem" }), other };
      };
      // Other words in the picture (a shirt logo, a sign): a tighter crop when it pushes them out and keeps the face whole.
      let seen = shows(layout);
      if (seen.length && !wholeFrame && f.face) {
        for (const b of [1.3, 1.5, 1.8]) {
          const tight = build(words, b), left = shows(tight);
          // Only a crop that still passes every measured phone check (the words read back after the render).
          if (left.length < seen.length && phoneCheck(tight, { needFace: p.concept !== "problem" }).pass) {
            p.notes.push(`cropped tighter to keep ${seen.filter((t) => !left.includes(t)).map((t) => `"${t}"`).join(", ")} out of the picture`);
            layout = tight; boost = b; seen = left;
            if (!seen.length) break;
          }
        }
      }
      let made = await renderOne(layout);
      const readFail = made.check.checks.find((c) => c.name === "reads at phone size" && !c.ok);
      if (readFail && p.thumb.short?.length && p.thumb.short.join(" ") !== words.join(" ")) {
        p.notes.push(`phone check: ${readFail.value}; tried "${p.thumb.short.join(" ")}"`);
        words = p.thumb.short; layout = build(words, boost); seen = shows(layout); made = await renderOne(layout);
      }
      const other = [...new Set([...seen, ...made.other])];
      if (other.length) {
        p.otherText = other;
        const elliott = other.filter(isElliott);
        if (greg && elliott.length) p.brandCheck = `Andy Elliott's brand shows in the picture (${elliott.map((t) => `"${t}"`).join(", ")}). No Elliott assets on a thumbnail: pick a frame or crop without it before upload.`;
      }
      p.file = made.jpg; p.phoneFile = made.phone; p.phone = made.check; p.layout = { look: layout.look, concept: layout.concept, cap: layout.text.cap, fontPx: layout.text.fontPx, lines: layout.text.lines, photo: layout.photo, panel: layout.panel, face: layout.face };
      p.shownWords = words;
      files.push(made.jpg);
      log(`packaging: pair ${i + 1} (${p.job}) "${p.title}" · ${layout.look} · frame ${fmt(f.t)} · phone check ${made.check.pass ? "pass" : "FAIL"}`);
    } catch (e) {
      p.notes.push(`thumbnail not made: ${String(e.message).split("\n")[0]}`);
      warn(`packaging: pair ${i + 1} thumbnail failed (${String(e.message).split("\n")[0]})`);
    }
  }
  // Claude's craft notes, phone size first, labels shuffled so the order says nothing.
  let critique = "";
  const made = pairs.filter((p) => p.file && p.phoneFile);
  if (made.length && deps.hasClaude()) {
    try {
      const look = ensureDir(path.join(dir, "look"));
      const labels = ["X", "Y", "Z"];
      const shift = [...String(plan.name || "")].reduce((n, ch) => n + ch.charCodeAt(0), 0) % made.length;
      const items = made.map((p, k) => ({ p, label: labels[(k + shift) % made.length] })).sort((a, b) => a.label.localeCompare(b.label));
      for (const it of items) { fs.copyFileSync(it.p.phoneFile, path.join(look, `${it.label}-phone.png`)); fs.copyFileSync(it.p.file, path.join(look, `${it.label}.jpg`)); }
      const reply = await deps.look(critiquePrompt(items.map((it) => ({ label: it.label, title: it.p.title, backed: it.p.proof != null ? `${fmt(it.p.proof)}${it.p.proofLine ? `: "${it.p.proofLine}"` : ""}` : "" }))), { cwd: dir, timeoutMs: 240000 });
      const json = firstJSON(reply, { lenient: true });
      for (const it of items) it.p.critique = parseCritique(json, it.label);
      critique = "done";
      fs.rmSync(look, { recursive: true, force: true });
    } catch (e) { warn(`packaging: craft notes skipped (${String(e.message).split("\n")[0]})`); }
  }
  // Failing pairs go last: pair 1 is what YouTube keeps when a test has no winner.
  for (const p of pairs) p.status = pairStatus(p);
  const rank = { ready: 0, check: 1, fix: 2 };
  const ordered = pairs.map((p, i) => ({ p, i })).sort((a, b) => (rank[a.p.status] - rank[b.p.status]) || (a.i - b.i)).map((x) => x.p);
  // Rename files to the final order.
  ordered.forEach((p, k) => {
    if (!p.file) return;
    const to = path.join(dir, `Pair ${k + 1} ${p.job}.jpg`);
    if (to !== p.file) { fs.renameSync(p.file, `${to}.tmp`); p.file = `${to}.tmp`; }
  });
  ordered.forEach((p, k) => { if (p.file?.endsWith(".tmp")) { const to = p.file.slice(0, -4); fs.renameSync(p.file, to); p.file = to; } });
  ordered.forEach((p, k) => { if (p.phoneFile) { const to = path.join(dir, "phone", `phone-${k + 1}.png.tmp`); fs.renameSync(p.phoneFile, to); p.phoneFile = to; } });
  ordered.forEach((p, k) => { if (p.phoneFile) { const to = path.join(dir, "phone", `phone-${k + 1}.png`); fs.renameSync(p.phoneFile, to); p.phoneFile = to; } });
  // Checks across the pairs, numbered as delivered: too alike at phone size, titles or words that say the same thing.
  const alikeOrdered = alikePairs(ordered.map((p) => { try { return p.file ? dHash(deps.gray9x8(p.file)) : null; } catch { return null; } }));
  const notesOrdered = lintPairs(ordered.map((p) => ({ ...p, thumb: { ...p.thumb, words: p.shownWords || [] } })));
  // The phone sheet.
  let sheet = null;
  try {
    const withPhone = ordered.filter((p) => p.phoneFile);
    if (withPhone.length) {
      withPhone.forEach((p, k) => fs.copyFileSync(p.phoneFile, path.join(work, "assets", `phone-${k + 1}.png`)));
      const project = ensureDir(path.join(work, "sheet-project"));
      const link = path.join(project, "assets");
      fs.rmSync(link, { recursive: true, force: true });
      fs.symlinkSync(path.join(work, "assets"), link);
      fs.writeFileSync(path.join(project, "index.html"), phoneSheetHTML(withPhone, { duration, tokens }));
      sheet = path.join(dir, "phone-check.png");
      await deps.render(project, sheet);
    }
  } catch (e) { warn(`packaging: phone sheet skipped (${String(e.message).split("\n")[0]})`); sheet = null; }
  const text = packagingText({ pairs: ordered, alike: alikeOrdered, pairNotes: notesOrdered, duration, opening: structure.opening ?? null, endscreen, critique });
  const txt = path.join(dir, "packaging.txt");
  fs.writeFileSync(txt, text);
  const manifest = {
    version: 1, duration: r3(duration), opening: structure.opening ?? null, craftNotes: critique ? CRAFT_LABEL : "skipped",
    pairs: ordered.map((p, k) => ({ pair: k + 1, job: p.job, concept: p.concept, status: p.status, draft: !!p.draft, title: p.title, why: p.why, proof: p.proof, proofLine: p.proofLine, words: p.shownWords || [], gold: p.thumb.gold, file: p.file ? path.basename(p.file) : null, frame: p.frame, layout: p.layout, phone: p.phone, lint: p.lint, notes: p.notes, personCheck: p.personCheck || null, brandCheck: p.brandCheck || null, otherText: p.otherText || [], redacted: p.redacted || [], critique: p.critique || null })),
    alike: alikeOrdered, pairNotes: notesOrdered, sheet: sheet ? path.basename(sheet) : null,
  };
  writeJSON(path.join(dir, "packaging.json"), manifest);
  fs.rmSync(work, { recursive: true, force: true });
  return { dir, text: txt, manifest, sheet, files: ordered.map((p) => p.file).filter(Boolean), pairs: ordered };
}

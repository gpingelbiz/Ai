// The final check on a plan's pro cards: rebuild every card from the words it claims to show, judge it with
// card-sense.mjs, repair what can be repaired and drop what cannot. Plan mode (inside the planner) allows any
// repair that passes the rules; final mode (the gate and the master check, after placement) also protects the
// render: a repair may not move the card's window more than a beat, grow it, or create a new collision.
import { CARDS } from "./pro-cards/index.mjs";
import { MARK_STRONG, WEAK_MARK, clean, displayText, endsSentenceAt, judgeCard, roleOf } from "./card-sense.mjs";
import {
  PRO_MIN_CARDS, applyCaptionSwaps, attachProWordMarks, findProCollisions, fitHolds, fitLines, groundCard, groundProOverlay,
  proSize, proSoundCues, seamCaptions,
} from "./pro.mjs";

const BUILTIN_TYPES = new Set(["correction", "compare", "steps", "stat", "wordMark", "label"]);
const FINAL_WINDOW = Object.freeze({ earlier: 0.6, later: 1.0 });

/** The card's spoken slots as checkable items: { name, role, from, to, text }. Label slots carry no word range and
 * are left out, so they are never judged or repaired (a plan or old card with no ranges anywhere reads unchecked). */
function itemsOf(card) {
  if (BUILTIN_TYPES.has(card.type)) {
    const p = card.phrases || [];
    if (card.type === "correction") return [{ name: "wrong", role: "pair", ...p[0] }, { name: "right", role: "pair", ...p[1] }].filter((it) => it.from != null);
    if (card.type === "compare") return [{ name: "left", role: "pair", ...p[0] }, { name: "right", role: "pair", ...p[1] }].filter((it) => it.from != null);
    if (card.type === "steps") return p.map((it, i) => ({ name: `items#${i}`, role: "list", ...it }));
    if (card.type === "stat") return p[0] ? [{ name: "value", role: "number", ...p[0] }] : [];
    if (card.type === "wordMark") return p[0] ? [{ name: "word", role: "mark", ...p[0] }] : [];
    if (card.type === "label") return p[0] ? [{ name: "text", role: "name", ...p[0] }] : [];
    return [];
  }
  const def = CARDS[card.type];
  if (!def) return [];
  const items = [];
  for (const [name, slot] of Object.entries(def.slots || {})) {
    if (slot.kind === "label") continue;
    for (const [i, it] of (card.slots?.[name] || []).entries()) {
      if (!Number.isInteger(it.from)) continue;
      items.push({ name: slot.repeat ? `${name}#${i}` : name, role: roleOf(card.type, name), from: it.from, to: it.to, text: it.text });
    }
  }
  return items;
}

function shownOf(card) {
  return itemsOf(card).map((it) => `"${it.text}"`).join(" / ");
}

function registryPick(card, spans) {
  const def = CARDS[card.type];
  const pick = {};
  for (const [name, slot] of Object.entries(def.slots || {})) {
    const existing = card.slots?.[name] || [];
    if (slot.kind === "label") {
      pick[name] = slot.repeat ? existing.map((it) => ({ text: it.text })) : (existing[0] ? { text: existing[0].text } : undefined);
      continue;
    }
    const build = (it, idx) => {
      const key = slot.repeat ? `${name}#${idx}` : name;
      const span = spans[key];
      const from = span ? span.from : it?.from, to = span ? span.to : it?.to;
      return Number.isInteger(from) ? { from, to } : undefined;
    };
    pick[name] = slot.repeat ? existing.map((it, idx) => build(it, idx)).filter(Boolean) : build(existing[0], 0);
  }
  return pick;
}

/** Rebuild a registry card from the words, keeping its id, group and placement. */
function regroundRegistry(card, spans, words) {
  const next = groundCard(registryPick(card, spans), card.type, words);
  if (!next) return null;
  return { ...next, id: card.id, ...(card.group ? { group: card.group } : {}), ...(card.place ? { place: card.place } : {}) };
}

/** Rebuild a built-in card from the words. The stat built-in's label has no stored word range once grounded, so a
 * value repair that would need re-grounding the whole card is treated as unsupported here (drop, not repair) — a
 * deviation from the plan's "built-in cards are rebuilt with groundProOverlay", kept because the finished stat
 * overlay simply does not carry that position any more. */
function regroundBuiltin(card, spans, words) {
  const span = (name, fallback) => (spans[name] ? { from: spans[name].from, to: spans[name].to } : { from: fallback.from, to: fallback.to });
  let pick;
  if (card.type === "correction") pick = { type: "correction", wrong: span("wrong", card.phrases[0]), right: span("right", card.phrases[1]) };
  else if (card.type === "compare") pick = { type: "compare", left: span("left", card.phrases[0]), right: span("right", card.phrases[1]) };
  else if (card.type === "steps") pick = { type: "steps", items: card.phrases.map((p, i) => span(`items#${i}`, p)) };
  else if (card.type === "wordMark") pick = { type: "wordMark", word: span("word", { from: card.word, to: card.word }).from };
  else if (card.type === "label") { const s = span("text", card.phrases[0]); pick = { type: "label", from: s.from, to: s.to }; }
  else return null; // stat: see above
  const next = groundProOverlay(pick, words);
  if (!next) return null;
  return { ...next, id: card.id, ...(card.place ? { place: card.place } : {}) };
}

function reground(card, spans, words) {
  return BUILTIN_TYPES.has(card.type) ? regroundBuiltin(card, spans, words) : regroundRegistry(card, spans, words);
}

// Mirrors the widths/sizes groundProOverlay uses for each built-in slot, so a display-text cleanup can re-fit lines
// without re-grounding the whole card.
const BUILTIN_LAYOUT = {
  correction: { wrong: [656, 52, 1], right: [656, 64, 1] },
  compare: { left: [274, 52, 3], right: [274, 52, 3] },
  stat: { value: [656, 128, 1] },
  label: { text: [656, 40, 1] },
};
function layoutOf(card, name) {
  if (card.type === "steps") return [208, 40, 2];
  if (BUILTIN_TYPES.has(card.type)) return BUILTIN_LAYOUT[card.type]?.[name] || null;
  const def = CARDS[card.type];
  const slot = def?.slots?.[name.split("#")[0]];
  return slot ? [slot.width || 656, slot.size || 52, slot.maxLines || 2] : null;
}

/** Re-fit every slot's lines after its display text is cleaned up (trailing punctuation only; the words never
 * change), skipping the word-mark's underline, which draws no text of its own. */
function retidy(card, reasons) {
  if (card.type === "wordMark") return card;
  let next = card;
  for (const it of itemsOf(card)) {
    const { text, reasons: itemReasons } = displayText(it.text, it.role);
    if (text === it.text) continue;
    reasons.push(...itemReasons);
    const layout = layoutOf(card, it.name);
    const lines = layout ? fitLines(text, layout[0], layout[1], layout[2]) : null;
    const setText = (phrase) => ({ ...phrase, text, ...(lines ? { lines, ...(lines.size ? { fontSize: lines.size } : {}) } : {}) });
    if (BUILTIN_TYPES.has(card.type)) {
      const idx = { wrong: 0, right: 1, left: 0, value: 0, text: 0 }[it.name] ?? Number(it.name.split("#")[1] || 0);
      next = { ...next, phrases: next.phrases.map((p, i) => (i === idx ? setText(p) : p)), ...(it.name === "text" ? { text } : {}) };
    } else {
      const [slotName, idxStr] = it.name.split("#");
      const idx = idxStr ? Number(idxStr) : 0;
      next = { ...next, slots: { ...next.slots, [slotName]: next.slots[slotName].map((p, i) => (i === idx ? setText(p) : p)) } };
      // I (2026-12-02): a registry card's own `.phrases` (kept alongside `.slots` from groundCard, for timing) is
      // a second copy of the same words. Matched by its word range, not by slot name/index, since the two arrays
      // are not ordered the same way — so no copy of a kept card is left showing the untidied text.
      if (Array.isArray(next.phrases)) next = { ...next, phrases: next.phrases.map((p) => (p.from === it.from && p.to === it.to ? setText(p) : p)) };
    }
  }
  return next;
}

/** K (2026-12-02): plain label fields a card carries with no word range to check against — the built-in stat's
 * top-level `.label`, and any registry slot of kind "label" (a heading the planner wrote, never spoken). These
 * are tidied like any other display text (as a "name" item) but never repaired or dropped for it: there is
 * nothing to re-derive them from. */
function tidyLabelFields(card, reasons) {
  let next = card;
  if (card.type === "stat" && typeof card.label === "string") {
    const { text, reasons: r } = displayText(card.label, "name");
    if (text !== card.label) { next = { ...next, label: text }; reasons.push(...r); }
  }
  const def = CARDS[card.type];
  for (const [name, slot] of Object.entries(def?.slots || {})) {
    if (slot.kind !== "label") continue;
    const existing = next.slots?.[name];
    if (!Array.isArray(existing) || !existing.length) continue;
    let changed = false;
    const updated = existing.map((item) => {
      if (!item || typeof item.text !== "string") return item;
      const { text, reasons: r } = displayText(item.text, "name");
      if (text === item.text) return item;
      changed = true;
      reasons.push(...r);
      return { ...item, text };
    });
    if (changed) next = { ...next, slots: { ...next.slots, [name]: updated } };
  }
  return next;
}

/** Move a weak underline to the strongest word of the same caption cue: a digit scores 3, a content word of 5+
 * letters scores length/10, plus 0.5 for the last content word of its sentence. No qualifying word drops the mark. */
function repairWeakMark(card, words, captions) {
  const group = Number.isInteger(card.caption) ? captions[card.caption]
    : captions.find((g) => g.words?.some((w) => Math.abs(w.start - card.start) < 0.01));
  if (!group?.words?.length) return null;
  const candidates = [];
  for (const gw of group.words) {
    const k = words.findIndex((w) => Math.abs(w.start - gw.start) < 0.005);
    if (k < 0) continue;
    const w = words[k], c = clean(w.text);
    let score = /\d/.test(c) ? 3 : MARK_STRONG.has(c) ? 2 : c.length >= 5 && !WEAK_MARK.has(c) ? c.length / 10 : 0;
    if (score <= 0) continue;
    if (endsSentenceAt(w)) score += 0.5;
    candidates.push({ k, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  // The strongest word may still be unusable (too close to its caption's own end for the underline to finish
  // drawing before the caption leaves): try the next-strongest rather than giving up on the first miss.
  for (const { k } of candidates) {
    const next = groundProOverlay({ type: "wordMark", word: k }, words);
    if (!next) continue;
    const [attached] = attachProWordMarks([next], captions);
    if (attached) return { ...attached, id: card.id };
  }
  return null;
}

/**
 * Judge and repair every card. mode "final" (after placement) also protects the window, size and collisions; mode
 * "plan" (before placement) allows any repair the rules accept. Returns { cards, report }.
 */
export function senseCards(cards, words, { mode = "plan", captions = [], fps = 30, level, hook = null } = {}) {
  const report = [];
  const kept = [];
  // S5 (independent check of Task 3): a card shape the rules did not expect (a slot value that is not the
  // integer/text pair everything above assumes, from/to past the end of `words`, a null slots object) must never
  // take the whole check down. Each card is judged in its own try; one that throws is left exactly as it was,
  // "unchecked", with the reason naming what broke.
  const safeShown = (c) => { try { return shownOf(c); } catch { return ""; } };
  for (const card of cards || []) {
    try {
      const items = itemsOf(card);
      const verdict = judgeCard({ type: card.type, items }, words, { mode });
      if (verdict.status === "unchecked") {
        kept.push(card);
        report.push({ id: card.id, type: card.type, before: shownOf(card), after: shownOf(card), status: "unchecked", reasons: [] });
        continue;
      }
      if (verdict.status === "drop") {
        if (card.type === "wordMark") {
          const moved = repairWeakMark(card, words, captions);
          if (moved) {
            kept.push(moved);
            report.push({ id: card.id, type: card.type, before: shownOf(card), after: shownOf(moved), status: "repaired", reasons: [`underline moved to ${moved.phrases?.[0]?.text || ""}`] });
            continue;
          }
        }
        report.push({ id: card.id, type: card.type, before: shownOf(card), after: "", status: "dropped", reasons: verdict.reasons });
        continue;
      }
      let result = card;
      const reasons = [];
      if (verdict.status === "fixed") {
        const grounded = reground(card, verdict.spans, words);
        if (!grounded) {
          report.push({ id: card.id, type: card.type, before: shownOf(card), after: "", status: "dropped", reasons: Object.values(verdict.spans).map((s) => s.because) });
          continue;
        }
        // T12: a freshly regrounded card still carries its full raw hold (fitHolds has not shortened it yet, since
        // that only happens once for the whole kept array below) — comparing the raw `end` against a placed
        // neighbour's real, already-shortened `end` reported a collision that was never really there (a trim that
        // only shrinks a card was being rejected for a timing overrun it did not actually have). Shorten it the
        // same way before the window/collision check so both sides compare like with like.
        const next = fitHolds([grounded], words)[0];
        if (mode === "final") {
          const ok = finalRepairOk(card, next, { allCards: cards, captions, hook });
          if (!ok) {
            report.push({ id: card.id, type: card.type, before: shownOf(card), after: "", status: "dropped", reasons: Object.values(verdict.spans).map((s) => s.because) });
            continue;
          }
        }
        result = next;
        reasons.push(...Object.values(verdict.spans).map((s) => s.because));
      }
      const tidyReasons = [];
      result = retidy(result, tidyReasons);
      const before = shownOf(card), after = shownOf(result);
      const status = verdict.status === "fixed" ? "repaired" : before === after ? "kept" : "tidied";
      kept.push(result);
      report.push({ id: card.id, type: card.type, before, after, status, reasons: [...reasons, ...tidyReasons] });
    } catch (e) {
      kept.push(card);
      const shown = safeShown(card);
      report.push({ id: card.id, type: card.type, before: shown, after: shown, status: "unchecked", reasons: [`check failed: ${String(e.message || e).split("\n")[0]}`] });
    }
  }
  // K: a plain label field (the stat's own `.label`, or any registry "label" slot) is tidied last, on every kept
  // card regardless of its spoken-item status — it carries no word range, so it is never part of the judge/repair
  // pass above and never changes a card's drop/keep fate, only whether its own text still ends in punctuation.
  const labelReasonsById = new Map();
  const finalKept = kept.map((card) => {
    const labelReasons = [];
    const tidied = tidyLabelFields(card, labelReasons);
    if (labelReasons.length) labelReasonsById.set(card.id, labelReasons);
    return labelReasons.length ? tidied : card;
  });
  const finalReport = report.map((row) => {
    const labelReasons = labelReasonsById.get(row.id);
    if (!labelReasons) return row;
    // R: a label fix that leaves the card's own shown (spoken) words exactly as they were is not a tidy worth
    // reporting — "tidied pro-2 (stat) \"4:00\" -> \"4:00\"" says nothing changed when something plainly did
    // not. Only bump the status when the before/after a reader actually sees differs.
    const status = row.status === "dropped" || row.status === "repaired" || row.before === row.after ? row.status : "tidied";
    return { ...row, status, reasons: [...row.reasons, ...labelReasons] };
  });
  return { cards: fitHolds(finalKept, words), report: finalReport };
}

/** Final mode's guard on a repair: it may not start earlier than 0.6s before, end later than 1.0s after, grow
 * past its old size, or collide with anything that did not collide before. */
function finalRepairOk(card, repaired, { allCards = [], captions = [], hook = null } = {}) {
  if (!(repaired.start >= card.start - FINAL_WINDOW.earlier)) return false;
  if (!(repaired.complete <= (card.complete ?? card.end) + FINAL_WINDOW.later)) return false;
  const before = proSize(card), after = proSize(repaired);
  if (before && after && (after.w > before.w || after.h > before.h)) return false;
  const candidate = { ...repaired, id: card.id, place: card.place };
  const others = allCards.filter((c) => c.id !== card.id && c.type !== "wordMark");
  const collisions = findProCollisions({ cards: [...others, candidate], captions, hook });
  return !collisions.some((hit) => hit.a === card.id || hit.b === card.id);
}

/**
 * The gate and master-check entry point: judge and repair a whole plan's pro cards, drop what cannot be fixed, and
 * keep the audio tracks and sound cues in step. Does nothing (and never mutates its input) when there are no pro
 * cards or no transcript to check them against.
 */
export function checkPlanCards(plan) {
  if (!Array.isArray(plan?.proGraphics) || !plan.proGraphics.length || !Array.isArray(plan?.words) || !plan.words.length) {
    return { plan, applied: [], problems: [], report: [] };
  }
  const words = plan.words;
  const fps = plan.style?.render?.fps || 30;
  const level = plan.style?.audio?.soundsVolume;
  const { cards, report } = senseCards(plan.proGraphics, words, { mode: "final", captions: plan.captions || [], fps, level, hook: plan.hook });
  const applied = [], problems = [];
  const droppedIds = new Set();
  const movedIds = new Set();
  const before = new Map(plan.proGraphics.map((c) => [c.id, c]));
  for (const row of report) {
    if (row.status === "dropped") {
      droppedIds.add(row.id);
      const reason = row.reasons[0] || "did not make sense";
      applied.push(`card sense: dropped ${row.id} (${row.type}) ${row.before}: ${reason}`);
      const start = before.get(row.id)?.start;
      problems.push(`Card ${row.id} at ${Number.isFinite(start) ? start.toFixed(2) : "?"}s (${row.type}) ${row.before}: ${reason}.`);
    } else if (row.status === "repaired") {
      applied.push(`card sense: repaired ${row.id} (${row.type}) ${row.before} -> ${row.after}: ${row.reasons[0] || "did not make sense as said"}`);
      if (before.get(row.id)?.start !== cards.find((c) => c.id === row.id)?.start) movedIds.add(row.id);
    } else if (row.status === "tidied") {
      applied.push(`card sense: tidied ${row.id} (${row.type}) ${row.before} -> ${row.after}`);
    }
  }
  let tracks = plan.audio?.tracks;
  if (Array.isArray(tracks) && (droppedIds.size || movedIds.size)) {
    const cueStart = new Map(proSoundCues(cards, { fps, level }).map((c) => [c.eventId, c.start]));
    tracks = tracks
      .filter((t) => !droppedIds.has(t.eventId))
      .map((t) => (movedIds.has(t.eventId) && cueStart.has(t.eventId) ? { ...t, start: cueStart.get(t.eventId) } : t));
  }
  // A card that stood in for the captions (slot "caption-swap") hid the caption lines under it. When that card is
  // dropped or moved, the captions are worked out again from the full set (proCaptionSource) for the cards that
  // are left, so the reel never plays a stretch of speech with no captions and no card.
  let finalCards = cards, captions = plan.captions;
  const swapGone = [...droppedIds, ...movedIds].some((id) => before.get(id)?.place?.slot === "caption-swap");
  if (swapGone && Array.isArray(plan.proCaptionSource) && plan.proCaptionSource.length) {
    const H = plan.canvas?.height || 1920;
    const swapped = applyCaptionSwaps(cards, seamCaptions(cards, plan.proCaptionSource, { H }));
    captions = swapped.groups;
    finalCards = attachProWordMarks(swapped.cards, captions);
    applied.push(`card sense: captions put back where a removed card had stood in for them (${(plan.captions || []).length} -> ${captions.length} lines)`);
  }
  const nonMark = finalCards.filter((c) => c.type !== "wordMark");
  if (nonMark.length < PRO_MIN_CARDS) applied.push(`card sense: ${nonMark.length} cards left (floor ${PRO_MIN_CARDS}); the master check will replan`);
  const next = { ...plan, proGraphics: finalCards, ...(captions !== plan.captions ? { captions } : {}), ...(tracks ? { audio: { ...plan.audio, tracks } } : {}) };
  return { plan: next, applied, problems, report };
}

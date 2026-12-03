// Task 3: the cold reader. One model call per pro edit that reads each kept card as a viewer with the sound off —
// the card alone, never the spoken audio — and keeps it, repairs it from the speaker's own words, or drops it. The
// plain rules (card-sense.mjs) catch what is clearly broken; the better picker (pro.mjs) asks for whole thoughts;
// neither can tell that a grammatical line says nothing on its own, or sits on the wrong card type. See
// ~/Reels/research/2026-12-02-card-sense/PLAN.md, "Task 3: cold reader".
import fs from "node:fs";
import path from "node:path";
import { claudeText, firstJSON, hasClaude } from "./claude.mjs";
import { log, sha1, writeJSON } from "./util.mjs";
import { CARDS, rootOf } from "./pro-cards/index.mjs";
import { SINGLE_LINE_TYPES, endsSentenceAt } from "./card-sense.mjs";
import { findProCollisions, groundCard, proSize } from "./pro.mjs";
import { senseCards } from "./card-check.mjs";

const BUILTIN_TYPES = new Set(["correction", "compare", "steps", "stat", "wordMark", "label"]);
// Built-ins carry no hint in the registry (they are not CARDS entries); a plain, generic line each, never an
// example of any specific card's words.
const BUILTIN_HINT = {
  correction: "a wrong way struck through, then the right way he gives",
  compare: "two things set side by side",
  steps: "a short numbered list of items",
  stat: "a number he states, with the thing it counts",
  wordMark: "one caption word underlined for emphasis",
  label: "a short named caption with no words of its own",
};

function hintFor(type) {
  if (BUILTIN_TYPES.has(type)) return BUILTIN_HINT[type] || "";
  return CARDS[type]?.hint || CARDS[rootOf(type)]?.hint || "";
}

/** The single spoken (non-label, non-repeat) slot name of a registry type, or null when it has none, more than
 * one, or is a built-in. Only a card with exactly one such slot can be repaired from a single from/to pair. */
function singleSpokenSlot(type) {
  const def = CARDS[type];
  if (!def) return null;
  const spoken = Object.entries(def.slots || {}).filter(([, s]) => s.kind !== "label" && !s.repeat);
  return spoken.length === 1 ? spoken[0][0] : null;
}

function labelSlotNames(type) {
  const def = CARDS[type];
  return Object.entries(def?.slots || {}).filter(([, s]) => s.kind === "label").map(([name]) => name);
}

/** Every text-bearing item on a card, built-in or registry, spoken items carrying from/to, label items not. Read
 * only — never used to judge a card (that stays card-sense.mjs's job). */
function displayItems(card) {
  if (BUILTIN_TYPES.has(card.type)) {
    const p = card.phrases || [];
    if (card.type === "correction") return [{ name: "wrong", ...p[0] }, { name: "right", ...p[1] }].filter((it) => it.text != null);
    if (card.type === "compare") return [{ name: "left", ...p[0] }, { name: "right", ...p[1] }].filter((it) => it.text != null);
    if (card.type === "steps") return p.map((it, i) => ({ name: `items#${i}`, ...it }));
    if (card.type === "stat") {
      const items = p[0] ? [{ name: "value", ...p[0] }] : [];
      if (typeof card.label === "string") items.push({ name: "label", text: card.label, label: true });
      return items;
    }
    if (card.type === "wordMark") return p[0] ? [{ name: "word", ...p[0] }] : [];
    if (card.type === "label") return p[0] ? [{ name: "text", ...p[0] }] : [];
    return [];
  }
  const def = CARDS[card.type];
  if (!def) return [];
  const items = [];
  for (const [name, slot] of Object.entries(def.slots || {})) {
    for (const [i, it] of (card.slots?.[name] || []).entries()) {
      items.push({ name: slot.repeat ? `${name}#${i}` : name, text: it.text, from: it.from, to: it.to, label: slot.kind === "label" });
    }
  }
  return items;
}

/** "a / b", label items as "[name: text]" — the exact words the viewer would read on screen. */
function shownText(card) {
  return displayItems(card).map((it) => (it.label ? `[${it.name.split("#")[0]}: ${it.text}]` : `"${it.text}"`)).join(" / ");
}

/** The word range a card's own spoken items cover (earliest from, latest to), or null for a card with none (a
 * bare label). Built the same way pro.mjs's proCardRange does, kept local so this file never needs a card to be
 * fully grounded in the exact shape proCardRange expects. */
function spokenRange(card) {
  const items = displayItems(card).filter((it) => !it.label && Number.isInteger(it.from));
  if (!items.length) return null;
  return { from: Math.min(...items.map((it) => it.from)), to: Math.max(...items.map((it) => it.to)) };
}

/** The card's own sentence, plus the one before it (item D): enough for the reader to tell "says nothing alone"
 * from "short but whole" without hearing the audio. */
function sentenceWindow(words, from, to) {
  let start = from;
  while (start > 0 && !endsSentenceAt(words[start - 1])) start--;
  let windowStart = start;
  if (start > 0) {
    let prevStart = start - 1;
    while (prevStart > 0 && !endsSentenceAt(words[prevStart - 1])) prevStart--;
    windowStart = prevStart;
  }
  let end = to;
  while (end < words.length - 1 && !endsSentenceAt(words[end])) end++;
  return { from: windowStart, to: end };
}

/** The allowed-list for a type swap: every SINGLE_LINE_TYPES root whose own slot is at least as long as the
 * longest spoken item already on the card (so a repair never needs to invent room that is not there). */
function allowedTypes(maxLen) {
  return Object.entries(SINGLE_LINE_TYPES)
    .filter(([type, slotName]) => (CARDS[type]?.slots?.[slotName]?.maxChars || 0) >= maxLen)
    .map(([type]) => type);
}

export function readerPrompt(cards, words) {
  const lines = cards.map((card, i) => {
    const range = spokenRange(card);
    const items = displayItems(card);
    const maxLen = Math.max(0, ...items.filter((it) => !it.label).map((it) => String(it.text || "").length));
    const allowed = allowedTypes(maxLen);
    const win = range ? sentenceWindow(words, range.from, range.to) : null;
    const sentence = win ? words.slice(win.from, win.to + 1).map((w, k) => `${win.from + k} ${w.text}`).join(" ") : "(no spoken words)";
    return `c${i} | ${card.type} (${hintFor(card.type)}) | shows: ${shownText(card)} | sentence: ${sentence} | allowed types: ${allowed.join(", ") || "(none)"}`;
  });
  return [
    "You are a cold reader checking on-screen cards for a short vertical video. The viewer has the SOUND OFF and reads only the card. For each card you get its id, its type and what that type is for, the exact words printed on it, and the spoken sentence it came from with a word index before each word.",
    "Answer two questions per card:",
    '1. reads: Read alone, does the card say one complete thing a stranger would understand? A piece of a sentence, a phrase that starts or ends mid-thought, a lone word that needs its sentence, or a phrase that only points ("think about this", "over here") is false.',
    "2. fits: Does the type fit the words? A red flag must be a real mistake or warning sign; a rule must be an instruction; a question card must be a real question; a stat must be a number he states; a single big word must be the one word the sentence turns on; true/false and verdict cards must contain his judgment.",
    'If either answer is false you may suggest a repair that uses ONLY the speaker\'s own words in order from the sentence given: "from" and "to" word indexes for a better span, and/or "type" from the allowed list given for that card. Never invent words.',
    'Reply with JSON only: {"cards":[{"id":"c3","reads":true,"fits":false,"type":"rule","from":120,"to":131,"why":"short reason"}]}',
    ...lines,
  ].join("\n");
}

/** Build the repaired card the reader's answer asks for: the suggested span (or the card's own, if the reader
 * left it out), in a type from the allowed list for that card, carrying over any label text the card already had
 * (a heading is never spoken, so a repair can never re-derive it from words). Null when the card or the
 * suggestion does not fit the single-spoken-slot shape this can rebuild — a pair, list, correction, compare,
 * steps or built-in card is dropped rather than guessed at. */
function applyRepair(card, answer, words) {
  if (BUILTIN_TYPES.has(card.type)) return null;
  if (!singleSpokenSlot(card.type)) return null;
  const targetType = typeof answer.type === "string" && CARDS[answer.type] ? answer.type : card.type;
  const slotName = singleSpokenSlot(targetType);
  if (!slotName) return null;
  const range = spokenRange(card);
  const from = Number.isInteger(answer.from) ? answer.from : range?.from;
  const to = Number.isInteger(answer.to) ? answer.to : range?.to ?? from;
  if (!Number.isInteger(from) || !Number.isInteger(to) || to < from || from < 0 || to >= words.length) return null;
  const pick = { [slotName]: { from, to } };
  for (const name of labelSlotNames(targetType)) {
    const existing = card.slots?.[name]?.[0]?.text;
    if (existing != null) pick[name] = existing;
  }
  const grounded = groundCard(pick, targetType, words);
  if (!grounded) return null;
  return { ...grounded, id: card.id, ...(card.place ? { place: card.place } : {}), ...(targetType === card.type && card.group ? { group: card.group } : {}) };
}

// Item A: when a kept card already carries a `.place` (replanProCards's refill mode hands the reader every card
// the plain rules already kept and placed, not only fresh candidates), a repair must stay inside the same
// final-mode limits card-check.mjs's own final check already enforces: the time window, no larger size, no new
// collision. A plan-time candidate (makeProGraphics, before placement) carries no `.place`, so this never runs
// for it — exactly the plan-mode repair the base Task 3 spec already allows. card-check.mjs keeps its own copy
// of this window; it is not exported, so it is mirrored here rather than widening that file's exports.
const FINAL_WINDOW = Object.freeze({ earlier: 0.6, later: 1.0 });
function finalModeOk(original, repaired, others) {
  if (!(repaired.start >= original.start - FINAL_WINDOW.earlier)) return false;
  if (!((repaired.complete ?? repaired.end) <= (original.complete ?? original.end) + FINAL_WINDOW.later)) return false;
  const before = proSize(original), after = proSize(repaired);
  if (before && after && (after.w > before.w || after.h > before.h)) return false;
  const candidate = { ...repaired, id: original.id, place: original.place };
  const collisions = findProCollisions({ cards: [...others, candidate] }).filter((hit) => hit.a === original.id || hit.b === original.id);
  return !collisions.length;
}

/** The cache key for one card: the sha1 of its type, shown words, spoken range and the word count — the same
 * card read against a changed transcript, or after a span repair, gets a fresh question. */
function cacheKey(card, wordCount) {
  const range = spokenRange(card) || {};
  return sha1(JSON.stringify([card.type, shownText(card), range.from ?? null, range.to ?? null, wordCount]));
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Read every card as a viewer with the sound off. Returns `{ cards, report }`: `cards` is the input, in order,
 * with a reader-approved repair swapped in or a rejected card removed; `report` is one row per input card,
 * `{ id, type, shown, verdict: "kept" | "repaired" | "dropped", why, after? }`.
 *
 * Fails safe: any throw, timeout, bad JSON or an unavailable model keeps every card that reached this function
 * (the ones that already passed the plain rules) and logs it — never half-applies an answer it could not finish
 * reading.
 */
// E.3 tuning (item-E proof on the four known-weak reels): a wordMark underlines one word inside a caption that
// is already fully on screen — it is never its own "card" a viewer reads alone, so judging it by "does this say
// one complete thing" is the wrong standard (the plain rules' own "weak underline" check already owns its
// quality). A built-in `label` card is a short heading the planner writes, never spoken — "Decisions already
// made" in the plan says these stay as they are, the same as any other label-kind slot. Neither type is sent to
// the reader; both are kept untouched.
const READER_EXEMPT = new Set(["wordMark", "label"]);

export async function coldReadCards(cards, words, { workDir, ask = claudeText, available = hasClaude, timeoutMs = 120000 } = {}) {
  const all = cards || [];
  if (!all.length) return { cards: all, report: [] };
  const exempt = all.filter((c) => READER_EXEMPT.has(c.type));
  const exemptReport = exempt.map((c) => ({ id: c.id, type: c.type, shown: shownText(c), verdict: "kept", why: "not read: not a card a viewer reads alone" }));
  const merge = ({ cards: readCards, report: readReport }) => {
    const byId = new Map(all.map((c, i) => [c.id, i]));
    const cardsOut = [...readCards, ...exempt].sort((a, b) => (byId.get(a.id) ?? 0) - (byId.get(b.id) ?? 0));
    const reportOut = [...readReport, ...exemptReport].sort((a, b) => (byId.get(a.id) ?? 0) - (byId.get(b.id) ?? 0));
    return { cards: cardsOut, report: reportOut };
  };
  const list = all.filter((c) => !READER_EXEMPT.has(c.type));
  if (!list.length) return { cards: all, report: exemptReport };
  const cacheFile = workDir ? path.join(workDir, "card-reader.json") : null;
  let cache = {};
  if (cacheFile) { try { cache = JSON.parse(fs.readFileSync(cacheFile, "utf8")) || {}; } catch {} }
  const keys = list.map((c) => cacheKey(c, words.length));
  const keep = (reason) => {
    log(`card reader: ${reason}; kept the ${list.length} card${list.length === 1 ? "" : "s"} that passed the plain rules`);
    return { cards: list, report: list.map((c, i) => ({ id: c.id, type: c.type, shown: shownText(c), verdict: "kept", why: reason })) };
  };
  if (!available()) return merge(keep("unavailable (no model available)"));

  const pending = list.map((c, i) => ({ card: c, index: i, key: keys[i] })).filter(({ key }) => !cache[key]);
  let answers = new Map(); // index -> raw model answer ({reads, fits, type, from, to, why}) or null (not mentioned)
  const start = Date.now();
  if (pending.length) {
    let reply;
    try {
      const prompt = readerPrompt(pending.map((p) => p.card), words);
      const raw = await withTimeout(ask(prompt, { timeoutMs }), timeoutMs, `card reader timed out after ${Math.round(timeoutMs / 1000)}s`);
      reply = firstJSON(raw, { lenient: true });
      if (!Array.isArray(reply?.cards)) throw new Error("bad JSON: no cards array in the reply");
    } catch (e) {
      const msg = String(e?.message || e).split("\n")[0];
      return merge(keep(`unavailable (${msg})`));
    }
    for (let i = 0; i < pending.length; i++) {
      const found = reply.cards.find((r) => r?.id === `c${i}`);
      answers.set(pending[i].index, found || null);
    }
  }

  const resultCards = [];
  const report = [];
  let kept = 0, repaired = 0, dropped = 0;
  for (let i = 0; i < list.length; i++) {
    const card = list[i];
    const shown = shownText(card);
    const cached = cache[keys[i]];
    if (cached) {
      if (cached.verdict === "dropped") { dropped++; report.push({ id: card.id, type: card.type, shown, verdict: "dropped", why: cached.why }); continue; }
      kept += cached.verdict === "kept" ? 1 : 0;
      repaired += cached.verdict === "repaired" ? 1 : 0;
      resultCards.push(cached.card || card);
      report.push({ id: card.id, type: card.type, shown, verdict: cached.verdict, why: cached.why, ...(cached.after ? { after: cached.after } : {}) });
      continue;
    }
    const answer = answers.get(i);
    let verdict = "kept", why = "reads and fits its type", after;
    let finalCard = card;
    if (!answer) {
      verdict = "kept"; why = "the reader did not flag this card";
    } else if (answer.reads !== false && answer.fits !== false) {
      verdict = "kept"; why = answer.why || "reads and fits its type";
    } else {
      const hasRepair = Number.isInteger(answer.from) || Number.isInteger(answer.to) || (typeof answer.type === "string" && answer.type !== card.type);
      const repairedCard = hasRepair ? applyRepair(card, answer, words) : null;
      if (repairedCard) {
        const { cards: checked, report: checkReport } = senseCards([repairedCard], words, { mode: "plan" });
        const row = checkReport[0];
        const passedPlain = row && (row.status === "kept" || row.status === "tidied");
        const candidate = passedPlain ? checked[0] : null;
        const passedFinal = !candidate || !card.place || finalModeOk(card, candidate, list.filter((c) => c.id !== card.id));
        if (candidate && passedFinal) {
          finalCard = candidate;
          after = shownText(finalCard);
          verdict = after === shown ? "kept" : "repaired";
          why = answer.why || "repaired from the speaker's own words";
        } else {
          verdict = "dropped";
          why = passedPlain ? `${answer.why || "did not read as one complete thing"} (repair would move past the final-mode window)` : (answer.why || "did not read as one complete thing");
        }
      } else {
        verdict = "dropped"; why = answer.why || "did not read as one complete thing";
      }
    }
    if (verdict === "dropped") { dropped++; report.push({ id: card.id, type: card.type, shown, verdict, why }); }
    else {
      if (verdict === "kept") kept++; else repaired++;
      resultCards.push(finalCard);
      report.push({ id: card.id, type: card.type, shown, verdict, why, ...(after ? { after } : {}) });
    }
    if (cacheFile) cache[keys[i]] = { id: card.id, type: card.type, shown, verdict, why, ...(after ? { after } : {}), ...(verdict === "dropped" ? {} : { card: finalCard }) };
  }
  if (cacheFile) writeJSON(cacheFile, cache);
  const secs = ((Date.now() - start) / 1000).toFixed(1);
  log(`card reader: read ${list.length} card${list.length === 1 ? "" : "s"}, kept ${kept}, repaired ${repaired}, dropped ${dropped} in ${secs} s`);
  return merge({ cards: resultCards, report });
}

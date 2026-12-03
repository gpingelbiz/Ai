// Plain rules on the words a card shows, read from the spoken transcript itself (no model call, never fails, runs
// offline inside `reel build` and the master check). A card is judged by its ROLE (how strictly its spoken slot is
// read): a "line" must be a whole clause or sentence, a "pair" or "list" side may be a short phrase, a "name" or
// "number" may be a single word, a "word" is the one big word a sentence turns on. See
// ~/Reels/research/2026-12-02-card-sense/PLAN.md for the write-up this file follows.
import { CARDS, rootOf } from "./pro-cards/index.mjs";

const lc = (s) => String(s || "").toLowerCase().replace(/[’‘]/g, "'");
/** Lowercase, apostrophe kept, every other punctuation stripped: how word lists are matched. */
export const clean = (s) => lc(s).replace(/[^a-z0-9']/g, "");
/** Lowercase, letters and digits only (no apostrophe): how the integrity check compares text to words. */
export const stripLettersDigits = (s) => lc(s).replace(/[^a-z0-9]/g, "");

export const HANG = new Set([
  "about", "of", "to", "for", "with", "from", "into", "onto", "at", "by", "in", "on", "the", "a", "an", "my", "your",
  "his", "her", "their", "our", "its", "this", "that", "these", "those", "and", "or", "but", "so", "because", "if",
  "when", "than", "as", "are", "is", "was", "were", "be", "been", "am", "will", "would", "can", "could", "should",
  "must", "have", "has", "had", "do", "does", "did", "don't", "not", "just", "really", "very", "like", "gonna",
  "wanna", "gotta", "um", "uh",
  // A contracted "be" still needs its predicate ("you're", "that's") just as the spelled-out form does: without
  // this, trimming a trailing filler run can stop one word early and leave something worse than the original
  // ("When you say you're gonna do something and you do it," trimmed only down to "When you say you're").
  "i'm", "you're", "we're", "they're", "it's", "that's", "he's", "she's", "there's", "here's", "who's", "what's",
  "where's", "how's",
]);
export const DEPENDENT = new Set([
  "of", "to", "into", "onto", "from", "with", "about", "by", "based", "because", "cause", "since", "that", "which",
  "who", "whom", "whose", "than", "whether", "unless", "until", "though", "although",
]);
export const SUBORDINATORS = new Set([
  "if", "when", "whenever", "because", "since", "while", "although", "though", "unless", "until", "once", "as",
  "after", "before",
]);
export const CLAUSE_CONJ = new Set(["and", "but", "so", "or", "then", "yet"]);
export const DET = new Set(["a", "an", "the", "my", "your", "his", "her", "our", "their", "its", "this", "that", "these", "those", "some", "any"]);
const PRONOUNS = new Set(["i", "you", "he", "she", "it", "we", "they", "me", "him", "her", "us", "them", "my", "your", "his", "its", "our", "their", "this", "that", "these", "those"]);
const BE_FORMS = new Set(["am", "is", "are", "was", "were", "be", "been", "being"]);
const AUX = new Set(["will", "would", "can", "could", "should", "must", "have", "has", "had", "do", "does", "did", "don't"]);
// Mirrors gate.mjs's own FILLER set so the two checks never disagree about what counts as filler.
export const GATE_FILLER = new Set(["right", "ok", "okay", "so", "um", "uh", "like", "yeah", "yes", "no", "well", "and", "but", "you", "know", "i", "mean", "guys", "alright", "hey", "oh", "wow"]);
export const LONE_VAGUE = new Set(["nothing", "everything", "something", "anything", "this", "that", "it", "these", "those", "nobody", "everybody", "everyone", "someone", "here", "there", "what", "which", "who", "when", "how", "why", "just", "really", "very", "so", "then", "now", "you", "they", "we", "i"]);
export const WEAK_MARK = new Set([
  "really", "just", "very", "actually", "literally", "basically", "there", "here", "again", "normally", "like",
  "so", "okay", "right", "now", "then", "well", "kind", "sort", "thing", "things", "stuff", "gonna", "wanna",
  "gotta", "also", "too", "even", "still", "maybe", "probably",
  // A contracted pronoun+"be" is exactly as weak a word to underline as the two words spelled out.
  "i'm", "you're", "we're", "they're", "it's", "that's", "he's", "she's",
  ...PRONOUNS, ...BE_FORMS, ...AUX, ...LONE_VAGUE, ...GATE_FILLER,
]);

// Filler words that may trail a comma-cut item without the rule firing ("that's it, okay" is fine to cut on).
const COMMA_FILLER_TAIL = new Set(["okay", "ok", "right", "yeah", "you", "know", "alright", "guys", "man", "bro", "dude", "brother"]);
const SENTENCE_FILLER_LEAD = new Set(["okay", "ok", "right", "yeah", "alright", "well", "so", "and", "but", "now", "um", "uh"]);

const TEASE_LIST = [
  "think about this", "think about that", "think about it", "think about why this works", "over here",
  "right here", "right there", "look at this", "look at that", "check this out", "you know what happens",
  "you know what", "guess what", "here's the thing", "here's why", "here's what", "let me tell you",
  "listen to this", "watch this", "your best guess", "you know what i mean", "does that make sense",
  "make sense", "you know",
];
export const TEASE = new Set(TEASE_LIST);
const TEASE_LEAD = /^(like|so|okay|and|but|now|hey|well|right)[,]?\s+/i;
const TEASE_TRAIL = /\s+(guys|man|bro|dude|brother|dog)[.,!?]*$/i;
/** Strip a leading filler word, trailing punctuation and a trailing address term, lowercased. */
export function teaseKey(text) {
  let t = String(text || "").trim();
  let prev;
  do { prev = t; t = t.replace(TEASE_LEAD, ""); } while (t !== prev);
  t = t.replace(TEASE_TRAIL, "");
  t = t.replace(/[.,!?;:]+$/, "").trim();
  return lc(t);
}

export const SINGLE_LINE_TYPES = Object.freeze({
  rule: "rule", quote: "quote", "key-insight": "insight", "sticky-note": "note", "script-highlight": "line",
  "marker-highlight": "line", "red-flag": "mistake", trap: "trap", "crossed-out": "habit", "ask-this": "question",
  "save-this": "line",
});

const NUMBER_SLOT = /^(value\d?|number|total|counts?|score|leftScore|rightScore|percent\d|share|time\d?|date|start|end|metric|samples)$/;
const QUESTION_ROOTS = new Set(["ask-this", "lesson-question", "search-bar", "search-explainer"]);
const PAIR_SLOTS = new Set([
  "left", "right", "before", "after", "do", "dont", "up", "down", "weaker", "better", "old", "new", "wrong", "avoid",
  "first", "second", "example1", "example2", "firstContext", "secondContext", "leftDetail", "rightDetail",
]);
// "label -> name" (the bullet under Built-in types) generalizes to any slot literally named label, registry or not,
// so a short arrow/heading caption is judged as a name, not forced through the line role's 4-word minimum.
const NAME_SLOTS = new Set([
  "term", "title", "title1", "title2", "title3", "title4", "topic1", "topic2", "topic3", "topics", "headline",
  "heading", "name", "leftTeam", "rightTeam", "event", "subject", "focus", "hub", "root", "context", "detail",
  "detail1", "detail2", "detail3", "detail4", "oneDetail", "twoDetail", "threeDetail", "one", "two", "three",
  "label",
]);

/** How strictly a spoken slot is judged. Built-in types (correction, compare, steps, stat, wordMark, label) are
 * not in the CARDS registry, so they are matched by type name first. */
export function roleOf(type, slotName) {
  if (type === "correction" || type === "compare") return "pair";
  if (type === "steps") return "list";
  if (type === "stat") return slotName === "label" ? "name" : "number";
  if (type === "wordMark") return "mark";
  if (type === "label") return "name";
  const def = CARDS[type];
  const slot = def?.slots?.[slotName];
  if (slot?.repeat) return "list";
  if (NUMBER_SLOT.test(slotName)) return "number";
  if (slotName === "question" || slotName === "query" || QUESTION_ROOTS.has(rootOf(type))) return "question";
  if (def?.family === "distinction" || PAIR_SLOTS.has(slotName)) return "pair";
  if (slotName === "loss") return "cost";
  if (rootOf(type) === "big-word" && slotName === "word") return "word";
  if (NAME_SLOTS.has(slotName)) return "name";
  if (def?.family === "conversation") return "speech";
  return "line";
}

const SENTENCE_END = /[.!?]["'”’)\]]*$/;
/** True when the sentence this word closes also ends it (a real sentence boundary, not just a clause comma). */
export function endsSentenceAt(word) {
  return SENTENCE_END.test(String(word?.text || "").trim());
}
function startsNewSentence(words, i) {
  return i <= 0 || endsSentenceAt(words[i - 1]);
}

/** No word in `words[i-30..i+30]` ends a sentence: the sparsely punctuated long-pro / long-pro2 transcripts. */
export function lowPunct(words, i) {
  const from = Math.max(0, i - 30), to = Math.min(words.length - 1, i + 30);
  for (let k = from; k <= to; k++) if (endsSentenceAt(words[k])) return false;
  return true;
}

// AM/PM written in caps is the time unit, not the auxiliary verb "am"; only the lowercase spelling means "am" the
// filler word ("1:00 AM" trimming to "1:00" would quietly swap a real clock time for an ambiguous one).
const isTimeUnit = (raw) => /^(AM|PM)\.?$/.test(String(raw || "").trim());
const trailPunct = (word) => (String(word?.text || "").trim().match(/([,;:–-])\s*$/) || [])[1] || null;
const isContentWord = (w) => { const c = clean(w); return c.length >= 3 && !WEAK_MARK.has(c); };

/** Everything after `after` up to the next sentence end (or the end of the transcript). */
function restOfSentence(words, after) {
  const out = [];
  for (let k = after + 1; k < words.length; k++) {
    out.push(words[k]);
    if (endsSentenceAt(words[k])) break;
  }
  return out;
}

function onlyFiller(rest) {
  return rest.every((w) => COMMA_FILLER_TAIL.has(clean(w.text)) || !clean(w.text));
}

/** R1: cut at a comma (etc.) the sentence runs past, with real words still to come. Line and speech items only. */
function checkR1(item, words, punct, role) {
  if (!["line", "speech"].includes(role)) return null;
  if (!punct || !/[,;:–-]/.test(punct)) return null;
  const rest = restOfSentence(words, item.to);
  if (!rest.length || onlyFiller(rest)) return null;
  return "cut at a comma the sentence runs past";
}

/** R2a: a line/question item that starts mid-sentence. Runs (contiguous slots in the same card) share one start. */
// A sweep over 302 real cards (2026-12-02) showed R2a firing on almost any mid-sentence start regardless of the
// opening word ("just keep doing it again and again and record yourself." dropped nearly half the corpus's
// non-mark cards: 65 of 104 reels fell under the 2-card floor). Spoken English chains clauses with no hard
// boundary far more often than it leaves one dangling, so the rule is narrowed to the case the evidence actually
// shows: a span that opens on a subordinating word (if/when/because/while/once/...) and so needs the clause it
// was cut from. A plain word with no comma before it ("just", "getting", "someone", and the like) is left to read as the
// complete thought the planner meant it to be; R2b still catches the preposition/relative-pronoun openers.
function checkR2a(item, words, { role, isRunStart, runFrom }) {
  if (!["line", "question"].includes(role) || !isRunStart) return null;
  if (item.exemptStart) return null;
  const from = runFrom;
  if (!SUBORDINATORS.has(clean(words[from].text))) return null;
  if (startsNewSentence(words, from)) return null;
  const prevWord = words[from - 1];
  const prevText = String(prevWord.text || "").trim();
  if (/[,;:"]$/.test(prevText)) return null;
  const prevClean = clean(prevWord.text);
  if (CLAUSE_CONJ.has(prevClean) && from - 2 >= 0 && /[,;:"]$/.test(String(words[from - 2].text || "").trim())) return null;
  return "starts in the middle of a thought";
}

/** R2b: a line/question/speech item whose first word needs what came before it. */
function checkR2b(item, words, { role, isRunStart, runFrom }) {
  if (!["line", "question", "speech"].includes(role) || !isRunStart) return null;
  const first = clean(words[runFrom].text);
  if (!DEPENDENT.has(first)) return null;
  // Exception: the item runs to the end of its sentence and has a comma-separated main clause after the opener.
  const rest = words.slice(runFrom, item.to + 1);
  const endsSentence = endsSentenceAt(words[item.to]);
  const hasCommaClause = rest.some((w, i) => i > 0 && i < rest.length - 1 && /,\s*$/.test(String(w.text || "").trim()));
  if (endsSentence && hasCommaClause) return null;
  return `starts on a word that needs what came before (${words[runFrom].text})`;
}

/** R3: any spoken item that ends hanging on a word that needs what comes after it. A real question is exempt: a
 * question idiomatically ends on a preposition all the time ("what's going on?", "who's it to?"), where the same
 * ending in a declarative genuinely reads as cut off. */
function checkR3(item, words) {
  const lastWordRaw = String(words[item.to].text || "").trim();
  if (/\?$/.test(lastWordRaw) || isTimeUnit(lastWordRaw)) return null;
  const last = clean(lastWordRaw);
  const lastRaw = lc(lastWordRaw).replace(/[^a-z.]/g, "");
  if (HANG.has(last) || lastRaw === "so." || lastRaw === "like.") return `ends hanging on ${words[item.to].text}`;
  return null;
}

/** R3c: a line item with no end punctuation that stops mid-clause. */
function checkR3c(item, words, role) {
  if (role !== "line") return null;
  const lastWord = words[item.to];
  if (endsSentenceAt(lastWord) || /[,;:–-]\s*$/.test(String(lastWord.text || "").trim())) return null;
  const next = words[item.to + 1];
  if (!next) return null;
  const nextClean = clean(next.text);
  // A next word that is itself a conjunction, a subordinator, or a word that needs what comes after IT (the HANG
  // list) is not something worth including either, so stopping right before it is the clause's natural edge —
  // exactly where trimming a trailing HANG word off an item lands.
  if (CLAUSE_CONJ.has(nextClean) || SUBORDINATORS.has(nextClean) || HANG.has(nextClean)) return null;
  return "stops in the middle of a clause";
}

/** R4: a lone word that says nothing alone. Numbers always pass; name uses W1/W3/W6, list uses only W1. */
function checkR4(item, words, role) {
  const oneWord = item.from === item.to;
  if (!oneWord && role !== "word") return null;
  if (!oneWord) return null; // the word role is always exactly one word by construction
  if (role === "number") return null;
  const word = words[item.from];
  const c = clean(word.text);
  const raw = String(word.text || "").trim();
  const subset = role === "name" ? ["W1", "W3", "W6"] : role === "list" ? ["W1"] : ["W1", "W2", "W3", "W4", "W5", "W6"];
  const fails = [];
  if (subset.includes("W1")) {
    const prevForHyphen = words[item.from - 1], nextForHyphen = words[item.from + 1];
    const fragment = /^-/.test(String(nextForHyphen?.text || "")) || /-$/.test(String(prevForHyphen?.text || "").trim()) || /^-/.test(raw) || /-$/.test(raw);
    if (c.length < 3 || WEAK_MARK.has(c) || fragment) fails.push("too short or a filler word");
  }
  if (subset.includes("W2") && /[,;]\s*$/.test(raw)) fails.push("followed by a comma");
  if (subset.includes("W3")) {
    const prev = words[item.from - 1];
    if (prev && DET.has(clean(prev.text))) fails.push("comes right after the/a");
  }
  if (subset.includes("W4") && endsSentenceAt(word)) {
    const prev = words[item.from - 1];
    if (prev && (PRONOUNS.has(clean(prev.text)) || BE_FORMS.has(clean(prev.text)))) fails.push("ends a sentence after only a pronoun or 'be'");
  }
  if (subset.includes("W5")) {
    const prev = words[item.from - 1];
    if (prev && ["that", "which", "who", "when", "where", "if", "because"].includes(clean(prev.text))) fails.push("comes right after that/which/who/when/where/if/because");
  }
  if (subset.includes("W6")) {
    const soloStart = startsNewSentence(words, item.from);
    const soloEnd = endsSentenceAt(word) || item.from === words.length - 1;
    if (soloStart && soloEnd) fails.push("is a one-word sentence");
  }
  if (!fails.length) return null;
  return `a lone word that says nothing alone (${fails[0]})`;
}

/** R5: text that only points or teases. */
function checkR5(item, words) {
  const text = words.slice(item.from, item.to + 1).map((w) => w.text).join(" ");
  if (TEASE.has(teaseKey(text))) return `only points or teases (${teaseKey(text)})`;
  return null;
}

const MIN_WORDS = { line: 4, question: 3, speech: 2 };
function checkMinWords(item, words, role) {
  const min = MIN_WORDS[role];
  if (!min) return null;
  let span = words.slice(item.from, item.to + 1);
  let i = 0;
  while (i < span.length - 1 && SENTENCE_FILLER_LEAD.has(clean(span[i].text))) i++;
  const count = span.length - i;
  return count < min ? "too few words to say a whole thing" : null;
}

const TRUE_FALSE_RE = /\b(true|false|not|isn'?t|aren'?t|wasn'?t|never|wrong|right|myth|lie)\b/i;
const VERDICT_RE = /\b(yes|no|not|never|keep|cut|approved?|reject(ed)?|wrong|right)\b/i;
const COST_RE = /\d|\$|%|\b(dollars?|grand|k|money|cash|deals?|clients?|sales?|commissions?|income|revenue|hours?|days?|weeks?|months?|years?|time|calls?|appointments?|leads?)\b/i;
const UNLOCK_RE = /\b(permission|yes|yeah|okay|ok|sure|allow\w*|go ahead|agree\w*|let me|green light)\b/i;
const ARROW_IGNORE = new Set(["here", "there", "this", "that", "look", "see", "over", "right"]);

/** R6: the card's type fit the words it is given. */
function checkR6(item, words, { role, type }) {
  const text = words.slice(item.from, item.to + 1).map((w) => w.text).join(" ");
  if (role === "question" && !/\?\s*$/.test(text.trim())) return `type does not fit: ${type} needs a question`;
  const root = rootOf(type);
  if (root === "true-false" && !TRUE_FALSE_RE.test(text)) return `type does not fit: ${type} needs a true/false judgment`;
  if (root === "verdict-stamp" && !VERDICT_RE.test(text)) return `type does not fit: ${type} needs a verdict`;
  if (role === "cost" && !COST_RE.test(text)) return `type does not fit: ${type} needs a money, time or count word`;
  if (root === "unlock" && !UNLOCK_RE.test(text)) return `type does not fit: ${type} needs a yes or permission`;
  if (root === "arrow") {
    const content = words.slice(item.from, item.to + 1).filter((w) => { const c = clean(w.text); return c.length >= 2 && !ARROW_IGNORE.has(c); });
    if (content.length < 2) return `type does not fit: ${type} needs to name the thing`;
  }
  return null;
}

/** Judge one spoken item (already has integer from/to). Returns a reason string, or null when it passes. */
function judgeItem(item, words, ctx) {
  const { role, type } = ctx;
  const punct = trailPunct(words[item.to]);
  return checkR1(item, words, punct, role)
    || checkR2a(item, words, ctx)
    || checkR2b(item, words, ctx)
    || checkR3(item, words)
    || checkR3c(item, words, role)
    || checkR4(item, words, role)
    || checkR5(item, words)
    || checkMinWords(item, words, role)
    || checkR6(item, words, { role, type })
    || null;
}

/** Trim trailing HANG/filler words off an item; the minimum word count must still hold. */
function trimTrailing(item, words, role) {
  let to = item.to;
  const min = MIN_WORDS[role] || 1;
  while (to > item.from) {
    const w = clean(words[to].text);
    const isFiller = !isTimeUnit(words[to].text) && (HANG.has(w) || WEAK_MARK.has(w));
    if (!isFiller) break;
    if (to - item.from + 1 <= min) break;
    to--;
  }
  return to === item.to ? null : { from: item.from, to, how: "dangling end cut" };
}

/** Grow an item to the edges of its clause (nearest comma/semicolon/colon or sentence boundary on each side). */
function growToClause(item, words) {
  let from = item.from, to = item.to;
  while (from > 0 && !/[,;:.!?]$/.test(String(words[from - 1].text || "").trim())) from--;
  while (to < words.length - 1 && !/[,;:.!?]$/.test(String(words[to].text || "").trim())) to++;
  return from === item.from && to === item.to ? null : { from, to, how: "grown to the whole clause" };
}

/** Grow an item to the edges of its sentence, skipping a leading clause conjunction. */
function growToSentence(item, words) {
  let from = item.from, to = item.to;
  while (from > 0 && !endsSentenceAt(words[from - 1])) from--;
  while (to < words.length - 1 && !endsSentenceAt(words[to])) to++;
  if (CLAUSE_CONJ.has(clean(words[from]?.text)) && from < to) from++;
  return from === item.from && to === item.to ? null : { from, to, how: "grown to the whole clause" };
}

/** Try, in order: as is, trim trailing filler, grow to clause, grow to sentence. The first clean span wins. */
export function repairItem(item, words, ctx) {
  const { role, canGrow = true } = ctx;
  const candidates = [item, trimTrailing(item, words, role)];
  if (canGrow) candidates.push(growToClause(item, words), growToSentence(item, words));
  for (const cand of candidates) {
    if (!cand) continue;
    const next = { from: cand.from, to: cand.to };
    // A candidate's own start is what R2a/R2b must judge, not the original run's start: a span grown left past it
    // is itself the new run (and a trimmed or unchanged span is still the run it always was).
    const nextCtx = next.from === ctx.runFrom ? ctx : { ...ctx, runFrom: next.from, isRunStart: true };
    if (!judgeItem(next, words, nextCtx)) return { from: next.from, to: next.to, how: cand.how || "as is" };
  }
  return null;
}

/** Cleans the on-screen text only: a trailing comma/colon/dash and surrounding quotes always go; a trailing full
 * stop goes on short items (1-3 words) and on number/name/list items, but stays on a 4+ word line. "?" and "!"
 * always stay. */
export function displayText(text, role) {
  let t = String(text || "");
  const reasons = [];
  t = t.replace(/^["'“‘]+/, "");
  const beforeTail = t;
  t = t.replace(/["'”’]*[,;:–-]\s*["'”’]*$/, "").replace(/["'”’]+$/, "");
  if (t !== beforeTail) reasons.push("display: trailing comma removed");
  const words = t.trim().split(/\s+/).filter(Boolean);
  if (/\.\s*$/.test(t)) {
    const dropPeriod = words.length <= 3 || ["number", "name", "list"].includes(role);
    if (dropPeriod) { t = t.replace(/\.\s*$/, ""); reasons.push("display: full stop removed"); }
  }
  return { text: t.trim(), reasons };
}

/** Low-punctuation passages (lowPunct) skip the rules that assume real sentence punctuation. */
function applyLowPunctSkip(reason, item, words, role) {
  if (!reason) return reason;
  if (!lowPunct(words, item.from)) return reason;
  const skipped = ["cut at a comma the sentence runs past", "starts in the middle of a thought", "stops in the middle of a clause"];
  if (skipped.includes(reason)) return null;
  if (role === "question" && reason.endsWith("needs a question")) return null;
  return reason;
}

/**
 * Judge a whole card. `card` carries `type` and a list of spoken items built by the caller (card-check.mjs), each
 * `{ name, role, from, to }` in reveal order, plus any label items `{ name, role, text }` (unchecked, no from/to).
 * Returns { status: "unchecked" | "ok" | "fixed" | "drop", reasons: [...], spans: { [name]: {from,to} } }.
 */
export function judgeCard(card, words, { mode = "plan" } = {}) {
  const items = (card.items || []).filter((it) => it.from != null);
  if (!items.length) return { status: "unchecked", reasons: [] };
  if (items.some((it) => !Number.isInteger(it.from) || !Number.isInteger(it.to))) return { status: "unchecked", reasons: [] };
  const type = card.type;
  const ordered = [...items].sort((a, b) => a.from - b.from);
  // Integrity first: the item's text must be the words it claims to span.
  for (const it of items) {
    const said = stripLettersDigits(words.slice(it.from, it.to + 1).map((w) => w.text).join(""));
    const have = stripLettersDigits(it.text);
    if (said !== have) return { status: "drop", reasons: [`words differ from what is said`] };
  }
  // Runs: contiguous items (no gap) share one start for R2a/R2b.
  const runFromOf = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const runFrom = prev && prev.to + 1 === ordered[i].from ? runFromOf.get(prev) : ordered[i].from;
    runFromOf.set(ordered[i], runFrom);
  }
  // Only a line/question/speech span is ever worth growing to a clause or sentence edge: a pair, list, name, number
  // or the one big word is a short identifying phrase by design, so a failing one is trimmed or dropped, not grown.
  const canGrowRole = (role) => ["line", "question", "speech"].includes(role);
  const spans = {};
  const reasons = [];
  let anyFixed = false;
  for (const it of items) {
    // A word mark only underlines a word already shown in the caption; it has its own rule (Marks, below), not the
    // line/pair/word battery that judges an item meant to stand on its own.
    if (it.role === "mark") continue;
    const runFrom = runFromOf.get(it) ?? it.from;
    const isRunStart = runFrom === it.from;
    const exemptStart = isRunStart && ["name", "number"].includes(it.role);
    const ctx = { role: it.role, type, isRunStart, runFrom, exemptStart, canGrow: canGrowRole(it.role) };
    let reason = judgeItem(it, words, ctx);
    reason = applyLowPunctSkip(reason, it, words, it.role);
    if (!reason) continue;
    const fix = repairItem(it, words, ctx);
    if (fix && (fix.from !== it.from || fix.to !== it.to)) { spans[it.name] = { ...fix, because: reason }; anyFixed = true; }
    else { reasons.push(reason); }
  }
  // Passage: pair sides at most 20 words apart; list items within 40 words. An empty spoken item.
  for (const it of items) if (it.from > it.to) reasons.push("an empty slot");
  const pairItems = items.filter((it) => it.role === "pair");
  if (pairItems.length >= 2) {
    const a = pairItems[0], b = pairItems.at(-1);
    if (Math.abs(a.from - b.from) > 20) reasons.push("pair sides are too far apart");
  }
  const listItems = items.filter((it) => it.role === "list");
  if (listItems.length >= 2) {
    const a = listItems[0], b = listItems.at(-1);
    if (Math.abs(a.from - b.from) > 40) reasons.push("pair sides are too far apart");
  }
  // Marks: a wordMark word in WEAK_MARK or shorter than 3 letters.
  if (type === "wordMark") {
    const it = items[0];
    const c = clean(words[it.from]?.text);
    if (c.length < 3 || WEAK_MARK.has(c)) reasons.push("weak underline");
  }
  if (reasons.length) return { status: "drop", reasons };
  if (anyFixed) return { status: "fixed", reasons: [], spans };
  return { status: "ok", reasons: [] };
}

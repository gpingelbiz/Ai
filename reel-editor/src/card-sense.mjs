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
// T9: these read as plenty strong standing alone under an underline — the opposite of the vague "this/that/it"
// LONE_VAGUE is about — so they are never weak and always worth scoring highly as a mark's new word.
export const MARK_STRONG = new Set([
  "nobody", "everybody", "everyone", "everything", "nothing", "anything", "anyone", "never", "always", "all",
  "none", "every",
]);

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

// T1 (2026-12-02 tuning round, Greg via the coordinator): a trailing comma is display clean-up only (displayText
// already drops it on every item, giving a "tidied" card), never a reason to drop or shorten a card. The old
// comma rule is removed outright; checkOpensUnfinished below covers the case it used to catch along with R2b.

const QUESTION_OPENERS = new Set([
  "what", "why", "how", "who", "whom", "whose", "where", "when", "which", "is", "are", "was", "were", "do", "does",
  "did", "can", "could", "would", "should", "will", "have", "has",
]);

/** T2: a span that opens on a subordinator (if/when/because/while/once/...), wherever it sits, must run the whole
 * length of its sentence — the main clause belongs with it just as much as the subordinate clause does ("because
 * there's no time." needs "[they don't chase] anything beyond the deals they already have in the pipeline,"
 * ahead of it just as much as "if you keep pushing things off like this," needs what follows the comma). Checked
 * against the run's own first and last word, never a seam inside it. Repair grows the run out to its sentence
 * (both directions); if that still does not fit the slot, the card is dropped. */
function checkOpensUnfinished(item, words, { role, isRunStart, runFrom, runTo }) {
  if (!["line", "question", "speech"].includes(role) || !isRunStart) return null;
  if (!SUBORDINATORS.has(clean(words[runFrom].text))) return null;
  let sentFrom = runFrom;
  while (sentFrom > 0 && !endsSentenceAt(words[sentFrom - 1])) sentFrom--;
  let sentTo = runTo;
  while (sentTo < words.length - 1 && !endsSentenceAt(words[sentTo])) sentTo++;
  if (runFrom === sentFrom && runTo === sentTo) return null;
  return `opens a thought it does not finish (${words[runFrom].text})`;
}

/** R2b: a line/question/speech item whose first word needs what came before it. T7: a wh-word that is also a
 * normal question opener (who/which/whom/whose) is exempt when the span itself is a question. */
function checkR2b(item, words, { role, isRunStart, runFrom }) {
  if (!["line", "question", "speech"].includes(role) || !isRunStart) return null;
  const first = clean(words[runFrom].text);
  if (!DEPENDENT.has(first)) return null;
  const text = words.slice(item.from, item.to + 1).map((w) => w.text).join(" ");
  const isQuestion = role === "question" || /\?\s*$/.test(text.trim());
  if (isQuestion && QUESTION_OPENERS.has(first)) return null;
  // Exception: the item runs to the end of its sentence and has a comma-separated main clause after the opener.
  const rest = words.slice(runFrom, item.to + 1);
  const endsSentence = endsSentenceAt(words[item.to]);
  const hasCommaClause = rest.some((w, i) => i > 0 && i < rest.length - 1 && /,\s*$/.test(String(w.text || "").trim()));
  if (endsSentence && hasCommaClause) return null;
  return `starts on a word that needs what came before (${words[runFrom].text})`;
}

// T5: a last word that ends its sentence (. ? !) is not hanging — a declarative ending on a vague pronoun
// ("Keep track of that.", "Prospects can hear that.") or a sentence-final preposition ("...what they invested
// into.") is a real, if plain, finished sentence — except "so." and "like.", which read as cut off regardless.
function checkR3(item, words) {
  const lastWordRaw = String(words[item.to].text || "").trim();
  const lastRaw = lc(lastWordRaw).replace(/[^a-z.]/g, "");
  if (lastRaw === "so." || lastRaw === "like.") return `ends hanging on ${words[item.to].text}`;
  if (/[.?!]$/.test(lastWordRaw) || isTimeUnit(lastWordRaw)) return null;
  const last = clean(lastWordRaw);
  if (HANG.has(last)) return `ends hanging on ${words[item.to].text}`;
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

// T8: "followed by a comma" (W2) and "comes right after the/a" (W3) are about a word that was visibly cut off a
// longer phrase — that reading only holds for the one big word a sentence turns on. A label/name item, a pair
// side, a correction side or a list item is already a short, planner- or planner-adjacent unit by design ("cake",
// "summit", "finished," / "started."), so only W1 (too short or filler) ever applies to them; a pair/correction/
// list side that is nothing but filler ("okay?") still fails on W1.
// G (2026-12-02, second tuning round): a short capitalized term is a real word, not a fragment — "AI" is Greg's
// main keyword, and "GHL", "CRM", "ROI", "DM", "IG" read the same way. Checked on the RAW text (clean() would
// lowercase it first and lose the distinction).
export function isCapTerm(raw) {
  const s = String(raw || "").replace(/[^A-Za-z0-9]/g, "");
  return /^[A-Z0-9]+$/.test(s) && (s.match(/[A-Z]/g) || []).length >= 2;
}
/** R4: a lone word that says nothing alone. Numbers always pass; name uses W1, everything but word uses W1.
 * H (2026-12-02): W6 (one-word sentence) used to apply to name too, but a one-word title said as its own sentence
 * ("Leverage.") is a fine label — W6 is the word role's own check now. */
function checkR4(item, words, role) {
  const oneWord = item.from === item.to;
  if (!oneWord && role !== "word") return null;
  if (!oneWord) return null; // the word role is always exactly one word by construction
  if (role === "number") return null;
  const word = words[item.from];
  const c = clean(word.text);
  const raw = String(word.text || "").trim();
  const subset = role === "word" ? ["W1", "W2", "W3", "W4", "W5", "W6"] : ["W1"];
  const fails = [];
  if (subset.includes("W1")) {
    const prevForHyphen = words[item.from - 1], nextForHyphen = words[item.from + 1];
    const fragment = /^-/.test(String(nextForHyphen?.text || "")) || /-$/.test(String(prevForHyphen?.text || "").trim()) || /^-/.test(raw) || /-$/.test(raw);
    if (fragment) fails.push("too short or a filler word");
    else if (!isCapTerm(raw) && (c.length < 3 || WEAK_MARK.has(c))) fails.push("too short or a filler word");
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

// T6: a span that is a whole sentence (starts where a sentence starts, ends where it ends) is exempt outright —
// "It's changing perspective.", "He's very persuasive." are both complete sentences despite being short. A span
// that is only PART of a sentence still needs the line minimum, now 3 rather than 4 ("talk extremely fast.").
const MIN_WORDS = { line: 3, question: 3, speech: 2 };
function checkMinWords(item, words, role) {
  const min = MIN_WORDS[role];
  if (!min) return null;
  if (startsNewSentence(words, item.from) && endsSentenceAt(words[item.to])) return null;
  let span = words.slice(item.from, item.to + 1);
  let i = 0;
  while (i < span.length - 1 && SENTENCE_FILLER_LEAD.has(clean(span[i].text))) i++;
  const count = span.length - i;
  return count < min ? "too few words to say a whole thing" : null;
}

const TRUE_FALSE_RE = /\b(true|false|not|isn'?t|aren'?t|wasn'?t|never|wrong|right|myth|lie)\b/i;
const VERDICT_RE = /\b(yes|no|not|never|keep|cut|approved?|reject(ed)?|wrong|right)\b/i;
const COST_RE = /\d|\$|%|\b(dollars?|grand|k|money|cash|broke|bankrupt|debt|savings|paycheck|rent|deals?|clients?|sales?|commissions?|income|revenue|hours?|days?|weeks?|months?|years?|time|calls?|appointments?|leads?)\b/i;
const UNLOCK_RE = /\b(permission|yes|yeah|okay|ok|sure|allow\w*|go ahead|agree\w*|let me|green light)\b/i;
const ARROW_IGNORE = new Set(["here", "there", "this", "that", "look", "see", "over", "right"]);

/** R6: the card's type fit the words it is given. T7: a question also passes on an interrogative opener (who,
 * what, where, is, do, can, ...), not only a literal "?". */
function checkR6(item, words, { role, type }) {
  const text = words.slice(item.from, item.to + 1).map((w) => w.text).join(" ");
  if (role === "question" && !/\?\s*$/.test(text.trim()) && !QUESTION_OPENERS.has(clean(words[item.from].text))) {
    return `type does not fit: ${type} needs a question`;
  }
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

/** Judge one spoken item (already has integer from/to). T4: the opening checks only ever run on the run's first
 * word (isRunStart, already threaded through ctx); the closing checks (R3, R3c) only ever run on the run's last
 * word (isRunEnd) — a seam between two slots of the same run is judged by neither. Returns a reason string, or
 * null when it passes. */
function judgeItem(item, words, ctx) {
  const { role, type, isRunEnd } = ctx;
  return checkOpensUnfinished(item, words, ctx)
    || checkR2b(item, words, ctx)
    || (isRunEnd ? checkR3(item, words) : null)
    || (isRunEnd ? checkR3c(item, words, role) : null)
    || checkR4(item, words, role)
    || checkR5(item, words)
    || checkMinWords(item, words, role)
    || checkR6(item, words, { role, type })
    || null;
}

// T3: a trim may remove at most 2 trailing HANG/filler words, never more, and the minimum word count must still
// hold; the result is then re-judged from scratch like any other candidate, so a trim that still ends badly
// ("When you say you're gonna do something and you do it," trimmed only down to "When you say you do") is
// rejected rather than accepted, and repairItem falls through to growing the span or dropping the card.
/** Trim at most 2 trailing HANG/filler words off an item; the minimum word count must still hold. */
function trimTrailing(item, words, role) {
  let to = item.to;
  const min = MIN_WORDS[role] || 1;
  let removed = 0;
  while (to > item.from && removed < 2) {
    const w = clean(words[to].text);
    const isFiller = !isTimeUnit(words[to].text) && (HANG.has(w) || WEAK_MARK.has(w));
    if (!isFiller) break;
    if (to - item.from + 1 <= min) break;
    to--;
    removed++;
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
    // A candidate's own start and end are what the opening/closing checks must judge, not the original run's: a
    // span grown or trimmed away from either edge is itself the new run (start to end).
    const moved = next.from !== ctx.runFrom || next.to !== ctx.runTo;
    const nextCtx = moved ? { ...ctx, runFrom: next.from, isRunStart: true, runTo: next.to, isRunEnd: true } : ctx;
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
    // C (2026-12-02): a pair side drops its full stop whatever its length, so the two sides of one card never
    // disagree ("not to argue" / "build the other side's file" — not "...argue" against "...file.").
    const dropPeriod = words.length <= 3 || ["number", "name", "list", "pair"].includes(role);
    if (dropPeriod) { t = t.replace(/\.\s*$/, ""); reasons.push("display: full stop removed"); }
  }
  return { text: t.trim(), reasons };
}

/** Low-punctuation passages (lowPunct) skip the rules that assume real sentence punctuation. */
function applyLowPunctSkip(reason, item, words, role) {
  if (!reason) return reason;
  if (!lowPunct(words, item.from)) return reason;
  if (reason === "stops in the middle of a clause") return null;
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
  // T4: contiguous items (no gap) are one run. The opening checks read only the run's first word and the closing
  // checks only its last; a seam between two slots of the same run ("the stakes are" + "small enough") is judged
  // by neither.
  const runFromOf = new Map(), runToOf = new Map();
  for (let i = 0; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const runFrom = prev && prev.to + 1 === ordered[i].from ? runFromOf.get(prev) : ordered[i].from;
    runFromOf.set(ordered[i], runFrom);
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    const next = ordered[i + 1];
    const runTo = next && ordered[i].to + 1 === next.from ? runToOf.get(next) : ordered[i].to;
    runToOf.set(ordered[i], runTo);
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
    const runTo = runToOf.get(it) ?? it.to;
    const isRunStart = runFrom === it.from;
    const isRunEnd = runTo === it.to;
    const ctx = { role: it.role, type, isRunStart, runFrom, runTo, isRunEnd, canGrow: canGrowRole(it.role) };
    let reason = judgeItem(it, words, ctx);
    reason = applyLowPunctSkip(reason, it, words, it.role);
    if (!reason) continue;
    const fix = repairItem(it, words, ctx);
    if (fix && (fix.from !== it.from || fix.to !== it.to)) { spans[it.name] = { ...fix, because: reason }; anyFixed = true; }
    else { reasons.push(reason); }
  }
  // T10: pair sides at most 45 words apart; list items within 60 words. An empty spoken item.
  for (const it of items) if (it.from > it.to) reasons.push("an empty slot");
  const pairItems = items.filter((it) => it.role === "pair");
  if (pairItems.length >= 2) {
    const a = pairItems[0], b = pairItems.at(-1);
    if (Math.abs(a.from - b.from) > 45) reasons.push("pair sides are too far apart");
  }
  const listItems = items.filter((it) => it.role === "list");
  if (listItems.length >= 2) {
    const a = listItems[0], b = listItems.at(-1);
    if (Math.abs(a.from - b.from) > 60) reasons.push("pair sides are too far apart");
  }
  // Marks: a wordMark word shorter than 3 letters or in WEAK_MARK is weak, except a digit (a "24" or "150" is
  // never weak to begin with — flagging it only sent it looking for, and finding, itself), the quantifiers in
  // MARK_STRONG (T9), which read as plenty strong standing alone, and a short capitalized term (G), which is a
  // real word ("AI") rather than a fragment.
  if (type === "wordMark") {
    const it = items[0];
    const c = clean(words[it.from]?.text);
    if (!MARK_STRONG.has(c) && !isCapTerm(words[it.from]?.text) && !/\d/.test(c) && (c.length < 3 || WEAK_MARK.has(c))) reasons.push("weak underline");
  }
  if (reasons.length) return { status: "drop", reasons };
  if (anyFixed) return { status: "fixed", reasons: [], spans };
  return { status: "ok", reasons: [] };
}

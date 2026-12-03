// Task 3: the cold reader reads each pro card with the sound off and keeps, repairs or drops it. See
// ~/Reels/research/2026-12-02-card-sense/PLAN.md, "Task 3: cold reader".
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readerPrompt, coldReadCards } from "../src/card-reader.mjs";
import { groundCard } from "../src/pro.mjs";

const wordsAt = (text, start = 3, step = 0.3) => text.split(" ").map((text, i) => ({ text, start: +(start + i * step).toFixed(3), end: +(start + i * step + 0.25).toFixed(3) }));
const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-reader-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

// 0 People 1 quit 2 before 3 the 4 breakthrough. 5 Review 6 your 7 numbers 8 every 9 single 10 week 11 without 12 fail.
const WORDS = wordsAt("People quit before the breakthrough. Review your numbers every single week without fail.");

function card(type, slot, from, to, id) {
  return { ...groundCard({ [slot]: { from, to } }, type, WORDS), id };
}

test("readerPrompt lists each card with its id, type, shown words, sentence and allowed types", () => {
  const whole = card("rule", "rule", 5, 12, "pro-0"); // "Review your numbers every single week without fail."
  const fragment = card("key-insight", "insight", 1, 3, "pro-1"); // "quit before the"
  const prompt = readerPrompt([whole, fragment], WORDS);
  assert.match(prompt, /You are a cold reader checking on-screen cards/);
  // Card A starts the reel's second sentence: the sentence window carries the one before it too (item D).
  assert.match(prompt, /^c0 \| rule \(.*\) \| shows: "Review your numbers every single week without fail\." \| sentence: 0 People 1 quit 2 before 3 the 4 breakthrough\. 5 Review 6 your 7 numbers 8 every 9 single 10 week 11 without 12 fail\. \| allowed types:/m);
  assert.match(prompt, /^c1 \| key-insight \(.*\) \| shows: "quit before the" \| sentence: 0 People 1 quit 2 before 3 the 4 breakthrough\./m);
  assert.match(prompt, /allowed types: .*key-insight/);
});

test("reads and fits true keeps the card unchanged", async (t) => {
  const workDir = temp(t);
  const whole = card("rule", "rule", 5, 12, "pro-0");
  const { cards, report } = await coldReadCards([whole], WORDS, {
    workDir, available: () => true,
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: true, fits: true, why: "a whole instruction" }] }),
  });
  assert.deepEqual(cards, [whole]);
  assert.equal(report[0].verdict, "kept");
});

test("a card the reply does not mention is kept", async (t) => {
  const workDir = temp(t);
  const whole = card("rule", "rule", 5, 12, "pro-0");
  const { cards, report } = await coldReadCards([whole], WORDS, {
    workDir, available: () => true,
    ask: async () => JSON.stringify({ cards: [] }),
  });
  assert.deepEqual(cards, [whole]);
  assert.equal(report[0].verdict, "kept");
  assert.match(report[0].why, /did not flag/);
});

test("reads false with no usable repair drops the card", async (t) => {
  const workDir = temp(t);
  const fragment = card("key-insight", "insight", 2, 3, "pro-1"); // "before the"
  const { cards, report } = await coldReadCards([fragment], WORDS, {
    workDir, available: () => true,
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: false, fits: true, why: "says nothing alone" }] }),
  });
  assert.deepEqual(cards, []);
  assert.equal(report[0].verdict, "dropped");
  assert.equal(report[0].why, "says nothing alone");
});

test("a repair that uses the speaker's own words and passes the plain rules again is applied", async (t) => {
  const workDir = temp(t);
  const fragment = card("key-insight", "insight", 1, 3, "pro-1"); // "quit before the"
  const { cards, report } = await coldReadCards([fragment], WORDS, {
    workDir, available: () => true,
    // The whole sentence it is cut from, from the speaker's own words in order.
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: false, fits: true, from: 0, to: 4, why: "cut mid-clause" }] }),
  });
  assert.equal(cards.length, 1);
  assert.equal(cards[0].type, "key-insight");
  assert.equal(cards[0].slots.insight[0].text, "People quit before the breakthrough.");
  assert.equal(report[0].verdict, "repaired");
  assert.equal(report[0].after, '"People quit before the breakthrough."');
});

test("a suggested repair that still fails the plain rules is dropped, not half-applied", async (t) => {
  const workDir = temp(t);
  const fragment = card("key-insight", "insight", 1, 3, "pro-1"); // "quit before the"
  const { cards, report } = await coldReadCards([fragment], WORDS, {
    workDir, available: () => true,
    // "before the breakthrough." still opens mid-clause (on "before"); the plain rules reject it again.
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: false, fits: true, from: 2, to: 4, why: "cut mid-clause" }] }),
  });
  assert.deepEqual(cards, []);
  assert.equal(report[0].verdict, "dropped");
});

test("unavailable model keeps every card unchanged and says so", async (t) => {
  const workDir = temp(t);
  const whole = card("rule", "rule", 5, 12, "pro-0");
  const fragment = card("key-insight", "insight", 1, 3, "pro-1");
  const { cards, report } = await coldReadCards([whole, fragment], WORDS, { workDir, available: () => false, ask: async () => { throw new Error("should not ask"); } });
  // S4: ordered by start time, not input order — fragment (word 1) starts before whole (word 5).
  assert.deepEqual(cards, [fragment, whole]);
  assert.ok(report.every((r) => r.verdict === "kept"));
});

test("a throw, a timeout or bad JSON keeps every card and never half-applies an answer", async (t) => {
  const workDir = temp(t);
  const whole = card("rule", "rule", 5, 12, "pro-0");
  const threw = await coldReadCards([whole], WORDS, { workDir: temp(t), available: () => true, ask: async () => { throw new Error("model exploded"); } });
  assert.deepEqual(threw.cards, [whole]);
  assert.match(threw.report[0].why, /unavailable \(model exploded\)/);

  const badJson = await coldReadCards([whole], WORDS, { workDir: temp(t), available: () => true, ask: async () => "not json at all" });
  assert.deepEqual(badJson.cards, [whole]);
  assert.match(badJson.report[0].why, /unavailable/);

  const timedOut = await coldReadCards([whole], WORDS, {
    workDir: temp(t), available: () => true, timeoutMs: 20,
    ask: () => new Promise((resolve) => setTimeout(() => resolve(JSON.stringify({ cards: [] })), 200)),
  });
  assert.deepEqual(timedOut.cards, [whole]);
  assert.match(timedOut.report[0].why, /timed out/);
});

test("the cache is reused on a second call: no second ask", async (t) => {
  const workDir = temp(t);
  const whole = card("rule", "rule", 5, 12, "pro-0");
  let asked = 0;
  const ask = async () => { asked++; return JSON.stringify({ cards: [{ id: "c0", reads: true, fits: true }] }); };
  const first = await coldReadCards([whole], WORDS, { workDir, available: () => true, ask });
  const second = await coldReadCards([whole], WORDS, { workDir, available: () => true, ask });
  assert.equal(asked, 1);
  assert.deepEqual(first.cards, second.cards);
  assert.ok(fs.existsSync(path.join(workDir, "card-reader.json")));
});

test("a repaired card's report carries its before and after words; the cache stores the decision, never the card", async (t) => {
  const workDir = temp(t);
  const fragment = card("key-insight", "insight", 1, 3, "pro-1");
  const { report } = await coldReadCards([fragment], WORDS, {
    workDir, available: () => true,
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: false, fits: true, from: 0, to: 4, why: "cut mid-clause" }] }),
  });
  assert.equal(report[0].verdict, "repaired");
  assert.equal(report[0].shown, '"quit before the"');
  assert.equal(report[0].after, '"People quit before the breakthrough."');
  // S3b: the cache row is the decision (verdict, the resulting type/span, why) plus plain display text kept
  // only for a reader of card-reader.json (REPLAN.md, item B) — never the grounded card object itself, which
  // is always re-derived from the words given to the next call, not read back from here.
  const saved = JSON.parse(fs.readFileSync(path.join(workDir, "card-reader.json"), "utf8"));
  const row = Object.values(saved)[0];
  assert.equal(row.verdict, "repaired");
  assert.equal(row.type, "key-insight");
  assert.equal(row.from, 0);
  assert.equal(row.to, 4);
  assert.equal(row.shown, '"quit before the"');
  assert.equal(row.after, '"People quit before the breakthrough."');
  assert.equal(row.card, undefined);
});

// Independent check of Task 3, S1-S4: the reader must never be able to break an edit, a repair's type must be
// one the prompt actually offered, a cached verdict is never served across the plan/final boundary, and nothing
// here may depend on an `id` a plan-time candidate (or a cached row) may not carry.
test("S1: a reader whose reply makes applyRepair throw keeps the input cards unchanged", async (t) => {
  const workDir = temp(t);
  const fragment = card("key-insight", "insight", 1, 3, "pro-1");
  // Word 0's text is a Symbol: textAt's words.join(" ") throws converting it, deep inside groundCard, when the
  // repair's span (0-4) is grounded. applyRepair itself never guards against this — the whole per-card pass
  // must.
  const corrupted = WORDS.map((w, i) => (i === 0 ? { ...w, text: Symbol("bad") } : w));
  const { cards, report } = await coldReadCards([fragment], corrupted, {
    workDir, available: () => true,
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: false, fits: true, from: 0, to: 4, why: "cut mid-clause" }] }),
  });
  assert.deepEqual(cards, [fragment]);
  assert.match(report[0].why, /unavailable/);
});

test("S1: a cache directory that cannot be written logs it but keeps the verdicts already made", async (t) => {
  const bogus = fs.mkdtempSync(path.join(os.tmpdir(), "card-reader-")) + "-file";
  fs.writeFileSync(bogus, "not a directory"); // workDir itself is a plain file; writeJSON's mkdirSync must fail
  t.after(() => fs.rmSync(bogus, { force: true }));
  const whole = card("rule", "rule", 5, 12, "pro-0");
  const { cards, report } = await coldReadCards([whole], WORDS, {
    workDir: bogus, available: () => true,
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: true, fits: true }] }),
  });
  assert.deepEqual(cards, [whole]);
  assert.equal(report[0].verdict, "kept");
});

test("S2: a repair's type must be the card's own or one of the allowed types; anything else falls back to a span-only repair", async (t) => {
  const workDir = temp(t);
  const fragment = card("key-insight", "insight", 1, 3, "pro-1");
  const { cards, report } = await coldReadCards([fragment], WORDS, {
    workDir, available: () => true,
    // "big-word" is a real root type, but not on key-insight's allowed list (not a SINGLE_LINE_TYPES member) —
    // the suggestion is ignored and the span-only repair keeps the card's own type.
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: false, fits: true, type: "big-word", from: 0, to: 4, why: "cut mid-clause" }] }),
  });
  assert.equal(cards[0]?.type, "key-insight");
  assert.equal(report[0].verdict, "repaired");
});

test("S3a: a plan-time verdict is never reused once the same card is read again already placed", async (t) => {
  const workDir = temp(t);
  const whole = card("rule", "rule", 5, 12, "pro-0"); // no .place: plan-time pass
  let askCount = 0;
  const ask = async () => { askCount++; return JSON.stringify({ cards: [{ id: "c0", reads: true, fits: true }] }); };
  await coldReadCards([whole], WORDS, { workDir, available: () => true, ask });
  assert.equal(askCount, 1);
  const placed = { ...whole, place: { slot: "upper", x: 0, y: 0, w: 10, h: 10 } }; // same card, now final-mode
  await coldReadCards([placed], WORDS, { workDir, available: () => true, ask });
  assert.equal(askCount, 2, "the final-mode pass asked fresh instead of reusing the plan-time cache entry");
});

test("S4: cards with no id are still ordered by start time, and the report still carries one row each", async (t) => {
  const workDir = temp(t);
  const whole = card("rule", "rule", 5, 12, "pro-0"); delete whole.id;
  const fragment = card("key-insight", "insight", 1, 3, "pro-1"); delete fragment.id;
  const { cards, report } = await coldReadCards([whole, fragment], WORDS, {
    workDir, available: () => true,
    ask: async () => JSON.stringify({ cards: [{ id: "c0", reads: true, fits: true }, { id: "c1", reads: true, fits: true }] }),
  });
  assert.deepEqual(cards.map((c) => c.start), [fragment.start, whole.start]);
  assert.equal(report.length, 2);
});

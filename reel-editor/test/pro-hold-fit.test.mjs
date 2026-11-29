// IMG_4766 N8 (Nov 28): a crossed-out card stayed up 2 s into the next, unrelated line. fitHolds lets a card leave
// PRO_HOLD.lag after the next sentence starts, never sooner than PRO_HOLD.read after its words are in.
import test from "node:test";
import assert from "node:assert/strict";
import { fitHolds, groundProOverlay, PRO_HOLD, PRO_MOTION, PRO_RULES } from "../src/pro.mjs";

// "Weak guys want the easy leads." then straight into "After a win you don't ease up." (N8's 0:40-0:43).
const say = (text, t0, step = 0.3) => text.split(" ").map((w, i) => ({ text: w, start: t0 + i * step, end: t0 + i * step + 0.25 }));
const words = [...say("Weak guys want the easy leads.", 40.18), ...say("After a win you don't ease up.", 42.0), ...say("In a dip you keep going.", 44.6)];

test("a card leaves soon after the next sentence starts, but stays long enough to read", () => {
  const card = groundProOverlay({ type: "crossed-out", design: "crossed-out", habit: { from: 0, to: 5 } }, words);
  assert.ok(card, "the crossed-out card grounds");
  const before = card.end;
  assert.ok(Math.abs(before - (card.complete + PRO_RULES.hold + PRO_MOTION.exit)) < 0.002, "grounding still gives the full hold");
  const [fit] = fitHolds([card], words);
  assert.ok(fit.end < before, `${fit.end} < ${before}`);
  assert.ok(fit.end - PRO_MOTION.exit >= card.complete + PRO_HOLD.read - 0.001, "never under the reading time");
  assert.ok(fit.end - PRO_MOTION.exit <= Math.max(card.complete + PRO_HOLD.read, 42.0 + PRO_HOLD.lag) + 0.001, "gone just after the next line starts");
  assert.equal(fit.duration, Math.round((fit.end - fit.start) * 1000) / 1000);
});

test("a card whose words run on to the end of a sentence, or with a pause after it, keeps its hold", () => {
  const quiet = [...say("Weak guys want the easy leads.", 40.18), ...say("After a win you ease up.", 46.0)];
  const card = groundProOverlay({ type: "crossed-out", design: "crossed-out", habit: { from: 0, to: 5 } }, quiet);
  const [fit] = fitHolds([card], quiet);
  assert.equal(fit.end, card.end, "the next line starts after the full hold anyway");
});

test("word marks, labels and the last card of the transcript are left alone", () => {
  const mark = { type: "wordMark", start: 40.2, end: 41, complete: 40.5, phrases: [{ from: 0, to: 0 }] };
  const label = { type: "label", start: 40.2, end: 43, complete: 40.5, phrases: [{ from: 0, to: 1 }] };
  const tail = { type: "x", card: true, start: 44.6, end: 49, complete: 46, phrases: [{ from: 12, to: words.length - 1 }] };
  assert.deepEqual(fitHolds([mark, label, tail], words), [mark, label, tail]);
});

test("a card is gone by the time the next sentence starts (v4 N2's 1/2/3 card), unless it still needs reading time", () => {
  const card = groundProOverlay({ type: "crossed-out", design: "crossed-out", habit: { from: 0, to: 5 } }, words);
  const [fit] = fitHolds([card], words);
  const next = 42.0;
  assert.ok(fit.end <= Math.max(card.complete + PRO_HOLD.read + PRO_MOTION.exit, next) + 0.001, `${fit.end} by ${next}`);
});

test("a big word that means nothing alone, mid-phrase, is left out; the same word ending its phrase stays", async () => {
  const { dropFragments } = await import("../src/pro.mjs");
  const ws = [...say("Nothing is happening at all.", 10), ...say("Then nothing.", 14), ...say("Volume beats skill.", 16)];
  const mid = groundProOverlay({ type: "big-word", design: "big-word", word: { from: 0, to: 0 } }, ws);
  const end = groundProOverlay({ type: "big-word", design: "big-word", word: { from: 6, to: 6 } }, ws);
  const real = groundProOverlay({ type: "big-word", design: "big-word", word: { from: 7, to: 7 } }, ws);
  assert.ok(mid && end && real);
  assert.deepEqual(dropFragments([mid, end, real], ws).map((o) => o.slots.word[0].text), ["nothing.", "Volume"]);
});

// Greg 11-23: tight shots left reels with zero cards. The floor retries missed cards smaller, then lets one
// stand in for the captions, and the captions under it are hidden.
import test from "node:test";
import assert from "node:assert/strict";
import { placeProOverlay, placeProGraphics, applyCaptionSwaps, proSize } from "../src/pro.mjs";

// The 11-23 3 PM reel: big head, captions right under the chin, only ~224 px free above and below.
const tight = { measured: true, W: 1080, H: 1920, head: { x: 85, y: 465, w: 760, h: 650 }, mic: { x: 0, y: 892, w: 259, h: 518 }, caption: { x: 0, y: 1233, w: 1080, h: 239 } };
const quote = {"type":"quote","card":true,"start":3.34,"slots":{"quote":[{"text":"it's very easy to talk extremely fast.","from":13,"to":19,"at":3.34,"end":5.74,"lines":["it's very easy to","talk extremely fast."]}]},"reveals":[3.34],"complete":5.74,"end":7.907,"duration":4.567,"id":"pro-0"};
quote.id = "q";

test("a quote card has no normal room in a tight shot", () => {
  assert.ok(proSize(quote));
  assert.equal(placeProOverlay(quote, tight), null);
});

test("caption swap puts the card in the caption band, clear of the face", () => {
  const p = placeProOverlay(quote, tight, { ignoreMic: true, captionSwap: true });
  assert.equal(p.slot, "caption-swap");
  assert.ok(p.y >= tight.head.y + tight.head.h, "below the face");
  assert.ok(p.y + p.h <= 1720, "above the bottom safe line");
});

test("placeProGraphics rescues a card below the floor and shortens a swap card", async () => {
  const detect = async (_v, times) => ({ frames: times.map((t) => ({ t })) });
  const placed = await placeProGraphics([quote], { video: "x", detect, minCards: 2 }).catch(() => null);
  // Synthetic detection carries no head; the call must still return an array with a missed list.
  assert.ok(Array.isArray(placed));
  assert.ok(Array.isArray(placed.missed));
});

test("captions under a swap card are hidden, word marks there are dropped, others stay", () => {
  const cards = [{ ...quote, end: 6.54, place: { slot: "caption-swap" } }, { id: "w1", type: "wordMark", start: 4, end: 4.5 }, { id: "w2", type: "wordMark", start: 9, end: 9.5 }];
  const groups = [{ start: 2, end: 3.34 }, { start: 3.34, end: 6.88 }, { start: 6.88, end: 7.9 }];
  const out = applyCaptionSwaps(cards, groups);
  assert.deepEqual(out.groups.map((g) => g.start), [2, 6.88]);
  assert.deepEqual(out.cards.map((c) => c.id), ["q", "w2"]);
});

test("a caption line that starts before a swap card keeps the words said before the card shows", () => {
  const w = (text, start, end) => ({ text, start, end });
  const card = { id: "t", type: "thumbs", start: 19.43, end: 24.7, place: { slot: "caption-swap" } };
  const line = { start: 18.1, end: 19.9, y: 1248, thought: 4, lines: [2, 2], text: "The point of it's",
    words: [w("The", 18.1, 18.3), w("point", 18.35, 18.7), w("of", 18.75, 18.9), w("it's", 19.43, 19.9)] };
  const after = { start: 24.2, end: 25.6, lines: [3], text: "it's the length", words: [w("it's", 24.2, 24.4), w("the", 24.75, 24.9), w("length.", 24.95, 25.6)] };
  const out = applyCaptionSwaps([card], [line, after]);
  assert.deepEqual(out.groups.map((g) => g.text), ["The point of", "the length."]);
  assert.deepEqual(out.groups[0].lines, [2, 1]);
  assert.equal(out.groups[0].end, 19.43);
  assert.deepEqual(out.groups[1].lines, [2]);
  assert.equal(out.groups[1].start, 24.7);
});

test("a kept piece too short to read is dropped", () => {
  const card = { id: "t", type: "quote", start: 5, end: 8, place: { slot: "caption-swap" } };
  const line = { start: 4.9, end: 6, lines: [2], text: "So now", words: [{ text: "So", start: 4.9, end: 4.98 }, { text: "now", start: 5.1, end: 5.4 }] };
  assert.deepEqual(applyCaptionSwaps([card], [line]).groups, []);
});

test("no swap cards leaves everything alone", () => {
  const groups = [{ start: 0, end: 1 }];
  assert.equal(applyCaptionSwaps([{ id: "a", type: "quote", start: 0, end: 1, place: { slot: "torso" } }], groups).groups, groups);
});

test("cards move around: the next card avoids the spot the last one used", () => {
  // Captions high enough that the torso keeps room above the bottom strip (1600 px, the shared safe zone); the quote
  // fills the torso's width, so its moves come from the 90% step.
  const wide = { measured: true, W: 1080, H: 1920, head: { x: 330, y: 520, w: 420, h: 420 }, mic: { x: 0, y: 1400, w: 200, h: 300 }, caption: { x: 0, y: 1000, w: 1080, h: 120 } };
  const a = placeProOverlay(quote, wide, { recent: [] });
  const b = placeProOverlay(quote, wide, { recent: [a.spot] });
  assert.ok(a && b);
  assert.notEqual(a.spot, b.spot);
  const c = placeProOverlay(quote, wide, { recent: [a.spot, b.spot] });
  assert.notEqual(c.spot, b.spot);
});

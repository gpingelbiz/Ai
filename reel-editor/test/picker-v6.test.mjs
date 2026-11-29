import { test } from "node:test";
import assert from "node:assert/strict";
import { namesLater, openerProblems, loneSetup, buildShape, shapesPrompt } from "../src/moments.mjs";

// IMG_4766 v5 re-score (Nov 29): three picker fixes.

test("an opening that points at someone the viewer has not met cannot open a reel", () => {
  const n6 = "Valley of disappointment, I think is what he calls it in his book.";
  assert.equal(namesLater(n6), "he");
  assert.ok(openerProblems({ text: n6 }).some((p) => p.code === "names-later"));
  assert.equal(namesLater("So he told me no."), "he");
  assert.equal(namesLater("Right. So he said it again."), "he", "a sentence start is not a name");
  assert.equal(namesLater("That is what the book calls it."), "the book");
  // Named, or a person the line itself introduces.
  for (const ok of ["James Clear says he calls it the valley.", "My dad told me he never quit.", "When a prospect says no, he is not rejecting you.", "Atomic Habits is the book that changed it.", "Most coaches set the bar too high."]) {
    assert.equal(namesLater(ok), null, ok);
  }
});

const W = (text, start) => text.split(" ").map((t, i) => ({ text: t, start: start + i * 0.3, end: start + i * 0.3 + 0.25 }));
function linesFrom(texts, gap = 1.2) {
  const words = [], lines = [];
  let t = 0;
  texts.forEach((text, n) => {
    const ws = W(text, t);
    const i0 = words.length;
    words.push(...ws);
    lines.push({ id: `L${String(n + 1).padStart(3, "0")}`, i0, i1: words.length - 1, start: ws[0].start, end: ws.at(-1).end, text });
    t = ws.at(-1).end + gap;
  });
  return { words, lines };
}

test("the lead moves to another line that says the hook when the hook line points at someone not named", () => {
  const { words, lines } = linesFrom([
    "The flat part is not a sign that you are failing at all.",
    "It is kind of like you guys have heard me talk about James Clear before, right?",
    "Valley of disappointment, I think is what he calls it in his book.",
    "You start a new skill and you shoot up a little bit at first.",
    "Then it flattens out and even dips a little bit for a while.",
    "And too many people quit in the valley of disappointment right before it shoots up.",
  ], 2.5);
  const shape = { lead: "L003", from: "L001", to: "L006", drop: [], payoff: "L006" };
  const b = buildShape(shape, lines, words, { hook: "It's the *valley of disappointment* stage", regionIds: lines.map((l) => l.id), anchor: "L003", min: 5, max: 90 });
  assert.ok(!b.problem, b.problem);
  assert.equal(b.leadLine, "L006", "the payoff says the hook and names nobody");
  assert.match(b.lead, /^Too many people quit in the valley of disappointment/);
});

test("a lone setup line right after the lifted claim goes, unless the clip would fall under the minimum", () => {
  assert.ok(loneSetup("Start with a win."));
  assert.ok(loneSetup("Here's the move."));
  assert.ok(!loneSetup("Think about groceries."));
  assert.ok(!loneSetup("Start with a win and keep going until the end of the month."));
  const { words, lines } = linesFrom([
    "One is right after a win, the other is right in the middle of a dip.",
    "Start with a win.",
    "You close a big one and everything in you says take a break now.",
    "You skip the follow up and three weeks later your pipeline is empty.",
    "The best time to prospect and ask for referrals is right after a win.",
    "Your confidence is at its peak and your energy is high right then.",
  ]);
  const shape = { lead: "L005", from: "L002", to: "L006", drop: [], payoff: "L006" };
  const opts = { hook: "Prospect *right after a win*", regionIds: lines.map((l) => l.id), anchor: "L005", max: 90 };
  const b = buildShape(shape, lines, words, { ...opts, min: 5 });
  assert.ok(!b.problem, b.problem);
  assert.equal(b.leadLine, "L005");
  const setup = lines[1];
  assert.ok(b.keeps.every((k) => !(k.start <= setup.start && k.end >= setup.end)), "Start with a win. is not kept");
  // When dropping it would leave the clip too short, it stays.
  const kept = (min) => buildShape(shape, lines, words, { ...opts, min });
  const full = kept(5).length + (setup.end - setup.start) + 0.3;
  const tight = kept(full - 0.2);
  assert.ok(!tight.problem, tight.problem);
  assert.ok(tight.keeps.some((k) => k.start <= setup.start && k.end >= setup.end), "kept when it is needed for length");
});

test("the shaping prompt asks to drop a story told a second time", () => {
  const p = shapesPrompt([{ anchor: "L001", hook: "x", text: "L001 (2s)| a line" }]);
  assert.match(p, /a story or example told a second time/);
  assert.match(p, /keep the clearer telling and drop every line of the other/);
});

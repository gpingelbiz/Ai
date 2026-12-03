// Plain rules on a card's spoken spans (src/card-sense.mjs). Words are written inline with say(); this file never
// reads ~/Reels.
import test from "node:test";
import assert from "node:assert/strict";
import { displayText, judgeCard, lowPunct, roleOf } from "../src/card-sense.mjs";

const say = (text, t0 = 0, step = 0.3) => text.split(" ").map((w, i) => ({ text: w, start: t0 + i * step, end: t0 + i * step + 0.25 }));
const item = (name, role, from, to, words) => ({ name, role, from, to, text: words.slice(from, to + 1).map((w) => w.text).join(" ") });
const card = (type, items) => ({ type, items });

test("a lone word with its comma is dropped", () => {
  const words = say("That part was crazy, honestly.", 40);
  const role = roleOf("weight-emphasis", "word");
  const result = judgeCard(card("weight-emphasis", [item("word", role, 3, 3, words)]), words, { mode: "final" });
  assert.equal(result.status, "drop");
  assert.match(result.reasons[0], /^a lone word that says nothing alone/);
});

test("a lone word after the/a, after only a pronoun, or a one-word sentence is dropped; 'Volume beats skill.' and 'making double the income' keep", () => {
  const words = say("He found the summit. It was great.", 10);
  const role = roleOf("weight-emphasis", "word");
  const afterDet = judgeCard(card("weight-emphasis", [item("word", role, 3, 3, words)]), words, { mode: "final" });
  assert.equal(afterDet.status, "drop", JSON.stringify(afterDet));
  assert.match(afterDet.reasons[0], /comes right after the\/a/);

  const afterBe = judgeCard(card("weight-emphasis", [item("word", role, 6, 6, words)]), words, { mode: "final" });
  assert.equal(afterBe.status, "drop", JSON.stringify(afterBe));
  assert.match(afterBe.reasons[0], /pronoun or 'be'/);

  const solo = say("Enough.", 20);
  const soloResult = judgeCard(card("weight-emphasis", [item("word", role, 0, 0, solo)]), solo, { mode: "final" });
  assert.equal(soloResult.status, "drop", JSON.stringify(soloResult));
  assert.match(soloResult.reasons[0], /one-word sentence/);

  const keepWords = say("Volume always beats skill. He keeps making double the income.", 0);
  const lineRole = roleOf("rule", "rule");
  const keep1 = judgeCard(card("rule", [item("rule", lineRole, 0, 3, keepWords)]), keepWords, { mode: "final" });
  assert.equal(keep1.status, "ok", JSON.stringify(keep1));
  const keep2 = judgeCard(card("rule", [item("rule", lineRole, 6, 9, keepWords)]), keepWords, { mode: "final" });
  assert.equal(keep2.status, "ok", JSON.stringify(keep2));
});

test("a span that starts on of/to/because or mid-clause grows to the clause or is dropped", () => {
  const grows = say("They're scared of what's going to happen when they don't buy.", 0);
  const lineRole = roleOf("red-flag", "mistake");
  const fromOf = judgeCard(card("red-flag", [item("mistake", lineRole, 2, 10, grows)]), grows, { mode: "final" });
  assert.equal(fromOf.status, "fixed", JSON.stringify(fromOf));
  assert.deepEqual(fromOf.spans.mistake, { from: 0, to: 10, how: "grown to the whole clause", because: fromOf.spans.mistake.because });
  assert.match(fromOf.spans.mistake.because, /needs what came before/);

  const toGrows = say("I want you to pull out a better answer.", 0);
  const fromTo = judgeCard(card("red-flag", [item("mistake", lineRole, 3, 8, toGrows)]), toGrows, { mode: "final" });
  assert.equal(fromTo.status, "fixed", JSON.stringify(fromTo));
  assert.equal(fromTo.spans.mistake.from, 0);

  const dangling = say("Right because of that.", 0);
  const fromBecause = judgeCard(card("red-flag", [item("mistake", lineRole, 1, 3, dangling)]), dangling, { mode: "final" });
  assert.equal(fromBecause.status, "drop", JSON.stringify(fromBecause));
});

test("a span that ends on about/are/so is trimmed or dropped", () => {
  const words = say("They always stopped caring about results they used to chase.", 0);
  const lineRole = roleOf("red-flag", "mistake");
  const trimmed = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 4, words)]), words, { mode: "final" });
  assert.equal(trimmed.status, "fixed", JSON.stringify(trimmed));
  assert.deepEqual(trimmed.spans.mistake, { from: 0, to: 3, how: "dangling end cut", because: trimmed.spans.mistake.because });
  assert.match(trimmed.spans.mistake.because, /ends hanging on about/);

  const soloShort = say("He stopped caring about.", 20);
  const dropped = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 3, soloShort)]), soloShort, { mode: "final" });
  assert.equal(dropped.status, "drop", JSON.stringify(dropped));
});

test("pointer and tease phrases are dropped", () => {
  const words = say("Over here is where it all changed for them.", 0);
  const arrowRole = roleOf("arrow", "label");
  const result = judgeCard(card("arrow", [item("label", arrowRole, 0, 1, words)]), words, { mode: "final" });
  assert.equal(result.status, "drop", JSON.stringify(result));
  assert.match(result.reasons[0], /only points or teases/);

  const think = say("Think about this.", 30);
  const thinkResult = judgeCard(card("rule", [item("rule", roleOf("rule", "rule"), 0, 2, think)]), think, { mode: "final" });
  assert.equal(thinkResult.status, "drop", JSON.stringify(thinkResult));
});

test("question, true-false, verdict, cost and unlock cards need their words", () => {
  const notQuestion = say("Tell me what you are trying to fix.", 0);
  const askRole = roleOf("ask-this", "question");
  const badQuestion = judgeCard(card("ask-this", [item("question", askRole, 0, 7, notQuestion)]), notQuestion, { mode: "final" });
  assert.equal(badQuestion.status, "drop", JSON.stringify(badQuestion));
  assert.match(badQuestion.reasons[0], /needs a question/);

  const realQuestion = say("What are you trying to fix today?", 0);
  const goodQuestion = judgeCard(card("ask-this", [item("question", askRole, 0, 6, realQuestion)]), realQuestion, { mode: "final" });
  assert.equal(goodQuestion.status, "ok", JSON.stringify(goodQuestion));

  const tfWords = say("Hard work alone gets the sale done.", 0);
  const tfRole = roleOf("true-false", "statement");
  const badTf = judgeCard(card("true-false", [item("statement", tfRole, 0, 6, tfWords)]), tfWords, { mode: "final" });
  assert.equal(badTf.status, "drop", JSON.stringify(badTf));
  assert.match(badTf.reasons[0], /true\/false judgment/);

  const vWords = say("That excuse is just wrong.", 0);
  const vRole = roleOf("verdict-stamp", "phrase");
  const vBad = judgeCard(card("other", [item("phrase", vRole, 0, 4, vWords)]), vWords, { mode: "final" });
  assert.equal(vBad.status, "ok", JSON.stringify(vBad)); // only the type "verdict-stamp" itself checks R6
  const vGood = judgeCard(card("verdict-stamp", [item("phrase", vRole, 0, 4, vWords)]), vWords, { mode: "final" });
  assert.equal(vGood.status, "ok", JSON.stringify(vGood));
  const noJudgment = say("That excuse sounded fine to them.", 0);
  const vFails = judgeCard(card("verdict-stamp", [item("phrase", vRole, 0, 5, noJudgment)]), noJudgment, { mode: "final" });
  assert.equal(vFails.status, "drop", JSON.stringify(vFails));
  assert.match(vFails.reasons[0], /needs a verdict/);

  const costWords = say("He lost sixty thousand dollars on that deal.", 0);
  const costRole = roleOf("cost", "loss");
  const goodCost = judgeCard(card("cost", [item("loss", costRole, 1, 4, costWords)]), costWords, { mode: "final" });
  assert.equal(goodCost.status, "ok", JSON.stringify(goodCost));
  const noMoneyWords = say("He lost his nerve on that call.", 0);
  const badCost = judgeCard(card("cost", [item("loss", costRole, 1, 3, noMoneyWords)]), noMoneyWords, { mode: "final" });
  assert.equal(badCost.status, "drop", JSON.stringify(badCost));
  assert.match(badCost.reasons[0], /money, time or count word/);

  const unlockWords = say("Yes, you have my permission to go ahead.", 0);
  const unlockRole = roleOf("unlock", "payoff");
  const goodUnlock = judgeCard(card("unlock", [item("payoff", unlockRole, 0, 7, unlockWords)]), unlockWords, { mode: "final" });
  assert.equal(goodUnlock.status, "ok", JSON.stringify(goodUnlock));
  const noPermission = say("Reluctantly, we can handle that today.", 0);
  const badUnlock = judgeCard(card("unlock", [item("payoff", unlockRole, 2, 5, noPermission)]), noPermission, { mode: "final" });
  assert.equal(badUnlock.status, "drop", JSON.stringify(badUnlock));
  assert.match(badUnlock.reasons[0], /yes or permission/);
});

test("display: trailing commas go, full stops go on 1-3 word items, ? and ! stay", () => {
  assert.equal(displayText("crazy,", "word").text, "crazy");
  assert.equal(displayText("Container.", "name").text, "Container");
  assert.equal(displayText("making double the income.", "line").text, "making double the income.");
  assert.equal(displayText("What's going on?", "question").text, "What's going on?");
  assert.equal(displayText("Finally!", "line").text, "Finally!");
  const { reasons } = displayText("energy,", "list");
  assert.deepEqual(reasons, ["display: trailing comma removed"]);
});

test("card words must be the spoken words in order", () => {
  const words = say("He said it was crazy and true.", 0);
  const role = roleOf("weight-emphasis", "word");
  const stale = { ...item("word", role, 3, 3, words), text: "wrong" };
  const result = judgeCard(card("weight-emphasis", [stale]), words, { mode: "final" });
  assert.equal(result.status, "drop");
  assert.match(result.reasons[0], /words differ from what is said/);
});

test("cards without word indexes are left alone", () => {
  const words = say("Anything goes here for this old fixture.", 0);
  const result = judgeCard(card("rule", [{ name: "rule", role: "line", text: "a hand-made card" }]), words, { mode: "final" });
  assert.equal(result.status, "unchecked");
});

test("low-punctuation transcripts skip the sentence-edge rules", () => {
  // No "." "?" or "!" within 30 words either side: lowPunct is true throughout, so the mid-clause-end rule (R3c)
  // is skipped even though "k" (the word right after this span) is an ordinary word, not a conjunction.
  const words = say("so I'm sixty K into this now making seventy to a hundred k a month after that", 0);
  assert.equal(lowPunct(words, 7), true);
  const lineRole = roleOf("cost", "consequence");
  const result = judgeCard(card("cost", [item("consequence", lineRole, 7, 11, words)]), words, { mode: "final" });
  assert.equal(result.status, "ok", JSON.stringify(result));
});

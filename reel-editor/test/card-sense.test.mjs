// Plain rules on a card's spoken spans (src/card-sense.mjs). Words are written inline with say(); this file never
// reads ~/Reels. Covers the 2026-12-02 tuning round (T1-T11) as well as the original rule set.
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

test("T1: a trailing comma never drops or shortens a card — it is display clean-up only", () => {
  // "taking time to understand what they're saying," is cut off at a comma with real words still to come, but
  // that is no longer judged at all: the rule it used to fail (the old "cut at a comma" R1) is gone, and
  // card-check.mjs's own display pass is what turns the comma into a tidied card, not a judgeCard drop.
  const words = say("taking time to understand what they're saying, then acting on it right away", 0);
  const lineRole = roleOf("red-flag", "mistake");
  const result = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 6, words)]), words, { mode: "final" });
  assert.equal(result.status, "ok", JSON.stringify(result));
  assert.equal(displayText("taking time to understand what they're saying,", "line").text, "taking time to understand what they're saying");
});

test("T2: a span that opens on a subordinator must run the whole length of its sentence, or is dropped", () => {
  // "because" opens the item but the main clause ("anything beyond the deals they already have in the pipeline,")
  // comes before it in the same sentence: growing out to the whole sentence (both directions) is what fixes it.
  const words = say("They don't chase anything beyond the deals they already have in the pipeline because there's no time", 0);
  const lineRole = roleOf("trap", "mistake");
  const result = judgeCard(card("trap", [item("mistake", lineRole, 13, 16, words)]), words, { mode: "final" });
  assert.equal(result.status, "fixed", JSON.stringify(result));
  assert.equal(result.spans.mistake.from, 0);
  assert.equal(result.spans.mistake.to, words.length - 1);
  assert.match(result.spans.mistake.because, /opens a thought it does not finish \(because\)/);

  // A subordinate clause that already runs the whole sentence on its own (nothing before it to grow back to,
  // nothing after it either) is fine exactly as it is.
  const whole = say("If you keep pushing things off like this nothing ever changes", 0);
  const fine = judgeCard(card("trap", [item("mistake", lineRole, 0, whole.length - 1, whole)]), whole, { mode: "final" });
  assert.equal(fine.status, "ok", JSON.stringify(fine));
});

test("a span that starts on of/to needs what came before, or is dropped", () => {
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
});

test("T5: a span ending in . ? or ! is not hanging — a sentence-final pronoun or preposition is a finished sentence — except so./like., which are", () => {
  const vague = say("Prospects can hear that. Keep track of that.", 0);
  const lineRole = roleOf("red-flag", "mistake");
  const hearThat = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 3, vague)]), vague, { mode: "final" });
  assert.equal(hearThat.status, "ok", JSON.stringify(hearThat));
  const keepTrack = judgeCard(card("red-flag", [item("mistake", lineRole, 4, 7, vague)]), vague, { mode: "final" });
  assert.equal(keepTrack.status, "ok", JSON.stringify(keepTrack));

  const preposition = say("He kept pushing past what they invested into.", 0);
  const intoResult = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 6, preposition)]), preposition, { mode: "final" });
  assert.equal(intoResult.status, "ok", JSON.stringify(intoResult));

  // Right at the 3-word minimum, so trimming "so." off would leave only 2 words — blocked — and with nothing
  // around it to grow to either, "so." has nowhere to go.
  const soWords = say("Good one so.", 0);
  const soResult = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 2, soWords)]), soWords, { mode: "final" });
  assert.equal(soResult.status, "drop", JSON.stringify(soResult));
  assert.match(soResult.reasons[0], /ends hanging on so\./);
});

test("T6: a whole sentence is exempt from the word minimum; a partial span needs at least 3 words", () => {
  const shortSentences = say("It's changing perspective. He's very persuasive.", 0);
  const lineRole = roleOf("red-flag", "mistake");
  const first = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 2, shortSentences)]), shortSentences, { mode: "final" });
  assert.equal(first.status, "ok", JSON.stringify(first));
  const second = judgeCard(card("red-flag", [item("mistake", lineRole, 3, 5, shortSentences)]), shortSentences, { mode: "final" });
  assert.equal(second.status, "ok", JSON.stringify(second));

  // No surrounding context at all (nothing to grow back or out to), so a too-short span really has nowhere to go.
  const threeWordWords = say("talk extremely fast", 0);
  const threeWords = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 2, threeWordWords)]), threeWordWords, { mode: "final" });
  assert.equal(threeWords.status, "ok", JSON.stringify(threeWords));
  const twoWordWords = say("talk fast", 0);
  const twoWords = judgeCard(card("red-flag", [item("mistake", lineRole, 0, 1, twoWordWords)]), twoWordWords, { mode: "final" });
  assert.equal(twoWords.status, "drop", JSON.stringify(twoWords));
  assert.match(twoWords.reasons[0], /too few words/);
});

test("T7: a question passes on a literal ? or an interrogative opener; a wh-word opener does not need what came before", () => {
  const askRole = roleOf("ask-this", "question");
  const whoWords = say("Who dissects carefully before they commit to anything?", 0);
  const who = judgeCard(card("ask-this", [item("question", askRole, 0, 7, whoWords)]), whoWords, { mode: "final" });
  assert.equal(who.status, "ok", JSON.stringify(who));

  const whatWords = say("He said. What do you think the program was missing", 0);
  const noMark = judgeCard(card("ask-this", [item("question", askRole, 2, 9, whatWords)]), whatWords, { mode: "final" });
  assert.equal(noMark.status, "ok", JSON.stringify(noMark));

  const notQuestion = say("Tell me what you are trying to fix.", 0);
  const badQuestion = judgeCard(card("ask-this", [item("question", askRole, 0, 7, notQuestion)]), notQuestion, { mode: "final" });
  assert.equal(badQuestion.status, "drop", JSON.stringify(badQuestion));
  assert.match(badQuestion.reasons[0], /needs a question/);
});

test("T8: 'followed by a comma' and 'after the/a' only apply to the word role — a label, pair or list side is only judged on W1", () => {
  const words = say("He baked a cake for the party.", 0);
  const nameRole = roleOf("label", "text");
  const cake = judgeCard(card("label", [item("text", nameRole, 3, 3, words)]), words, { mode: "final" });
  assert.equal(cake.status, "ok", JSON.stringify(cake));

  const correctionWords = say("He felt finished, then he started.", 0);
  const pairRole = roleOf("correction", "right");
  const finished = judgeCard(card("correction", [item("wrong", pairRole, 2, 2, correctionWords), item("right", pairRole, 5, 5, correctionWords)]), correctionWords, { mode: "final" });
  assert.equal(finished.status, "ok", JSON.stringify(finished));

  // A pair side that is nothing but a filler word still fails on W1, the one check every role keeps.
  const fillerWords = say("He said okay, then he moved on.", 0);
  const okaySide = judgeCard(card("correction", [item("wrong", pairRole, 2, 2, fillerWords), item("right", pairRole, 5, 5, fillerWords)]), fillerWords, { mode: "final" });
  assert.equal(okaySide.status, "drop", JSON.stringify(okaySide));
  assert.match(okaySide.reasons[0], /too short or a filler word/);

  // The word role keeps both checks: a big word right after "the" or "a", or with a trailing comma, still drops.
  const wordRole = roleOf("weight-emphasis", "word");
  const moves = judgeCard(card("weight-emphasis", [item("word", wordRole, 3, 3, words)]), words, { mode: "final" });
  assert.equal(moves.status, "drop", JSON.stringify(moves));
});

test("T9: underline quantifiers (nobody, everything, never, always, all, none, every) are strong, and a digit is never weak", () => {
  const words = say("Nobody ever changes everything about their routine overnight for twenty four months straight", 0);
  const nobody = judgeCard(card("wordMark", [item("word", "mark", 0, 0, words)]), words, { mode: "final" });
  assert.equal(nobody.status, "ok", JSON.stringify(nobody));
  const everything = judgeCard(card("wordMark", [item("word", "mark", 3, 3, words)]), words, { mode: "final" });
  assert.equal(everything.status, "ok", JSON.stringify(everything));
  const twentyFour = judgeCard(card("wordMark", [item("word", "mark", 10, 10, words)]), words, { mode: "final" });
  assert.equal(twentyFour.status, "ok", JSON.stringify(twentyFour));

  // "again" is still weak — none of T9's additions touch the ordinary vague/filler words.
  const stillWeak = say("Try it again before you give up.", 0);
  const again = judgeCard(card("wordMark", [item("word", "mark", 2, 2, stillWeak)]), stillWeak, { mode: "final" });
  assert.equal(again.status, "drop", JSON.stringify(again));
  assert.match(again.reasons[0], /weak underline/);
});

test("G: a short capitalized term is a real word — a label 'AI' stays, an underline on 'AI' stays", () => {
  const words = say("He built it with AI in a weekend.", 0); // 0 He, 1 built, 2 it, 3 with, 4 AI, 5 in, 6 a, 7 weekend.
  const nameRole = roleOf("label", "text");
  const label = judgeCard(card("label", [item("text", nameRole, 4, 4, words)]), words, { mode: "final" });
  assert.equal(label.status, "ok", JSON.stringify(label));
  const mark = judgeCard(card("wordMark", [item("word", "mark", 4, 4, words)]), words, { mode: "final" });
  assert.equal(mark.status, "ok", JSON.stringify(mark));
  // An ordinary short word in the same spot still fails: the exception is for capitalized terms only.
  const ordinary = say("He built it on it in a weekend.", 0);
  const ordinaryMark = judgeCard(card("wordMark", [item("word", "mark", 3, 3, ordinary)]), ordinary, { mode: "final" });
  assert.equal(ordinaryMark.status, "drop", JSON.stringify(ordinaryMark));
});

test("H: a one-word title said as its own sentence is a fine name/label; W6 stays for the word role", () => {
  const words = say("Leverage. That is the whole idea.", 0);
  const nameRole = roleOf("label", "text");
  const title = judgeCard(card("label", [item("text", nameRole, 0, 0, words)]), words, { mode: "final" });
  assert.equal(title.status, "ok", JSON.stringify(title));
  // The big-word (word) role keeps W6: a one-word sentence standing alone still says nothing.
  const wordRole = roleOf("weight-emphasis", "word");
  const soloWord = judgeCard(card("weight-emphasis", [item("word", wordRole, 0, 0, words)]), words, { mode: "final" });
  assert.equal(soloWord.status, "drop", JSON.stringify(soloWord));
  assert.match(soloWord.reasons[0], /one-word sentence/);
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

test("true-false, verdict, cost and unlock cards need their words", () => {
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
  const brokeWords = say("He went broke chasing that deal.", 0);
  const brokeCost = judgeCard(card("cost", [item("loss", costRole, 1, 2, brokeWords)]), brokeWords, { mode: "final" });
  assert.equal(brokeCost.status, "ok", JSON.stringify(brokeCost));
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

test("T4: slots that follow each other with no gap are one run — the opening and closing checks never land on the seam inside", () => {
  // "the stakes are" + "small enough" (two contiguous spoken slots on one card): "are" is not the run's own last
  // word, so R3 never gets to call it hanging.
  const words = say("the stakes are small enough to live with", 0);
  const pairRole = roleOf("do-dont", "do"); // any pair-family role; the point is two contiguous slots
  const runCard = card("phrase-sweep", [item("first", pairRole, 0, 2, words), item("second", pairRole, 3, 4, words)]);
  const result = judgeCard(runCard, words, { mode: "final" });
  assert.equal(result.status, "ok", JSON.stringify(result));

  // "I always pre-handle" + "by finding what they invested into.": judged as one run from "I" to "into.".
  const run2 = say("I always pre-handle by finding what they invested into.", 0);
  const lineRole = roleOf("correction", "right");
  const preHandle = card("correction", [item("wrong", lineRole, 0, 2, run2), item("right", lineRole, 3, 8, run2)]);
  assert.equal(judgeCard(preHandle, run2, { mode: "final" }).status, "ok", JSON.stringify(judgeCard(preHandle, run2, { mode: "final" })));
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

test("C: a pair side drops its trailing full stop whatever its length, so both sides of one card match", () => {
  // "not to argue." (3 words) already lost its period under the old <=3-word rule; "build the other side's
  // file." (6 words) did not, leaving the two sides of one do/don't card looking inconsistent.
  assert.equal(displayText("not to argue.", "pair").text, "not to argue");
  assert.equal(displayText("build the other side's file.", "pair").text, "build the other side's file");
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

test("low-punctuation transcripts skip the mid-clause-end rule", () => {
  // No "." "?" or "!" within 30 words either side: lowPunct is true throughout, so the mid-clause-end rule (R3c)
  // is skipped even though "k" (the word right after this span) is an ordinary word, not a conjunction.
  const words = say("so I'm sixty K into this now making seventy to a hundred k a month after that", 0);
  assert.equal(lowPunct(words, 7), true);
  const lineRole = roleOf("cost", "consequence");
  const result = judgeCard(card("cost", [item("consequence", lineRole, 7, 11, words)]), words, { mode: "final" });
  assert.equal(result.status, "ok", JSON.stringify(result));
});

// The final check on a plan's pro cards (src/card-check.mjs). Words and captions are written inline; this file
// never reads ~/Reels.
import test from "node:test";
import assert from "node:assert/strict";
import { checkPlanCards, senseCards } from "../src/card-check.mjs";
import { groundCard, groundProOverlay, attachProWordMarks } from "../src/pro.mjs";

const say = (text, t0 = 0, step = 0.3) => text.split(" ").map((w, i) => ({ text: w, start: t0 + i * step, end: t0 + i * step + 0.25 }));
const basePlan = (overrides = {}) => ({
  style: { render: { fps: 30 }, audio: { soundsVolume: 0.3 } },
  captions: [], audio: { tracks: [] },
  ...overrides,
});

test("checkPlanCards drops a lone 'crazy,' card with its sound cue and keeps the stat", () => {
  const words = say("That part felt totally crazy, honestly. I booked 150 appointments for them.", 0);
  const emphasis = groundCard({ word: { from: 4, to: 4 } }, "weight-emphasis", words);
  assert.ok(emphasis, "weight-emphasis grounds");
  const stat = groundCard({ value: { from: 8, to: 8 }, context: { from: 9, to: 9 } }, "stat-shutter", words);
  assert.ok(stat, "stat-shutter grounds");
  const plan = basePlan({
    words,
    proGraphics: [{ ...emphasis, id: "pro-0" }, { ...stat, id: "pro-1" }],
    audio: { tracks: [{ id: "a0", eventId: "pro-0", start: 1 }, { id: "a1", eventId: "pro-1", start: 2 }] },
  });
  const result = checkPlanCards(plan);
  assert.ok(result.applied.some((line) => /^card sense: dropped pro-0 \(weight-emphasis\)/.test(line) && /a lone word that says nothing alone/.test(line)), result.applied.join("\n"));
  assert.equal(result.plan.proGraphics.length, 1);
  assert.equal(result.plan.proGraphics[0].type, "stat-shutter");
  assert.equal(result.plan.audio.tracks.some((t) => t.eventId === "pro-0"), false);
  assert.equal(result.plan.audio.tracks.some((t) => t.eventId === "pro-1"), true);
});

test("a repair that would move a placed card past its window is a drop", () => {
  const words = say("Look, he paused there often, to think it through, before moving.", 0, 1.0);
  const card = { ...groundCard({ rule: { from: 5, to: 8 } }, "rule", words), id: "pro-0" };
  assert.ok(card, "rule grounds");
  // Plan mode (before placement) accepts the repair even though it grows all the way out to the full sentence.
  const planResult = senseCards([card], words, { mode: "plan" });
  assert.equal(planResult.report[0].status, "repaired", JSON.stringify(planResult.report));
  // Final mode (after placement) rejects the same repair: the new start is 5s earlier and the new complete time
  // is 2s later than the placed card's, both far past the 0.6s / 1.0s window, so the card is dropped instead.
  const plan = basePlan({ words, proGraphics: [card], audio: { tracks: [{ id: "a0", eventId: "pro-0", start: 1 }] } });
  const result = checkPlanCards(plan);
  assert.equal(result.plan.proGraphics.length, 0);
  assert.ok(result.applied.some((line) => /^card sense: dropped pro-0 \(rule\)/.test(line)), result.applied.join("\n"));
  assert.equal(result.plan.audio.tracks.length, 0);
});

test("a weak underline moves to the strongest word of its caption", () => {
  const words = say("you really did not want to commit to the program", 5);
  const group = { words: words.slice(0, 10), text: words.map((w) => w.text).join(" "), start: words[0].start, end: words[9].end, lines: [10], y: 1248 };
  const [mark] = attachProWordMarks([{ ...groundProOverlay({ type: "wordMark", word: 1 }, words), id: "pro-0" }], [group]);
  assert.ok(mark, "the mark attaches to its caption");
  assert.equal(words[mark.word].text, "really");
  const plan = basePlan({ words, captions: [group], proGraphics: [mark] });
  const result = checkPlanCards(plan);
  assert.equal(result.plan.proGraphics.length, 1);
  const moved = result.plan.proGraphics[0];
  assert.notEqual(moved.word, mark.word);
  // "program" scores higher (7 letters) but sits right at the caption's own end, leaving no room for the
  // underline to finish drawing before the caption does; "commit" (6 letters) is the next-strongest word that
  // actually fits.
  assert.equal(words[moved.word].text, "commit");
  assert.ok(result.applied.some((line) => /^card sense: repaired pro-0 \(wordMark\)/.test(line) && /underline moved to commit/.test(line)), result.applied.join("\n"));
});

test("a checked plan checks clean", () => {
  const words = say("That part felt totally crazy, honestly. I booked 150 appointments. Volume always beats skill.", 0);
  const stat = groundCard({ value: { from: 8, to: 8 }, context: { from: 9, to: 9 } }, "stat-shutter", words);
  const rule = groundCard({ rule: { from: 10, to: 13 } }, "rule", words);
  const plan = basePlan({ words, proGraphics: [{ ...stat, id: "pro-0" }, { ...rule, id: "pro-1" }], audio: { tracks: [] } });
  const first = checkPlanCards(plan);
  assert.equal(first.plan.proGraphics.length, 2, JSON.stringify(first.report));
  const second = checkPlanCards(first.plan);
  assert.deepEqual(second.applied, []);
  assert.deepEqual(second.problems, []);
  assert.deepEqual(second.plan.proGraphics, first.plan.proGraphics);
});

test("I/K: tidied text matches everywhere a kept card keeps its words — slots, phrases, lines and the stat label", () => {
  // A registry card (topic-drum, real-world example): its own `.phrases` is a second copy of the same spoken
  // items, kept separate from `.slots` for timing. Before I, retidy() only wrote the tidied text into `.slots`.
  const words = say("He tracked booked appointments, and completed conversations, every single week. So far this year, we've cleared 210.", 0);
  const topicDrum = { ...groundCard({ items: [{ from: 2, to: 3 }, { from: 5, to: 6 }] }, "topic-drum", words), id: "pro-0" };
  assert.ok(topicDrum, "topic-drum grounds");
  assert.match(topicDrum.slots.items[0].text, /,$/, "fixture starts with its comma still on");
  // K: the stat built-in's own `.label` (no word range once grounded) still shows its trailing comma today.
  const stat = { ...groundProOverlay({ type: "stat", valueRange: { from: 16, to: 16 }, labelRange: { from: 10, to: 13 } }, words), id: "pro-1" };
  assert.ok(stat, "stat grounds");
  assert.match(stat.label, /,$/, "fixture starts with its label comma still on");
  const plan = basePlan({ words, proGraphics: [topicDrum, stat] });
  const result = checkPlanCards(plan);
  assert.equal(result.plan.proGraphics.length, 2, JSON.stringify(result.report));
  const bad = /[,;:]\s*$/;
  for (const kept of result.plan.proGraphics) {
    for (const it of kept.slots?.items || []) {
      assert.ok(!bad.test(it.text), `slot text "${it.text}" still ends in punctuation`);
      assert.ok(!bad.test(it.lines.at(-1)), `slot last line "${it.lines.at(-1)}" still ends in punctuation`);
    }
    for (const p of kept.phrases || []) {
      assert.ok(!bad.test(p.text), `phrase text "${p.text}" still ends in punctuation`);
      assert.ok(!bad.test(p.lines.at(-1)), `phrase last line "${p.lines.at(-1)}" still ends in punctuation`);
      const match = (kept.slots?.items || []).find((s) => s.from === p.from && s.to === p.to);
      if (match) assert.equal(p.text, match.text, "phrase text must match its slot's tidied text");
    }
    if (typeof kept.label === "string") assert.ok(!bad.test(kept.label), `label "${kept.label}" still ends in punctuation`);
  }
  const keptStat = result.plan.proGraphics.find((c) => c.id === "pro-1");
  assert.equal(keptStat.label, "So far this year");
  assert.ok(result.applied.some((l) => /^card sense: tidied pro-1 \(stat\)/.test(l)));
});

test("R: a card whose shown words are unchanged is kept, with no applied line, even when only its label was tidied", () => {
  // The stat's own value ("150") needs no cleanup; only its label ("appointments this quarter,") does. Before R,
  // tidying the label alone still bumped the whole card to "tidied" and printed a before/after that looked
  // identical ("150" -> "150"), because the applied line is built from the spoken (shown) words only.
  const words = say("He told them you were right. 150 appointments this quarter,", 0);
  const stat = { ...groundProOverlay({ type: "stat", valueRange: { from: 6, to: 6 }, labelRange: { from: 7, to: 9 } }, words), id: "pro-0" };
  assert.match(stat.label, /,$/, "fixture starts with its label comma still on");
  const plan = basePlan({ words, proGraphics: [stat] });
  const result = checkPlanCards(plan);
  assert.equal(result.plan.proGraphics.length, 1);
  const kept = result.plan.proGraphics[0];
  assert.equal(kept.label, "appointments this quarter", "the label is still tidied");
  assert.ok(result.applied.every((l) => !l.startsWith("card sense: tidied")), `a change invisible to the shown words gets no applied line: ${result.applied.join("\n")}`);

  // "Same you." -> "Same you" is a real tidy of the shown words themselves, and still gets reported.
  const words2 = say("He said something simple. Same you.", 0);
  const line = { ...groundCard({ rule: { from: 4, to: 5 } }, "rule", words2), id: "pro-1" };
  const plan2 = basePlan({ words: words2, proGraphics: [line] });
  const result2 = checkPlanCards(plan2);
  assert.equal(result2.plan.proGraphics[0].slots.rule[0].text, "Same you");
  assert.ok(result2.applied.some((l) => /^card sense: tidied pro-1 \(rule\) "Same you\." -> "Same you"/.test(l)), result2.applied.join("\n"));
});

test("a plan without proGraphics comes back unchanged", () => {
  const plan = basePlan({ words: [], graphics: [{ type: "note", text: "classic card" }] });
  const result = checkPlanCards(plan);
  assert.equal(result.plan, plan);
  assert.deepEqual(result.applied, []);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.report, []);
});

// S5 (independent check of Task 3): a card shape the rules did not expect must never take the whole check down.
test("senseCards: a malformed slot or a null slots object does not throw and comes back unchanged", () => {
  const words = say("Hello world.", 0);
  const malformedSlot = { id: "bad-1", type: "rule", slots: { rule: [{ text: "x", from: "a", to: null }] } };
  const nullSlots = { id: "bad-2", type: "rule", slots: null };
  const { cards, report } = senseCards([malformedSlot, nullSlots], words, { mode: "plan" });
  assert.deepEqual(cards, [malformedSlot, nullSlots], "both cards come back exactly as given");
  assert.ok(report.every((r) => r.status === "unchecked"), JSON.stringify(report));
});

test("senseCards: a card whose words run off the end of the transcript is left unchecked, with a reason, never a throw", () => {
  const words = say("Hello world.", 0); // only 2 words
  // from/to are both integers (pass itemsOf's own guard) but point far past the transcript; the integrity check
  // can be made to pass too (empty text against an empty slice), reaching the word-indexing rules beneath it.
  const outOfRange = { id: "bad-3", type: "rule", slots: { rule: [{ text: "", from: 1000, to: 999 }] } };
  const { cards, report } = senseCards([outOfRange], words, { mode: "plan" });
  assert.deepEqual(cards, [outOfRange]);
  assert.equal(report[0].status, "unchecked");
  assert.match(report[0].reasons[0], /^check failed: /);
});

test("checkPlanCards itself still throws on a malformed plan.audio.tracks entry (gate.mjs/master-check.mjs guard this, not checkPlanCards)", () => {
  const words = say("That part felt totally crazy, honestly. Volume always beats skill.", 0, 0.3);
  const emphasis = { ...groundCard({ word: { from: 4, to: 4 } }, "weight-emphasis", words), id: "pro-0" }; // dropped by the plain rules
  // A null track entry makes the sound-cue rebuild throw once pro-0 is dropped — outside any single card's own
  // judging, which senseCards already guards per card. checkPlanCards's own callers (planFixes, the master
  // check's card-sense rule and fix branch) are the ones that must survive this, by design (S5 item 2); this
  // test documents the boundary rather than asking checkPlanCards to swallow it itself.
  const plan = basePlan({ words, proGraphics: [emphasis], audio: { tracks: [null] } });
  assert.throws(() => checkPlanCards(plan));
});

test("a dropped card that stood in for the captions gives the captions back", () => {
  const words = say("That part felt totally crazy, honestly. I booked 150 appointments for them this month.", 0);
  const group = (from, to) => ({ start: words[from].start, end: words[to].end, words: words.slice(from, to + 1), text: words.slice(from, to + 1).map((w) => w.text).join(" ") });
  const source = [group(0, 2), group(3, 5), group(6, 9), group(10, 13)];
  const lone = { ...groundCard({ word: { from: 4, to: 4 } }, "weight-emphasis", words), id: "pro-0" };
  lone.place = { slot: "caption-swap", x: 165, y: 1241, w: 720, h: 200 };
  const stat = { ...groundProOverlay({ type: "stat", value: { from: 8, to: 8 }, label: { from: 9, to: 9 } }, words), id: "pro-1", place: { slot: "upper", x: 150, y: 184, w: 720, h: 280 } };
  // Before: the captions under the swap card were hidden.
  const shown = source.filter((g) => !(g.start < lone.end && g.end > lone.start));
  assert.ok(shown.length < source.length);
  const plan = basePlan({ words, proGraphics: [lone, stat], captions: shown, proCaptionSource: source, audio: { tracks: [{ id: "a0", eventId: "pro-0", start: 1 }] } });
  const r = checkPlanCards(plan);
  assert.ok(r.applied.some((l) => l.startsWith("card sense: dropped pro-0")), r.applied.join("\n"));
  assert.ok(r.applied.some((l) => l.startsWith("card sense: captions put back")), r.applied.join("\n"));
  assert.equal(r.plan.captions.length, source.length, "every caption line is back");
  assert.equal(plan.captions.length, shown.length, "the input plan is not changed");
});

test("a plan whose dropped card did not stand in for the captions keeps its captions as they were", () => {
  const words = say("That part felt totally crazy, honestly. I booked 150 appointments for them.", 0);
  const emphasis = { ...groundCard({ word: { from: 4, to: 4 } }, "weight-emphasis", words), id: "pro-0", place: { slot: "upper" } };
  const caps = [{ start: 0, end: 1, words: words.slice(0, 3), text: "That part felt" }];
  const plan = basePlan({ words, proGraphics: [emphasis], captions: caps, proCaptionSource: [...caps, { start: 1, end: 2, words: words.slice(3, 6) }] });
  const r = checkPlanCards(plan);
  assert.equal(r.plan.captions, caps);
});

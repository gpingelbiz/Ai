import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openerProblems, loneSetup, ordinalLine, listMark, itemSpan, buildShape, shapeRegion, candidateShapes, heardText, reviewPrompt, askReviews, settleReviews, resolveReviewed, SHAPE_RULES } from "../src/moments.mjs";
import { keepWords, pickShapes } from "../src/clips.mjs";

// IMG_4766 v8 scored twice (Nov 29): five more picker fixes, and a read-through of every assembled clip.

// A talk from sentences: half a second a word, `gap` seconds between lines, so every line is a sentence line.
function talk(texts, gap = 1) {
  const words = [], lines = [];
  let t = 5;
  texts.forEach((text, n) => {
    const ws = text.split(" ").map((w, i) => ({ text: w, start: t + i * 0.5, end: t + i * 0.5 + 0.4 }));
    const i0 = words.length;
    words.push(...ws);
    lines.push({ id: `L${String(n + 1).padStart(3, "0")}`, i0, i1: words.length - 1, start: ws[0].start, end: ws.at(-1).end, text });
    t = ws.at(-1).end + gap;
  });
  return { words, lines };
}
const said = (words, built) => keepWords(words, built.keeps).map((w) => w.text).join(" ");
const loose = { min: 8, max: 120 };
const line = (text) => ({ id: "L001", text, start: 0, end: 4 });

test("1. a short question about something not named, and \"What helps is\", point back", () => {
  for (const text of ["Why does this matter?", "Why is this?", "What does that mean?", "So why does this matter?", "What helps is knowing exactly what to do at 9:00, at 11:00, and at 4:00.", "What works is a block on the calendar."])
    assert.ok(openerProblems(line(text)).some((p) => p.code === "refers-back"), text);
  for (const text of ["Who in my pipeline is closest to giving me a dollar?", "What separates top closers is their morning.", "Why do most reps quit in the second month of the job?"])
    assert.deepEqual(openerProblems(line(text)), [], text);
});

test("1. a hook line that leans on the answer to \"Why does this matter?\" opens on the answer, never on the question", () => {
  const { words, lines } = talk([
    "Build a minimum effective day for your very worst days.",
    "Why does this matter?",
    "Because the biggest threat to consistency isn't a bad day.",
    "It's the decision on a bad day that you might as well do nothing.",
    "A minimum effective day kills that thought before it starts.",
    "There is always a floor under the floor you can stand on.",
  ]);
  const shape = { lead: "L003", from: "L001", to: "L006", payoff: "L006", ok: true };
  const built = buildShape(shape, lines, words, { ...loose, hook: "*might as well do nothing* is the trap", regionIds: lines.map((l) => l.id), anchor: "L004" });
  assert.equal(built.problem, undefined, built.problem);
  assert.match(built.lead, /^The biggest threat to consistency isn't a bad day\. It's the decision/);
  assert.ok(!/Why does this matter/.test(said(words, built)), "the question it answered is gone too");
});

test("1. a list step of five words or fewer is a fragment without its list word; a full sentence still opens", () => {
  const short = talk([
    "Here is what I want tracked every single day this month.",
    "First, you find your fastest lever.",
    "Sometimes your show rate is low and one reminder fixes it.",
    "You cannot find those levers if you steer by feeling.",
  ]);
  const built = buildShape({ lead: "L002", from: "L002", to: "L004", payoff: "L004", ok: true }, short.lines, short.words, { ...loose, hook: "Find *your fastest lever*", regionIds: short.lines.map((l) => l.id), anchor: "L002" });
  assert.match(built.problem || "", /no line can open it/);
  const full = talk([
    "Third, you start with your body before your phone.",
    "Something physical, a walk, a workout, anything that gets you moving.",
    "You have handed your best attention away before the day began.",
  ]);
  const ok = buildShape({ lead: "L001", from: "L001", to: "L003", payoff: "L003", ok: true }, full.lines, full.words, { ...loose, hook: "Start with *your body before your phone*" });
  assert.equal(ok.problem, undefined, ok.problem);
  assert.equal(ok.lead, "You start with your body before your phone.");
  assert.equal(ok.trimmed, "Third,");
});

test("2. a bare list marker and \"here's the thing I always talk about\" are signposts", () => {
  for (const text of ["Fifth, and this is the one that changes the most outcomes.", "And one more rule, a hard one.", "One more thing about wins.", "Because here's the, here's the thing I always talk about, right?", "Third, this is the big one."])
    assert.ok(loneSetup(text), text);
  for (const text of ["Third is you stop overreacting to noise.", "Second, you build your day around who will actually show up and when.", "One more call would have closed the month."])
    assert.ok(!loneSetup(text), text);
  assert.ok(ordinalLine("Seventh, you close the day on purpose."));
  const { words, lines } = talk([
    "Work from money outward when you plan your calls each morning.",
    "Fifth, and this is the one that changes the most outcomes.",
    "The people who already bought are the closest to buying again.",
    "By four in the afternoon the cold list has eaten your energy.",
  ]);
  const built = buildShape({ lead: "L001", from: "L001", to: "L004", payoff: "L004", ok: true }, lines, words, loose);
  assert.ok(!/Fifth/.test(said(words, built)));
  assert.deepEqual(built.cut.map((c) => [c.line, c.why]), [["L002", "signpost"]]);
});

// A talk built like IMG_4766: an intro, a numbered list with a short list inside one part, and "one more rule".
const LIST = [
  /* L001 */ "Here is what I want tracked every single day this month.",
  /* L002 */ "And once you have a few weeks of numbers something powerful happens.",
  /* L003 */ "First, you find your fastest lever in the business you run.",
  /* L004 */ "Sometimes your show rate is low and one reminder message fixes it.",
  /* L005 */ "Speed to respond is one of the quietest levers in this business.",
  /* L006 */ "You cannot find those levers if you are steering by feeling.",
  /* L007 */ "Second, you work from money outward when you plan the day.",
  /* L008 */ "First, the people who already bought.",
  /* L009 */ "Second, the warm follow ups.",
  /* L010 */ "By four in the afternoon the cold list has eaten your energy.",
  /* L011 */ "Third, you stop overreacting to noise in a slow week.",
  /* L012 */ "Some days and some weeks are simply slow for everyone here.",
  /* L013 */ "And one more rule, a hard one.",
  /* L014 */ "Do not change anything based on a feeling you had today.",
];

test("2. the parts of a list: each runs to the next number of its own list, through a short list inside it", () => {
  const { lines } = talk(LIST);
  const at = (id) => lines.findIndex((l) => l.id === id), span = (id) => { const s = itemSpan(lines, at(id)); return s && [lines[s[0]].id, lines[s[1]].id]; };
  assert.deepEqual(listMark("Third, you stop overreacting."), { family: "ordinal", n: 3 });
  assert.deepEqual(listMark("Phase two is skill catching up."), { family: "phase", n: 2 });
  assert.deepEqual(listMark("And one more rule, a hard one."), { family: "more", n: null });
  assert.equal(listMark("The third week was slow."), null);
  assert.deepEqual(span("L005"), ["L003", "L006"], "inside the first part");
  assert.deepEqual(span("L003"), ["L003", "L006"], "the line that starts it");
  assert.deepEqual(span("L009"), ["L007", "L010"], "the short list inside the second part does not end it");
  assert.deepEqual(span("L010"), ["L007", "L010"]);
  assert.equal(span("L012"), null, "a part of a line or two is not one to stay inside");
  const last = talk(["Third, you stop overreacting to noise in a slow week.", "Some days are simply slow for everyone in the business.", "Some weeks are slow too and that is normal.", "And one more rule, a hard one.", "Do not change on a feeling."]);
  assert.deepEqual(itemSpan(last.lines, 1), [0, 2], "the last number ends at \"one more rule\"");
  assert.equal(span("L001"), null, "the lines before the list are in no part");
  assert.equal(span("L014"), null, "a part with no marked end is not a part");
});

test("2. two developed items of one list are two ideas; short items, or a claim that counts the list, are one", () => {
  const texts = [
    "What helps is knowing exactly what to do at nine and at four.",
    "First, the calendar is a playbook, not a suggestion.",
    "Reactive people look at the calendar in the morning and take whatever is on it.",
    "Proactive people decide the whole day the night before it starts.",
    "If it is not on the calendar it is only a wish.",
    "Second, you build your day around who will actually show up and when.",
    "Every rep knows the hours when almost nobody ever shows up.",
    "That is leading yourself with information instead of hope.",
  ];
  const { words, lines } = talk(texts);
  const shape = { lead: "L003", from: "L002", to: "L008", payoff: "L008", ok: true };
  assert.match(buildShape(shape, lines, words, { ...loose, hook: "Decide the day *the night before*" }).problem || "", /two items of a list in one clip \("First, the calendar is a playbook.*" and "Second, you build your day/);
  assert.equal(buildShape(shape, lines, words, { ...loose, hook: "The *two rules* of a planned day" }).problem, undefined, "the claim counts the list");
  // The short list inside one idea stays.
  const one = talk(LIST);
  const inner = buildShape({ lead: "L007", from: "L007", to: "L010", payoff: "L010", ok: true }, one.lines, one.words, loose);
  assert.equal(inner.problem, undefined, inner.problem);
  assert.match(said(one.words, inner), /First, the people who already bought\. Second, the warm follow ups\./);
});

test("3. a lead that sits in one part of a list keeps its body inside that part", () => {
  const { words, lines } = talk(LIST);
  // v8 A N6: the lead is a line of the first part, over the tracking lines that come before the list.
  const shape = { lead: "L005", from: "L001", to: "L006", payoff: "L006", ok: true };
  const built = buildShape(shape, lines, words, { ...loose, hook: "*Speed to respond* is the quietest lever", regionIds: lines.map((l) => l.id), anchor: "L005" });
  assert.equal(built.problem, undefined, built.problem);
  const text = said(words, built);
  assert.ok(text.startsWith("Speed to respond is one of the quietest levers"), text);
  assert.ok(!/tracked every single day|something powerful happens/.test(text), "the lines before the list are not this part's");
  assert.match(text, /Sometimes your show rate is low/);
  // With the real floor those 14 s are too short, so the moment is given up instead of padded.
  assert.match(buildShape(shape, lines, words, { min: 25, max: 60, hook: "*Speed to respond* is the quietest lever", regionIds: lines.map((l) => l.id), anchor: "L005" }).problem, /under 25 s/);
  // A lead in no part is free to take what its shape gives it.
  const free = buildShape({ lead: "L001", from: "L001", to: "L006", payoff: "L006", ok: true }, lines, words, { ...loose, hook: "What I want *tracked every single day*" });
  assert.match(said(words, free), /something powerful happens.*Sometimes your show rate is low/);
});

test("5. cut lines do not come back to reach the floor when the clip would still play far under it", () => {
  const texts = [
    "Do not change anything based on a feeling you had today.",
    "Change things based on what the numbers say this month.",
    "Because here's the, here's the thing I always talk about, right?",
    "Humans remember the negative far more vividly than the positive.",
    "When you can see it you can track it and fix it.",
  ];
  const shape = { lead: "L001", from: "L001", to: "L005", payoff: "L005", ok: true };
  // Said with 4 s pauses between sentences: 29.5 s picked without the stumble (42.7 s with it), about 22 s of talking.
  const slow = talk(texts, 4);
  const cut = buildShape(shape, slow.lines, slow.words, { min: 8, max: 60 });
  assert.equal(cut.problem, undefined, cut.problem);
  assert.ok(!/here's the thing/.test(said(slow.words, cut)));
  assert.ok(cut.length > 29 && cut.playing < 23, `${cut.length} picked, ${cut.playing} playing`);
  // A 36 s floor: before v9 the stumble came back to reach it (42.7 s picked). That reel would play 28 s, more than
  // 5 s under the floor, so the cut stays and the clip fails.
  assert.match(buildShape(shape, slow.lines, slow.words, { min: 36, max: 60 }).problem || "", /29\.5 s kept, under 36 s/);
  // Said without long pauses, the same restore is still allowed: what plays is over the floor.
  const even = talk(texts, 0.3);
  const base = buildShape(shape, even.lines, even.words, { min: 8, max: 60 });
  const back = buildShape(shape, even.lines, even.words, { min: Math.round(base.length) + 3, max: 60 });
  assert.equal(back.problem, undefined, back.problem);
  assert.match(said(even.words, back), /here's the thing I always talk about/);
});

// 4. Candidates, the read-through and the pick.
const TALK = [
  /* L001 */ "Phase one is raw volume in any job you ever take.",
  /* L002 */ "In the beginning you are not skilled yet so attempts are all you have.",
  /* L003 */ "Volume beats skill in the first ninety days of selling.",
  /* L004 */ "Four hundred attempts teach more than one hundred careful ones ever will.",
  /* L005 */ "Phase two is skill catching up with all that volume.",
  /* L006 */ "Your close rate goes up and the calls start to feel easy.",
  /* L007 */ "Most people feel that ease and quietly cut the volume.",
  /* L008 */ "When it starts getting easier, don't ease off.",
  /* L009 */ "That is the signal you are one stretch from the part that pays.",
  /* L010 */ "Numbers turn a feeling into a fact you can fix today.",
  /* L011 */ "I lost seven deals this month at the same price objection.",
  /* L012 */ "Now you know exactly what to practice on your next call.",
];
const shape = (region, lead, from, to) => ({ region, lead, from, to, payoff: to, ok: true });

test("4. every shape that builds is a candidate; a moment most shapings could not build is minor; a part of a list is the rescue", () => {
  const { words, lines } = talk(TALK);
  const moments = [
    { anchor: "L003", hook: "*Volume beats skill* early on", score: 84, votes: 3, asks: 3 },
    { anchor: "L008", hook: "When it gets easier, *don't ease off*", score: 83, votes: 3, asks: 3 },
    { anchor: "L010", hook: "*Numbers turn a feeling into a fact*", score: 92, votes: 3, asks: 3 },
  ];
  const regions = moments.map((mo) => ({ ...shapeRegion(lines, mo.anchor), hook: mo.hook }));
  // Each line runs about 6 s; the floor here is 14 s.
  const rules = { min: 14, max: 60 };
  const rounds = [
    [shape(1, "L003", "L003", "L004"), shape(2, "L008", "L007", "L009"), shape(3, "L010", "L010", "L012")],
    [shape(1, "L003", "L003", "L004"), shape(2, "L008", "L008", "L009"), shape(3, "L010", "L010", "L012")],
    [shape(1, "L003", "L003", "L004"), shape(2, "L008", "L008", "L009"), shape(3, "L010", "L009", "L012")],
  ];
  const { candidates, failed } = candidateShapes({ moments, regions, rounds, lines, words, rules });
  assert.deepEqual(failed, []);
  const of = (r) => candidates.filter((c) => c.region === r);
  // Volume: three tight shapes of 12 s, so the whole of "Phase one" stands in (it ends where "Phase two" starts).
  assert.equal(of(1).length, 1);
  assert.equal(of(1)[0].rescued, true);
  assert.equal(of(1)[0].minor, true);
  assert.deepEqual([of(1)[0].shape.from, of(1)[0].shape.to], ["L001", "L004"]);
  assert.ok(of(1)[0].text.startsWith("Volume beats skill in the first ninety days of selling. Phase one is raw volume"), of(1)[0].text);
  // Don't ease off: one of three shapings builds, so it is a candidate, marked minor.
  assert.equal(of(2).length, 1);
  assert.deepEqual([of(2)[0].said, of(2)[0].asked, of(2)[0].minor], [1, 3, true]);
  // Numbers: three shapings build, two of them the same shape.
  assert.deepEqual(of(3).map((c) => [c.said, c.minor]), [[2, undefined], [1, undefined]]);
  assert.equal(of(3)[0].text, heardText(of(3)[0].built, words));
  // No part of a list around it, and no shaping builds: the moment fails with its reasons.
  const none = candidateShapes({ moments: [moments[2]], regions: [regions[2]], rounds: [[shape(1, "L010", "L010", "L010")], [{ region: 1, ok: false, note: "thin" }]], lines, words, rules });
  assert.deepEqual(none.candidates, []);
  assert.match(none.failed[0].why, /0 of 2 shapings made a clip \(.*under 14 s; Claude: thin\)/);
});

test("4. the read-through is asked several times in batches; a named second point is a fault and caps one idea at 3", async () => {
  const texts = Array.from({ length: 5 }, (_, i) => `Reel text number ${i + 1}.`);
  assert.match(reviewPrompt(texts), /REEL 5\nReel text number 5\./);
  assert.match(reviewPrompt(texts), /second_point/);
  let calls = 0;
  const ask = async (prompt) => {
    calls++;
    const n = (prompt.match(/^REEL \d+$/gm) || []).length;
    if (calls === 2) throw new Error("timed out");
    return { reels: [...Array.from({ length: n }, (_, i) => ({ n: i + 1, opening: 5, one_idea: 5, second_point: /number 2\./.test(prompt) && i === 1 ? "There's an attitude I love" : "", faults: i === 0 ? [{ kind: "stumble", words: "the, the" }] : [] })), { n: 99, opening: 5, one_idea: 5 }, { n: 1, opening: "great", one_idea: 5 }] };
  };
  const fails = [];
  const rounds = await askReviews(texts, ask, { asks: 2, size: 3, onFail: (e, from, to) => fails.push([from, to]) });
  assert.equal(calls, 4, "two asks of two batches");
  assert.equal(rounds.length, 2);
  assert.equal(fails.length, 1);
  const whole = rounds.find((r) => r.every(Boolean)), partial = rounds.find((r) => !r.every(Boolean));
  assert.deepEqual(whole[1], { opening: 5, oneIdea: 3, faults: [{ kind: "second-idea", words: "There's an attitude I love" }] });
  assert.deepEqual(whole[0].faults, [{ kind: "stumble", words: "the, the" }]);
  assert.equal(partial.filter(Boolean).length + fails[0][1] - fails[0][0] + 1, 5, "the failed batch is null, the other answered");
});

test("4. settled scores: the middle read, or the lowest for a minor shape or one that plays under 25 s", () => {
  const cand = (playing, extra = {}) => ({ built: { playing }, ...extra });
  const r = (opening, oneIdea, faults = []) => ({ opening, oneIdea, faults: faults.map((kind) => ({ kind, words: "w" })) });
  const rounds = [[r(5, 5), r(5, 5), r(5, 5), r(2, 5, ["pointing-lead"]), null], [r(5, 2, ["second-idea"]), r(5, 2), r(5, 2), r(2, 4, ["pointing-lead", "stumble"]), null], [r(5, 4, ["stumble"]), r(5, 4), r(5, 4), r(5, 4), null]];
  const [steady, minor, low, bad, unread] = settleReviews([cand(35), cand(35, { minor: true }), cand(23), cand(40), cand(40)], rounds);
  assert.deepEqual([steady.opening, steady.oneIdea, steady.ok, steady.strict], [5, 4, true, undefined]);
  assert.deepEqual(steady.faults, [], "a fault only one read named is not listed");
  assert.deepEqual([minor.oneIdea, minor.ok, minor.strict], [2, false, true], "one doubting read is enough for a minor shape");
  assert.deepEqual([low.oneIdea, low.ok, low.strict], [2, false, true], "and for a clip that plays under 25 s");
  assert.deepEqual([bad.opening, bad.ok], [2, false]);
  assert.deepEqual(bad.faults.map((f) => f.kind), ["pointing-lead"]);
  assert.equal(unread, null);
  assert.equal(SHAPE_RULES.lowPlaying, 25);
});

test("4. each moment takes its best shape; a failed read drops the moment; clips rank by votes, read-through, then score", () => {
  const moments = [
    { anchor: "L010", hook: "numbers", score: 90, votes: 3, asks: 3 },
    { anchor: "L020", hook: "pointing", score: 95, votes: 3, asks: 3 },
    { anchor: "L030", hook: "clean", score: 80, votes: 3, asks: 3 },
    { anchor: "L040", hook: "two votes", score: 99, votes: 2, asks: 3 },
    { anchor: "L050", hook: "overlaps numbers", score: 70, votes: 3, asks: 3 },
    { anchor: "L060", hook: "unread", score: 60, votes: 3, asks: 3 },
  ];
  const regions = moments.map((mo) => ({ anchor: mo.anchor, ids: [mo.anchor] }));
  const built = (start, end, playing = end - start) => ({ keeps: [{ start, end }], lifted: false, payoff: { line: "p", time: 1 }, length: end - start, playing, lead: `lead ${start}`, saysHook: true, dropped: [] });
  const cand = (region, start, end, extra = {}) => ({ region, shape: { lead: "x", from: "x", to: "y" }, hook: moments[region - 1].hook, built: built(start, end, extra.playing), said: 1, asked: 3, text: "t", ...extra });
  const candidates = [cand(1, 100, 140), cand(1, 100, 132, { said: 2 }), cand(1, 95, 150), cand(2, 200, 235), cand(3, 300, 333), cand(4, 400, 440), cand(5, 120, 155), cand(6, 500, 540)];
  const v = (opening, oneIdea, extra = {}) => ({ opening, oneIdea, mean: opening + oneIdea, asks: 3, ok: opening > 3 && oneIdea > 3, faults: [], ...extra });
  const reviews = [v(5, 4), v(5, 4), v(5, 2), v(2, 5, { faults: [{ kind: "pointing-lead", words: "Why does this matter?" }] }), v(5, 5), v(5, 5), v(5, 5), null];
  const dropped = [];
  const clips = resolveReviewed({ moments, regions, candidates, reviews, failed: [{ region: 2, why: "never" }].slice(1), count: 3, dropped });
  assert.deepEqual(clips.map((c) => c.anchor), ["L030", "L050", "L060"], "three votes first; among them the clean read, then the score; the unread one behind those that passed");
  assert.deepEqual(clips[0].review, { opening: 5, oneIdea: 5, mean: 10, asks: 3 });
  assert.equal(clips[2].review, undefined);
  const why = Object.fromEntries(dropped.map((d) => [d.anchor, d.why]));
  assert.match(why.L020, /^read through: opening 2 of 5, one idea 5 of 5 \(pointing-lead: "Why does this matter\?"\)$/);
  assert.equal(why.L010, "overlaps a better clip", "numbers read 5 and 4, so the clean clip over the same lines wins");
  assert.equal(why.L040, "ranked after the 3 kept");
  // With room for all, the moment with three shapes takes the one that passed and that more asks gave.
  const all = resolveReviewed({ moments, regions, candidates: candidates.filter((c) => c.region !== 5), reviews: reviews.filter((_, i) => i !== 6), count: 8, dropped: [] });
  const numbers = all.find((c) => c.anchor === "L010");
  assert.deepEqual([numbers.keeps[0].end, numbers.shapes], [132, 3]);
  assert.deepEqual(all.map((c) => c.anchor), ["L030", "L010", "L060", "L040"]);
});

test("4. the picker reads every built shape through and records it; with no read-through it falls back to the majority", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "picker-v9-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Twelve lines of about 6 s (the picker labels them L000 to L011): the first six are one clip, the last six another.
  const { words } = talk(Array.from({ length: 12 }, (_, k) => (k === 6 ? "Why does this matter to anyone who sells for a living?" : `Sentence number ${k + 1} says one clear thing about the work today.`)));
  const make = (review) => async (prompt) => {
    if (/Find up to/.test(prompt)) return JSON.stringify({ moments: [{ anchor: "L001", hook: "one clear thing", score: 80 }, { anchor: "L008", hook: "one clear thing", score: 90 }] });
    if (/^REEL 1$/m.test(prompt)) return review(prompt);
    const heads = prompt.split("=== Region").slice(1).map((x) => x.split("\n")[0]);
    return JSON.stringify({ shapes: heads.map((head, i) => (/anchor L008/.test(head) ? { region: i + 1, lead: "L006", from: "L006", to: "L011", payoff: "L011", ok: true } : { region: i + 1, lead: "L000", from: "L000", to: "L005", payoff: "L005", ok: true })) });
  };
  let reads = 0;
  const reviewed = await pickShapes({ input: path.join(dir, "none.mp4"), words, duration: 80, count: 2, voice: "", workDir: dir, deps: { claudeText: make((prompt) => {
    reads++;
    const n = (prompt.match(/^REEL \d+$/gm) || []).length;
    // The reel that holds the question fails its opening in every read.
    return JSON.stringify({ reels: Array.from({ length: n }, (_, i) => ({ n: i + 1, opening: /Why does this matter/.test(prompt.split(/(?=^REEL \d+$)/m)[i + 1] || "") ? 2 : 5, one_idea: 5, second_point: "", faults: [] })) });
  }) } });
  assert.equal(reads, 3, "read through three times");
  assert.deepEqual(reviewed.map((c) => c.anchor), ["L001"]);
  assert.deepEqual(reviewed[0].review, { opening: 5, oneIdea: 5, mean: 10, asks: 3 });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "clips-picker.json"), "utf8"));
  assert.equal(saved.review.asks.length, 3);
  assert.equal(saved.review.candidates.length, 2);
  assert.ok(saved.review.candidates.every((c) => c.text && c.review));
  assert.match(saved.dropped.find((d) => d.anchor === "L008").why, /^read through: opening 2 of 5/);
  // No read-through comes back: both moments are settled the old way.
  const plain = await pickShapes({ input: path.join(dir, "none.mp4"), words, duration: 80, count: 2, voice: "", workDir: dir, deps: { claudeText: make(() => { throw new Error("claude timed out"); }) } });
  assert.deepEqual(plain.map((c) => c.anchor).sort(), ["L001", "L008"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "clips-picker.json"), "utf8")).review, undefined);
});

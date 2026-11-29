import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mergeMoments, standsAloneProblem, openerProblems, loneSetup, sameSaying, falseStart, readsChat, buildShape, resolveShapes, majorityShapes, shapeRegion, shapesPrompt, momentsPrompt, retoldAfterMarker, SHAPE_RULES } from "../src/moments.mjs";
import { keepWords, pickShapes } from "../src/clips.mjs";
import { evaluateTextSamples } from "../src/textcheck.mjs";

// IMG_4766 v6 re-score (Nov 29): six picker fixes.

// A talk from sentences: half a second a word, one second between lines, so every line is a sentence line.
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

test("1. moments asked three times: those more asks agree on come first, each with one fallback reading", () => {
  const lines = Array.from({ length: 60 }, (_, k) => ({ id: `L${String(k + 1).padStart(3, "0")}`, start: k * 10, end: k * 10 + 8, text: `line ${k + 1}` }));
  const m = (anchor, score, hook = anchor) => ({ anchor, score, hook, why: "" });
  const runs = [
    [m("L005", 90), m("L020", 85, "floor"), m("L040", 99, "one-off")],
    [m("L005", 80), m("L022", 88, "lost day"), m("L050", 70)],
    [m("L006", 95), m("L022", 80, "lost day"), m("L050", 72), m("L999", 100)],
  ];
  const out = mergeMoments(runs, lines, { limit: 10 });
  const main = out.filter((x) => !x.alternateOf);
  assert.deepEqual(main.map((x) => [x.anchor, x.votes]), [["L005", 3], ["L022", 3], ["L050", 2], ["L040", 1]], "three asks, then two, then the one-off, whatever its score");
  // A long story anchored on lines 40 s apart is still one vote each: both readings carry all three asks.
  const story = mergeMoments([[m("L010", 80)], [m("L014", 85)], [m("L010", 82)]], lines, { limit: 10 });
  assert.deepEqual(story.map((x) => [x.anchor, x.votes]), [["L014", 3], ["L010", 3]]);
  assert.equal(main[0].score, Math.round((90 + 80 + 95) / 3), "the mean of each ask's best score");
  assert.equal(main[1].anchor, "L022", "the anchor two asks named beats the one a single ask named");
  assert.deepEqual(out.filter((x) => x.alternateOf).map((x) => [x.anchor, x.alternateOf]), [["L006", "L005"], ["L020", "L022"]]);
  assert.ok(out.every((x) => x.anchor !== "L999"), "an unknown label is left out");
  assert.deepEqual(mergeMoments(runs, lines, { limit: 10 }), out, "the same asks always merge the same way");
  assert.equal(mergeMoments(runs, lines, { limit: 2 }).filter((x) => !x.alternateOf).length, 2);
  assert.equal(mergeMoments(runs, lines, { limit: 10, alternateFor: 1 }).filter((x) => x.alternateOf).length, 1);
});

test("1. the fallback reading is built only when the first cannot be; clips rank by agreement, then score", () => {
  const { words, lines } = talk([
    "Build a minimum effective day for your worst days this year.",
    "On your worst day what are the three things that keep it alive?",
    "Maybe it's your first block of calls and one follow up.",
    "A terrible day that still includes those three things is not a lost day.",
    "The biggest threat to consistency is deciding the whole day is ruined.",
    "There is always a floor under the floor you can stand on.",
    "Numbers turn a feeling into a fact you can fix today.",
    "I lost seven deals this month at the same price objection.",
    "Now you know exactly what to practice on your next call.",
  ], 1.5);
  const moments = [
    { anchor: "L004", hook: "A bad day isn't *a lost day*", score: 85, votes: 3, asks: 3 },
    { anchor: "L006", hook: "There's always *a floor under the floor*", score: 85, votes: 3, asks: 3, alternateOf: "L004" },
    { anchor: "L007", hook: "*Numbers turn a feeling into a fact*", score: 95, votes: 2, asks: 3 },
  ];
  const regions = moments.map((mo) => ({ ...shapeRegion(lines, mo.anchor), hook: mo.hook }));
  const shapes = [
    { region: 1, lead: "L004", from: "L001", to: "L005", payoff: "L005", ok: true },
    { region: 2, lead: "L006", from: "L001", to: "L006", payoff: "L005", ok: true },
    { region: 3, lead: "L007", from: "L007", to: "L009", payoff: "L009", ok: true },
  ];
  const dropped = [];
  const clips = resolveShapes({ moments, regions, shapes, lines, words, count: 8, dropped, rules: { min: 8, max: 90 } });
  assert.deepEqual(clips.map((c) => c.anchor), ["L006", "L007"], "the floor reading stands in, and three votes outrank a higher score with two");
  assert.match(dropped.find((d) => d.anchor === "L004").why, /no line can open it/);
  assert.equal(clips[0].votes, 3);
});

test("1. the picker asks for moments and for shapes three times at once and records every ask", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "picker-v7-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { words } = talk(Array.from({ length: 12 }, (_, k) => `Sentence number ${k + 1} says one clear thing about the work today.`));
  let momentAsks = 0;
  const claudeText = async (prompt) => {
    if (/Find up to/.test(prompt)) { momentAsks++; return JSON.stringify({ moments: [{ anchor: momentAsks === 2 ? "L011" : "L002", hook: "one clear thing", score: 80 }] }); }
    const n = (prompt.match(/=== Region/g) || []).length;
    return JSON.stringify({ shapes: Array.from({ length: n }, (_, i) => ({ region: i + 1, lead: "L001", from: "L001", to: "L012", payoff: "L012", ok: true })) });
  };
  const clips = await pickShapes({ input: path.join(dir, "none.mp4"), words, duration: 80, count: 2, voice: "", workDir: dir, deps: { claudeText } });
  assert.equal(momentAsks, 3);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "clips-picker.json"), "utf8"));
  assert.equal(saved.asks.length, 3);
  assert.equal(saved.shapeAsks.length, 3, "the shaping is asked three times too");
  assert.deepEqual(saved.moments.map((mo) => [mo.anchor, mo.votes]), [["L002", 2], ["L011", 1]]);
  assert.ok(Array.isArray(clips));
});

test("1. each moment is shaped three times: built only when most shapings make a clip, from the middle one by length", () => {
  const { words, lines } = talk([
    "Volume beats skill in the first ninety days of selling.", "Four hundred calls teach more than one hundred perfect ones.", "Reps who dial more simply learn faster than everyone else.",
    "Your calendar is a playbook and never a loose suggestion.", "Anything missing from the calendar is only a wish.", "Block the first hour for prospecting before email opens.",
    "Speed to respond is the quietest lever in this business.", "Answer inside five minutes and the booking rate doubles.", "Wait until tomorrow and the lead already forgot your name.",
    "Play the hand you were dealt as if you chose it.", "Strong players take the hard deals on purpose every week.", "Nobody claps for Tuesday but Tuesday builds the month.",
  ]);
  const moments = ["L002", "L005", "L008", "L011"].map((anchor) => ({ anchor, hook: "", score: 80 }));
  const regions = moments.map((mo) => ({ ...shapeRegion(lines, mo.anchor), hook: mo.hook }));
  const shape = (region, from, to) => ({ region, lead: from, from, to, payoff: to, ok: true });
  // Each line runs about 5 s; the floor here is 9 s, so one line is too short and two or three build.
  const rounds = [
    [shape(1, "L001", "L003"), shape(2, "L004", "L004"), shape(3, "L007", "L009"), shape(4, "L010", "L012")],
    [shape(1, "L001", "L002"), shape(2, "L004", "L005"), shape(3, "L007", "L007"), { region: 4, ok: false, note: "never lands" }],
    [shape(1, "L001", "L001"), shape(2, "L004", "L004"), shape(3, "L007", "L008")],
  ];
  const out = majorityShapes({ moments, regions, rounds, lines, words, rules: { min: 9, max: 90 } });
  const by = (n) => out.find((x) => x.region === n);
  assert.equal(by(1).to, "L002", "two of three build: the shorter one");
  assert.equal(by(2).ok, false, "one of three builds: not made");
  assert.match(by(2).why, /1 of 3 shapings made a clip \(.*under 9 s/);
  assert.equal(by(3).to, "L008", "two of three build");
  assert.equal(by(4).ok, false, "one built, one refused, one ask without an answer: one of two is not most");
  assert.match(by(4).why, /1 of 2 shapings made a clip \(Claude: never lands\)/);
  assert.equal(majorityShapes({ moments, regions, rounds: [rounds[0], rounds[2], rounds[0]], lines, words, rules: { min: 9, max: 90 } }).find((x) => x.region === 1).to, "L003", "three build: the middle length");
  // The refusal reaches the dropped list in plain words.
  const dropped = [];
  resolveShapes({ moments, regions, shapes: out, lines, words, count: 8, dropped, rules: { min: 9, max: 90 } });
  assert.match(dropped.find((d) => d.anchor === "L005").why, /^1 of 3 shapings made a clip/);
});

test("2. a lifted lead stands alone: no answer, no recap fragment; plain claims pass", () => {
  assert.match(standsAloneProblem("Maybe it's your first block of calls, one follow-up on your best lead, and your end-of-day numbers."), /answer/);
  assert.match(standsAloneProblem("One change and keep the floor."), /recap or list item/);
  assert.match(standsAloneProblem("One change, keep your floor."), /recap or list item/);
  for (const ok of ["Two things changed everything for me this year.", "One call, one follow-up and one review a day is the floor.", "Maybe you think closing is hard.", "There's always a floor under the floor."]) assert.equal(standsAloneProblem(ok), null, ok);
  assert.ok(openerProblems({ text: "One change and keep the floor." }).some((p) => p.code === "not-alone"));
  assert.match(momentsPrompt({ lines: [], count: 2, duration: 600 }), /full claim that makes sense on its own/);
  assert.match(shapesPrompt([{ anchor: "L001", hook: "x", text: "L001 (2s)| a line" }]), /never the answer to a question, a list item, or a recap/);
});

test("2. a recap is not rescued by putting the line before it in front, nor an answer by its setup", () => {
  const { words, lines } = talk([
    "Most dips are a little real drift and a lot of normal variation.",
    "Before you change anything ask whether you kept your process this week.",
    "The process that slipped is the thing you repair today.",
    "Don't overhaul everything.",
    "One change, keep your floor.",
    "That's like one of the biggest things.",
    "One change and keep the floor.",
  ]);
  const b = buildShape({ lead: "L007", from: "L001", to: "L007", drop: ["L005"], payoff: "L007" }, lines, words, { hook: "*One change and keep the floor*", regionIds: lines.map((l) => l.id), anchor: "L007", min: 5, max: 90 });
  assert.match(b.problem, /no line can open it \(opens on "One change", a recap or list item/);
});

test("3. signposts and false starts go from anywhere in the body, and come back only to reach the minimum", () => {
  for (const t of ["Here's the move.", "the rule is this.", "Now, here's the part I want you to hear."]) assert.ok(loneSetup(t), t);
  for (const t of ["Why does this matter?", "Think about groceries.", "So the rule,"]) assert.ok(!loneSetup(t), t);
  assert.ok(falseStart({ text: "So the rule," }, { text: "the rule is this." }));
  assert.ok(!falseStart({ text: "We can close it," }, { text: "because it's a real gap." }));
  assert.ok(!falseStart({ text: "But you cross 32," }, { text: "32 degrees, and what happens?" }));
  const { words, lines } = talk([
    "Most people reach phase two and quietly cut the volume down.",
    "Now, here's the part I want you to hear.",
    "They stop feeding it right when it was about to compound.",
    "So the rule,",
    "the rule is this.",
    "When it starts getting easier you do not ease off at all.",
    "You are one stretch away from the part that finally pays.",
  ]);
  const shape = { lead: "L001", from: "L001", to: "L007", drop: [], payoff: "L007" };
  const b = buildShape(shape, lines, words, { min: 5, max: 90 });
  assert.ok(!b.problem, b.problem);
  assert.deepEqual(b.cut.map((c) => [c.line, c.why]), [["L002", "signpost"], ["L004", "false start"], ["L005", "signpost"]]);
  const text = said(words, b);
  assert.doesNotMatch(text, /part I want you to hear|the rule/);
  assert.match(text, /compound\. When it starts getting easier/);
  // Under the minimum without them: they stay.
  const tight = buildShape(shape, lines, words, { min: b.length + 2, max: 90 });
  assert.ok(!tight.problem, tight.problem);
  assert.match(said(words, tight), /the rule is this\./);
  assert.equal(tight.cut, undefined);
});

test("3. a question to the room in the middle of a point is the live room", () => {
  assert.ok(readsChat("Now, there's a-- Do you guys see?"));
  assert.ok(readsChat("Does that make sense?"));
  assert.ok(!readsChat("It's kind of like you guys have heard me talk about James Clear before."));
  assert.ok(!readsChat("There's a real gap that you can see."));
});

test("4. a line said again within three lines goes (the earlier one), and a retold story keeps only the first telling listed", () => {
  assert.ok(sameSaying("If you do have numbers, you'll see that the normal variation, and you'll stay on the course.", "You'll see that it's like a normal variation in business, and you're gonna stay on course."));
  assert.ok(!sameSaying("That's a feeling.", "That's a fact."));
  assert.ok(!sameSaying("Never overhaul your process.", "But never change the entire process because of one bad stretch."));
  assert.ok(!sameSaying("\"I feel like I'm bad at handling price.\"", "\"I feel like I'm not doing enough.\""));
  const { words, lines } = talk([
    "The best time to prospect is right after a win every time.",
    "Think about groceries for a second and how you shop.",
    "You shop when you're full so the cupboards stay stocked.",
    "Like, you've all done this before at some point.",
    "If you're hungry at the store random stuff ends up in the cart.",
    "If you're full it's all clean food in there.",
    "If you do have numbers you'll see the normal variation and stay the course.",
    "You'll see it's a normal variation in business and you stay on course.",
    "Top performers fill the pipeline while they are strong.",
  ]);
  const shape = { lead: "L001", from: "L001", to: "L009", drop: ["L004"], payoff: "L009", retold: [["L005", "L006"], ["L002", "L003"]] };
  const b = buildShape(shape, lines, words, { min: 5, max: 90 });
  assert.ok(!b.problem, b.problem);
  assert.deepEqual(b.cut.map((c) => [c.line, c.why]), [["L002", "story told twice"], ["L003", "story told twice"], ["L007", "said twice"]]);
  const text = said(words, b);
  assert.match(text, /every time\. If you're hungry/);
  assert.doesNotMatch(text, /cupboards|you'll see the normal variation/);
  assert.ok(b.keeps.length <= SHAPE_RULES.maxKeeps && SHAPE_RULES.maxKeeps === 5);
  // A telling that holds the payoff, or lists only one telling, changes nothing.
  assert.equal(buildShape({ ...shape, retold: [["L002", "L003"], ["L008", "L009"]] }, lines, words, { min: 5, max: 90 }).cut.some((c) => c.why === "story told twice"), false);
  assert.equal(buildShape({ ...shape, retold: [["L002", "L003"]] }, lines, words, { min: 5, max: 90 }).cut.some((c) => c.why === "story told twice"), false);
  assert.match(shapesPrompt([{ anchor: "L001", hook: "x", text: "L001 (2s)| a line" }]), /- retold: check the body for the same story/);
  assert.match(shapesPrompt([{ anchor: "L001", hook: "x", text: "L001 (2s)| a line" }]), /the payoff is the line that lands that proof, not the lead again/);
});

test("4. a story started over for the room is cut by code when Claude lists no retold", () => {
  const { words, lines } = talk([
    "The best time to prospect is right after a win every time.",
    "Think about groceries for a second.",
    "You shop when you're full so the cupboards are stocked for the lean days.",
    "Like, you've all done this.",
    "If you're hungry and you go grocery shopping random stuff ends up in the cart.",
    "A ton.",
    "If you're full it's all clean food.",
    "You eat lean because you're not hungry, right?",
    "Top performers fill the pipeline while they are strong.",
  ]);
  assert.deepEqual(retoldAfterMarker(lines, 0, 8), [[3, 7]]);
  const b = buildShape({ lead: "L001", from: "L001", to: "L009", drop: [], payoff: "L009" }, lines, words, { min: 5, max: 90 });
  assert.deepEqual(b.cut.map((c) => c.line), ["L004", "L005", "L006", "L007", "L008"]);
  assert.ok(b.cut.every((c) => c.why === "story told twice"));
  assert.match(said(words, b), /lean days\. Top performers fill/);
  // The same words with nothing told again after them: nothing is cut.
  const other = talk(["Think about groceries for a second.", "Like, you've all done this.", "Now the calendar is a different thing entirely today.", "Block the first hour for calls every morning."]);
  assert.deepEqual(retoldAfterMarker(other.lines, 0, 3), []);
});

test("5. the lead keeps its continuation, the story keeps its opening line, and the payoff keeps its consequence", () => {
  const { words, lines } = talk([
    "Think about a block of ice sitting in a freezer.",
    "You slowly warm the room one degree at a time.",
    "For all that time nothing you can see really happens.",
    "Then you cross thirty two and the ice starts to melt.",
    "The heat you added at 31 wasn't wasted.",
    "It was the heat that made 32 possible.",
    "That's what the flat part of the curve feels like.",
    "Your mind says nothing is happening out there.",
    "But something is building under the surface the whole time.",
    "So keep adding heat on the days when nothing moves.",
    "Now let me show you the calendar block I use.",
  ]);
  const shape = { lead: "L005", from: "L001", to: "L010", drop: [], payoff: "L009" };
  const opts = { hook: "The *heat you added* wasn't wasted", regionIds: lines.map((l) => l.id), anchor: "L005", min: 5 };
  const b = buildShape(shape, lines, words, { ...opts, max: 90 });
  assert.equal(b.lead, "The heat you added at 31 wasn't wasted. It was the heat that made 32 possible.");
  const text = said(words, b);
  assert.ok(text.startsWith("The heat you added at 31 wasn't wasted. It was the heat that made 32 possible. Think about a block of ice"), text.slice(0, 120));
  assert.equal(text.split("It was the heat").length - 1, 1, "the continuation is said once");
  assert.equal(b.tail, "L010");
  assert.ok(text.endsWith("So keep adding heat on the days when nothing moves."));
  // A little over the maximum: the story's opening line stays (up to 4 s of slack), and the consequence goes first.
  // The maximum is judged on the playing length (pauses cut) since v8.
  const over = buildShape(shape, lines, words, { ...opts, max: b.playing - 5 });
  assert.ok(!over.problem, over.problem);
  assert.match(said(words, over), /Think about a block of ice/);
  assert.equal(over.tail, undefined);
  // The continuation is not taken when it is the landing itself.
  const land = buildShape({ ...shape, payoff: "L007", to: "L007" }, lines, words, { ...opts, max: 90 });
  assert.equal(land.lead, "The heat you added at 31 wasn't wasted.");
});

test("5. with the payoff lifted to the front, the body does not end on a short line that leans on it", () => {
  const { words, lines } = talk([
    "You work from money outward every single morning you sell.",
    "First the people who already bought and might buy again.",
    "Then the warm follow ups who said not yet for a reason.",
    "That's like one of the biggest things.",
    "The question to ask is who is closest to giving me a dollar.",
  ]);
  const b = buildShape({ lead: "L005", from: "L001", to: "L005", drop: [], payoff: "L005" }, lines, words, { hook: "Who is *closest to giving me a dollar*", regionIds: lines.map((l) => l.id), anchor: "L005", min: 5, max: 90 });
  assert.ok(!b.problem, b.problem);
  assert.ok(said(words, b).endsWith("not yet for a reason."));
});

test("6. print in the footage that shares a caption's words is not a clipped caption", () => {
  const line = (text, x, y, w, h) => ({ text, box: { x, y, w, h } });
  const ocr = (lines) => JSON.stringify({ width: 1080, height: 1920, lines, faces: [] });
  const sample = { id: "caption-8", kind: "caption", text: "is just the smallest", start: 12.5, end: 13.5, duration: 1, at: 13 };
  // The real frame: two caption lines about 81 and 62 px tall, and the sleeve print "IS A" 20 px tall at the right edge.
  const frame = [line("is just", 0.39, 0.661, 0.22, 0.0423), line("the smallest", 0.279, 0.714, 0.439, 0.0323), line("IS A", 0.966, 0.661, 0.031, 0.0102)];
  assert.equal(evaluateTextSamples([{ ...sample, ocr: ocr(frame) }]).verdict, "schedule");
  // A caption line of its own size at the edge still holds the reel.
  const clipped = [line("is just", 0.39, 0.661, 0.22, 0.0423), line("the smallest", 0.57, 0.714, 0.428, 0.0323)];
  const held = evaluateTextSamples([{ ...sample, ocr: ocr(clipped) }]);
  assert.equal(held.verdict, "hold");
  assert.match(held.notes[0], /text-edge/);
  // Cards keep the strict rule: a small label at the edge is a real clip.
  const card = { id: "card-0", kind: "card", text: "THE FLOOR is a number", start: 5, end: 9, duration: 4, at: 6 };
  assert.equal(evaluateTextSamples([{ ...card, ocr: ocr([line("THE FLOOR", 0.2, 0.3, 0.5, 0.05), line("is a number", 0.9, 0.36, 0.098, 0.012)]) }]).verdict, "hold");
});

test("a lead that stops mid-sentence takes the rest of its sentence, and the question it answered goes with it", () => {
  const tuesday = talk([
    "Strong players take the hard deals on purpose every single week.",
    "After a win you keep the process running the same way.",
    "Nobody claps for Tuesday,",
    "but Tuesday is where it's built.",
    "Mundane habits are the moat around everything you want to build.",
  ]);
  const b = buildShape({ lead: "L003", from: "L001", to: "L005", drop: [], payoff: "L005" }, tuesday.lines, tuesday.words, { hook: "*Nobody claps for Tuesday*", regionIds: tuesday.lines.map((l) => l.id), anchor: "L003", min: 5, max: 90 });
  assert.equal(b.lead, "Nobody claps for Tuesday, but Tuesday is where it's built.");
  const text = said(tuesday.words, b);
  assert.ok(text.startsWith("Nobody claps for Tuesday, but Tuesday is where it's built. Strong players"), text.slice(0, 90));
  assert.equal(text.split("but Tuesday").length - 1, 1);

  const threat = talk([
    "Build a minimum effective day for your worst days this year.",
    "It is the smallest version of your day that still counts.",
    "Why does this matter?",
    "The biggest threat to consistency is deciding the whole day is ruined.",
    "A minimum effective day kills that thought every single time.",
  ]);
  const c = buildShape({ lead: "L004", from: "L001", to: "L005", drop: [], payoff: "L005" }, threat.lines, threat.words, { hook: "The *biggest threat to consistency*", regionIds: threat.lines.map((l) => l.id), anchor: "L004", min: 5, max: 90 });
  assert.deepEqual(c.cut, [{ line: "L003", why: "the question the lead answers" }]);
  assert.doesNotMatch(said(threat.words, c), /Why does this matter/);
});

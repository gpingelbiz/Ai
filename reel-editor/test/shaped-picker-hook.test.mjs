// The lead says the hook (IMG_4766 re-run, Nov 28): the hook names a claim, and the reel opens on the line that says
// it, lifted from anywhere in the region (even when it is the payoff), with the setup it leans on, or trimmed of a
// list word. On the real run this moved six of eight leads onto the lines the hand picks open on.
import test from "node:test";
import assert from "node:assert/strict";
import { sentenceLines, openerProblems, buildShape, resolveShapes, shapeRegion, shapesPrompt, momentsPrompt, saysHook, trimLead, readsChat } from "../src/moments.mjs";
import { keepWords, capitalizeLead } from "../src/clips.mjs";

function talk(sentences) {
  const words = [];
  let t = 10;
  for (const s of sentences) {
    const ws = s.split(" ");
    ws.forEach((w, i) => words.push({ text: w, start: t + i * 0.5, end: t + i * 0.5 + 0.4 }));
    t += ws.length * 0.5 + 1;
  }
  return words;
}
const S = {
  story: "Picture a block of ice sitting in a cold freezer.",
  warm: "You slowly warm the room for a very long time.",
  setup: "You are putting in the effort and making the calls.",
  same: "And the results look exactly the same every single week.",
  claim: "The heat you added at thirty one was never wasted.",
  list: "First, the calendar is a playbook, not a suggestion.",
  proof: "Every block on it has a purpose and a clear owner.",
  payoff: "If it is not on the calendar, it is a wish.",
  next: "Now let me show you the second rule I use.",
};
const order = ["story", "warm", "setup", "same", "claim", "list", "proof", "payoff", "next"];
const words = talk(order.map((k) => S[k]));
const lines = sentenceLines(words);
const id = (k) => lines[order.indexOf(k)].id;
const clipText = (built) => keepWords(words, built.keeps).map((w) => w.text).join(" ");

test("saysHook needs every key-phrase word and half the rest, across word forms", () => {
  assert.equal(saysHook("The heat you added at 31 wasn't wasted.", "the heat you added wasn't *wasted*"), true);
  assert.equal(saysHook("You're putting in effort, you're making the calls.", "the heat you added wasn't *wasted*"), false);
  assert.equal(saysHook("If it isn't on the calendar, it's a wish.", "if it's not on the calendar, it's a *wish*"), true);
  assert.equal(saysHook("Strong players take the hard ones on purpose.", "strong players *take* the hard ones"), true);
  assert.equal(saysHook("When it starts getting easier, don't ease off.", "that's the signal you're *one stretch* away"), false);
  assert.equal(saysHook("anything", ""), true, "no hook, nothing to check");
});

test("a setup lead gives way to the line that says the hook, lifted to the front", () => {
  const shape = { lead: id("setup"), from: id("story"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true };
  const built = buildShape(shape, lines, words, { min: 10, max: 60, hook: "the heat you added was never *wasted*", regionIds: lines.map((l) => l.id), anchor: id("claim") });
  assert.equal(built.problem, undefined, built.problem);
  assert.equal(built.leadLine, id("claim"));
  assert.equal(built.saysHook, true);
  assert.ok(clipText(built).startsWith(S.claim), clipText(built).slice(0, 60));
  assert.equal(clipText(built).split("The heat you added").length - 1, 1, "the claim plays once");
});

test("the hook line may be the payoff: it opens the reel and the body ends on the line before it", () => {
  const shape = { lead: id("setup"), from: id("setup"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true };
  const built = buildShape(shape, lines, words, { min: 10, max: 60, hook: "if it's not on the calendar, it's a *wish*", regionIds: lines.map((l) => l.id), anchor: id("payoff") });
  assert.equal(built.problem, undefined, built.problem);
  const text = clipText(built);
  assert.ok(text.startsWith(S.payoff), text.slice(0, 60));
  assert.ok(text.endsWith(S.proof), text.slice(-60));
  assert.ok(built.payoff.time < 6, "the payoff now lands in the opening");
});

test("a conjunction goes only with joins (a hook line or its setup), a list word always", () => {
  const and = lines[order.indexOf("same")];
  assert.equal(trimLead(and, words), null);
  assert.equal(trimLead(and, words, { joins: true }).text, "The results look exactly the same every single week.");
});

test("a lead that starts on a list word keeps its line without that word", () => {
  const t = trimLead(lines[order.indexOf("list")], words);
  assert.equal(t.text, "The calendar is a playbook, not a suggestion.");
  assert.deepEqual(openerProblems(t), []);
  assert.equal(trimLead(lines[order.indexOf("claim")], words), null, "nothing to trim");
  const shape = { lead: id("list"), from: id("list"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true };
  const built = buildShape(shape, lines, words, { min: 5, max: 60 });
  assert.equal(built.problem, undefined, built.problem);
  assert.equal(built.trimmed, "First,");
  assert.ok(clipText(built).startsWith("the calendar is a playbook"), clipText(built).slice(0, 40));
});

test("the stand-in lead must say the hook: a story line that leans on the ice never opens", () => {
  // Claude's lead cannot open and no line says the hook: before Nov 28 the body's first line stood in.
  const shape = { lead: id("same"), from: id("story"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true };
  const built = buildShape(shape, lines, words, { min: 10, max: 60, hook: "closing is a *numbers game*", regionIds: lines.map((l) => l.id), anchor: id("claim") });
  assert.match(built.problem, /no line can open it/);
});

test("a claim-first clip that runs long drops setup lines from the front of the body, never a story's opening line", () => {
  const o = { min: 10, hook: "the heat you added was never *wasted*", regionIds: lines.map((l) => l.id), anchor: id("claim") };
  // The maximum is judged on the playing length (pauses over 0.6 s cut to 0.3 s) since picker v8.
  const shape = { lead: id("setup"), from: id("warm"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true };
  const full = buildShape(shape, lines, words, { ...o, max: 60 });
  assert.ok(clipText(full).includes(S.warm));
  const tight = buildShape(shape, lines, words, { ...o, max: full.playing - 3 });
  assert.equal(tight.problem, undefined, tight.problem);
  assert.equal(tight.leadLine, id("claim"));
  assert.ok(tight.length < full.length);
  assert.ok(!clipText(tight).includes(S.warm), "the first setup line went first");
  // A body that opens on its story is not trimmed from the front (IMG_4766 v7 B N5: with "Think about a block of
  // ice..." gone the body began "For all that time,"). Too long by more than the story's slack, the shaping fails.
  const story = { ...shape, from: id("story") };
  const whole = buildShape(story, lines, words, { ...o, max: 60 });
  assert.ok(clipText(whole).includes(S.story));
  const long = buildShape(story, lines, words, { ...o, max: whole.playing - 9 });
  assert.match(long.problem || "", /once pauses are cut\), over/);
});

test("a hook line that answers the line before it opens with that line", () => {
  const w2 = talk(["When it gets easier, keep going.", "That is no signal to coast.", "That's the signal you're one stretch away.", "Keep going for one more week of calls.", "The ones who stay get paid for the stretch."]);
  const l2 = sentenceLines(w2);
  const shape = { lead: l2[3].id, from: l2[0].id, to: l2[4].id, drop: [], payoff: l2[4].id, ok: true };
  const built = buildShape(shape, l2, w2, { min: 5, max: 60, hook: "that's the signal you're *one stretch* away", regionIds: l2.map((l) => l.id), anchor: l2[2].id });
  assert.equal(built.problem, undefined, built.problem);
  const text = keepWords(w2, built.keeps).map((w) => w.text).join(" ");
  assert.ok(text.startsWith("When it gets easier"), text.slice(0, 50));
  assert.equal(built.saysHook, true);
});

test("openers: 'It's' and 'That's' answer the line before, a lower-case start is mid-sentence, 'One is' is a list middle", () => {
  assert.equal(openerProblems({ text: "It's the decision on a bad day that ruins it." })[0].code, "leans-back");
  assert.equal(openerProblems({ text: "That's the signal you're close." })[0].code, "leans-back");
  assert.equal(openerProblems({ text: "moments, I'm gonna say, two moments when it splits." })[0].code, "leans-back");
  assert.equal(openerProblems({ text: "One is right after a win, the other is in a dip." })[0].code, "refers-back");
  assert.deepEqual(openerProblems({ text: "I used to answer objections way too fast." }), []);
});

test("a viewer greeted by name is the live room; a client in a story is not", () => {
  assert.equal(readsChat("Jess is in there."), true);
  assert.equal(readsChat("Hey, Tom is back, good."), true);
  assert.equal(readsChat("Mike's here!"), true);
  assert.equal(readsChat("Sarah is on the call with her prospect."), false);
  assert.equal(readsChat("It is here."), false);
  assert.ok(openerProblems({ text: "Jess is in there." }).some((p) => p.code === "reads-chat"));
  // And the body leaves it out.
  const w3 = talk(["You work from money outward every single morning.", "Jess is in there.", "First the people who already bought from you.", "Then the warm follow ups that went quiet on you.", "That order is where the dollars actually come from."]);
  const l3 = sentenceLines(w3);
  const built = buildShape({ lead: l3[0].id, from: l3[0].id, to: l3[4].id, drop: [], payoff: l3[4].id, ok: true }, l3, w3, { min: 5, max: 60 });
  assert.ok(!keepWords(w3, built.keeps).map((w) => w.text).join(" ").includes("Jess"));
});

test("pass 1 asks for the hook's key phrase word for word from the anchor line, and pass 2 sees each region's hook", () => {
  assert.match(momentsPrompt({ lines, count: 2, duration: 600 }), /key phrase in \*asterisks\* taken word for word from the anchor line/);
  const region = { ...shapeRegion(lines, id("claim")), hook: "the heat you added was never *wasted*" };
  const prompt = shapesPrompt([region]);
  assert.match(prompt, /hook "the heat you added was never \*wasted\*"/);
  assert.match(prompt, /the line that says the region's hook/);
});

test("resolveShapes hands each moment's hook to the lead check and reports it", () => {
  const moments = [{ anchor: id("claim"), hook: "the heat you added was never *wasted*", score: 80 }];
  const regions = moments.map((m) => shapeRegion(lines, m.anchor));
  const shapes = [{ region: 1, lead: id("setup"), from: id("story"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true }];
  const [clip] = resolveShapes({ moments, regions, shapes, lines, words, count: 1, rules: { min: 10, max: 60 } });
  assert.equal(clip.saysHook, true);
  assert.equal(clip.shape.lead, id("claim"));
  assert.equal(clip.shape.asked, id("setup"));
  assert.equal(clip.lead, S.claim);
});

test("a trimmed lead's first word takes the capital in the clip's words, an untrimmed clip is left alone", () => {
  const ws = [{ text: "the", start: 0 }, { text: "calendar", start: 0.3 }];
  assert.equal(capitalizeLead(ws.map((w) => ({ ...w })), { trimmed: "First," })[0].text, "The");
  assert.equal(capitalizeLead(ws.map((w) => ({ ...w })), {})[0].text, "the");
  assert.equal(capitalizeLead([{ text: "If" }], { trimmed: "So" })[0].text, "If");
});

test("openers match the master check: 'Like,' / 'So' / 'Um' are filler unless a clear opener follows, and 'Like,' trims", () => {
  assert.equal(openerProblems({ text: "Like, you have to pause after it." })[0].code, "leans-back");
  assert.equal(openerProblems({ text: "So the trick is to take it out." })[0].code, "leans-back");
  assert.deepEqual(openerProblems({ text: "So I told my team to slow down." }), []);
  // "him" with nobody named is its own problem now (IMG_4766 N6, Nov 29), not filler.
  assert.deepEqual(openerProblems({ text: "So I told him to slow down." }).map((p) => p.code), ["names-later"]);
  assert.deepEqual(openerProblems({ text: "Like it or not, tonality sells." }), []);
  const w4 = talk(["Like, you have to pause right after it lands."]);
  const t = trimLead(sentenceLines(w4)[0], w4);
  assert.equal(t.text, "You have to pause right after it lands.");
});

test("a trimmed lead may run up to a second under the minimum length", () => {
  const shape = { lead: id("list"), from: id("list"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true };
  const full = buildShape(shape, lines, words, { min: 1, max: 60 });
  assert.equal(full.trimmed, "First,");
  assert.equal(buildShape(shape, lines, words, { min: full.length + 0.5, max: 60 }).problem, undefined, "within a second");
  assert.match(buildShape(shape, lines, words, { min: full.length + 1.5, max: 60 }).problem, /under/);
});

test("pass 2 never pads: the body starts where the idea starts, 30 s is the floor (measured by code), and a short idea is given up", async () => {
  const { SHAPE_RULES } = await import("../src/moments.mjs");
  assert.equal(SHAPE_RULES.min, 30);
  const prompt = shapesPrompt([{ ...shapeRegion(lines, id("claim")), hook: "the heat you added was never *wasted*" }]);
  assert.match(prompt, /Start where this idea starts/);
  assert.match(prompt, /Never pad/);
  assert.match(prompt, /set ok to false/);
  assert.match(prompt, /write a new hook from the payoff line/);
});

test("a pass-2 hook rewritten from the payoff replaces the moment's hook when the region says it", () => {
  const moments = [{ anchor: id("claim"), hook: "closing is a *numbers game*", score: 80 }];
  const regions = moments.map((m) => shapeRegion(lines, m.anchor));
  const base = { region: 1, lead: id("list"), from: id("list"), to: id("payoff"), drop: [], payoff: id("payoff"), ok: true };
  const [clip] = resolveShapes({ moments, regions, shapes: [{ ...base, hook: "if it is not on the calendar, it is a *wish*" }], lines, words, count: 1, rules: { min: 5, max: 60 } });
  assert.equal(clip.hook, "if it is not on the calendar, it is a *wish*");
  assert.equal(clip.hookWas, "closing is a *numbers game*");
  assert.equal(clip.saysHook, true);
  assert.ok(clip.lead.startsWith("If it is not on the calendar"), clip.lead);
  // A rewrite the region never says is ignored.
  const [kept] = resolveShapes({ moments, regions, shapes: [{ ...base, hook: "always ask for the *referral*" }], lines, words, count: 1, rules: { min: 5, max: 60 } });
  assert.equal(kept?.hook ?? "closing is a *numbers game*", "closing is a *numbers game*");
});

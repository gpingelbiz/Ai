import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planStitch as legacyPlanStitch } from "../src/stitch-plan.mjs";
import { lineUnits, sameLine, groupLines, scoreTake, pickTakes, parseTakes, takeTable, planLines, planStitch, audioEnvelope, envelopeLevel } from "../src/stitch-takes.mjs";
import { orderText } from "../src/stitch-preview.mjs";
import { stitchSignature } from "../src/stitch-watch.mjs";
import { orderSignature } from "../src/stitch-order.mjs";
import { loadPreset, CLIENT_BASE } from "../src/presets.mjs";

const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stitch-takes-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const fingerprints = (v = 0) => Array.from({ length: 3 }, () => ({ signature: Array(8).fill(v) }));
const words = (text, start = 1, step = 0.4) => text.split(" ").map((text, i) => ({ text, start: start + i * step, end: start + i * step + 0.3 }));
const clip = (text, n = 1, extra = {}) => ({ file: `/clip${n}.mov`, name: `clip${n}.mov`, key: String(n), duration: 60, words: words(text), fingerprint: fingerprints(), ...extra });

test("header credit names the ported method and the licence sidecar carries its NOTICE and the Apache-2.0 text", () => {
  const header = fs.readFileSync(new URL("../src/stitch-takes.mjs", import.meta.url), "utf8").split("\n").slice(0, 3).join("\n");
  assert.match(header, /video-edit-skill/); assert.match(header, /VIDEO-EDIT-SKILL-LICENSE\.md/);
  const sidecar = fs.readFileSync(new URL("../src/VIDEO-EDIT-SKILL-LICENSE.md", import.meta.url), "utf8");
  assert.match(sidecar, /Copyright 2026 Yerins Abraham/);
  assert.match(sidecar, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(sidecar, /END OF TERMS AND CONDITIONS/);
});

test("the switch is on by default and inherited, and off for client brands", () => {
  assert.equal(loadPreset("pingel-brand").stitch.takes.enabled, true);
  assert.equal(loadPreset("clean").stitch.takes.enabled, true);
  assert.equal(CLIENT_BASE.stitch.takes.enabled, false);
});

test("lineUnits splits on a sentence end or a 0.6s+ pause, and joins a unit under 3 words to a neighbour", () => {
  const w = words("Here is my point. Then a second one here.");
  assert.deepEqual(lineUnits(w).map((u) => u.map((x) => x.text)), [["Here", "is", "my", "point."], ["Then", "a", "second", "one", "here."]]);
  const paused = words("Hello there"); paused[1].start += 1; paused[1].end += 1;
  assert.equal(lineUnits(paused).length, 1, "a short fragment still joins its only neighbour");
  assert.deepEqual(lineUnits([]), []);
});

test("a line said in three clips keeps one take; other lines keep first-appearance order", () => {
  const index = [
    clip("Here is my intro for today.", 1),
    clip("A completely different topic goes here instead.", 2),
    clip("Here is my intro for today again.", 3),
    clip("Here is my intro for today once more.", 4),
  ];
  const plan = planStitch(index, { enabled: true });
  assert.equal(plan.segments.length, 2, "the repeated line collapses to one segment, the unrelated line keeps its own");
  assert.equal(plan.segments[0].clip, "/clip4.mov", "the latest, cleanest take of the repeated line wins");
  assert.equal(plan.segments[1].clip, "/clip2.mov");
  assert.equal(plan.lines.length, 1);
  assert.equal(plan.lines[0].takes.length, 3);
});

test("a near-exact rewording across non-adjacent clips groups; a sparser one under the content-word guard doesn't", () => {
  const close = sameLine(
    { clipKey: "1", place: "A", words: words("Here is my intro for today"), isOnly: true },
    { clipKey: "3", place: "A", words: words("Here is my intro for today again"), isOnly: true },
  );
  assert.ok(close, "one swapped/added word still shares most of its content words");
  const sparse = sameLine(
    { clipKey: "1", place: "A", words: words("Urgency is not a function of importance"), isOnly: true },
    { clipKey: "3", place: "A", words: words("Clarity always beats urgency when the room goes quiet"), isOnly: true },
  );
  assert.equal(sparse, false, "a rephrased claim with little shared content never groups, however many words line up");
});

test("'call 10/20 people today' doesn't group (too short for the fuzzy rule); the longer version groups, keeps the later take and notes the number change", () => {
  const index = [clip("call 10 people today", 1), clip("call 20 people today", 2)];
  assert.equal(planStitch(index, { enabled: true }).segments.length, 2);
  const longer = [clip("you need to call 10 new people every single day", 1), clip("you need to call 20 new people every single day", 2)];
  const plan = planStitch(longer, { enabled: true });
  assert.equal(plan.segments.length, 1); assert.equal(plan.segments[0].clip, "/clip2.mov");
  assert.match(plan.notes.join(" "), /number or a no/);
});

test("two takes said inside the same clip are left alone: the retake cutter owns those, not best-take picking", () => {
  const sameClip = clip("I want to help you I want to help you with this");
  const plan = planStitch([sameClip], { enabled: true });
  assert.equal(plan.segments.length, 1);
  assert.deepEqual(plan.segments[0].words.map((w) => w.text), "I want to help you with this".split(" "));
});

test("a silent clip keeps its own up-to-4-second placeholder in its scanned position even while another line repeats", () => {
  const index = [clip("Here is my intro for today.", 1), clip("", 2, { words: [] }), clip("Here is my intro for today again.", 3)];
  const plan = planStitch(index, { enabled: true });
  assert.equal(plan.segments.length, 2);
  assert.equal(plan.segments[1].clip, "/clip2.mov"); assert.equal(plan.segments[1].frames, 120); assert.equal(plan.segments[1].words.length, 0);
});

test("scoring: completeness, fillers, a stutter inside the take, doubled words and a long pause all lose to a clean, complete take", () => {
  const clean = { tokens: ["a", "b", "c", "d", "e", "f"], words: words("a b c d e f."), clipKey: "1", recorded: 1, restartsInside: 0, confidence: null };
  const truncated = { ...clean, tokens: clean.tokens.slice(0, 3), words: words("a b c").map((w) => ({ ...w, text: w.text })) };
  assert.ok(scoreTake(clean, [clean, truncated]) > scoreTake(truncated, [clean, truncated]), "completeness");
  const withFiller = { ...clean, words: words("a b c um d e f.") };
  assert.ok(scoreTake(clean, [clean, withFiller]) > scoreTake(withFiller, [clean, withFiller]), "filler penalty");
  const withRestart = { ...clean, restartsInside: 2 };
  assert.ok(scoreTake(clean, [clean, withRestart]) > scoreTake(withRestart, [clean, withRestart]), "restart penalty");
  const doubled = { ...clean, tokens: ["a", "a", "b", "c", "d", "e", "f"], words: words("a a b c d e f.") };
  assert.ok(scoreTake(clean, [clean, doubled]) > scoreTake(doubled, [clean, doubled]), "doubled word penalty");
  const w = words("a b c d e f."); w[3].start += 1.2; w[3].end += 1.2;
  const paused = { ...clean, words: w };
  assert.ok(scoreTake(clean, [clean, paused]) > scoreTake(paused, [clean, paused]), "long pause penalty");
  const cutOff = { ...clean, words: [...words("a b c d e").map((x) => x), { text: "f-", start: 3, end: 3.2 }] };
  assert.ok(scoreTake(clean, [clean, cutOff]) > scoreTake(cutOff, [clean, cutOff]), "cut-off word penalty");
});

test("scoring: low confidence loses only when every take carries it; energy only breaks a near-tie; recency wins an exact tie", () => {
  const a = { tokens: ["a", "b", "c", "d"], words: words("a b c d."), clipKey: "1", recorded: 1, restartsInside: 0, confidence: 0.95 };
  const low = { ...a, clipKey: "2", recorded: 2, confidence: 0.3 };
  assert.ok(scoreTake(a, [a, low]) > scoreTake(low, [a, low]), "confidence tips it when both takes carry it");
  const aNull = { ...a, confidence: null };
  // `low` is in the same array position (second, recency rank 1) both times, so only the confidence term can move its score.
  assert.ok(Math.abs(scoreTake(low, [aNull, low]) - (scoreTake(low, [a, low]) + 0.4)) < 1e-9, "the penalty drops out the moment one take in the group lacks confidence");
  const tieA = { tokens: ["a", "b"], words: words("a b."), clipKey: "1", recorded: 1, restartsInside: 0, confidence: null };
  const tieB = { ...tieA, clipKey: "2", recorded: 2 };
  assert.ok(scoreTake(tieB, [tieA, tieB]) > scoreTake(tieA, [tieA, tieB]), "the later recording wins an exact tie");
  const envelopes = { 1: { hop: 0.02, frames: Array.from({ length: 200 }, () => ({ db: -20, peak: 0.3 })) }, 2: { hop: 0.02, frames: Array.from({ length: 200 }, () => ({ db: -20.02, peak: 0.3 })) } };
  const closeA = scoreTake(tieA, [tieA, tieB], { envelopes }), closeB = scoreTake(tieB, [tieA, tieB], { envelopes });
  assert.ok(Math.abs(closeA - closeB) < 0.35, "a near-identical level never swings a real difference");
});

test("scoring: continuity keeps a run going in the same clip within 2.5s of the previous pick", () => {
  const prevPick = { clipKey: "2", end: 10 };
  const w = [{ text: "a", start: 11, end: 11.3 }, { text: "b", start: 11.3, end: 11.6 }];
  const sameClip = { tokens: ["a", "b"], words: w, start: w[0].start, end: w.at(-1).end, clipKey: "2", recorded: 2, restartsInside: 0, confidence: null };
  const otherClip = { ...sameClip, clipKey: "3", recorded: 3 };
  assert.ok(scoreTake(sameClip, [sameClip, otherClip], { prevPick }) > scoreTake(otherClip, [sameClip, otherClip], { prevPick }), "staying in the same clip right after the previous pick wins the tie");
});

test("overrides: =2 forces a take, =all keeps every take, =drop leaves it out; an unknown line or a clip that never said it changes nothing", () => {
  const index = [clip("Here is my intro for today.", 1), clip("Here is my intro for today again.", 2)];
  const forced = planStitch(index, { enabled: true, overrides: { overrides: { L1: "1" } } });
  assert.equal(forced.segments[0].clip, "/clip1.mov");
  const kept = planStitch(index, { enabled: true, overrides: { overrides: { L1: "all" } } });
  assert.deepEqual(kept.segments.map((s) => s.clip), ["/clip1.mov", "/clip2.mov"]);
  const dropped = planStitch(index, { enabled: true, overrides: { overrides: { L1: "drop" } } });
  assert.equal(dropped.segments.length, 0); assert.match(dropped.held.join(" "), /None of these clips has speech/);
  const unknownLine = planStitch(index, { enabled: true, overrides: { overrides: { L9: "1" } } });
  assert.equal(unknownLine.segments[0].clip, "/clip2.mov", "an id that names no line changes nothing");
  const noSuchClip = planStitch(index, { enabled: true, overrides: { overrides: { L1: "99" } } });
  assert.equal(noSuchClip.segments[0].clip, "/clip2.mov", "a clip number nothing matches falls back to the normal pick, never throws");
  const allOff = planStitch(index, { enabled: true, overrides: { all: true } });
  assert.deepEqual(allOff.segments.map((s) => s.clip), legacyPlanStitch(index).segments.map((s) => s.clip), "a bare \"all\" reproduces today's full timeline");
});

test("parseTakes reads L<id>=<value>, ignores comments and blank lines, and a lone 'all' turns picking off", () => {
  assert.deepEqual(parseTakes(""), { overrides: {}, all: false });
  assert.deepEqual(parseTakes(null), { overrides: {}, all: false });
  assert.deepEqual(parseTakes("all"), { overrides: {}, all: true });
  assert.deepEqual(parseTakes("  ALL  "), { overrides: {}, all: true });
  assert.deepEqual(parseTakes("L3=2\n# a comment\n\nl5=drop\nL7=ALL"), { overrides: { L3: "2", L5: "drop", L7: "all" }, all: false });
});

test("no repeated line on existing stitch.test.mjs fixtures gives exactly today's timeline, checked against the plain planStitch", () => {
  const cases = [
    [clip("say this clearly."), clip("", 2, { words: [], lowResolution: true }), clip("another place here", 3, { fingerprint: fingerprints(10) })],
    [clip("first I talk about your offer and price"), clip("then we go over how to hire closers", 2)],
    [clip("Joe owes Jane money"), clip("Jane owes Joe money", 2)],
  ];
  for (const index of cases) {
    const legacy = legacyPlanStitch(index), onLine = planStitch(index, { enabled: true });
    assert.deepEqual(onLine.segments, legacy.segments); assert.deepEqual(onLine.held, legacy.held);
    assert.equal(onLine.notes.filter((n) => !/720/.test(n)).length, 0, "only the low-resolution note, same as today");
  }
});

test("Order.txt's \"Lines said more than once\" block only appears when a line actually had more than one take, and always mentions Takes.txt", () => {
  const index = [clip("Here is my intro for today.", 1), clip("unrelated other content here now", 2), clip("Here is my intro for today again.", 3)];
  const plan = planStitch(index, { enabled: true });
  assert.equal(plan.lines.length, 1, "takeTable already ran inside planStitch; the one repeated line is the only row");
  const withLines = orderText([], [], plan.lines);
  assert.match(withLines, /Lines said more than once/); assert.match(withLines, /Takes\.txt/);
  const withoutLines = orderText([], [], []);
  assert.doesNotMatch(withoutLines, /Lines said more than once/);
  const { lines } = planLines(index, {});
  assert.equal(takeTable(lines, []).length, 1);
});

test("stitchSignature equals orderSignature with no Takes.txt, and changes with the file and its contents", (t) => {
  const dir = temp(t), clips = [{ id: "a", name: "a.mov", key: "k1" }, { id: "b", name: "b.mov", key: "k2" }];
  assert.equal(stitchSignature(clips, dir), orderSignature(clips));
  fs.writeFileSync(path.join(dir, "Takes.txt"), "L1=2\n");
  const withFile = stitchSignature(clips, dir);
  assert.notEqual(withFile, orderSignature(clips));
  fs.writeFileSync(path.join(dir, "Takes.txt"), "L1=1\n");
  assert.notEqual(stitchSignature(clips, dir), withFile);
});

test("planLines reports repeated=false when nothing groups, and the prepared clips carry their place and ranges", () => {
  const index = [clip("one topic here"), clip("a second, unrelated topic", 2, { fingerprint: fingerprints(10) })];
  const { repeated, prepared } = planLines(index, {});
  assert.equal(repeated, false);
  assert.equal(prepared.length, 2); assert.ok(prepared[0].place); assert.ok(Array.isArray(prepared[0].ranges));
});

test("audioEnvelope reads 20ms frames from a fake ffmpeg PCM dump and caches them at stitch/cache/<key>/envelope.json", async (t) => {
  const dir = temp(t);
  const execute = async (cmd, args) => {
    const raw = args.at(-1), rate = 8000, seconds = 1, buf = Buffer.alloc(rate * seconds * 2);
    for (let i = 0; i < rate * seconds; i++) buf.writeInt16LE(Math.round(10000 * Math.sin(i / 10)), i * 2);
    fs.writeFileSync(raw, buf);
    return { out: "", err: "", code: 0 };
  };
  const env = await audioEnvelope("/fake.mov", "k1", dir, { execute });
  assert.equal(env.frames.length, 50); assert.equal(env.hop, 0.02);
  assert.ok(fs.existsSync(path.join(dir, "cache", "k1", "envelope.json")));
  assert.equal(fs.existsSync(path.join(dir, "cache", "k1", "envelope.raw")), false, "the raw PCM dump is cleaned up");
  const level = envelopeLevel(env, 0, 0.5);
  assert.ok(level.db > -100 && level.clips === false);
  let calls = 0;
  const cached = await audioEnvelope("/fake.mov", "k1", dir, { execute: async () => { calls++; return { code: 1 }; } });
  assert.equal(calls, 0, "a cached envelope never re-runs ffmpeg"); assert.deepEqual(cached, env);
});

test("groupLines never puts two units from the same clip in one group, even when both resemble the group", () => {
  const u = (clipKey, text) => ({ clipKey, place: "A", words: words(text), isOnly: true, index: 0 });
  const units = [u("1", "here is my intro for today"), u("1", "here is my intro for today too"), u("2", "here is my intro for today again")];
  const groups = groupLines(units);
  for (const g of groups) assert.equal(new Set(g.takes.map((t) => t.clipKey)).size, g.takes.length);
});

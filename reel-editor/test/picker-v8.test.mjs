import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openerProblems, ordinalLine, wrapsUp, buildShape, majorityShapes, shapeRegion, momentsPrompt } from "../src/moments.mjs";
import { keepWords } from "../src/clips.mjs";
import { fitWordsToSound, planCuts, guardSilenceCuts } from "../src/cuts.mjs";
import { makeBroll, picksPrompt, wornMotifs, STILL_PICKS_SCHEMA } from "../src/broll.mjs";
import { loadPreset } from "../src/presets.mjs";
import { run } from "../src/util.mjs";

// IMG_4766 v7 scored twice (Nov 29): six more picker fixes.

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

test("1. a quote left open by the lead closes before anything else plays", () => {
  const { words, lines } = talk([
    "You slide a block of ice out of the freezer at ten degrees.",
    "For all that time nothing you can see is changing at all.",
    "If you're judging by what you could see, you'd say, \"This isn't working.",
    "I'm wasting my time.\"",
    "But the heat was never wasted, it was building underneath the whole time.",
    "At thirty two degrees the ice finally starts to melt for everyone to see.",
  ]);
  const shape = { lead: "L003", from: "L001", to: "L006", payoff: "L006", ok: true };
  const built = buildShape(shape, lines, words, { ...loose, hook: "*This isn't working*? Keep going" });
  assert.equal(built.problem, undefined);
  assert.match(built.lead, /"This isn't working\. I'm wasting my time\."$/, "the lead is the whole quote");
  const text = said(words, built);
  assert.ok(text.startsWith("If you're judging by what you could see, you'd say, \"This isn't working. I'm wasting my time.\" You slide"), text);
  assert.equal(text.match(/wasting my time/g).length, 1, "the second half of the quote is not said again in the body");
});

test("2. \"Remember,\" \"Like I said\" and \"Again\" point back at the talk; the wrap-up is not one idea", () => {
  const line = (text) => ({ id: "L001", text, start: 0, end: 4 });
  for (const text of ["Remember, mundane habits are your moat.", "Like I said, volume beats skill early on.", "Again, the floor is the whole point here.", "As I said, the calendar is a playbook."])
    assert.ok(openerProblems(line(text)).some((p) => p.code === "refers-back"), text);
  assert.ok(!openerProblems(line("Remember when you made your first sale on the lot.")).some((p) => /calls back/.test(p.message)), "a memory is a story, not a callback");
  assert.ok(wrapsUp("So let me just bring this all the way home,"));
  assert.ok(wrapsUp("To wrap this up, three things."));
  assert.ok(!wrapsUp("Bring your notebook home with you tonight."));

  const { words, lines } = talk([
    "So let me just bring this all the way home, okay.",
    "Play the hand you're dealt and play it on purpose every day.",
    "After a win you prospect and in a dip you check the process.",
    "Nobody claps for Tuesday, but Tuesday is where it is built.",
    "Mundane habits done daily are the moat around your whole business.",
  ]);
  // The wrap-up line is in the body, or just before it: either way the passage is a recap.
  for (const from of ["L001", "L002"]) {
    const built = buildShape({ lead: "L004", from, to: "L005", payoff: "L005", ok: true }, lines, words, { ...loose, hook: "*Nobody claps for Tuesday*" });
    assert.match(built.problem || "", /the talk's wrap-up .*a recap, not one idea/, from);
  }
  assert.match(momentsPrompt({ lines, count: 3, duration: 60 }), /Never anchor on the talk's own wrap-up/);
});

test("3. said twice: one telling stays, and a lone list marker goes", () => {
  const { words, lines } = talk([
    "Numbers keep you calm when a whole week goes quiet on you.",
    "Third is you stop overreacting to noise.",
    "Some days, some weeks, guys, they're just slow.",
    "If you don't have numbers, you'll make dramatic changes based on a few slow days.",
    "If you do have numbers, you'll see that the normal variation, and you'll stay on the course.",
    "Never overhaul your process.",
    "You'll see that it's like a normal variation in business, and you're gonna stay on course.",
    "But never change the entire process because of one bad stretch.",
    "Wait for enough data to start seeing a real pattern.",
  ]);
  assert.ok(ordinalLine("Third is you stop overreacting to noise."));
  assert.ok(ordinalLine("And second, you call them back."));
  assert.ok(!ordinalLine("The third week was slow."));
  const shape = { lead: "L001", from: "L001", to: "L009", payoff: "L009", ok: true };
  const built = buildShape(shape, lines, words, loose);
  assert.equal(built.problem, undefined);
  const text = said(words, built);
  assert.equal(text.match(/normal variation/g).length, 1, "one telling of the normal variation line");
  assert.ok(/gonna stay on course/.test(text) && !/stay on the course/.test(text), "the later, finished telling is the one kept");
  assert.ok(!/Third is you stop/.test(text), "the list marker is gone");
  assert.deepEqual(built.cut.map((c) => [c.line, c.why]), [["L002", "list marker"], ["L005", "said twice"]]);

  // Claude names the two tellings (the clearer first): only the other one goes, never both (v7 A N8 lost both, fell
  // under the minimum and got every cut back).
  const told = buildShape({ ...shape, retold: [["L007", "L007"], ["L005", "L005"]] }, lines, words, loose);
  assert.deepEqual(told.cut.map((c) => [c.line, c.why]), [["L002", "list marker"], ["L005", "story told twice"]]);
  const other = buildShape({ ...shape, retold: [["L005", "L005"], ["L007", "L007"]] }, lines, words, loose);
  assert.deepEqual(other.cut.map((c) => [c.line, c.why]), [["L002", "list marker"], ["L007", "story told twice"]], "Claude's choice of telling wins over the later one");
  assert.equal(said(words, other).match(/normal variation/g).length, 1);

  // Two items of the list in the clip: the markers stay, the list is heard.
  const two = talk(["Here is the list for a slow week of selling.", "Second is you call them back the same day.", "Third is you stop overreacting to noise.", "That is how a slow week turns into a normal one."]);
  const both = buildShape({ lead: "L001", from: "L001", to: "L004", payoff: "L004", ok: true }, two.lines, two.words, loose);
  assert.ok(!(both.cut || []).some((c) => c.why === "list marker"));
});

test("3. short without its cuts: the signposts and list markers come back before the repeats do", () => {
  const { words, lines } = talk([
    "Numbers keep you calm when a whole week goes quiet on you.",
    "Third is you stop overreacting to noise.",
    "If you do have numbers, you'll see that the normal variation, and you'll stay on the course.",
    "You'll see that it's like a normal variation in business, and you're gonna stay on course.",
    "Wait for enough data to start seeing a real pattern.",
  ]);
  const shape = { lead: "L001", from: "L001", to: "L005", payoff: "L005", ok: true };
  const all = buildShape(shape, lines, words, { min: 8, max: 120 });
  assert.deepEqual(all.cut.map((c) => c.why), ["list marker", "said twice"]);
  // A minimum between the two: the list marker comes back, the repeat stays out.
  const some = buildShape(shape, lines, words, { min: all.length + 1, max: 120 });
  assert.equal(some.problem, undefined);
  assert.deepEqual(some.cut.map((c) => c.why), ["said twice"]);
  assert.ok(/Third is you stop/.test(said(words, some)));
  // Still short: everything comes back.
  const none = buildShape(shape, lines, words, { min: some.length + 1, max: 120 });
  assert.equal(none.problem, undefined);
  assert.equal(none.cut, undefined);
});

test("3. a shaping without `payoff` ends on its last line and still counts as an answer", () => {
  const { words, lines } = talk([
    "Volume beats skill in the first ninety days of any sales job.",
    "In the beginning you are not skilled yet so the reps do the work.",
    "Every attempt teaches you something the careful ones never learn.",
    "A skill is built from the reps and nothing else you can buy.",
  ]);
  const shape = { region: 1, lead: "L001", from: "L001", to: "L004", ok: true };
  const built = buildShape(shape, lines, words, loose);
  assert.equal(built.problem, undefined);
  assert.equal(built.payoff.line, lines[3].text);
  const moments = [{ anchor: "L001", hook: "*Volume beats skill*", score: 80 }];
  const regions = [{ ...shapeRegion(lines, "L001"), hook: moments[0].hook }];
  const out = majorityShapes({ moments, regions, rounds: [[shape], [shape], [{ region: 1, ok: false, note: "thin" }]], lines, words, rules: loose });
  assert.equal(out[0].built, 2, "both answers without a payoff were built");
  assert.equal(out[0].asked, 3);
});

test("6. the maximum is judged on what the reel will play, pauses cut", () => {
  const texts = [
    "Think about a block of ice sitting in a freezer at ten degrees.",
    "You slide it out and you start to add heat one degree at a time.",
    "For all that time nothing you can see is changing at all.",
    "At thirty two degrees the ice finally starts to melt for everyone.",
  ];
  const shape = { lead: "L001", from: "L001", to: "L004", payoff: "L004", ok: true };
  // The same words, said with 4 s pauses between sentences and with none.
  const slow = talk(texts, 4), fast = talk(texts, 0.1);
  const paused = buildShape(shape, slow.lines, slow.words, { min: 8, max: 28 });
  assert.equal(paused.problem, undefined, "36 s picked, but 3 pauses of 4 s come down to 0.3 s each");
  assert.ok(paused.length > 30 && paused.playing < 28, `${paused.length} picked, ${paused.playing} playing`);
  assert.ok(Math.abs(paused.length - paused.playing - 3 * 3.7) < 0.05);
  const tight = buildShape(shape, fast.lines, fast.words, { min: 8, max: 20 });
  assert.match(tight.problem, /s kept \(about [\d.]+ s once pauses are cut\), over 20 s/);
});

// 4. A pause hidden in a word's timing.
const envelope = (duration, loud, { room = -46, speech = -18, step = 0.02 } = {}) => ({
  step, db: Array.from({ length: Math.round(duration / step) }, (_, i) => (loud.some(([a, b]) => i * step >= a - 1e-6 && i * step < b - 1e-6) ? speech : room)),
});

test("4. a word timed over a pause is fitted to its sound, and the pause is cut like any other", () => {
  // IMG_4766 v7 A N1: "sound." ends at 5.24, "I" is timed 5.24 to 7.06, and is really said from about 6.94.
  const words = [
    { text: "Listen", start: 4.12, end: 4.34 }, { text: "to", start: 4.36, end: 4.42 }, { text: "how", start: 4.44, end: 4.54 }, { text: "different", start: 4.58, end: 4.8 },
    { text: "these", start: 4.84, end: 4.94 }, { text: "sound.", start: 5.0, end: 5.24 }, { text: "\"I", start: 5.24, end: 7.06 }, { text: "feel", start: 7.12, end: 7.22 },
    { text: "like", start: 7.26, end: 7.38 }, { text: "I'm", start: 7.42, end: 7.5 }, { text: "bad", start: 7.54, end: 7.68 }, { text: "at", start: 7.7, end: 7.76 }, { text: "handling", start: 7.8, end: 8.12 }, { text: "price.\"", start: 8.16, end: 8.5 },
  ];
  const env = envelope(9, [[4.1, 5.26], [6.94, 8.52]]);
  const fit = fitWordsToSound(words, env);
  assert.equal(fit.fitted.length, 1);
  assert.equal(fit.fitted[0].text, "\"I");
  assert.deepEqual(fit.fitted[0].from, [5.24, 7.06]);
  const i = fit.words[6];
  assert.ok(Math.abs(i.start - 6.9) < 0.021 && i.end === 7.06, `the word now starts where it is said (${i.start})`);
  assert.deepEqual(fit.words.filter((_, k) => k !== 6), words.filter((_, k) => k !== 6), "no other word moves");
  assert.equal(fitWordsToSound(fit.words, env).fitted.length, 0, "fitting again changes nothing");

  const cut = (ws) => guardSilenceCuts(planCuts(ws, 9, { silence: "fast", signOff: false }), env, 9).cuts;
  const before = cut(words), after = cut(fit.words);
  assert.ok(!before.removed.some((r) => r.start > 5 && r.end < 7), "by word gaps alone the pause stays in");
  const gone = after.removed.find((r) => r.start > 5 && r.end < 7);
  assert.ok(gone && gone.end - gone.start > 1.2, `the pause is cut (${gone?.start} to ${gone?.end})`);
  assert.ok(before.keptDuration - after.keptDuration > 1.2);
});

test("4. the sound can be at the front of the word; real long words and silent words are left alone", () => {
  // "moving" timed 0.2 to 1.2, said from 0.2 to 0.7.
  const tail = fitWordsToSound([{ text: "moving", start: 0.2, end: 1.2 }, { text: "before", start: 1.26, end: 1.5 }], envelope(2, [[0.2, 0.7], [1.26, 1.5]]));
  assert.equal(tail.fitted.length, 1);
  assert.ok(tail.words[0].start === 0.2 && Math.abs(tail.words[0].end - 0.74) < 0.021, `ends where its sound ends (${tail.words[0].end})`);
  // A long word that is sound all the way, a short pause inside a word, a click in the pause, and a word with no sound.
  const steady = [{ text: "Sooooo", start: 0.2, end: 1.6 }];
  assert.equal(fitWordsToSound(steady, envelope(2, [[0.2, 1.6]])).fitted.length, 0);
  assert.equal(fitWordsToSound(steady, envelope(2, [[0.2, 0.8], [1.2, 1.6]])).fitted.length, 0, "0.4 s is a breath, not a hidden pause");
  const click = fitWordsToSound([{ text: "I", start: 0.2, end: 2.0 }], envelope(2.2, [[1.0, 1.04], [1.86, 2.0]]));
  assert.ok(Math.abs(click.words[0].start - 1.82) < 0.021, "a 40 ms click in the pause is not the word");
  assert.equal(fitWordsToSound([{ text: "hm", start: 0.2, end: 1.6 }], envelope(2, [])).fitted.length, 0);
  assert.deepEqual(fitWordsToSound(steady, { step: 0.02, db: [] }), { words: steady, fitted: [] });
});

// 5. The B-roll floor's second ask.
const group = (start, ...texts) => ({
  start, end: start + texts.length * 0.4, text: texts.join(" "),
  words: texts.map((text, i) => ({ text, start: start + i * 0.4, end: start + (i + 1) * 0.4 })),
});
const groups = [
  group(2.1, "Most", "people", "quit", "too", "early"),
  group(5.1, "like", "driving", "off", "the", "lot"),
  group(8.1, "The", "flat", "part", "is", "normal"),
  group(11.1, "Then", "it", "shoots", "straight", "up"),
  group(14.1, "Keep", "your", "door", "open", "daily"),
  group(17.1, "Every", "single", "day", "this", "week"),
  group(20.1, "That", "is", "the", "whole", "game"),
  group(23.1, "See", "you"),
];
const ref = (line, wordIndex) => ({ line, wordIndex, text: groups[line].words[wordIndex].text });
const pick = (line, word, extra = {}) => ({
  line, anchor: { line, word }, camera: "detail-48mm", shows: groups[line].words[word].text,
  visibleSubject: groups[line].words[word].text, scene: `Close ${groups[line].words[word].text} on a matte desk edge`,
  action: "Resting still in the light", light: "Broad window at camera left",
  signsOfUse: ["worn edge"], need: "Shows the spoken thing.",
  endsAt: ref(line, 4), endsBefore: ref(line + 1, 0), ...extra,
});
const carScenes = ["A grey sedan parked outside a dealership at dusk", "A car key on a dealership sales desk", "A whiteboard with tally marks"];

test("5. Codex is told which subjects are used up, and they are never the suggestion", () => {
  assert.deepEqual(wornMotifs(carScenes), ["car"]);
  assert.deepEqual(wornMotifs(carScenes.slice(1)), []);
  const base = { candidates: [], transcript: "x", count: 2, minPicks: 1 };
  const worn = picksPrompt({ ...base, recent: carScenes });
  assert.match(worn, /Used up: these subjects are already in two recent reels, and a pick that shows one is thrown away\. Do not show a car, a car key, a dealership or a parking lot\./);
  assert.ok(!/for example[^\n]*a car interior/.test(worn), "a used-up subject is not offered as the alternative");
  assert.match(worn, /for example a whiteboard, a gym, a door/);
  const fresh = picksPrompt({ ...base, recent: carScenes.slice(1) });
  assert.ok(!/Used up/.test(fresh));
  assert.match(fresh, /for example a car interior, a whiteboard/);
  assert.match(picksPrompt({ ...base, recent: [], refusedBefore: ["line 15: repeats a recent car shot"] }), /Your earlier answer for this reel was refused\. Choose a different moment and a different subject:\n- line 15: repeats a recent car shot/);
});

async function floorReel(t, answers) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-v8-floor-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const recent = path.join(workDir, "recent.json");
  fs.writeFileSync(recent, JSON.stringify({ scenes: carScenes }));
  const settings = loadPreset("pingel-pro").broll;
  const footage = path.join(workDir, "speaker.mp4"), source = path.join(workDir, "drawn.png");
  const ffmpeg = (...args) => run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-filter_threads", "1", ...args], { capture: true });
  await ffmpeg("-f", "lavfi", "-i", "color=c=0x888179:s=108x192:r=25:d=26", "-c:v", "mpeg4", footage);
  await ffmpeg("-f", "lavfi", "-i", "color=c=0x564d45:s=640x480", "-frames:v", "1", "-update", "1", source);
  const asked = [];
  const deps = {
    env: { ...process.env, REEL_BROLL_RECENT: recent },
    hasCodex: () => true, codexPausedUntil: () => 0,
    codexExec: async (prompt, options) => {
      if (options.schema) { assert.equal(options.schema, STILL_PICKS_SCHEMA); asked.push(prompt); return JSON.stringify({ picks: answers[asked.length - 1] || [] }); }
      for (const image of options.images || []) fs.copyFileSync(source, path.join(options.cwd, path.basename(image).replace("-reference.png", ".png")));
      return "Saved";
    },
  };
  const shots = await makeBroll({ workDir, groups, footage, duration: 26, hook: { start: 0, duration: 2.4 }, busy: [], settings, deps });
  return { asked, shots, plan: JSON.parse(fs.readFileSync(path.join(workDir, "broll", "broll.json"), "utf8")) };
}
const car = (line, word) => pick(line, word, { scene: "A grey sedan rolling off a dealership lot", visibleSubject: "sedan" });

test("5. a pick refused as a repeat gets a second ask that knows why, and the insert comes from it", async (t) => {
  const { asked, shots, plan } = await floorReel(t, [[car(1, 1)], [pick(4, 2)]]);
  assert.equal(asked.length, 2, "asked twice");
  assert.match(asked[0], /Do not show a car, a car key, a dealership or a parking lot/, "the first ask already knows the car is used up");
  assert.match(asked[1], /Your earlier answer for this reel was refused\. Choose a different moment and a different subject:\n- line 1: repeats a recent car shot/);
  assert.equal(shots.length, 1);
  assert.equal(shots[0].pick.line, 4);
  assert.ok(plan.picks.some((p) => p.line === 1 && p.outcome === "rejected" && /repeats a recent car shot/.test(p.reason)));
  assert.ok(plan.picks.some((p) => p.line === 4 && p.outcome === "placed"));
});

test("5. a second ask that draws the same subject again is on the record, not silently dropped", async (t) => {
  const { asked, shots, plan } = await floorReel(t, [[car(1, 1)], [car(4, 2), pick(1, 1)]]);
  assert.equal(asked.length, 2);
  assert.equal(shots.length, 0);
  const refused = plan.picks.filter((p) => p.outcome === "rejected").map((p) => [p.line, p.reason]);
  assert.deepEqual(refused, [[1, "repeats a recent car shot"], [4, "repeats a recent car shot"], [1, "the second ask used a refused line"]]);
  assert.equal(new Set(plan.picks.map((p) => p.rank)).size, plan.picks.length, "every pick has its own rank");
});

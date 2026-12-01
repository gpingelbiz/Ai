import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { marked, speechPrompts, unpunctuated } from "../src/speech-prompt.mjs";
import { transcribe } from "../src/transcribe.mjs";

const TERMS = "Ghost P&L, Five Rooms, GoHighLevel";
const LEAD = "Okay, here is what we cover today.";
const timed = (text) => text.split(" ").map((t, i) => ({ text: t, start: i * 0.3, end: i * 0.3 + 0.25 }));
// n words; every `comma`th ends in a comma and every `stop`th in a full stop (0 for none).
const said = (n, { comma = 0, stop = 0 } = {}) => timed(Array.from({ length: n }, (_, i) => `word${stop && (i + 1) % stop === 0 ? "." : comma && (i + 1) % comma === 0 ? "," : ""}`).join(" "));
const longestUnmarked = (words) => words.reduce((a, w) => { a.run = /[.,!?;:]["')\]]*$/.test(w.text) ? 0 : a.run + 1; a.max = Math.max(a.max, a.run); return a; }, { run: 0, max: 0 }).max;

/**
 * A stand-in for the faster-whisper script. `answers` are the word lists it writes, in order of asking (null: it
 * fails that time). `pick` is shell that sets n, the answer to give, from $told (what it was told for every window);
 * by default the nth asking gets the nth answer. It keeps what it was told and its arguments.
 */
function standIn(t, answers, { pick = 'n=$(wc -l < "$d/told.log" | tr -d " ")' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speech-prompt-"));
  const py = path.join(dir, "python"), out = path.join(dir, "words.json");
  fs.writeFileSync(py, [
    "#!/bin/sh",
    `d="${dir}"`,
    'printf "%s\\n" "$*" >> "$d/args.log"',
    'out=""; told=""',
    'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; --every-window) told="$2"; shift;; esac; shift; done',
    'printf "%s\\n" "$told" >> "$d/told.log"',
    pick,
    '[ -f "$d/answer-$n.json" ] || exit 3',
    'cp "$d/answer-$n.json" "$out"',
    "",
  ].join("\n"), { mode: 0o755 });
  const lines = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8").trim().split("\n") : []);
  answers.forEach((a, i) => { if (a) fs.writeFileSync(path.join(dir, `answer-${i + 1}.json`), JSON.stringify({ engine: "faster-whisper", words: a })); });
  const saved = { py: process.env.REEL_PYTHON, rt: process.env.REEL_RUNTIME };
  process.env.REEL_PYTHON = py; delete process.env.REEL_RUNTIME;
  t.after(() => {
    if (saved.py == null) delete process.env.REEL_PYTHON; else process.env.REEL_PYTHON = saved.py;
    if (saved.rt != null) process.env.REEL_RUNTIME = saved.rt;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const hear = (prompt = TERMS) => transcribe("take.mp4", { engine: "faster-whisper", out, prompt });
  return { dir, out, hear, told: () => lines("told.log"), args: () => lines("args.log"), kept: () => JSON.parse(fs.readFileSync(out, "utf8")) };
}
const warnings = async (fn) => {
  const seen = [], old = console.warn;
  console.warn = (m) => seen.push(String(m));
  try { await fn(); } finally { console.warn = old; }
  return seen;
};

test("a local speech engine is given the terms ending in a full stop, or a short sentence, never a bare list or nothing", () => {
  assert.deepEqual(speechPrompts(TERMS), [`${TERMS}.`, `${LEAD} You will hear these terms: ${TERMS}.`]);
  assert.equal(speechPrompts(`${TERMS}, `)[0], `${TERMS}.`, "a trailing comma or space is not kept");
  assert.equal(speechPrompts(`${TERMS}.`)[0], `${TERMS}.`, "and a full stop is not doubled");
  assert.deepEqual(speechPrompts(""), [LEAD, `${LEAD} Let's get started.`], "with no terms a sentence still sets the style");
  assert.deepEqual(speechPrompts(), speechPrompts(null));
  for (const p of [...speechPrompts(TERMS), ...speechPrompts("")]) assert.match(p, /\.$/);
  assert.equal(marked(timed('One, two. "Three?" (four) five; six: seven!')), 6);
  assert.equal(marked([]), 0); assert.equal(marked(null), 0);
  assert.equal(unpunctuated(said(40)), true);
  assert.equal(unpunctuated(said(39)), false, "a short take can have none");
  assert.equal(unpunctuated(said(100, { stop: 34 })), true, "2 marks in 100 words");
  assert.equal(unpunctuated(said(100, { stop: 33 })), false, "3 in 100");
});

test("faster-whisper is told the terms ending in a full stop, for every 30 second window, and its words file says so", async (t) => {
  const f = standIn(t, [said(45, { comma: 5, stop: 9 })]);
  const words = await f.hear();
  assert.equal(words.length, 45);
  assert.deepEqual(f.told(), [`${TERMS}.`], "a punctuated transcript is heard once");
  assert.match(f.args()[0], / --every-window Ghost P&L, Five Rooms, GoHighLevel\.( |$)/);
  assert.doesNotMatch(f.args()[0], / --prompt /, "the first-window-only prompt is not used: later windows got nothing from it");
  assert.equal(f.kept().engine, "faster-whisper");
  assert.deepEqual(f.kept().fasterWhisper, { prompt: "full-stop", tries: 1 });
  const bare = standIn(t, [said(45, { comma: 5, stop: 9 })]);
  await bare.hear("");
  assert.deepEqual(bare.told(), [LEAD], "with no terms it is told a sentence, not nothing");
});

test("the script gives --every-window to faster-whisper as hotwords, which it puts before every window", () => {
  const py = fs.readFileSync(new URL("../scripts/transcribe_words.py", import.meta.url), "utf8");
  assert.match(py, /add_argument\("--every-window", default=""\)/);
  assert.match(py, /options\["hotwords"\] = a\.every_window/);
  assert.match(py, /"hotwords" in inspect\.signature\(model\.transcribe\)\.parameters/, "an old faster-whisper without hotwords still runs");
  assert.match(py, /options\["initial_prompt"\] = a\.every_window/, "and gets it for the first window, the old way");
  assert.match(py, /initial_prompt=a\.prompt or None/, "--prompt still works for anything that calls the script with it");
  assert.match(py, /condition_on_previous_text=False/);
});

test("faster-whisper words with no punctuation are heard once more, with the terms after a sentence, and the punctuated ones kept", async (t) => {
  const f = standIn(t, [said(45), said(45, { comma: 5, stop: 9 })]);
  const warned = await warnings(async () => {
    const words = await f.hear();
    assert.equal(unpunctuated(words), false);
    assert.equal(words[4].text, "word,"); assert.equal(words[8].text, "word.");
  });
  assert.deepEqual(f.told(), speechPrompts(TERMS));
  assert.deepEqual(f.kept().fasterWhisper, { prompt: "full-stop", tries: 2 });
  assert.equal(marked(f.kept().words), marked(said(45, { comma: 5, stop: 9 })), "the words file holds the ones kept");
  assert.deepEqual(warned, [], "nothing to warn about");
  assert.deepEqual(fs.readdirSync(f.dir).filter((n) => /again/.test(n)), [], "the second hearing's own file is not left behind");
});

test("faster-whisper never refuses: bare twice, it keeps the better of the two and flags the reel", async (t) => {
  // The second hearing has one mark in 45 words: still no punctuation, but better than none.
  const second = standIn(t, [said(45), said(45, { stop: 45 })]);
  const warned = await warnings(async () => { assert.equal(marked(await second.hear()), 1); });
  assert.deepEqual(second.kept().fasterWhisper, { prompt: "full-stop", tries: 2, noPunctuation: true });
  assert.equal(warned.length, 1);
  assert.match(warned[0], /faster-whisper wrote 45 words with no punctuation on 2 tries; the captions will have no sentences, so read them before posting/);
  // The first was the better one.
  const first = standIn(t, [said(45, { stop: 45 }), said(45)]);
  await warnings(async () => { assert.equal(marked(await first.hear()), 1); });
  assert.deepEqual(first.kept().fasterWhisper, { prompt: "full-stop", tries: 2, noPunctuation: true });
  // The second hearing fails: the first is kept and flagged, and the reel is still transcribed.
  const broke = standIn(t, [said(45), null]);
  const heard = await warnings(async () => { assert.equal((await broke.hear()).length, 45); });
  assert.match(heard[0], /could not hear it a second time/);
  assert.match(heard[1], /no punctuation on 2 tries/);
  assert.equal(broke.kept().fasterWhisper.noPunctuation, true);
  // With no terms the two tries are the two sentences.
  const none = standIn(t, [said(45), said(45)]);
  await warnings(() => none.hear(""));
  assert.deepEqual(none.told(), speechPrompts(""));
});

// Clip 12 of the 2026-11-30 call, as faster-whisper wrote it: on Dec 1 told the terms as a bare list; heard again told
// them ending in a full stop for the first window only (the --prompt way); and told them for every window.
const CLIP12_BARE_LIST = "traffic isn't real like or just think of like a car park like a parking garage okay not a busy one a normal one nine in the morning it's calm right people drift they park they walk to the office they stand around talk to someone someone's getting coffee at 20 past eight nobody's in a hurry because they have the whole day in front of them in the morning now picture the same car park at like six in the evening same people completely different scene a near miss between someone trying to run out it's chaotic it's tense there's a lot going on at the end of the day and nobody plans it to be that way and it happens every single day every single time the exact same way every single one of those people you know what they could have done they could have left like 40 minutes early there's no rule nothing really to stop them the traffic was a decision they decided to run into at freaking 15 minutes past five Bye.";
const CLIP12_FIRST_WINDOW = "Traffic isn't real. Or just think of like a car park, like a parking garage, okay? Not a busy one, a normal one. Nine in the morning, it's calm, right? People drift, they park, they walk to the office, they stand around, talk to someone, someone's getting coffee at 20 past eight. Nobody's in a hurry because they have the whole day in front of them in the morning. Now, picture the same car park at like six in the evening. Same people, completely different scene. A near miss between someone trying to run out. It's chaotic, it's tense. there's a lot going on at the end of the day and nobody plans it to be that way and it happens every single day every single time the exact same way every single one of those people you know what they could have done they could have left like 40 minutes early there's no rule nothing really to stop them the traffic was a decision they decided to run into at freaking 15 minutes past five";
const CLIP12_EVERY_WINDOW = "Traffic isn't real. Or just think of like a car park, like a parking garage, okay? Not a busy one, a normal one. Nine in the morning, it's calm, right? People drift, they park, they walk to the office, they stand around, talk to someone, someone's getting coffee at 20 past eight. Nobody's in a hurry because they have the whole day in front of them in the morning. Now, picture the same car park at like six in the evening. Same people, completely different scene. A near miss between someone trying to run out. It's chaotic, it's tense. There's a lot going on at the end of the day. And nobody plans it to be that way. And it happens every single day, every single time the exact same way. Every single one of those people, you know what they could have done? They could have left like 40 minutes early. There's no rule, nothing really to stop them. The traffic was a decision they decided to run into at freaking 15 minutes past five.";

test("clip 12 of the Nov 30 call: one mark in 178 words with the bare list, sentences all the way through now", async (t) => {
  const dec1 = timed(CLIP12_BARE_LIST), half = timed(CLIP12_FIRST_WINDOW), now = timed(CLIP12_EVERY_WINDOW);
  assert.equal(dec1.length, 178); assert.equal(marked(dec1), 1, 'the one mark is a "Bye." nobody said');
  assert.equal(unpunctuated(dec1), true, "the check trips on what faster-whisper wrote that day");
  // The full stop alone mends the first 30 seconds only: faster-whisper gives --prompt to the first window.
  assert.equal(unpunctuated(half), false);
  assert.ok(longestUnmarked(half) >= 70, `${longestUnmarked(half)} words in a row with no mark, the clip's second window`);
  // Told for every window it is punctuated to the end.
  assert.equal(unpunctuated(now), false);
  assert.ok(marked(now) >= 30 && longestUnmarked(now) <= 20, `${marked(now)} marks, at most ${longestUnmarked(now)} words between two`);
  assert.equal(now.at(-1).text, "five.", "and it ends on the sentence, with no made-up sign-off");
  // Through the editor, with the script answering as faster-whisper did: bare to a bare list, punctuated to the full stop.
  const f = standIn(t, [dec1, now], { pick: 'case "$told" in *.) n=2;; *) n=1;; esac' });
  const words = await f.hear();
  assert.deepEqual(f.told(), [`${TERMS}.`]);
  assert.equal(words.length, now.length); assert.equal(marked(words), marked(now));
  assert.deepEqual(f.kept().fasterWhisper, { prompt: "full-stop", tries: 1 });
});

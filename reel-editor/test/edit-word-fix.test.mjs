import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { wordFixStep } from "../src/edit/word-fix.mjs";

const words = [{ text: "Hit", start: 0.1, end: 0.3, prob: 0.99 }, { text: "teh", start: 0.35, end: 0.5, prob: 0.4 }, { text: "number", start: 0.55, end: 0.9, prob: 0.99 }];

function setup(t, { aligner = false } = {}) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-wordfix-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const calls = { fix: 0, align: 0 };
  const svc = {
    fixWords: async ({ words: w }) => { calls.fix++; return { words: w.map((x) => (x.text === "teh" ? { ...x, text: "the" } : x)), edits: [{ i: 1, n: 1 }] }; },
    hasAlignment: () => aligner,
    realignWords: async (input, w) => { calls.align++; return { words: w.map((x) => ({ ...x, start: x.start + 0.01 })) }; },
  };
  const review = { items: [{ start: 0.35, text: "teh" }, { start: 0.8, text: "number?" }] };
  const run = ({ opts = {}, engine = "elevenlabs" } = {}) => wordFixStep({
    dict: {}, dictChanged: false, input: "/tmp/take.mp4", opts, preset: { transcribe: { align: "auto" } }, primaryEngine: engine,
    reusedWords: true, review, sourceStat: { size: 1, mtimeMs: 1 }, svc, words, wordsPath: path.join(workDir, "words.json"), workDir,
  });
  return { run, calls, review, workDir };
}

test("word fix: Claude's fix replaces the word, clears its review spot and rewrites words.json", async (t) => {
  const { run, calls, review, workDir } = setup(t);
  const { words: fixed } = await run();
  assert.equal(calls.fix, 1);
  assert.deepEqual(fixed.map((w) => w.text), ["Hit", "the", "number"]);
  assert.deepEqual(review.items.map((i) => i.text), ["number?"], "the fixed spot comes off the review list");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(workDir, "words.json"), "utf8")).words.map((w) => w.text), ["Hit", "the", "number"]);
});

test("word fix: a changed word is re-aligned once and the alignment is reused on the next run", async (t) => {
  const { run, calls, workDir } = setup(t, { aligner: true });
  const first = await run();
  assert.equal(calls.align, 1);
  assert.equal(first.words[0].start, 0.11);
  assert.ok(fs.existsSync(path.join(workDir, "words-aligned.json")));
  await run();
  assert.equal(calls.align, 1, "the saved alignment is reused");
  await run({ opts: { force: true } });
  assert.equal(calls.align, 2, "force aligns again");
});

test("word fix: an imported transcript is left alone", async (t) => {
  const { run, calls } = setup(t, { aligner: true });
  const { words: kept } = await run({ opts: { transcript: "/tmp/words.json" } });
  assert.equal(kept, words);
  assert.deepEqual(calls, { fix: 0, align: 0 });
});

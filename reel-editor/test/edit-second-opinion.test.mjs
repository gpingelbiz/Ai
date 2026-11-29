import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { secondOpinionStep } from "../src/edit/second-opinion.mjs";

const words = [{ text: "Pick", start: 0.1, end: 0.3, prob: 0.99 }, { text: "one", start: 0.35, end: 0.5, prob: 0.99 }, { text: "number", start: 0.55, end: 0.9, prob: 0.99 }];
const heardOther = [{ text: "Pick", start: 0.1, end: 0.3 }, { text: "won", start: 0.35, end: 0.5 }, { text: "number", start: 0.55, end: 0.9 }];

function setup(t) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-second-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const calls = [];
  const svc = { transcribe: async (input, { engine }) => { calls.push(engine); return heardOther; } };
  const run = ({ opts = {}, verify = true, early = { second: null }, reusedWords = false } = {}) => secondOpinionStep({
    dict: { corrections: [] }, early, input: "/tmp/take.mp4", opts, preset: { transcribe: { verify, model: "m" } }, primaryEngine: "elevenlabs", reusedWords, svc, words, workDir,
  });
  return { run, calls, workDir };
}

test("second opinion: runs the other engine and lists where the two disagree", async (t) => {
  const { run, calls } = setup(t);
  const { review } = await run();
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0], "elevenlabs", "the second engine is the other one");
  assert.equal(review.primaryEngine, "elevenlabs");
  assert.ok(review.items.length >= 1, "the one / won disagreement is on the list");
});

test("second opinion: uses the transcript started alongside instead of running again", async (t) => {
  const { run, calls } = setup(t);
  const { review } = await run({ early: { second: Promise.resolve(words) } });
  assert.equal(calls.length, 0);
  assert.deepEqual(review.items, []);
});

test("second opinion: reuses the saved words-second.json when the words were reused", async (t) => {
  const { run, calls, workDir } = setup(t);
  fs.writeFileSync(path.join(workDir, "words-second.json"), JSON.stringify({ words: heardOther }));
  const { review } = await run({ reusedWords: true });
  assert.equal(calls.length, 0);
  assert.ok(review.items.length >= 1, "the saved second transcript is compared");
});

test("second opinion: off without verify or with --no-verify", async (t) => {
  const { run, calls } = setup(t);
  assert.equal((await run({ verify: false })).review, null);
  assert.equal((await run({ opts: { noVerify: true } })).review, null);
  assert.equal(calls.length, 0);
});

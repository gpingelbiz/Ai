import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { wordsStep, sameSource } from "../src/edit/words.mjs";

const spoken = [{ text: "Hit", start: 0.1, end: 0.3 }, { text: "teh", start: 0.35, end: 0.5 }, { text: "number", start: 0.55, end: 0.9 }];

function setup(t, { verify = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-words-")), workDir = path.join(dir, "work"), input = path.join(dir, "take.mp4");
  fs.mkdirSync(workDir); fs.writeFileSync(input, "recording");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const svc = {
    transcribe: async (file, { engine, out }) => { calls.push(engine || "primary"); fs.writeFileSync(out, JSON.stringify({ engine: "elevenlabs", words: spoken })); return spoken; },
    audioEnvelope: async () => ({ step: 0.02, db: [] }),
  };
  const preset = { transcribe: { engine: "elevenlabs", model: "m", verify }, cuts: { audioGuard: false } };
  const run = (opts = {}) => wordsStep({ dict: { corrections: [{ from: "teh", to: "the" }] }, input, meta: { hasAudio: true, duration: 1 }, opts, preset, sourceScenes: null, svc, workDir });
  return { run, calls, input, workDir };
}

test("words: transcribes once, applies the dictionary and saves words.json for this source", async (t) => {
  const { run, calls, input, workDir } = setup(t);
  const first = await run();
  assert.deepEqual(calls, ["elevenlabs"]);
  assert.deepEqual(first.words.map((w) => w.text), ["Hit", "the", "number"]);
  assert.equal(first.dictChanged, true);
  assert.equal(first.reusedWords, false);
  const saved = JSON.parse(fs.readFileSync(path.join(workDir, "words.json"), "utf8"));
  assert.equal(saved.source, input);
  assert.ok(sameSource(saved, input));
});

test("words: a re-run reuses the saved transcript; --force transcribes again", async (t) => {
  const { run, calls } = setup(t);
  await run();
  const again = await run();
  assert.equal(again.reusedWords, true);
  assert.deepEqual(calls, ["elevenlabs"], "the saved transcript is reused");
  await run({ force: true });
  assert.equal(calls.length, 2);
});

test("words: a changed recording is transcribed fresh", async (t) => {
  const { run, calls, input } = setup(t);
  await run();
  fs.writeFileSync(input, "a different, longer recording");
  assert.equal((await run()).reusedWords, false);
  assert.equal(calls.length, 2);
});

test("words: the second engine starts alongside when the preset verifies", async (t) => {
  const { run, calls } = setup(t, { verify: true });
  const res = await run();
  assert.ok(await res.early.second, "the second transcript is in flight");
  assert.equal(calls.length, 2);
});

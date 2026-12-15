// The HyperFrames speech engine: the CLI prints a summary and writes the words to transcript.json in its folder.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { hyperframesWords, hyperframesModel, parseSrt } from "../src/transcribe.mjs";

test("WebVTT cues without hours are kept alongside SRT cues", () => {
  const words = parseSrt("WEBVTT\n\n00:05.000 --> 00:06.000 align:start\nhello there\n\n01:00:01,500 --> 01:00:02,500\nsrt line\n");
  assert.equal(words.length, 4);
  assert.equal(words[0].start, 5);
  assert.equal(words[1].end, 6);
  assert.equal(words[2].start, 3601.5);
});

// A stand-in for `hyperframes transcribe ... --json`: it writes whisper-style words into -d and prints the summary.
function fakeRun(calls, { print = (dir) => JSON.stringify({ ok: true, format: "whisper", wordCount: 2, transcriptPath: path.join(dir, "transcript.json") }), write = true } = {}) {
  return async (cmd, args) => {
    const dir = args[args.indexOf("-d") + 1];
    calls.push({ cmd, args, dir });
    if (write) fs.writeFileSync(path.join(dir, "transcript.json"), JSON.stringify([{ text: "Hello", start: 0.1, end: 0.4 }, { text: "there.", start: 0.5, end: 0.9 }]));
    return { out: `progress line\n${print(dir)}\n` };
  };
}

test("words come from the transcript file the summary names, with the engine and language passed", async () => {
  const calls = [];
  const words = await hyperframesWords(["hf"], "/in.mp4", { model: "large-v3-turbo", language: "en", runImpl: fakeRun(calls) });
  assert.deepEqual(words.map((w) => w.text), ["Hello", "there."]);
  const a = calls[0].args;
  assert.equal(a[a.indexOf("--engine") + 1], "whisper", "never auto (Parakeet) or heygen (billed)");
  assert.equal(a[a.indexOf("--language") + 1], "en");
  assert.equal(a[a.indexOf("--model") + 1], "large-v3");
  assert.ok(a.includes("--no-runtime-install"), "never installs whisper.cpp on its own");
  assert.ok(!fs.existsSync(calls[0].dir), "its temp folder is removed");
});

test("each call has its own folder, and a relative transcript path is read inside it", async () => {
  const calls = [];
  const run = fakeRun(calls, { print: () => JSON.stringify({ ok: true, wordCount: 2, transcriptPath: "transcript.json" }) });
  await hyperframesWords(["hf"], "/a.mp4", { runImpl: run });
  await hyperframesWords(["hf"], "/b.mp4", { runImpl: run });
  assert.notEqual(calls[0].dir, calls[1].dir);
});

test("a summary without words, or a failure, is an error", async () => {
  await assert.rejects(hyperframesWords(["hf"], "/x.mp4", { runImpl: fakeRun([], { write: false }) }), /wrote no words/);
  await assert.rejects(hyperframesWords(["hf"], "/x.mp4", { runImpl: fakeRun([], { print: () => JSON.stringify({ ok: false, error: "no model" }) }) }), /no model/);
  await assert.rejects(hyperframesWords(["hf"], "/x.mp4", { runImpl: async () => ({ out: "nothing" }) }), /no JSON summary/);
  // What the pinned CLI prints, exit 1, when whisper.cpp is missing (this MacBook, 2026-11-28).
  await assert.rejects(hyperframesWords(["hf"], "/x.mp4", { runImpl: async () => ({ out: '{"ok":false,"skipped":true,"reason":"whisper_unavailable"}\n', code: 1 }) }), /needs whisper\.cpp/);
});

test("model names map to the CLI's list", () => {
  assert.equal(hyperframesModel("small"), "small");
  assert.equal(hyperframesModel("base"), "base.en");
  assert.equal(hyperframesModel("small.en"), "small.en");
  assert.equal(hyperframesModel("large-v3-turbo"), "large-v3");
});

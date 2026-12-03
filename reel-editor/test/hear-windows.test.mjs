import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { packWindows, unpackWords, hearWindows, hearWhisperCpp, hearFasterWhisper } from "../src/hear-windows.mjs";

const fakeWav = (dir, name = "packed.wav") => {
  const file = path.join(dir, name);
  const buf = Buffer.alloc(44 + 2000);
  fs.writeFileSync(file, buf);
  return file;
};

test("packWindows: 1 s gaps, caps by kind, and times keep within 1 ms of the source", () => {
  const windows = [
    { start: 10, end: 12.6, kind: "edge" }, // longer than the 2.4 s edge cap
    { start: 20, end: 23, kind: "stretch" }, // under the 4 s stretch cap
  ];
  const { packed, duration } = packWindows(windows);
  assert.equal(packed.length, 2);
  assert.equal(packed[0].packStart, 0);
  assert.ok(Math.abs(packed[0].packEnd - 2.4) < 0.001, "edge window capped at 2.4 s");
  assert.ok(Math.abs(packed[1].packStart - 3.4) < 0.001, "1 s gap after the first window");
  assert.ok(Math.abs(packed[1].packEnd - 6.4) < 0.001, "the full 3 s stretch window, under its 4 s cap");
  assert.ok(Math.abs(duration - 6.4) < 0.001);
  // Source times are kept as given (packStart/packEnd move; start/end do not), to within 1 ms.
  assert.ok(Math.abs(packed[0].start - 10) < 0.001);
  assert.ok(Math.abs(packed[1].start - 20) < 0.001);
});

test("packWindows: a window never crosses a 30 s mark", () => {
  // Two 9 s windows land at 0-9 and 10-19; a third, 15 s long, would naturally start at 20 and run to 35 — straight
  // through the 30 s mark — so it is pushed out to start exactly on it instead.
  const windows = [{ start: 0, end: 9, kind: "stretch" }, { start: 50, end: 59, kind: "stretch" }, { start: 100, end: 115, kind: "stretch" }];
  const { packed } = packWindows(windows, { stretchCap: 15 });
  for (const w of packed) {
    const crossed = Math.floor(w.packStart / 30) !== Math.floor((w.packEnd - 1e-6) / 30);
    assert.ok(!crossed || w.packEnd - w.packStart < 1e-6, `window ${JSON.stringify(w)} crosses a 30 s mark`);
  }
  assert.equal(packed[2].packStart, 30, "the third window was pushed to start exactly on the mark");
});

test("packWindows: a zero-length or negative window is dropped", () => {
  const { packed } = packWindows([{ start: 5, end: 5, kind: "edge" }, { start: 8, end: 7, kind: "edge" }, { start: 9, end: 9.5, kind: "edge" }]);
  assert.equal(packed.length, 1);
});

test("unpackWords: maps heard words back to source time and drops words in a gap or straddling one", () => {
  const { packed } = packWindows([{ start: 10, end: 11, kind: "edge" }, { start: 20, end: 21, kind: "edge" }]);
  // packed[0]: packStart 0..1 (source 10..11); packed[1]: packStart 2..3 (source 20..21), with a gap 1..2.
  const heard = [
    { text: "in", start: 0.1, end: 0.4 }, // inside window 0
    { text: "gap", start: 1.3, end: 1.6 }, // inside the 1 s gap: dropped
    { text: "straddle", start: 0.8, end: 1.3 }, // starts in window 0, ends in the gap: dropped
    { text: "second", start: 2.2, end: 2.6 }, // inside window 1
  ];
  const out = unpackWords(heard, packed);
  assert.deepEqual(out.map((w) => w.text), ["in", "second"]);
  assert.ok(Math.abs(out[0].start - 10.1) < 0.001 && Math.abs(out[0].end - 10.4) < 0.001);
  assert.ok(Math.abs(out[1].start - 20.2) < 0.001 && Math.abs(out[1].end - 20.6) < 0.001);
  assert.equal(out[0].window, 0);
  assert.equal(out[1].window, 1);
});

test("hearWindows: ElevenLabs and HyperFrames are refused outright, and an unknown engine is refused", async () => {
  await assert.rejects(() => hearWindows("in.mp4", [{ start: 0, end: 1, kind: "edge" }], { engine: "elevenlabs" }), /never uses ElevenLabs/);
  await assert.rejects(() => hearWindows("in.mp4", [{ start: 0, end: 1, kind: "edge" }], { engine: "hyperframes" }), /never uses HyperFrames/);
  await assert.rejects(() => hearWindows("in.mp4", [{ start: 0, end: 1, kind: "edge" }], { engine: "mystery" }), /unknown ear-check engine/);
});

test("hearWindows: with no windows at all, nothing is heard and no audio is cut", async () => {
  let called = false;
  const result = await hearWindows("in.mp4", [], { engine: "faster-whisper" }, { cutPackedAudio: async () => { called = true; return "x"; } });
  assert.deepEqual(result.words, []);
  assert.equal(result.duration, 0);
  assert.equal(called, false);
});

test("hearWindows: whisper.cpp falls back to faster-whisper on any failure, and says why", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hear-windows-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let fwCalled = false;
  const deps = {
    cutPackedAudio: async () => fakeWav(dir),
    hearWhisperCpp: async () => { throw new Error("whisper-cli is not installed"); },
    hearFasterWhisper: async () => { fwCalled = true; return [{ text: "hi", start: 0, end: 0.3 }]; },
  };
  const result = await hearWindows("in.mp4", [{ start: 0, end: 1, kind: "edge" }], { engine: "whisper-cpp" }, deps);
  assert.equal(fwCalled, true);
  assert.equal(result.engine, "faster-whisper");
  assert.match(result.fallbackFrom.why, /whisper-cli is not installed/);
  assert.equal(result.fallbackFrom.engine, "whisper-cpp");
});

test("hearWindows: faster-whisper hears the packed audio and reports its engine and timing", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hear-windows-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const deps = {
    cutPackedAudio: async () => fakeWav(dir),
    hearFasterWhisper: async () => [{ text: "hello", start: 0.1, end: 0.4 }],
  };
  const result = await hearWindows("in.mp4", [{ start: 5, end: 6, kind: "edge" }], { engine: "faster-whisper" }, deps);
  assert.equal(result.engine, "faster-whisper");
  assert.equal(result.words.length, 1);
  assert.ok(Math.abs(result.words[0].start - 5.1) < 0.001);
  assert.ok(result.seconds >= 0);
  assert.ok(!fs.existsSync(path.join(dir, "packed.wav")), "the packed wav is cleaned up");
});

test("hearFasterWhisper: the script is given --no-vad, the pinned model and the dictionary terms, with a time limit", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hear-fw-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wav = fakeWav(dir);
  let seenArgs = null, seenTimeout = null;
  const runLimited = async (cmd, args, { timeoutMs } = {}) => {
    seenArgs = args;
    seenTimeout = timeoutMs;
    const out = args[args.indexOf("-o") + 1];
    fs.writeFileSync(out, JSON.stringify({ words: [{ text: "ok", start: 0, end: 0.2, prob: 0.9 }] }));
    return { code: 0, out: "", err: "" };
  };
  const words = await hearFasterWhisper(wav, 3, { language: "en", prompt: "Ghost P&L, Five Rooms" }, { runLimited, whisperPin: () => null, env: {} });
  assert.deepEqual(words.map((w) => w.text), ["ok"]);
  assert.ok(seenArgs.includes("--no-vad"));
  assert.deepEqual(seenArgs.slice(seenArgs.indexOf("--model") + 1, seenArgs.indexOf("--model") + 2), ["large-v3-turbo"]);
  assert.ok(seenArgs.includes("--every-window") && seenArgs[seenArgs.indexOf("--every-window") + 1] === "Ghost P&L, Five Rooms");
  assert.ok(seenTimeout > 0);
});

test("hearFasterWhisper: the pinned model from REEL_RUNTIME is used when one is set", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hear-fw-pin-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wav = fakeWav(dir);
  let seenArgs = null;
  const runLimited = async (cmd, args) => {
    seenArgs = args;
    fs.writeFileSync(args[args.indexOf("-o") + 1], JSON.stringify({ words: [] }));
    return { code: 0, out: "", err: "" };
  };
  await hearFasterWhisper(wav, 1, {}, { runLimited, whisperPin: () => ({ model: "small", revision: "a".repeat(40) }), env: {} });
  assert.ok(seenArgs[seenArgs.indexOf("--model") + 1] === "small");
  assert.ok(seenArgs.includes("--revision"));
});

test("hearWhisperCpp: client mode refuses before it looks for whisper-cli", async () => {
  await assert.rejects(() => hearWhisperCpp("a.wav", {}, { env: { REEL_CLIENT_MODE: "1" } }), /Greg's Macs only/);
});

test("hearWhisperCpp: runs whisper-cli directly and does not refuse an unpunctuated window", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hear-cpp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wav = fakeWav(dir);
  const LOG_OK = "flash attn = 0\ndtw        = 1\nuse gpu    = 1\n";
  let seenArgs = null;
  const deps = {
    env: {},
    findWhisperCpp: () => ({ cli: "/bin/whisper-cli", model: "/models/m.bin", looked: { clis: [], models: [] } }),
    run: async () => ({ out: "whisper.cpp version: 1.9.6", err: "" }),
    versionOk: () => true,
    modelOk: () => true,
    runLimited: async (cli, args) => {
      seenArgs = args;
      const prefix = args[args.indexOf("-of") + 1];
      // No punctuation at all on these words; the helper must still return them, not throw.
      fs.writeFileSync(`${prefix}.json`, JSON.stringify({ transcription: [{ text: " hi", offsets: { from: 0, to: 300 }, tokens: [{ text: "hi", t_dtw: 10, p: 0.9 }] }, { text: " there", offsets: { from: 300, to: 600 }, tokens: [{ text: "there", t_dtw: 40, p: 0.9 }] }] }));
      return { code: 0, out: "", err: LOG_OK };
    },
  };
  const words = await hearWhisperCpp(wav, { language: "en", prompt: "term." }, deps);
  assert.deepEqual(words.map((w) => w.text), ["hi", "there"]);
  assert.ok(seenArgs.includes("-nfa"));
});

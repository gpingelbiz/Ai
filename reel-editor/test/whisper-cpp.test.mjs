import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WHISPER_CPP, whisperCppArgs, checkModes, versionOk, cppWords, modelOk, whisperCppWords, findWhisperCpp, cliTimeoutMs, cppPrompts, unpunctuated } from "../src/whisper-cpp.mjs";
import { transcribe } from "../src/transcribe.mjs";

const tmp = (t, prefix = "wcpp-") => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const LOG_OK = "whisper_init_with_params_no_state: use gpu    = 1\nwhisper_init_with_params_no_state: flash attn = 0\nwhisper_init_with_params_no_state: dtw        = 1\n";
const seg = (text, from, to, dtw, p = 0.9) => ({ text, offsets: { from, to }, tokens: dtw == null ? [] : [{ text, t_dtw: dtw, p }] });

test("whisper.cpp runs only in word-timing mode: flash attention off, DTW on, beam 5, one word per segment", () => {
  const args = whisperCppArgs({ model: "m.bin", wav: "a.wav", prefix: "out", prompt: "Pingel, GHL" });
  const s = args.join(" ");
  assert.match(s, / -nfa -dtw large\.v3\.turbo /);
  assert.ok(!args.includes("-fa") && !args.includes("--flash-attn"));
  assert.match(s, /-bs 5 .*-ml 1 -sow -oj -ojf/);
  assert.deepEqual(args.slice(-2), ["--prompt", "Pingel, GHL"]);
  assert.ok(!whisperCppArgs({ model: "m", wav: "a", prefix: "o" }).includes("--prompt"));
});

test("a run is refused unless whisper.cpp's own log says flash attn = 0 and dtw = 1", () => {
  assert.deepEqual(checkModes(LOG_OK), { flashAttn: 0, dtw: 1, gpu: "metal" });
  assert.throws(() => checkModes(LOG_OK.replace("flash attn = 0", "flash attn = 1")), /flash attn = 1/);
  assert.throws(() => checkModes(LOG_OK.replace("dtw        = 1", "dtw        = 0")), /dtw = 0/);
  assert.throws(() => checkModes("use gpu = 1\n"), /does not say whether flash attention is off/);
  assert.throws(() => checkModes("flash attn = 0\n"), /does not say whether DTW is on/);
});

test("only whisper.cpp 1.9.6 passes the version check (Homebrew prints 1.9.6, the tag build 1.9.6-dev)", () => {
  assert.ok(versionOk("whisper.cpp version: 1.9.6"));
  assert.ok(versionOk("whisper.cpp version: 1.9.6-dev\n"));
  assert.ok(!versionOk("whisper.cpp version: 1.9.7"));
  assert.ok(!versionOk("whisper.cpp version: 1.9.60"));
  assert.ok(!versionOk("usage: whisper-cli [options]"));
});

test("words take the DTW start moved 0.1 s earlier, end where the next word starts, and drop bracketed sounds", () => {
  assert.equal(WHISPER_CPP.startShift, -0.1);
  const words = cppWords({ transcription: [seg(" So", 0, 400, 30), seg(" [Music]", 400, 900, 50), seg(" here's", 900, 1300, 95, 0.4), seg(" it.", 1300, 1700, 140), seg(" Done", 1700, 2000, null)] });
  assert.deepEqual(words.map((w) => w.text), ["So", "here's", "it.", "Done"]);
  assert.deepEqual(words.map((w) => w.start), [0.2, 0.85, 1.3, 1.7]);
  assert.equal(words[0].end, 0.4, "a word ends at its segment end when the next starts later");
  assert.equal(words[1].end, 1.3, "and at the next word's start when that comes first");
  assert.equal(words[1].prob, 0.4);
  for (let i = 1; i < words.length; i++) assert.ok(words[i].start >= words[i - 1].start);
  assert.ok(words.every((w) => w.end - w.start >= 0.05 - 1e-9));
  assert.equal(cppWords({ transcription: [seg(" Hi", 0, 300, 2)] })[0].start, 0, "never before zero");
});

test("the model must be the pinned file; its sha256 is read once and remembered beside it", (t) => {
  const dir = tmp(t);
  const file = path.join(dir, "model.bin");
  fs.writeFileSync(file, "abc");
  let hashed = 0;
  const pin = { size: 3, sha256: "good" };
  const hash = () => { hashed++; return "good"; };
  assert.equal(modelOk(file, { pin, hash }), true);
  assert.equal(modelOk(file, { pin, hash }), true);
  assert.equal(hashed, 1, "the stamp spares a second read");
  assert.equal(modelOk(file, { pin: { size: 4, sha256: "good" }, hash }), false, "wrong size fails without hashing");
  assert.equal(modelOk(file, { pin: { size: 3, sha256: "other" }, hash }), false);
});

test("the pinned places are looked up in order, an env override first", () => {
  const home = "/h";
  const seen = new Set(["/h/.local/share/reel-editor/whisper-cpp/1.9.6/bin/whisper-cli", "/opt/homebrew/opt/whisper.cpp/bin/whisper-cli", "/h/.local/share/reel-editor/whisper-cpp/models/ggml-large-v3-turbo.bin"]);
  const found = findWhisperCpp({}, { home, exists: (p) => seen.has(p) });
  assert.equal(found.cli, "/h/.local/share/reel-editor/whisper-cpp/1.9.6/bin/whisper-cli");
  assert.equal(found.model, "/h/.local/share/reel-editor/whisper-cpp/models/ggml-large-v3-turbo.bin");
  assert.equal(findWhisperCpp({}, { home: "/x", exists: (p) => seen.has(p) }).cli, "/opt/homebrew/opt/whisper.cpp/bin/whisper-cli");
  assert.equal(findWhisperCpp({ REEL_WHISPER_CLI: "/c" }, { home, exists: () => true }).cli, "/c");
  assert.ok(cliTimeoutMs(600) >= 400000 && cliTimeoutMs(5) >= 120000);
});

// transcription: the segments whisper-cli writes, or a function of the prompt it was given (null writes no file).
function fakes({ log = LOG_OK, code = 0, version = "whisper.cpp version: 1.9.6", transcription = [seg(" Hello", 0, 400, 40), seg(" there.", 400, 900, 60)] } = {}) {
  const calls = [];
  const runImpl = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "--version") return { out: "", err: version, code: 0 };
    if (cmd === "ffmpeg") fs.writeFileSync(args.at(-1), Buffer.alloc(44 + 32000 * 2));
    return { out: "", err: "", code: 0 };
  };
  const runCli = async (cmd, args, { timeoutMs }) => {
    calls.push([cmd, ...args, `timeout=${timeoutMs}`]);
    const prefix = args[args.indexOf("-of") + 1];
    const heard = typeof transcription === "function" ? transcription(args.includes("--prompt") ? args[args.indexOf("--prompt") + 1] : "") : transcription;
    if (code === 0 && heard) fs.writeFileSync(`${prefix}.json`, JSON.stringify({ transcription: heard }));
    return { out: "", err: log, code };
  };
  return { calls, runImpl, runCli, find: () => ({ cli: "/bin/whisper-cli", model: "/m.bin", looked: { clis: [], models: [] } }), modelCheck: () => true };
}

test("whisper.cpp transcribes when everything matches the pin, and reports how it ran", async () => {
  const f = fakes();
  const r = await whisperCppWords("take.mp4", { env: {}, ...f });
  assert.deepEqual(r.words.map((w) => [w.text, w.start]), [["Hello", 0.3], ["there.", 0.5]]);
  assert.equal(r.meta.engine, "whisper-cpp");
  assert.equal(r.meta.flashAttn, 0);
  assert.equal(r.meta.dtw, 1);
  const cli = f.calls.find((c) => c[0] === "/bin/whisper-cli" && c.includes("-nfa"));
  assert.ok(cli.includes("-dtw") && cli.at(-1).startsWith("timeout="));
});

test("whisper.cpp refuses: client mode, missing tool, wrong version, wrong model, wrong modes, a failed run", async () => {
  await assert.rejects(whisperCppWords("x", { env: { REEL_CLIENT_MODE: "1" }, ...fakes() }), /Greg's Macs only/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes(), find: () => ({ cli: null, model: "/m", looked: { clis: ["/a"], models: [] } }) }), /not installed/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes(), find: () => ({ cli: "/c", model: null, looked: { clis: [], models: ["/m"] } }) }), /model is missing/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes({ version: "whisper.cpp version: 1.8.0" }) }), /is not whisper\.cpp 1\.9\.6/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes(), modelCheck: () => false }), /not the pinned model/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes({ log: LOG_OK.replace("flash attn = 0", "flash attn = 1") }) }), /flash attn = 1/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes({ log: LOG_OK.replace("dtw        = 1", "dtw        = 0") }) }), /dtw = 0/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes({ code: 3 }) }), /exited 3/);
  await assert.rejects(whisperCppWords("x", { env: {}, ...fakes({ transcription: [seg(" [Music]", 0, 900, 10)] }) }), /heard no words/);
});

test("engine whisper-cpp saves its words and how it ran", async (t) => {
  const dir = tmp(t);
  const out = path.join(dir, "words.json");
  const words = await transcribe("take.mp4", { engine: "whisper-cpp", out }, { whisperCpp: async () => ({ words: [{ text: "Hi", start: 0.1, end: 0.4 }], meta: { engine: "whisper-cpp", dtw: 1 } }) });
  assert.deepEqual(words.map((w) => w.text), ["Hi"]);
  const saved = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(saved.engine, "whisper-cpp");
  assert.equal(saved.model, "ggml-large-v3-turbo.bin");
  assert.equal(saved.whisperCpp.dtw, 1);
});

test("a whisper.cpp problem never stops a reel: it falls back to faster-whisper and says why", async (t) => {
  const dir = tmp(t);
  const out = path.join(dir, "words.json");
  // A stand-in for the faster-whisper script: writes its words to the -o file.
  const py = path.join(dir, "python");
  fs.writeFileSync(py, `#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nprintf '%s' '[{"text":"Hello","start":0,"end":0.5}]' > "$2"\n`, { mode: 0o755 });
  const saved = { py: process.env.REEL_PYTHON, rt: process.env.REEL_RUNTIME };
  process.env.REEL_PYTHON = py;
  delete process.env.REEL_RUNTIME;
  const warned = [];
  const warn = console.warn;
  console.warn = (m) => warned.push(String(m));
  t.after(() => { console.warn = warn; if (saved.py == null) delete process.env.REEL_PYTHON; else process.env.REEL_PYTHON = saved.py; if (saved.rt != null) process.env.REEL_RUNTIME = saved.rt; });
  const words = await transcribe("take.mp4", { engine: "whisper-cpp", out }, { whisperCpp: async () => { throw new Error("its log shows dtw = 0 (word times would be poor)"); } });
  assert.deepEqual(words.map((w) => w.text), ["Hello"]);
  const rec = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.equal(rec.engine, "faster-whisper");
  assert.equal(rec.fallbackFrom.engine, "whisper-cpp");
  assert.match(rec.fallbackFrom.why, /dtw = 0/);
  assert.ok(warned.some((m) => /whisper\.cpp could not run \(its log shows dtw = 0.*using faster-whisper/.test(m)));
});

import { trimEnds, pcmFrames } from "../src/whisper-cpp.mjs";

// 10 ms frames: room at -60 dB, speech at -20 dB.
const frames = (spans, seconds = 3) => {
  const db = Array.from({ length: seconds * 100 }, () => -60);
  for (const [a, b, level = -20] of spans) for (let i = Math.round(a * 100); i < Math.round(b * 100); i++) db[i] = level;
  return { step: 0.01, db };
};

test("a word ends where its sound stops, so the pause after it comes back for the cutter", () => {
  // "Fact." sounds 0.50 to 0.90 s, then 0.6 s of room; whisper-cli ran the word on to the next one at 1.50 s.
  const words = [{ text: "That's", start: 0.1, end: 0.5 }, { text: "Fact.", start: 0.5, end: 1.5 }, { text: "Now", start: 1.5, end: 1.8 }];
  const out = trimEnds(words, frames([[0.1, 0.9], [1.5, 1.8]]));
  assert.equal(out[1].end, 0.95, "the sound stops at 0.90 s, plus a 50 ms tail");
  assert.equal(out[0].end, 0.5, "a word followed straight by speech keeps its end");
  assert.ok(out[2].start - out[1].end >= 0.5, "the pause is back");
});

test("an end only moves earlier, a word keeps at least 80 ms, and quiet under 150 ms is not a pause", () => {
  const out = trimEnds([{ text: "so", start: 0.2, end: 0.5 }, { text: "um", start: 1, end: 1.4 }], frames([[0.2, 0.32], [0.4, 0.6], [1, 1.02]]));
  assert.equal(out[0].end, 0.5, "the 80 ms dip inside the word is not a pause, and the end never moves later");
  assert.equal(out[1].end, 1.13, "a word that is nearly all quiet keeps 80 ms plus its 50 ms tail");
});

test("after a pause a late start moves back to where the sound begins, but never in running speech", () => {
  // The sound of "First," begins at 1.40 s; DTW put the word at 1.54 s.
  const late = trimEnds([{ text: "happens.", start: 0.5, end: 0.9 }, { text: "First,", start: 1.54, end: 1.9 }], frames([[0.5, 0.9], [1.4, 1.9]]));
  assert.equal(late[1].start, 1.4);
  // Running speech: no quiet before "you", so its start stays.
  const run = trimEnds([{ text: "find", start: 0.5, end: 0.8 }, { text: "you", start: 0.8, end: 1.1 }], frames([[0.5, 1.1]]));
  assert.equal(run[1].start, 0.8);
  // Never back into the word before, nor more than 0.3 s.
  const far = trimEnds([{ text: "a", start: 0.2, end: 0.6 }, { text: "b", start: 1.5, end: 1.8 }], frames([[0.2, 0.6], [0.9, 1.8]]));
  assert.ok(far[1].start >= 1.2);
});

test("loudness frames come from 16 kHz 16-bit mono PCM", () => {
  const n = 1600; // 0.1 s
  const buf = Buffer.alloc(44 + n * 2 * 2);
  for (let i = n; i < 2 * n; i++) buf.writeInt16LE(i % 2 ? 16384 : -16384, 44 + i * 2); // second 0.1 s at half scale
  const f = pcmFrames(buf);
  assert.equal(f.db.length, 20);
  assert.ok(f.db[0] < -100);
  assert.ok(Math.abs(f.db[15] - -6.02) < 0.1, "half scale is about -6 dBFS");
});

import { clippedWords } from "../src/engine-trial.mjs";

const TERMS = "Ghost P&L, Five Rooms, GoHighLevel";
// 45 words, one every 0.4 s, with or without marks.
const said = (marks) => Array.from({ length: 45 }, (_, i) => seg(` word${marks && i % 9 === 8 ? "." : marks && i % 5 === 4 ? "," : ""}`, i * 400, i * 400 + 300, i * 40 + 10));

test("whisper.cpp is given the dictionary's terms ending in a full stop, never a bare list or nothing", async () => {
  assert.deepEqual(cppPrompts(TERMS), [`${TERMS}.`, `Okay, here is what we cover today. You will hear these terms: ${TERMS}.`]);
  assert.equal(cppPrompts(`${TERMS}, `)[0], `${TERMS}.`, "a trailing comma or space is not kept");
  assert.equal(cppPrompts(`${TERMS}.`)[0], `${TERMS}.`);
  assert.deepEqual(cppPrompts(""), ["Okay, here is what we cover today.", "Okay, here is what we cover today. Let's get started."], "with no terms a sentence still sets the style");
  assert.deepEqual(cppPrompts(), cppPrompts(null));
  const promptOf = (c) => c[c.indexOf("--prompt") + 1];
  const f = fakes();
  const r = await whisperCppWords("take.mp4", { env: {}, prompt: TERMS, ...f });
  const runs = f.calls.filter((c) => c.includes("-nfa"));
  assert.equal(runs.length, 1, "a punctuated transcript is heard once");
  assert.equal(promptOf(runs[0]), `${TERMS}.`);
  assert.equal(r.meta.prompt, "full-stop"); assert.equal(r.meta.tries, 1);
  const bare = fakes();
  await whisperCppWords("take.mp4", { env: {}, ...bare });
  assert.equal(promptOf(bare.calls.find((c) => c.includes("-nfa"))), "Okay, here is what we cover today.");
});

test("no punctuation means 40 words or more with under 3% of them ending in a mark", () => {
  const w = (n, marked) => Array.from({ length: n }, (_, i) => ({ text: i < marked ? "word." : "word" }));
  assert.equal(unpunctuated(w(39, 0)), false, "a short take can have none");
  assert.equal(unpunctuated(w(40, 0)), true);
  assert.equal(unpunctuated(w(40, 1)), true, "one mark in 40 words is 2.5%");
  assert.equal(unpunctuated(w(100, 2)), true);
  assert.equal(unpunctuated(w(100, 3)), false);
  assert.equal(unpunctuated(w(60, 5)), false, "slow speech in long sentences still has a few");
  assert.equal(unpunctuated([{ text: 'word."' }, { text: "word)," }, { text: "word?" }, ...w(37, 0)]), false, "a mark inside a closing quote or bracket counts");
  assert.equal(unpunctuated([]), false); assert.equal(unpunctuated(null), false);
});

test("a transcript with no punctuation is heard once more, with the terms after a sentence, and the punctuated one is kept", async () => {
  const prompts = [];
  const f = fakes({ transcription: (prompt) => { prompts.push(prompt); return said(prompt.startsWith("Okay,")); } });
  const r = await whisperCppWords("take.mp4", { env: {}, prompt: TERMS, ...f });
  assert.deepEqual(prompts, cppPrompts(TERMS), "first the terms with a full stop, then the sentence");
  assert.equal(r.words.length, 45);
  assert.equal(unpunctuated(r.words), false);
  assert.equal(r.words[4].text, "word,"); assert.equal(r.words[8].text, "word.");
  assert.equal(r.meta.tries, 2, "and the run says it took two");
});

test("whisper.cpp refuses words that have no punctuation on every try, so the caller falls back", async () => {
  const twice = fakes({ transcription: () => said(false) });
  await assert.rejects(whisperCppWords("x", { env: {}, prompt: TERMS, ...twice }), /wrote 45 words with no punctuation on 2 tries/);
  assert.equal(twice.calls.filter((c) => c.includes("-nfa")).length, 2);
  const once = fakes({ transcription: () => said(false) });
  await assert.rejects(whisperCppWords("x", { env: {}, ...once }), /wrote 45 words with no punctuation on 2 tries$/, "with no terms it is heard with two sentences");
  // A second try that writes nothing is not read as the first one's file.
  let n = 0;
  await assert.rejects(whisperCppWords("x", { env: {}, prompt: TERMS, ...fakes({ transcription: () => (n++ ? null : said(false)) }) }), /wrote no words/);
  // Through the engine: the reel is still transcribed, by faster-whisper, and the words file says why.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wcpp-punct-"));
  try {
    const py = path.join(dir, "python"), out = path.join(dir, "words.json");
    fs.writeFileSync(py, `#!/bin/sh\nwhile [ "$1" != "-o" ]; do shift; done\nprintf '%s' '[{"text":"Hello.","start":0,"end":0.5}]' > "$2"\n`, { mode: 0o755 });
    const saved = { py: process.env.REEL_PYTHON, rt: process.env.REEL_RUNTIME };
    process.env.REEL_PYTHON = py; delete process.env.REEL_RUNTIME;
    try {
      const words = await transcribe("take.mp4", { engine: "whisper-cpp", out, prompt: TERMS }, { whisperCpp: (input, o) => whisperCppWords(input, { ...o, env: {}, ...fakes({ transcription: () => said(false) }) }) });
      assert.deepEqual(words.map((w) => w.text), ["Hello."]);
      const kept = JSON.parse(fs.readFileSync(out, "utf8"));
      assert.equal(kept.engine, "faster-whisper");
      assert.match(kept.fallbackFrom.why, /no punctuation/);
    } finally {
      if (saved.py == null) delete process.env.REEL_PYTHON; else process.env.REEL_PYTHON = saved.py;
      if (saved.rt != null) process.env.REEL_RUNTIME = saved.rt;
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("why it is refused: without its commas a repeated phrase is cut as false starts (a team call, 2026-12-01)", () => {
  const mk = (rows) => rows.map(([text, start, end]) => ({ text, start, end }));
  // The main transcript, and whisper.cpp's words for the same 4 seconds as it wrote them with the bare-list prompt.
  const main = mk([["all", 1.07, 1.15], ["the", 1.17, 1.23], ["time", 1.27, 1.41], ["because", 1.45, 2.09], ["we", 2.15, 2.21], ["kind", 2.25, 2.35], ["of", 2.39, 2.45], ["start,", 2.51, 2.71], ["we", 2.77, 2.83], ["kind", 2.87, 2.99], ["of", 3.01, 3.07], ["stop,", 3.13, 3.33], ["we", 3.39, 3.43], ["kind", 3.49, 3.59], ["of", 3.61, 3.67], ["start,", 3.73, 3.89], ["we", 3.93, 3.99], ["kind", 4.03, 4.15], ["of", 4.17, 4.23], ["stop.", 4.29, 4.51]]);
  const bare = [["all", 1.04, 1.12], ["the", 1.14, 1.26], ["time", 1.26, 1.47], ["because", 1.57, 1.72], ["we", 2.1, 2.18], ["kind", 2.22, 2.3], ["of", 2.32, 2.4], ["start", 2.54, 2.64], ["we", 2.72, 2.8], ["kind", 2.86, 2.94], ["of", 2.94, 3.02], ["stop", 3.16, 3.26], ["we", 3.34, 3.42], ["kind", 3.48, 3.56], ["of", 3.56, 3.64], ["start", 3.74, 3.82], ["we", 3.88, 3.96], ["kind", 4.0, 4.12], ["of", 4.12, 4.26], ["stop", 4.3, 4.42], ["and", 4.42, 4.56]];
  const marks = { 7: "start,", 11: "stop,", 15: "start,", 19: "stop." };
  const cut = (rows) => clippedWords({ words: mk(rows), reference: main, duration: 6, cuts: { silence: "medium", badTakes: true, fillers: true, pad: 0.12 } });
  const lost = cut(bare);
  assert.ok(lost.count >= 12, `the cut plan from the bare words takes ${lost.count} words the main transcript keeps`);
  assert.deepEqual(lost.words.slice(1, 5).map((x) => x.word), ["we", "kind", "of", "start,"]);
  // The same words at the same times with their four marks back: nothing is taken.
  assert.equal(cut(bare.map(([t, s, e], i) => [marks[i] || t, s, e])).count, 0);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";

const SCRIPT = path.join(PKG_ROOT, "scripts/transcribe_words.py");
const PYTHON = process.env.REEL_PYTHON || "python3";

/**
 * Run the real script against a stand-in faster_whisper that keeps what transcribe() was given. `hotwords: false`
 * is a faster-whisper from before 1.0.2, whose transcribe() has no such parameter. Returns null where there is no
 * Python to run it with.
 */
function runScript(t, args, { hotwords = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "words-script-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, "py/faster_whisper"), bin = path.join(dir, "bin"), out = path.join(dir, "words.json"), kept = path.join(dir, "given.json");
  fs.mkdirSync(pkg, { recursive: true }); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(pkg, "__init__.py"), [
    "import json, os",
    "class _W:",
    "    def __init__(self, word, start, end): self.word, self.start, self.end, self.probability = word, start, end, 0.9",
    "class _Seg:",
    "    words = [_W(' Hello.', 0.0, 0.4), _W(' There.', 0.5, 0.9)]",
    "class _Info:",
    "    language, duration = 'en', 1.0",
    "class WhisperModel:",
    "    def __init__(self, *a, **k): pass",
    "    def _run(self, audio, **options):",
    "        json.dump(options, open(os.environ['STUB_KEPT'], 'w'))",
    "        return iter([_Seg()]), _Info()",
    hotwords
      ? "    def transcribe(self, audio, language=None, vad_filter=False, beam_size=5, word_timestamps=False, initial_prompt=None, condition_on_previous_text=True, hotwords=None):\n        return self._run(audio, initial_prompt=initial_prompt, condition_on_previous_text=condition_on_previous_text, hotwords=hotwords, vad_filter=vad_filter)"
      : "    def transcribe(self, audio, language=None, vad_filter=False, beam_size=5, word_timestamps=False, initial_prompt=None, condition_on_previous_text=True):\n        return self._run(audio, initial_prompt=initial_prompt, condition_on_previous_text=condition_on_previous_text, vad_filter=vad_filter)",
    "",
  ].join("\n"));
  // ffmpeg only has to leave the wav the script asked for.
  fs.writeFileSync(path.join(bin, "ffmpeg"), '#!/bin/sh\nfor a; do last="$a"; done\n: > "$last"\n', { mode: 0o755 });
  const r = spawnSync(PYTHON, [SCRIPT, path.join(dir, "take.mp4"), "-o", out, "--model", "stand-in", ...args], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PYTHONPATH: path.join(dir, "py"), STUB_KEPT: kept } });
  if (r.error?.code === "ENOENT") { t.skip(`no ${PYTHON} here`); return null; }
  assert.equal(r.status, 0, r.stderr);
  return { given: JSON.parse(fs.readFileSync(kept, "utf8")), out: JSON.parse(fs.readFileSync(out, "utf8")) };
}

test("--every-window reaches faster-whisper as hotwords, which it puts before every 30 second window", (t) => {
  const r = runScript(t, ["--every-window", "Ghost P&L, Five Rooms."]);
  if (!r) return;
  assert.equal(r.given.hotwords, "Ghost P&L, Five Rooms.");
  assert.equal(r.given.initial_prompt, null, "and not as the first-window prompt as well");
  assert.equal(r.given.condition_on_previous_text, false);
  assert.equal(r.given.vad_filter, true);
  assert.equal(r.out.everyWindow, "hotwords", "the words file says how it was given");
  assert.deepEqual(r.out.words.map((w) => w.text), ["Hello.", "There."]);
});

test("a faster-whisper without hotwords still runs: the text goes to the first window, and the words file says so", (t) => {
  const r = runScript(t, ["--every-window", "Ghost P&L, Five Rooms."], { hotwords: false });
  if (!r) return;
  assert.equal("hotwords" in r.given, false);
  assert.equal(r.given.initial_prompt, "Ghost P&L, Five Rooms.");
  assert.equal(r.out.everyWindow, "prompt");
  assert.equal(r.out.words.length, 2);
});

test("--no-vad turns the speech-detection filter off; without it, the default stays on", (t) => {
  const off = runScript(t, ["--no-vad"]);
  if (!off) return;
  assert.equal(off.given.vad_filter, false);
  const on = runScript(t, []);
  assert.equal(on.given.vad_filter, true);
});

test("told nothing, or told with --prompt, the script runs as it always did", (t) => {
  const plain = runScript(t, []);
  if (!plain) return;
  assert.equal(plain.given.initial_prompt, null); assert.equal(plain.given.hotwords, null);
  assert.equal("everyWindow" in plain.out, false);
  const old = runScript(t, ["--prompt", "Ghost P&L"]);
  assert.equal(old.given.initial_prompt, "Ghost P&L"); assert.equal(old.given.hotwords, null);
  assert.equal("everyWindow" in old.out, false);
  assert.equal(runScript(t, ["--prompt", "Ghost P&L"], { hotwords: false }).given.initial_prompt, "Ghost P&L");
});

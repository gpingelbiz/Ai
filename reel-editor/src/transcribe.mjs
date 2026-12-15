import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run, writeJSON, r3, PKG_ROOT } from "./util.mjs";
import { hyperframesBin as localHyperframes } from "./render.mjs";
import { WHISPER_CPP, whisperCppWords } from "./whisper-cpp.mjs";
import { marked, speechPrompts, unpunctuated } from "./speech-prompt.mjs";

const PY_SCRIPT = path.join(PKG_ROOT, "scripts", "transcribe_words.py");

import { norm as normBase } from "./text.mjs";
const norm = (t) => normBase(String(t).replace(/%/g, " percent"));

export function whisperPin(env = process.env) {
  const file = env.REEL_RUNTIME && path.join(env.REEL_RUNTIME, "runtime.json");
  if (!file || !fs.existsSync(file)) return null;
  const { whisper } = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!whisper?.model || !/^[a-f0-9]{40}$/.test(whisper.revision || "")) throw new Error("The speech tool's saved version is missing. Run your kit's installer again.");
  return whisper;
}

/** Accept the common word-timestamp shapes and return [{text,start,end}]. */
export function normalizeWords(obj) {
  let arr = null;
  if (Array.isArray(obj)) arr = obj;
  else if (Array.isArray(obj?.words)) arr = obj.words;
  else if (Array.isArray(obj?.transcript)) arr = obj.transcript;
  else if (Array.isArray(obj?.segments)) arr = obj.segments.flatMap((s) => s.words || []);
  else if (Array.isArray(obj?.result?.words)) arr = obj.result.words;
  if (!arr) throw new Error("unrecognized transcript shape (want [{text,start,end}] or {words:[...]})");
  return arr
    .filter((w) => (w.type ? w.type === "word" : true))
    .map((w) => {
      const out = { text: String(w.text ?? w.word ?? "").trim(), start: +w.start, end: +w.end };
      const p = w.prob ?? w.probability ?? (w.logprob != null ? Math.exp(+w.logprob) : null);
      if (p != null && Number.isFinite(+p)) out.prob = Math.round(+p * 1000) / 1000;
      return out;
    })
    .filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start);
}

function parseSrtTime(s) {
  const m = s.trim().match(/(?:(\d+):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return NaN;
  return +(m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, "0") / 1000;
}

/** Cue-level SRT/VTT → words spread evenly inside each cue. Good enough for captions, rough for cuts. */
export function parseSrt(text) {
  const words = [];
  const blocks = text.replace(/\r/g, "").split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split("\n").filter(Boolean);
    const ti = lines.findIndex((l) => l.includes("-->"));
    if (ti < 0) continue;
    const [a, c] = lines[ti].split("-->");
    const start = parseSrtTime(a);
    const end = parseSrtTime(c);
    const toks = lines.slice(ti + 1).join(" ").replace(/<[^>]+>/g, "").split(/\s+/).filter(Boolean);
    if (!toks.length || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    const step = (end - start) / toks.length;
    toks.forEach((t, i) => words.push({ text: t, start: r3(start + i * step), end: r3(start + (i + 1) * step) }));
  }
  return words;
}

export function importTranscript(file) {
  const raw = fs.readFileSync(file, "utf8");
  if (/\.(srt|vtt)$/i.test(file)) return parseSrt(raw);
  return normalizeWords(JSON.parse(raw));
}

/** Phrase corrections from the dictionary: {from:"ghost p and l", to:"Ghost P&L"}; timings are preserved/split. */
export function applyCorrections(words, corrections = []) {
  const rules = corrections
    .map((c) => ({ from: c.from.toLowerCase().split(/\s+/).map(norm), to: c.to.split(/\s+/) }))
    .filter((r) => r.from.length && r.to.length)
    .sort((a, b) => b.from.length - a.from.length);
  if (!rules.length) return words;
  const out = [];
  let i = 0;
  while (i < words.length) {
    let hit = null;
    for (const r of rules) {
      const k = r.from.length;
      if (i + k > words.length) continue;
      let ok = true;
      for (let j = 0; j < k; j++) if (norm(words[i + j].text) !== r.from[j]) { ok = false; break; }
      if (ok) { hit = r; break; }
    }
    if (!hit) { out.push(words[i]); i++; continue; }
    const k = hit.from.length;
    const s = words[i].start;
    const e = words[i + k - 1].end;
    const tail = (words[i + k - 1].text.match(/[.,!?;:]+$/) || [""])[0];
    const n = hit.to.length;
    hit.to.forEach((t, j) =>
      out.push({ ...words[i], text: t + (j === n - 1 ? tail : ""), start: r3(s + ((e - s) * j) / n), end: r3(s + ((e - s) * (j + 1)) / n) }),
    );
    i += k;
  }
  return out;
}

/**
 * Transcribe to word timestamps.
 * engine: faster-whisper (local python, default) | whisper-cpp (pinned whisper-cli on Metal, Greg's Macs, falls back to
 * faster-whisper) | elevenlabs (Scribe API) | hyperframes (whisper.cpp via the HyperFrames CLI)
 */
/**
 * Run the local transcriber and take its result as soon as it is written: on 2026-11-25 faster-whisper wrote its
 * words, then spun at 100% CPU for 10 minutes without exiting and held a reel proof run. Once the output file has
 * parsed and stopped changing for settleMs the process is stopped; past timeoutMs it is killed and the call fails.
 */
export function runWatched(cmd, args, { out, timeoutMs = 300000, settleMs = 3000, spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "", done = false, seenAt = 0, seenSize = -1;
    child.stderr?.on("data", (d) => { err = (err + d).slice(-4000); });
    const finish = (fn, arg) => { if (done) return; done = true; clearInterval(poll); clearTimeout(limit); fn(arg); };
    const stop = () => { try { child.kill("SIGTERM"); } catch {} setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 2000).unref?.(); };
    const ready = () => {
      try {
        const size = fs.statSync(out).size;
        if (size !== seenSize) { seenSize = size; seenAt = Date.now(); return false; }
        if (Date.now() - seenAt < settleMs) return false;
        JSON.parse(fs.readFileSync(out, "utf8"));
        return true;
      } catch { return false; }
    };
    const poll = setInterval(() => { if (out && ready()) { stop(); finish(resolve, { code: null, watched: true }); } }, 500);
    const limit = setTimeout(() => { stop(); finish(reject, new Error(`${cmd} ${args.join(" ")} took over ${Math.round(timeoutMs / 1000)} s and was stopped`)); }, timeoutMs);
    child.on("error", (e) => finish(reject, e));
    child.on("close", (code) => (code === 0 ? finish(resolve, { code }) : finish(reject, new Error(`${cmd} ${args.join(" ")} exited ${code}${err ? "\n" + err : ""}`))));
  });
}

/**
 * The HyperFrames speech engine (whisper.cpp through the CLI). `transcribe --json` prints a summary (ok, wordCount,
 * transcriptPath) and writes the words to transcript.json in its project folder; it also patches caption HTML there.
 * So each call gets its own temp folder, the words come from the file it names, and the engine and language are
 * passed: "auto" can pick Parakeet, and "heygen" bills a plan (GitHub scan 2026-11-28, pick 2).
 */
export function hyperframesModel(model) {
  if (/^large/.test(model)) return "large-v3";
  return model.includes(".") || /^(small|medium)$/.test(model) ? model : `${model}.en`;
}
export async function hyperframesWords(bin, input, { model = "small", language = "en", runImpl = run } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-hf-transcribe-"));
  try {
    // --no-runtime-install: the CLI otherwise installs whisper.cpp itself (through Homebrew) on first use; installing
    // software on a Mac is Greg's call, so a missing runtime is reported instead (REEL_HF_RUNTIME_INSTALL=1 allows it).
    const install = process.env.REEL_HF_RUNTIME_INSTALL === "1" ? [] : ["--no-runtime-install"];
    const args = [...bin.slice(1), "transcribe", input, "-d", dir, "--json", "--engine", "whisper", "--model", hyperframesModel(model), "--language", language, ...install];
    const { out: o, err, code } = await runImpl(bin[0], args, { capture: true, allowFail: true });
    const line = String(o).split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{")).at(-1);
    if (!line) throw new Error(`hyperframes transcribe printed no JSON summary${code ? ` (exit ${code}${err ? `: ${String(err).trim().split("\n").at(-1)}` : ""})` : ""}`);
    const meta = JSON.parse(line);
    if (meta.ok === false) {
      const why = meta.reason || meta.error || meta.message || "no reason given";
      throw new Error(why === "whisper_unavailable" ? "the HyperFrames speech engine needs whisper.cpp, which is not installed on this Mac (REEL_HF_RUNTIME_INSTALL=1 lets the CLI install it)" : `hyperframes transcribe failed: ${why}`);
    }
    const file = meta.transcriptPath ? path.resolve(dir, meta.transcriptPath) : path.join(dir, "transcript.json");
    if (!fs.existsSync(file)) throw new Error(`hyperframes transcribe wrote no words (${file})`);
    return normalizeWords(JSON.parse(fs.readFileSync(file, "utf8")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function transcribe(input, { engine = "auto", model = "large-v3-turbo", language = "en", prompt = "", out, hyperframesBin, watch = false, timeoutMs = 300000, localEngine = "faster-whisper" } = {}, deps = {}) {
  const { resolveEngine } = await import("./review.mjs");
  const wanted = engine;
  engine = resolveEngine(engine, process.env, localEngine);
  if (wanted === "auto" && engine === "elevenlabs") {
    try {
      return await transcribe(input, { engine: "elevenlabs", model, language, prompt, out, hyperframesBin });
    } catch (e) {
      console.warn(`[reel] warning: ElevenLabs Scribe failed (${String(e.message).split("\n")[0]}); using local Whisper`);
      engine = localEngine;
    }
  }
  let words, extra = {};
  if (engine === "whisper-cpp") {
    // Greg's local engine (2026-11-28). It never stops a reel: anything wrong falls back to faster-whisper, said why.
    try {
      const r = await (deps.whisperCpp || whisperCppWords)(input, { language, prompt });
      words = normalizeWords(r.words);
      extra = { whisperCpp: r.meta };
    } catch (e) {
      const why = String(e.message).split("\n")[0];
      console.warn(`[reel] warning: whisper.cpp could not run (${why}); using faster-whisper`);
      engine = "faster-whisper";
      extra = { fallbackFrom: { engine: "whisper-cpp", why } };
    }
  }
  if (engine === "faster-whisper") {
    const python = process.env.REEL_PYTHON || "python3";
    const pin = whisperPin();
    if (pin) model = pin.model;
    const hear = async (said, file) => {
      const pyArgs = [PY_SCRIPT, input, "-o", file, "--model", model, "--lang", language, "--every-window", said, ...(pin ? ["--revision", pin.revision] : [])];
      if (watch && out) { fs.rmSync(file, { force: true }); await runWatched(python, pyArgs, { out: file, timeoutMs }); }
      else await run(python, pyArgs);
      return normalizeWords(JSON.parse(fs.readFileSync(file, "utf8")));
    };
    // The terms end in a full stop (src/speech-prompt.mjs). Words with no punctuation are heard once more with the
    // next wording, and the better of the two is kept: this is the last engine there is, so it never refuses.
    const [first, second] = speechPrompts(prompt);
    words = await hear(first, out);
    let tries = 1;
    if (unpunctuated(words)) {
      tries = 2;
      const again = `${out}.again.json`;
      try {
        const more = await hear(second, again);
        if (marked(more) / Math.max(1, more.length) > marked(words) / words.length) words = more;
      } catch (e) {
        console.warn(`[reel] warning: faster-whisper could not hear it a second time (${String(e.message).split("\n")[0]})`);
      } finally { fs.rmSync(again, { force: true }); }
    }
    const bare = unpunctuated(words);
    if (bare) console.warn(`[reel] warning: faster-whisper wrote ${words.length} words with no punctuation on ${tries} tries; the captions will have no sentences, so read them before posting`);
    extra = { ...extra, fasterWhisper: { prompt: "full-stop", tries, ...(bare ? { noPunctuation: true } : {}) } };
  } else if (engine === "elevenlabs") {
    const { scribe } = await import("./elevenlabs.mjs");
    words = await scribe(input, { language });
  } else if (engine === "hyperframes") {
    const bin = hyperframesBin || localHyperframes();
    if (process.env.REEL_CLIENT_MODE === "1" && /^(?:npx|npm)(?:\.cmd)?$/.test(path.basename(bin[0]))) throw new Error("The speech tool must use this kit's installed renderer. Run your kit's installer again.");
    words = await hyperframesWords(bin, input, { model, language });
  } else if (engine !== "whisper-cpp") {
    throw new Error(`unknown transcription engine: ${engine}`);
  }
  if (engine === "whisper-cpp") model = WHISPER_CPP.model.file;
  if (out) writeJSON(out, { engine, model, words, ...extra });
  return words;
}

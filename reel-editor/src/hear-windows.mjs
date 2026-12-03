import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run, r3, PKG_ROOT } from "./util.mjs";
import { normalizeWords, whisperPin } from "./transcribe.mjs";
import { WHISPER_CPP, findWhisperCpp, versionOk, modelOk, whisperCppArgs, checkModes, cppWords, trimEnds, pcmFrames, runLimited, cliTimeoutMs } from "./whisper-cpp.mjs";

/**
 * The ear check's own hearing: a short window around every cut edge and every stretched word, packed into one WAV
 * with a second of silence between them, heard once with speech detection off (`packWindows`/`unpackWords`,
 * `hearWindows`). The method — ground-truth a cut boundary with an isolated, short re-transcription instead of
 * trusting a full-pass engine's own timing — is `louisedesadeleer/cut-video`'s (MIT, commit a5a87a6): on
 * retake-heavy or noisy footage a full pass can drift seconds and collapse a repeated line into one, so every join
 * is re-heard alone, close up, before it is trusted. See src/CUT-VIDEO-LICENSE.md.
 */

const PY_SCRIPT = path.join(PKG_ROOT, "scripts", "transcribe_words.py");

/**
 * Lay windows end to end with a `gap` second of silence between them, capped by kind (`edgeCap` for a cut edge,
 * `stretchCap` for a stretched word), never letting one window's packed audio span a 30 s mark (Whisper pads every
 * input to 30 s, so two windows either side of a mark would otherwise be heard as separate 30 s passes). Returns
 * `{ packed: [{start, end, kind, index, packStart, packEnd}], duration }`; a window of zero or negative length is
 * dropped.
 */
export function packWindows(windows, { gap = 1.0, edgeCap = 2.4, stretchCap = 4.0 } = {}) {
  const packed = [];
  let offset = 0;
  (windows || []).forEach((w, index) => {
    const cap = w.kind === "stretch" ? stretchCap : edgeCap;
    const len = r3(Math.min(cap, Math.max(0, w.end - w.start)));
    if (!(len > 0)) return;
    if (packed.length) offset = r3(offset + gap);
    const nextMark = (Math.floor(offset / 30) + 1) * 30;
    if (nextMark < offset + len - 1e-9) offset = nextMark;
    packed.push({ start: w.start, end: r3(w.start + len), kind: w.kind || "edge", index, packStart: r3(offset), packEnd: r3(offset + len) });
    offset = r3(offset + len);
  });
  return { packed, duration: offset };
}

/**
 * Heard words (packed-timeline seconds) back to source time, through the window they fall inside. A word that
 * lands in a gap between windows, or starts in one window and ends past it, belongs to neither and is dropped.
 */
export function unpackWords(heard, packed) {
  const out = [];
  for (const w of heard || []) {
    const win = (packed || []).find((p) => w.start >= p.packStart - 1e-6 && w.end <= p.packEnd + 1e-6);
    if (!win) continue;
    const shift = win.start - win.packStart;
    out.push({ ...w, start: r3(w.start + shift), end: r3(w.end + shift), window: win.index });
  }
  return out;
}

/** One WAV (16 kHz mono) holding every packed window's audio, in order, with true silence filling each gap. */
export async function cutPackedAudio(input, packed, duration, deps = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-ear-pack-"));
  const wav = path.join(dir, "packed.wav");
  const parts = [], maps = [];
  packed.forEach((w, i) => {
    parts.push(`[0:a]atrim=start=${w.start}:end=${w.end},asetpts=PTS-STARTPTS[a${i}]`);
    maps.push(`[a${i}]`);
    const next = packed[i + 1];
    if (next) {
      const gapLen = r3(next.packStart - w.packEnd);
      if (gapLen > 0) {
        parts.push(`anullsrc=r=16000:cl=mono:d=${gapLen}[g${i}]`);
        maps.push(`[g${i}]`);
      }
    }
  });
  const fc = `${parts.join(";")};${maps.join("")}concat=n=${maps.length}:v=0:a=1[out]`;
  await (deps.run || run)("ffmpeg", ["-nostdin", "-y", "-loglevel", "error", "-i", input, "-filter_complex", fc, "-map", "[out]", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { capture: true });
  return wav;
}

/** whisper-cli directly, the way src/whisper-cpp.mjs runs it, but without its own unpunctuated-transcript refusal
 *  or its multi-prompt retry: a window a second or two long rarely has enough words to judge punctuation by, and the
 *  caller (hearWindows) already falls back to faster-whisper on any failure here. */
export async function hearWhisperCpp(wav, { language = "en", prompt = "" } = {}, deps = {}) {
  const env = deps.env || process.env;
  if (env.REEL_CLIENT_MODE === "1") throw new Error("whisper.cpp is for Greg's Macs only; the ear check uses faster-whisper in kits");
  const find = deps.findWhisperCpp || findWhisperCpp;
  const { cli, model, looked } = find(env);
  if (!cli) throw new Error(`whisper-cli is not installed (looked in ${looked.clis.join(", ")})`);
  if (!model) throw new Error(`the whisper.cpp model is missing (looked in ${looked.models.join(", ")})`);
  const runImpl = deps.run || run;
  const ver = await runImpl(cli, ["--version"], { capture: true, allowFail: true });
  if (!(deps.versionOk || versionOk)(`${ver.out}\n${ver.err}`)) throw new Error(`${cli} is not whisper.cpp ${WHISPER_CPP.version} (${String(ver.out || ver.err).trim().split("\n")[0] || "no version"})`);
  if (!(deps.modelOk || modelOk)(model)) throw new Error(`${model} is not the pinned model (sha256 ${WHISPER_CPP.model.sha256.slice(0, 8)})`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-ear-cpp-"));
  try {
    const prefix = path.join(dir, "words"), file = `${prefix}.json`;
    const runCli = deps.runLimited || runLimited;
    const audioSeconds = Math.max(0, (fs.statSync(wav).size - 44) / 32000);
    const r = await runCli(cli, whisperCppArgs({ model, wav, prefix, language, prompt }), { timeoutMs: cliTimeoutMs(audioSeconds) });
    if (r.code !== 0) throw new Error(`whisper-cli exited ${r.code}: ${String(r.err).trim().split("\n").at(-1)}`);
    checkModes(r.err);
    if (!fs.existsSync(file)) throw new Error("whisper-cli wrote no words");
    const frames = pcmFrames(fs.readFileSync(wav));
    const words = trimEnds(cppWords(JSON.parse(fs.readFileSync(file, "utf8"))), frames);
    if (!words.length) throw new Error("whisper-cli heard no words");
    return words;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The packed WAV through scripts/transcribe_words.py, speech detection off, the pinned model and the dictionary
 *  terms given to every window (--every-window), with a time limit so a hang falls back the same way whisper.cpp does. */
export async function hearFasterWhisper(wav, duration, { language = "en", prompt = "" } = {}, deps = {}) {
  const env = deps.env || process.env;
  const python = env.REEL_PYTHON || "python3";
  const pin = (deps.whisperPin || whisperPin)(env);
  const model = pin?.model || "large-v3-turbo";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-ear-fw-"));
  try {
    const out = path.join(dir, "words.json");
    const args = [PY_SCRIPT, wav, "-o", out, "--model", model, "--lang", language, "--no-vad", ...(prompt ? ["--every-window", prompt] : []), ...(pin?.revision ? ["--revision", pin.revision] : [])];
    const runCli = deps.runLimited || runLimited;
    const r = await runCli(python, args, { timeoutMs: cliTimeoutMs(duration) });
    if (r.code !== 0) throw new Error(`${python} transcribe_words.py exited ${r.code}: ${String(r.err).trim().split("\n").at(-1)}`);
    return normalizeWords(JSON.parse(fs.readFileSync(out, "utf8")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Hear every window once. `engine` is `localEngineOf(preset)` (faster-whisper or whisper-cpp); ElevenLabs and
 * HyperFrames are refused outright (the ear check never calls a paid API or the browser aligner). whisper-cpp falls
 * back to faster-whisper on any failure, the same as the main transcript.
 */
export async function hearWindows(input, windows, { engine = "faster-whisper", language = "en", prompt = "" } = {}, deps = {}) {
  if (engine === "elevenlabs") throw new Error("the ear check never uses ElevenLabs");
  if (engine === "hyperframes") throw new Error("the ear check never uses HyperFrames");
  if (engine !== "faster-whisper" && engine !== "whisper-cpp") throw new Error(`unknown ear-check engine: ${engine}`);
  const { packed, duration } = packWindows(windows);
  if (!packed.length) return { words: [], packed, duration: 0, engine, seconds: 0 };
  const t0 = Date.now();
  const wav = await (deps.cutPackedAudio || cutPackedAudio)(input, packed, duration, deps);
  try {
    const cpp = deps.hearWhisperCpp || hearWhisperCpp, fw = deps.hearFasterWhisper || hearFasterWhisper;
    let heard, usedEngine = engine, fallbackFrom = null;
    if (engine === "whisper-cpp") {
      try {
        heard = await cpp(wav, { language, prompt }, deps);
      } catch (e) {
        fallbackFrom = { engine: "whisper-cpp", why: String(e.message).split("\n")[0] };
        usedEngine = "faster-whisper";
        heard = await fw(wav, duration, { language, prompt }, deps);
      }
    } else {
      heard = await fw(wav, duration, { language, prompt }, deps);
    }
    return { words: unpackWords(heard, packed), packed, duration, engine: usedEngine, ...(fallbackFrom ? { fallbackFrom } : {}), seconds: r3((Date.now() - t0) / 1000) };
  } finally {
    fs.rmSync(wav, { force: true });
  }
}

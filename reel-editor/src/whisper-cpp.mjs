import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { run } from "./util.mjs";

/**
 * whisper.cpp on Metal as Greg's local speech engine (Greg 2026-11-28: "Ok do it"; test in
 * ~/Reels/research/2026-11-28-whisper-metal). It runs whisper-cli directly, not through HyperFrames, whose CLI
 * cannot turn flash attention off or DTW on. Only the word-timing mode is allowed: flash attention ON switches DTW
 * OFF, and then word starts land 0.2 to 0.7 s off. So every run passes `-nfa -dtw large.v3.turbo`, and the run is
 * refused unless whisper.cpp's own log says `flash attn = 0` and `dtw = 1`.
 *
 * Word times: starts are DTW token times moved 0.1 s earlier (they run a steady 0.1 s late), and every word is then
 * fitted to the audio (trimEnds): an end moves back to where the word's sound stops, so pauses exist for the cutter,
 * and after a pause a late start moves back to where the sound begins, so a cut never clips a first sound. On two
 * real reels (2026-11-28) its cut plan matched Scribe's closely and no cut took part of a word
 * (~/Reels/research/2026-11-28-whisper-metal/listen).
 *
 * Punctuation: at times Whisper writes a whole clip with no commas, full stops or capitals. The prompt moves the
 * odds, so the dictionary's terms are given ending in a full stop, and a transcript that still comes back without
 * punctuation is heard once more and then refused (cppPrompts, unpunctuated). faster-whisper's prompt is untouched.
 *
 * Pinned on Greg's two Macs only: whisper.cpp 1.9.6 (Homebrew formula `whisper.cpp`, pinned, on the Mini; a static
 * Metal build from tag v1.9.6 by scripts/build-whisper-cpp.sh on the MacBook) and the ggml large-v3-turbo model by
 * sha256. Client kits never use it (REEL_CLIENT_MODE=1 refuses), and any failure falls back to faster-whisper.
 */
export const WHISPER_CPP = Object.freeze({
  version: "1.9.6",
  source: { repo: "https://github.com/ggml-org/whisper.cpp", tag: "v1.9.6", commit: "96ec4d9823e9d0211944172da35f9f29134af990" },
  model: Object.freeze({
    file: "ggml-large-v3-turbo.bin",
    sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69",
    size: 1624555275,
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
  }),
  dtw: "large.v3.turbo",
  // DTW token times run a steady 90 to 100 ms late against ElevenLabs Scribe (median on IMG_4766 45 s, the Nov 18
  // training 3 min and IMG_4766 10 min, both Macs). Word ends sit within 10 to 40 ms, so only the start moves.
  startShift: -0.1,
});

export const whisperCppHome = (home = os.homedir()) => path.join(home, ".local/share/reel-editor/whisper-cpp");

/** The whisper-cli and model to use: REEL_WHISPER_CLI / REEL_WHISPER_CPP_MODEL, else the pinned install places. */
export function findWhisperCpp(env = process.env, { exists = fs.existsSync, home = os.homedir() } = {}) {
  const base = whisperCppHome(home);
  const clis = [env.REEL_WHISPER_CLI, path.join(base, WHISPER_CPP.version, "bin/whisper-cli"), `/opt/homebrew/opt/whisper.cpp/bin/whisper-cli`].filter(Boolean);
  const models = [env.REEL_WHISPER_CPP_MODEL, path.join(base, "models", WHISPER_CPP.model.file)].filter(Boolean);
  return { cli: clis.find((p) => exists(p)) || null, model: models.find((p) => exists(p)) || null, looked: { clis, models } };
}

/** `whisper.cpp version: 1.9.6` (Homebrew) or `1.9.6-dev` (built from the v1.9.6 tag). */
export function versionOk(text, version = WHISPER_CPP.version) {
  const m = String(text).match(/whisper\.cpp version:\s*(\d+\.\d+\.\d+)(?:-dev)?\b/);
  return Boolean(m) && m[1] === version;
}

/** The model must be the pinned file. Its sha256 is cached beside it (size, mtime, hash), so it is read once. */
export function modelOk(file, { pin = WHISPER_CPP.model, hash = sha256File } = {}) {
  const st = fs.statSync(file);
  if (st.size !== pin.size) return false;
  const stamp = `${file}.sha256`;
  const key = `${st.size} ${Math.round(st.mtimeMs)}`;
  try {
    const [k1, k2, sum] = fs.readFileSync(stamp, "utf8").trim().split(" ");
    if (`${k1} ${k2}` === key) return sum === pin.sha256;
  } catch {}
  const sum = hash(file);
  try { fs.writeFileSync(stamp, `${key} ${sum}\n`); } catch {}
  return sum === pin.sha256;
}

export function sha256File(file) {
  const h = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(8 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(n === buf.length ? buf : buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest("hex");
}

const LEAD = "Okay, here is what we cover today.";

/**
 * The prompts whisper-cli is tried with, in order, from the dictionary's terms ("Ghost P&L, Five Rooms, …").
 * Whisper writes in the style of the text before it. On 59 saved reels (2026-12-01,
 * ~/Reels/research/2026-11-28-whisper-metal/NOTES-2026-12-01-punctuation.md) the terms as a bare list lost every
 * comma and full stop on 5 reels, no prompt at all on 10, a sentence with no terms on 2, and the terms ending in a
 * full stop, or after a sentence, on none. So: the terms with a full stop first, then the terms after a sentence.
 * With no terms there is only the sentence.
 */
export function cppPrompts(terms = "") {
  const t = String(terms || "").trim().replace(/[\s.,;:]+$/, "");
  return t ? [`${t}.`, `${LEAD} You will hear these terms: ${t}.`] : [LEAD];
}

/**
 * No punctuation: 40 words or more with under 3% of them ending in a mark (speech as transcribed has 7 to 25%). Such
 * words give captions with no sentences, and the cutter takes a repeated phrase ("we kind of start, we kind of
 * stop, we kind of start") for false starts and cuts it: 12 words on one clip of a team call.
 */
export function unpunctuated(words, { minWords = 40, share = 0.03 } = {}) {
  if (!words || words.length < minWords) return false;
  return words.filter((w) => /[.,!?;:]["')\]]*$/.test(String(w.text || "").trim())).length / words.length < share;
}

/** The exact command: beam 5, one word per segment, DTW token times, flash attention off. */
export function whisperCppArgs({ model, wav, prefix, language = "en", prompt = "", threads = 8 }) {
  const args = ["-m", model, "-f", wav, "-l", language, "-bs", "5", "-t", String(threads), "-ml", "1", "-sow", "-oj", "-ojf", "-nfa", "-dtw", WHISPER_CPP.dtw, "-of", prefix];
  if (prompt) args.push("--prompt", prompt);
  return args;
}

/** whisper.cpp's own init log must show flash attention off and DTW on; anything else is refused. */
export function checkModes(log) {
  const read = (key) => String(log).match(new RegExp(`${key}\\s*=\\s*(\\d)`))?.[1] ?? null;
  const fa = read("flash attn"), dtw = read("dtw"), gpu = read("use gpu");
  if (fa !== "0") throw new Error(fa === null ? "its log does not say whether flash attention is off" : "its log shows flash attn = 1 (word times would be poor)");
  if (dtw !== "1") throw new Error(dtw === null ? "its log does not say whether DTW is on" : "its log shows dtw = 0 (word times would be poor)");
  return { flashAttn: 0, dtw: 1, gpu: gpu === "1" ? "metal" : "cpu" };
}

/**
 * whisper-cli JSON (-ml 1 -sow -ojf) to [{text,start,end,prob}]: each segment is a word; its start is the first real
 * token's DTW time (10 ms units) moved by startShift, and it ends where the next word starts (at most its segment
 * end), never under 50 ms long. Bracketed non-speech ([Music], (laughs)) is dropped. trimEnds then fits the ends.
 */
export function cppWords(json, { startShift = WHISPER_CPP.startShift } = {}) {
  const words = [];
  for (const seg of json?.transcription || []) {
    const text = String(seg.text || "").trim();
    if (!text || /^(\[.*\]|\(.*\))$/.test(text)) continue;
    const toks = (seg.tokens || []).filter((t) => !String(t.text || "").startsWith("[_") && Number.isFinite(t.t_dtw) && t.t_dtw >= 0);
    const segStart = seg.offsets.from / 1000, segEnd = seg.offsets.to / 1000;
    const start = toks.length ? toks[0].t_dtw / 100 + startShift : segStart;
    const probs = toks.map((t) => t.p).filter(Number.isFinite);
    const w = { text, start: Math.max(0, start), end: segEnd };
    if (probs.length) w.prob = Math.round(Math.min(...probs) * 1000) / 1000;
    words.push(w);
  }
  for (let i = 0; i < words.length; i++) {
    const w = words[i], prev = words[i - 1], next = words[i + 1];
    if (prev && w.start < prev.start) w.start = prev.start; // DTW times never run backwards in the output
    if (next) w.end = Math.min(w.end, Math.max(next.start, w.start));
    w.end = Math.max(w.end, w.start + 0.05);
    w.start = Math.round(w.start * 1000) / 1000;
    w.end = Math.round(w.end * 1000) / 1000;
  }
  return words;
}

/** 10 ms loudness frames (dBFS) of 16 kHz 16-bit mono PCM WAV bytes. */
export function pcmFrames(buf, { rate = 16000, step = 0.01, header = 44 } = {}) {
  const n = Math.floor(rate * step), samples = Math.floor((buf.length - header) / 2), db = [];
  for (let f = 0; f * n < samples; f++) {
    let sum = 0, k = 0;
    for (let i = f * n; i < Math.min(samples, (f + 1) * n); i++, k++) { const v = buf.readInt16LE(header + i * 2) / 32768; sum += v * v; }
    db.push(k ? 10 * Math.log10(sum / k + 1e-12) : -120);
  }
  return { step, db };
}

/**
 * DTW gives each word a good start but no real end: whisper-cli's segment end often runs on to the next word, so a
 * pause disappears into the word before it and the cutter finds nothing to cut. So each word ends where its sound
 * stops: the first point after it starts where the audio stays under the speech threshold for `quiet` seconds. The
 * threshold is the speech level less `below` dB, the speech level being the median of each word's loudest frame in
 * its first 0.2 s (DTW starts are reliable, so that is speech), and never under the room level plus 6 dB. A word is
 * never cut under 80 ms, keeps a short tail, and its end only moves earlier.
 */
export function trimEnds(words, frames, { below = 24, overRoom = 6, quiet = 0.15, tail = 0.05, minDur = 0.08, back = 0.3, onsetQuiet = 0.06, onsetBelow = 18 } = {}) {
  const { step, db } = frames;
  if (!db.length || !words.length) return words;
  const at = (t) => Math.min(db.length - 1, Math.max(0, Math.floor(t / step)));
  const peaks = words.map((w) => Math.max(...db.slice(at(w.start), at(Math.min(w.end, w.start + 0.2)) + 1))).sort((a, b) => a - b);
  const speech = peaks[Math.floor(peaks.length / 2)], room = [...db].sort((a, b) => a - b)[Math.floor(db.length * 0.1)];
  const thr = Math.max(room + overRoom, speech - below), run = Math.max(1, Math.round(quiet / step));
  const onThr = Math.max(thr, speech - onsetBelow);
  const out = words.map((w) => {
    const from = at(w.start + minDur), to = at(w.end);
    let end = w.end;
    for (let i = from; i <= to; i++) {
      let k = 0;
      while (k < run && i + k < db.length && db[i + k] < thr) k++;
      if (k >= run) { end = i * step + tail; break; }
    }
    return { ...w, end: Math.round(Math.max(w.start + minDur, Math.min(w.end, end)) * 1000) / 1000 };
  });
  // After a pause a DTW start can still land late (0.1 to 0.2 s at times), and a cut would then clip the word's first
  // sound. So when the `back` seconds before a word hold a quiet stretch (`onsetQuiet` long, under the speech level
  // less `onsetBelow` dB), the word starts where the sound after that stretch begins, never inside the word before. In running speech (no quiet stretch) the start is left alone.
  for (let n = 0; n < out.length; n++) {
    const w = out[n], floor = Math.max(n ? out[n - 1].end : 0, w.start - back);
    let onset = -1;
    const q = Math.max(1, Math.round(onsetQuiet / step));
    for (let i = at(w.start); i - q >= at(floor); i--) {
      let quietBefore = true;
      for (let k = 1; k <= q; k++) if (db[i - k] >= onThr) { quietBefore = false; break; }
      if (db[i] >= onThr && quietBefore) { onset = i; break; }
    }
    if (onset >= 0) w.start = Math.round(Math.max(floor, Math.min(w.start, onset * step)) * 1000) / 1000;
  }
  return out;
}

/**
 * Transcribe with the pinned whisper.cpp. Throws (with the reason) when it cannot run as pinned: client mode, no
 * whisper-cli, wrong version, wrong model, a failed run, the wrong modes in its log, no words, or words with no
 * punctuation on every try. The caller falls back to faster-whisper.
 */
/** Run with a time limit: past it the process is killed and the call fails (so a hang falls back too). */
export function runLimited(cmd, args, { timeoutMs, spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "", done = false;
    child.stdout?.on("data", (d) => { out = (out + d).slice(-20000); });
    child.stderr?.on("data", (d) => { err = (err + d).slice(-200000); });
    const limit = timeoutMs ? setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill("SIGKILL"); } catch {}
      reject(new Error(`whisper-cli took over ${Math.round(timeoutMs / 1000)} s and was stopped`));
    }, timeoutMs) : null;
    child.on("error", (e) => { if (!done) { done = true; clearTimeout(limit); reject(e); } });
    child.on("close", (code) => { if (!done) { done = true; clearTimeout(limit); resolve({ out, err, code }); } });
  });
}

/** Generous: two minutes plus half the audio's length (it runs at 0.02 to 0.05 of real time on both Macs). */
export const cliTimeoutMs = (seconds) => Math.round((120 + 0.5 * Math.max(0, seconds || 0)) * 1000);

export async function whisperCppWords(input, { language = "en", prompt = "", env = process.env, runImpl = run, runCli = runLimited, find = findWhisperCpp, modelCheck = modelOk } = {}) {
  if (env.REEL_CLIENT_MODE === "1") throw new Error("whisper.cpp is for Greg's Macs only; kits use faster-whisper");
  const { cli, model, looked } = find(env);
  if (!cli) throw new Error(`whisper-cli is not installed (looked in ${looked.clis.join(", ")})`);
  if (!model) throw new Error(`the whisper.cpp model is missing (looked in ${looked.models.join(", ")})`);
  const ver = await runImpl(cli, ["--version"], { capture: true, allowFail: true });
  if (!versionOk(`${ver.out}\n${ver.err}`)) throw new Error(`${cli} is not whisper.cpp ${WHISPER_CPP.version} (${String(ver.out || ver.err).trim().split("\n")[0] || "no version"})`);
  if (!modelCheck(model)) throw new Error(`${model} is not the pinned model (sha256 ${WHISPER_CPP.model.sha256.slice(0, 8)})`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-whisper-cpp-"));
  try {
    const wav = path.join(dir, "audio.wav"), prefix = path.join(dir, "words");
    await runImpl("ffmpeg", ["-nostdin", "-y", "-loglevel", "error", "-i", input, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { capture: true });
    const t0 = Date.now();
    const audioSeconds = Math.max(0, (fs.statSync(wav).size - 44) / 32000); // 16 kHz, 16-bit, mono
    const file = `${prefix}.json`, frames = pcmFrames(fs.readFileSync(wav));
    let words = [], modes = null, tries = 0;
    for (const p of cppPrompts(prompt)) {
      tries++;
      fs.rmSync(file, { force: true }); // a try that writes nothing must not be read as the one before it
      const r = await runCli(cli, whisperCppArgs({ model, wav, prefix, language, prompt: p }), { timeoutMs: cliTimeoutMs(audioSeconds) });
      if (r.code !== 0) throw new Error(`whisper-cli exited ${r.code}: ${String(r.err).trim().split("\n").at(-1)}`);
      modes = checkModes(r.err);
      if (!fs.existsSync(file)) throw new Error("whisper-cli wrote no words");
      words = trimEnds(cppWords(JSON.parse(fs.readFileSync(file, "utf8"))), frames);
      if (!words.length) throw new Error("whisper-cli heard no words");
      if (!unpunctuated(words)) break;
    }
    if (unpunctuated(words)) throw new Error(`whisper-cli wrote ${words.length} words with no punctuation${tries > 1 ? ` on ${tries} tries` : ""}`);
    return { words, meta: { engine: "whisper-cpp", version: WHISPER_CPP.version, model: `${WHISPER_CPP.model.file} (sha256 ${WHISPER_CPP.model.sha256.slice(0, 8)})`, ...modes, startShift: WHISPER_CPP.startShift, prompt: "full-stop", tries, seconds: Math.round((Date.now() - t0) / 100) / 10 } };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

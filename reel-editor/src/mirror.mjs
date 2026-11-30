/**
 * Mirrored footage: a selfie clip saved mirror-image puts every word in the shot backwards (a shirt reading
 * "YMRA TTOILLE", Nov 18-19 batch; flipped by hand each time). Vision reads a few frames as they are and flipped;
 * when only the flipped frames read as words, the clip is mirrored and the clean pass flips it back.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ocrBinary, parseOcrJSON } from "./evidence.mjs";
import { run } from "./util.mjs";

/**
 * Letters in confidently read words of three letters or more: how much real text a frame shows. With `known` (a set
 * of lower-case words), only words in it count: a mirror image of capitals still reads as letters ("WOH", "YNAM"),
 * but not as words.
 */
export function readableLetters(ocr, { minConfidence = 0.5, known = null } = {}) {
  let parsed;
  try { parsed = parseOcrJSON(ocr); } catch { return 0; }
  let letters = 0;
  for (const line of parsed.lines) {
    if (line.confidence < minConfidence) continue;
    for (const word of line.text.match(/\p{L}{3,}/gu) || []) if (!known || known.has(word.toLowerCase())) letters += word.length;
  }
  return letters;
}

const SYSTEM_WORDS = ["/usr/share/dict/words", "/usr/share/dict/propernames"];
let systemWords;
/** The machine's own word list (macOS ships one), lower-cased; null where there is none. Read once. */
export function wordList(files = SYSTEM_WORDS) {
  if (files === SYSTEM_WORDS && systemWords !== undefined) return systemWords;
  const words = new Set();
  for (const file of files) {
    try { for (const w of fs.readFileSync(file, "utf8").split("\n")) if (w.length >= 3) words.add(w.toLowerCase()); } catch {}
  }
  const list = words.size ? words : null;
  if (files === SYSTEM_WORDS) systemWords = list;
  return list;
}

/**
 * Pure verdict from per-frame scores [{ normal, flipped, normalWords, flippedWords }]. One side "reads" when it shows
 * clearly more than the other overall (12+ letters, 4 a frame once there are more than three, and 2.5x the other)
 * and wins in most of the frames that show any text at all. Real words are judged first (normalWords, flippedWords:
 * letters in words the machine's word list knows): mirrored when the flipped frames read as words, never mirrored
 * when the frames as shot do. Without a word list, or when neither side shows real words, plain letters decide as
 * before. A poster in capitals read 12 letters backwards and 29 the right way round (Nov 30: 2.4x, so three of
 * fifteen clips of one call stayed mirrored); in real words that is 0 to 7 against 26.
 */
export function mirrorVerdict(scores = [], { minLetters = 12, ratio = 2.5 } = {}) {
  const sum = (key) => scores.reduce((total, s) => total + (s[key] || 0), 0);
  const reads = (side, other) => {
    const withText = scores.filter((s) => (s[side] || 0) + (s[other] || 0) > 0);
    const wins = withText.filter((s) => (s[side] || 0) > (s[other] || 0)).length;
    return sum(side) >= Math.max(minLetters, 4 * withText.length) && sum(side) >= ratio * Math.max(1, sum(other)) && wins * 2 > withText.length;
  };
  if (reads("normalWords", "flippedWords")) return false;
  return reads("flippedWords", "normalWords") || reads("flipped", "normal");
}

async function extractFrame(video, at, output, flip) {
  await run("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(at), "-i", video, "-frames:v", "1", ...(flip ? ["-vf", "hflip"] : []), output], { capture: true });
  if (!fs.existsSync(output) || fs.statSync(output).size === 0) throw new Error(`no frame at ${at}s`);
}

/**
 * Reads frames as shot and flipped. `at` is shares of the duration; `times` (seconds) replaces it. Returns
 * { mirrored, scores }, or null when the frames could not be read (no Vision OCR, no frame).
 */
export async function readMirror(video, duration, { at = [0.2, 0.5, 0.8], times = null, extract = extractFrame, ocr = null, known = wordList() } = {}) {
  const binary = ocr ? null : await ocrBinary();
  if (!ocr && !binary) return null;
  const read = ocr || (async (file) => (await run(binary, [file], { capture: true })).out);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "reel-mirror-"));
  try {
    const scores = [];
    for (const point of times || at.map((share) => duration * share)) {
      const t = Math.max(0, Math.min(duration - 0.1, point));
      const score = {};
      for (const flip of [false, true]) {
        const file = path.join(temp, `${Math.round(t * 1000)}-${flip ? "flipped" : "normal"}.png`);
        await extract(video, t, file, flip);
        const text = await read(file);
        score[flip ? "flipped" : "normal"] = readableLetters(text);
        if (known) score[flip ? "flippedWords" : "normalWords"] = readableLetters(text, { known });
      }
      scores.push(score);
    }
    return { mirrored: mirrorVerdict(scores), scores };
  } catch {
    return null;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

/** Does the clip read backwards? False when Vision OCR is unavailable or nothing in the shot is text. */
export async function detectMirrored(video, duration, options = {}) {
  const found = await readMirror(video, duration, options);
  return found?.mirrored ? found : false;
}

/**
 * Where to look in a long recording for one verdict on all of its clips: inside the clips' own kept footage, two to
 * four frames a clip, sixteen at most.
 */
export function mirrorTimes(clips = [], { max = 16 } = {}) {
  if (!clips.length) return [];
  const per = Math.max(2, Math.min(4, Math.ceil(12 / clips.length)));
  const times = [];
  for (const c of clips) {
    const ranges = c.keeps?.length ? c.keeps : [{ start: c.start, end: c.end }];
    const total = ranges.reduce((sum, r) => sum + (r.end - r.start), 0);
    for (let i = 1; i <= per; i++) {
      let left = total * i / (per + 1);
      for (const r of ranges) {
        if (left <= r.end - r.start) { times.push(Math.round((r.start + left) * 1000) / 1000); break; }
        left -= r.end - r.start;
      }
    }
  }
  if (times.length <= max) return times;
  return Array.from({ length: max }, (_, i) => times[Math.floor(i * times.length / max)]);
}

import fs from "node:fs";
import path from "node:path";
import { parseOcrJSON } from "../evidence.mjs";
import { nativeTool } from "../native-tool.mjs";
import { noDashes, norm } from "../text.mjs";
import { normalizeWords } from "../transcribe.mjs";
import { PKG_ROOT, VIDEO_EXTS, readJSON, run as exec, writeJSON } from "../util.mjs";

const wordTokens = (text) => (String(text ?? "").match(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu) || [])
  .map((word) => norm(word.replaceAll("’", "'")))
  .filter((word) => (word.match(/\p{L}/gu) || []).length >= 3);

/** Vision's y and h are fractions of image height, measured from the top. */
export function captionBandTexts(lines) {
  return lines.filter(({ text, box }) => {
    if (!Number.isFinite(box?.y) || !Number.isFinite(box?.h) || box.h <= 0) return false;
    const center = box.y + box.h / 2;
    return typeof text === "string" && text.trim() && center >= 0.25 && center <= 0.85;
  }).map(({ text }) => text);
}

export function burnedVerdict(frames, words) {
  const spoken = words.map(({ word, text, start, end }) => ({ tokens: wordTokens(word ?? text), start, end }));
  const matches = frames.filter(({ t, texts }) => {
    const seen = new Set(texts.flatMap(wordTokens));
    return seen.size > 0 && spoken.some(({ start, end, tokens }) => (
      start <= t + 1.5 && end >= t - 1.5 && tokens.some((word) => seen.has(word))
    ));
  }).length;
  return { burned: matches >= 3, matches };
}

// Both steps use this layout. Accept the same word records as reel edit, whether written as an array or an envelope.
export function readClipTranscript(dir, file) {
  const stem = path.parse(file).name;
  for (const name of [`${stem}.json`, `${stem}.words.json`, `${file}.json`]) {
    const candidate = path.join(dir, "transcripts", name);
    if (fs.existsSync(candidate)) return readJSON(candidate);
  }
  throw new Error(`No transcript found for ${file}.`);
}

export function sourceClips(dir) {
  return fs.readdirSync(path.join(dir, "_source"), { withFileTypes: true })
    .filter((entry) => (entry.isFile() || (entry.isSymbolicLink() && fs.statSync(path.join(dir, "_source", entry.name), { throwIfNoEntry: false })?.isFile()))
      && VIDEO_EXTS.has(path.extname(entry.name).toLowerCase()))
    .map((entry) => entry.name).sort();
}

// The installed launcher adds the active runtime to PATH. Prefer its explicit location for direct Node callers too.
export function stepRuntime(run, deps) {
  const dir = path.resolve(run.dir);
  const env = { ...process.env, ...run.env };
  const bin = env.REEL_RUNTIME && path.resolve(dir, env.REEL_RUNTIME, "bin");
  if (bin) env.PATH = [bin, env.PATH].filter(Boolean).join(path.delimiter);
  const command = (name, args, extraEnv = {}) => (deps.run || exec)(name, args, { cwd: dir, env: { ...env, ...extraEnv }, capture: true });
  const media = (name, args) => command(bin ? path.join(bin, name) : name, args);
  async function duration(file) {
    const meta = deps.probe ? await deps.probe(file) : JSON.parse((await media("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "json", file,
    ])).out).format;
    const seconds = Number(meta?.duration);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`No video duration found for ${path.basename(file)}.`);
    return seconds;
  }
  return { dir, env, command, media, duration };
}

export async function detect(run, deps = {}) {
  const { dir, command, media, duration } = stepRuntime(run, deps);
  const clips = Object.create(null);
  const temp = fs.mkdtempSync(path.join(dir, ".burned-"));
  let binary;
  const ocr = deps.ocr || (async (image) => {
    // Use the shipped helper in installed kits. In development compile the same Swift script once for this run.
    binary ??= (deps.nativeTool || nativeTool)("ocr", { compile: async () => {
      const out = path.join(temp, "ocr");
      await command("swiftc", ["-O", "-o", out, path.join(PKG_ROOT, "scripts", "ocr.swift")]);
      return out;
    } });
    return parseOcrJSON((await command(await binary, [image])).out);
  });

  try {
    for (const file of sourceClips(dir)) {
      const transcript = readClipTranscript(dir, file);
      if (transcript.derivedFrom) continue;
      const stem = path.parse(file).name;
      if (Object.hasOwn(clips, stem)) throw new Error(`Multiple source videos use the name ${stem}.`);
      const source = path.join(dir, "_source", file);
      const seconds = await duration(source);
      const words = normalizeWords(transcript);
      const frames = [];
      const image = path.join(temp, "frame.png");
      for (let i = 0; i < 6; i++) {
        const seek = (seconds * (15 + 14 * i) / 100).toFixed(6);
        await media("ffmpeg", ["-y", "-loglevel", "error", "-ss", seek, "-i", source, "-frames:v", "1", "-update", "1", image]);
        try {
          const { lines } = await ocr(image);
          frames.push({ t: Number(seek), texts: captionBandTexts(lines) });
        } catch (error) {
          const reason = noDashes(String(error?.message || error).split("\n")[0]) || "The picture text reader is unavailable";
          clips[stem] = { burned: null, reason };
          break;
        } finally {
          fs.rmSync(image, { force: true });
        }
      }
      if (!Object.hasOwn(clips, stem)) clips[stem] = { ...burnedVerdict(frames, words), frames };
      const burned = clips[stem].burned;
      run.log?.(`${file}: ${burned === null ? "could not check for existing captions" : burned ? "burned captions detected" : "no burned captions detected"}.`);
    }
    const report = { clips: { ...clips } };
    writeJSON(path.join(dir, "detect.json"), report);
    return report;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

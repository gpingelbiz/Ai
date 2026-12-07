import { constants, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { noDashes } from "../text.mjs";
import { run as execute, VIDEO_EXTS } from "../util.mjs";

const fileExists = async (file) => {
  try { return (await fs.stat(file)).isFile(); }
  catch (error) { if (["ENOENT", "ENOTDIR"].includes(error.code)) return false; throw error; }
};

function localPath(target, dir, home) {
  if (target.startsWith("~/")) return path.join(home, target.slice(2));
  return path.resolve(dir, target);
}

async function sourceLine(line, dir, home) {
  // Angle brackets, a tab, or quotes keep names and paths with spaces unambiguous.
  let parts = line.match(/^(.+?)\s+<(.+)>$/) || line.match(/^(.+?)\t+(.+)$/) ||
    line.match(/^(.+?)\s+"([^"]+)"$/) || line.match(/^(.+?)\s+'([^']+)'$/);
  if (!parts) {
    // For a plain line, look for an existing local target before interpreting the last token as an ID.
    for (const gap of line.matchAll(/\s+/g)) {
      const target = line.slice(gap.index + gap[0].length);
      if (await fileExists(localPath(target, dir, home))) {
        parts = [line, line.slice(0, gap.index), target];
        break;
      }
    }
    parts ||= line.match(/^(.+?)\s+(\S+)$/);
  }
  if (!parts) throw new Error("Expected a clip name followed by a Drive file ID or local path");
  const [, rawName, rawTarget] = parts;
  const name = rawName.trim(), target = rawTarget.trim();
  const extension = path.extname(name);
  const stem = VIDEO_EXTS.has(extension.toLowerCase()) ? name.slice(0, -extension.length) : name;
  if (!stem || stem === "." || stem === ".." || /[/\\\0]/.test(stem) || !target) {
    throw new Error("Invalid clip name or source");
  }
  return { name, target, stem, extension: stem === name ? null : extension };
}

export async function sourceClips(dir) {
  const folder = path.join(dir, "_source");
  if (!(await fs.lstat(folder)).isDirectory()) throw new Error("Expected a local _source folder");
  const clips = [];
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || !VIDEO_EXTS.has(path.extname(entry.name).toLowerCase())) continue;
    if ((entry.isFile() || entry.isSymbolicLink()) && await fileExists(path.join(folder, entry.name))) clips.push(entry.name);
  }
  return clips.sort();
}

async function findFFprobe(env, searchPath) {
  if (env.REEL_FFPROBE) return path.resolve(env.REEL_FFPROBE);
  const dirs = [
    env.REEL_RUNTIME && path.join(env.REEL_RUNTIME, "bin"), path.dirname(process.execPath),
    "/opt/homebrew/bin", "/usr/local/bin", ...(searchPath || "").split(path.delimiter),
  ];
  for (const dir of dirs.filter(Boolean)) {
    const bin = path.resolve(dir, "ffprobe");
    try { await fs.access(bin, constants.X_OK); return bin; } catch {}
  }
  throw new Error("Cannot find ffprobe. Install the Reel Editor runtime or set REEL_FFPROBE");
}

async function probeVideo(file, run, deps) {
  if (deps.probe) return deps.probe(file);
  const bin = await findFFprobe(run.env, deps.env?.PATH ?? process.env.PATH);
  const { out } = await (deps.exec || execute)(bin, [
    "-v", "error", "-select_streams", "V", "-show_entries", "stream=codec_type", "-of", "json", file,
  ], { cwd: run.dir, env: deps.commandEnv || run.env, capture: true });
  return JSON.parse(out).streams?.some((stream) => stream.codec_type === "video");
}

async function download(row, run, deps) {
  const url = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(row.target)}&export=download&confirm=t`;
  const response = await (deps.fetch || globalThis.fetch)(url);
  const type = response.headers.get("content-type") || "";
  if (!response.ok || /(?:text\/html|application\/xhtml\+xml)/i.test(type) || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const folder = path.join(run.dir, "_source");
  const temp = await fs.mkdtemp(path.join(folder, ".download-"));
  try {
    const staged = path.join(temp, "clip");
    await pipeline(response.body, createWriteStream(staged));
    if (!(await probeVideo(staged, run, deps))) return null;
    const file = row.stem + (row.extension || ".mp4");
    await fs.rename(staged, path.join(folder, file));
    return file;
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

export async function fetch(run, deps = {}) {
  const { dir, progress } = run;
  const clips = new Map((await sourceClips(dir)).map((file) => [path.parse(file).name, file]));
  const sources = path.join(dir, "sources.txt");
  let lines = [];
  try {
    if (!(await fs.lstat(sources)).isFile()) throw new Error("Expected a local sources.txt file");
    lines = (await fs.readFile(sources, "utf8")).split(/\r?\n/);
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  progress.sources = [];
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let row;
    try { row = await sourceLine(line, dir, deps.home ?? os.homedir()); }
    catch (error) {
      progress.sources.push({ line: index + 1, status: "unavailable", reason: error.message });
      continue;
    }
    const entry = { name: row.name, status: "unavailable" };
    progress.sources.push(entry);
    try {
      const local = localPath(row.target, dir, deps.home ?? os.homedir());
      if (clips.has(row.stem)) entry.file = clips.get(row.stem);
      else if (await fileExists(local)) {
        const ext = path.extname(local);
        if (!VIDEO_EXTS.has(ext.toLowerCase())) throw new Error("Unsupported local video extension");
        const file = row.stem + ext;
        await fs.symlink(local, path.join(dir, "_source", file));
        entry.file = file;
      } else if (/^[\w-]+$/.test(row.target)) {
        entry.status = "needs browser download";
        entry.file = await download(row, run, deps) || undefined;
      } else {
        throw new Error("Local video not found");
      }
      if (entry.file) {
        entry.status = "ready";
        clips.set(row.stem, entry.file);
      }
    } catch (error) {
      entry.reason = noDashes(error.message);
    }
    if (entry.status !== "ready") run.log(`${row.name}: ${entry.status}`);
  }
  if (!clips.size) {
    const pending = progress.sources.filter(({ status }) => status === "needs browser download");
    const hint = pending.length ? ` Needs browser download: ${pending.map(({ name }) => name).join(", ")}. Add these videos to _source.` : "";
    throw new Error(`No usable clips in _source. Check sources.txt.${hint}`);
  }
}

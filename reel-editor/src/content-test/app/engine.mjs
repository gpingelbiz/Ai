import { spawn as spawnProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { hasClaude } from "../../claude.mjs";
import { nativeTool } from "../../native-tool.mjs";
import { driveRoot } from "../../studio-host.mjs";
import { noDashes } from "../../text.mjs";
import { PKG_ROOT, run as execute } from "../../util.mjs";
import { applyEdits as saveEdits } from "../edits.mjs";
import { pickJobs } from "../render.mjs";
import { contentTestMain, readJob } from "../run.mjs";

const STEPS = ["fetch", "transcribe", "detect", "pick", "write", "review", "render", "package"];
const VIDEO = /\.(mp4|mov|m4v)$/i;
const RUN_ID = /^\d{4}-\d{2}-\d{2} [1-9]\d*$/;
const segment = (name) => name && name !== "." && name !== ".." && !/[/\\\p{Cc}]/u.test(name);
const missing = (message = "That run could not be found.") => Object.assign(new Error(message), { code: "NOT_FOUND" });
const busy = () => Object.assign(new Error("This run is already working."), { code: "BUSY" });
const notOnDisk = (error) => ["ENOENT", "ENOTDIR"].includes(error.code);
async function optional(read, fallback = null) {
  try { return await read(); }
  catch (error) { if (notOnDisk(error)) return fallback; throw error; }
}
const json = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
const rows = (data, key) => Array.isArray(data) ? data : data?.[key] ?? [];
const dateLabel = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map((number) => String(number).padStart(2, "0")).join("-");

// Reject links to other layouts even when the target happens to be inside the run.
async function localFile(dir, relative) {
  const file = path.join(dir, relative);
  if (!(await optional(() => fs.lstat(file)))?.isFile()) return null;
  const real = await optional(() => fs.realpath(file));
  return real === path.join(await fs.realpath(dir), relative) ? real : null;
}

async function localJSON(dir, relative) {
  const file = await localFile(dir, relative);
  return file ? optional(() => json(file)) : null;
}

async function entries(dir) {
  if (!(await optional(() => fs.lstat(dir)))?.isDirectory()) return [];
  return optional(() => fs.readdir(dir, { withFileTypes: true }), []);
}

function clipName(file, used) {
  const ext = path.extname(file);
  const stem = path.basename(file, ext).replace(/[\\\p{Cc}]/gu, " ").trim().replace(/^[.#\s]+/, "") || "Clip";
  let unique = stem;
  for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${stem} ${n}`;
  used.add(unique.toLowerCase());
  return unique + ext;
}

async function gather(inputs, requireFolder = false) {
  const result = new Set();
  async function video(file) {
    if (VIDEO.test(file) && !/[\p{Cc}]/u.test(file) && file === file.trimEnd() &&
        (await optional(() => fs.stat(file)))?.isFile()) result.add(file);
  }
  for (const input of inputs) {
    if (typeof input !== "string" || !input.trim() || /[\p{Cc}]/u.test(input)) continue;
    const file = path.resolve(input);
    const info = await optional(() => fs.stat(file));
    if (info?.isDirectory()) {
      const names = await fs.readdir(file);
      for (const name of names.sort()) if (!name.startsWith(".")) await video(path.join(file, name));
    } else if (!requireFolder && info?.isFile()) await video(file);
  }
  return [...result];
}

async function lastPercent(dir, key) {
  const file = await localFile(dir, path.join("work", `${key}.log`));
  const handle = file && await optional(() => fs.open(file));
  if (!handle) return null;
  try {
    const { size } = await handle.stat();
    const buf = Buffer.alloc(Math.min(size, 4096));
    const { bytesRead } = await handle.read(buf, 0, buf.length, size - buf.length);
    for (const line of buf.toString("utf8", 0, bytesRead).split(/\r?\n/).reverse()) {
      if (!line.startsWith("@hf-progress ")) continue;
      try {
        const { pct } = JSON.parse(line.slice("@hf-progress ".length));
        if (Number.isFinite(pct) && pct >= 0 && pct <= 100) return pct;
      } catch {} // A progress line may still be getting written.
    }
    return null;
  } finally { await handle.close(); }
}

const diagnostic = (text, fallback) => typeof text === "string" &&
  !/(?:\b[a-z][\w+.-]*:\/\/|(?:^|[\s"'(:])\/[^/\s]+\/)/i.test(text) ? noDashes(text) : fallback;

export function createEngine({ root, deps = {} }) {
  root = path.resolve(root);
  const home = deps.home ?? (deps.homedir ?? os.homedir)();
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const exec = deps.exec ?? execute;
  const spawn = deps.spawn ?? spawnProcess;
  const pending = new Map(), changing = new Set();

  async function runDir(id) {
    if (typeof id !== "string" || !RUN_ID.test(id)) return null;
    const dir = path.join(root, id);
    if (!(await optional(() => fs.lstat(dir)))?.isDirectory() || !await localFile(dir, "progress.json")) return null;
    return dir;
  }

  function jobAt(dir) {
    const job = (deps.readJob ?? readJob)(dir, { kill: deps.kill });
    return job?.running ? job : pending.get(dir) ?? job;
  }

  function summary(dir, progress, job, picks, created) {
    const id = path.basename(dir);
    const done = STEPS.filter((step) => Object.hasOwn(progress.steps ?? {}, step));
    const active = job?.running ? (job.args?.from ?? STEPS.find((key) => !done.includes(key))) : null;
    const step = progress.error?.step ?? active ?? done.at(-1) ?? null;
    return { id, name: progress.name ?? "My Reels", created: progress.created ?? created, step,
      stopped: progress.stopped ?? null, job, running: job?.running === true, reelCount: rows(picks, "picks").length };
  }

  async function describe(dir) {
    const [progress, picks, info] = await Promise.all([
      localJSON(dir, "progress.json"), localJSON(dir, "picks.json"), optional(() => fs.stat(dir)),
    ]);
    return progress && { ...summary(dir, progress, jobAt(dir), picks, info?.birthtime.toISOString()), progress, picks };
  }

  async function listRuns() {
    const names = await optional(() => fs.readdir(root, { withFileTypes: true }), []);
    const runs = await Promise.all(names.filter((entry) => entry.isDirectory() && RUN_ID.test(entry.name))
      .map(async ({ name }) => {
        const run = await describe(path.join(root, name));
        if (!run) return null;
        const { progress, picks, ...entry } = run;
        return entry;
      }));
    return runs.filter(Boolean).sort((a, b) => String(b.created).localeCompare(String(a.created)) ||
      b.id.localeCompare(a.id, undefined, { numeric: true }));
  }

  async function chooseFolder() {
    try {
      const result = await exec("osascript", ["-e", 'POSIX path of (choose folder with prompt "Choose a folder of clips")'], { capture: true });
      const folder = String(result?.out ?? result?.stdout ?? "").replace(/\r?\n$/, "");
      if (!result?.error && !result?.signal && (result?.code ?? result?.status ?? 0) === 0 && folder.trim()) return folder;
    } catch {}
    throw missing("No folder was chosen.");
  }

  async function brandName() {
    for (const file of ["brand.json", "my-brand.json"]) {
      try {
        const brand = await json(path.join(home, ".reel", file));
        const name = brand?.identity?.name ?? brand?.name;
        if (typeof name === "string" && name.trim()) return name.trim();
      } catch {}
    }
    return "My Reels";
  }

  async function createRun(input) {
    // The HTTP handler passes a folder string, or null when clips will be uploaded.
    if (typeof input === "string" || input === null) input = { folder: input };
    const folder = input?.choose === true ? await chooseFolder() : input?.folder;
    const inputFiles = Array.isArray(input?.files) ? input.files : null;
    const blank = folder === null && !inputFiles;
    const files = blank ? [] : await gather(folder !== undefined ? [folder] : inputFiles ?? [], folder !== undefined);
    if (!blank && !files.length) throw missing("No videos were found. Choose MP4, MOV or M4V clips.");
    const date = new Date(now());
    await fs.mkdir(root, { recursive: true });
    let dir;
    for (let n = 1; ; n++) {
      dir = path.join(root, `${dateLabel(date)} ${n}`);
      try { await fs.mkdir(dir); break; }
      catch (error) { if (error.code !== "EEXIST") throw error; }
    }
    try {
      const name = await brandName();
      const used = new Set();
      const sources = files.map((file) => `${clipName(file, used)} ${file}\n`).join("");
      const progress = await (deps.contentTestMain ?? contentTestMain)(["new", dir, "--mine", "--name", name], { home, log: () => {} });
      await fs.writeFile(path.join(dir, "sources.txt"), sources);
      const created = date.toISOString();
      const updated = path.join(dir, ".progress-app.json");
      await fs.writeFile(updated, JSON.stringify({ ...progress, created }, null, 2) + "\n", { flag: "wx" });
      await fs.rename(updated, path.join(dir, "progress.json"));
      return summary(dir, progress, null, null, created);
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true });
      throw error;
    }
  }

  async function change(id, action) {
    const dir = await runDir(id);
    if (!dir) throw missing();
    if (changing.has(dir) || jobAt(dir)?.running) throw busy();
    changing.add(dir);
    try { return await action(dir); }
    finally { changing.delete(dir); }
  }

  async function addClip(id, name, readable) {
    if (typeof name !== "string" || !segment(name) || !VIDEO.test(name)) throw missing("Choose an MP4, MOV or M4V clip.");
    return change(id, async (dir) => {
      const source = path.join(dir, "_source");
      const list = await localFile(dir, "sources.txt");
      if (!list || !(await optional(() => fs.lstat(source)))?.isDirectory()) throw missing();
      const used = new Set((await fs.readdir(source)).map((file) => path.parse(file).name.toLowerCase()));
      for (const line of (await fs.readFile(list, "utf8")).split("\n")) {
        const saved = /^(.+?\.(?:mp4|mov|m4v)) (?=\/)/i.exec(line)?.[1];
        if (saved) used.add(path.parse(saved).name.toLowerCase());
      }
      const safe = clipName(name, used);
      const file = path.join(source, safe);
      const temp = await fs.mkdtemp(path.join(source, ".upload-"));
      try {
        const staged = path.join(temp, safe);
        await pipeline(readable, createWriteStream(staged, { flags: "wx", mode: 0o600 }));
        await fs.link(staged, file);
        try { await fs.appendFile(list, `${safe} ${file}\n`); }
        catch (error) { await fs.unlink(file); throw error; }
        return { name: safe };
      } finally { await fs.rm(temp, { recursive: true, force: true }); }
    });
  }

  function start(id, args = { straight: false }) {
    return change(id, async (dir) => {
      const extra = args.from ? ["--from", args.from] : [];
      if (args.only !== undefined) {
        const picks = await localJSON(dir, "picks.json");
        if (!Number.isSafeInteger(args.only) || args.only < 1 || args.only > rows(picks, "picks").length) {
          throw missing("That reel could not be found.");
        }
        extra.push("--only", String(args.only));
      }
      const file = path.join(dir, "job.log");
      const info = await optional(() => fs.lstat(file));
      if (info && !info.isFile()) throw new Error("The job log is not a file.");
      const log = await fs.open(file, "a", 0o600);
      let child;
      try {
        child = spawn(deps.execPath ?? process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "content-test", "run", dir, ...extra],
          { cwd: dir, env, detached: true, stdio: ["ignore", log.fd, log.fd] });
        const forget = () => { if (pending.get(dir)?.pid === child.pid) pending.delete(dir); };
        child.once?.("error", forget);
        child.once?.("exit", forget);
        if (!child.pid) throw new Error("Could not start the job.");
        pending.set(dir, { running: true, pid: child.pid, args });
        child.unref();
        // Keeping the Mac awake is best effort. It must not stop a job that already started.
        try {
          const keepAwake = spawn("caffeinate", ["-i", "-w", String(child.pid)], { detached: true, stdio: "ignore" });
          keepAwake.once?.("error", () => {});
          keepAwake.unref();
        } catch {}
        return { started: true, pid: child.pid };
      } finally { await log.close(); }
    });
  }

  async function deliverFiles(dir) {
    return (await entries(path.join(dir, "deliver"))).filter((entry) => entry.isFile() && segment(entry.name))
      .map((entry) => entry.name).sort();
  }

  async function readRun(id) {
    const dir = await runDir(id);
    if (!dir) return null;
    const [run, captions, deliver] = await Promise.all([describe(dir), localJSON(dir, "captions.json"), deliverFiles(dir)]);
    if (!run) return null;
    const jobs = run.picks ? pickJobs(dir) : (await entries(path.join(dir, "work")))
      .filter((entry) => entry.isDirectory() && /^\d+-[\w-]+$/.test(entry.name))
      .map((entry) => ({ key: entry.name }));
    const reels = await Promise.all(jobs.map(async ({ key, name, pick }, index) => {
      const work = path.join("work", key);
      const [status, gate, percent, cover] = await Promise.all([
        localJSON(dir, path.join(work, "status.json")), localJSON(dir, path.join(work, "gate.json")),
        lastPercent(dir, key), localFile(dir, path.join(work, "cover.png")),
      ]);
      if (status?.error) status.error = diagnostic(status.error, "This reel could not finish.");
      if (Array.isArray(gate?.reasons)) gate.reasons = gate.reasons.map((reason) => diagnostic(reason, "This reel needs another look."));
      const preview = status?.state !== "failed";
      return { n: pick?.n ?? (Number(key.split("-", 1)[0]) || index + 1), key, status, gate, percent,
        videoFile: preview && deliver.includes(`${name}.mp4`) ? `deliver/${name}.mp4` : null,
        coverFile: !preview ? null : deliver.includes(`${name} cover.png`) ? `deliver/${name} cover.png` : cover ? `work/${key}/cover.png` : null };
    }));
    if (run.progress.error?.message) run.progress.error.message = diagnostic(run.progress.error.message, "This step could not finish.");
    return { ...run, captions, reels, deliver, problems: run.picks?.problems ?? [] };
  }

  async function reveal(id) {
    const dir = await runDir(id);
    if (!dir) throw missing();
    const target = (await deliverFiles(dir)).length ? path.join(dir, "deliver") : dir;
    try {
      const result = await exec("open", ["-R", target], { quiet: true });
      if (result?.error || result?.signal || (result?.code ?? result?.status ?? 0) !== 0) throw new Error();
    } catch (cause) { throw new Error("Could not show this run in Finder.", { cause }); }
  }

  async function driveFolder() {
    const drive = driveRoot(home);
    return drive && (await optional(() => fs.stat(drive)))?.isDirectory() ? drive : null;
  }

  async function copyToDrive(id) {
    const drive = await driveFolder();
    if (!drive) throw new Error("The Google Drive folder is not available on this Mac.");
    const dir = await runDir(id);
    if (!dir) throw missing();
    const files = await deliverFiles(dir);
    if (!files.length) throw missing("There are no finished files to copy.");
    let dest = drive;
    for (const part of ["Content Tests", id]) {
      dest = path.join(dest, part);
      try { await fs.mkdir(dest); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      if (!(await fs.lstat(dest)).isDirectory()) throw new Error("Could not use the destination folder in Google Drive.");
    }
    const temp = await fs.mkdtemp(path.join(dest, ".copy-"));
    try {
      for (const file of files) {
        const source = await localFile(dir, path.join("deliver", file));
        if (!source) throw missing("A finished file could not be found.");
        await fs.copyFile(source, path.join(temp, file));
      }
      for (const file of files) await fs.rename(path.join(temp, file), path.join(dest, file));
    } finally { await fs.rm(temp, { recursive: true, force: true }); }
    return { files };
  }

  async function mediaPath(id, file) {
    if (typeof file !== "string") return null;
    const parts = file.split("/");
    if (!parts.every(segment) || !(parts.length === 1 || (parts.length === 2 && parts[0] === "deliver") ||
        (parts.length === 3 && parts[0] === "work" && parts[2] === "cover.png"))) return null;
    const dir = await runDir(id);
    return dir ? localFile(dir, parts.length === 1 ? path.join("deliver", file) : file) : null;
  }

  async function state() {
    const [ocr, drive, release, pkg] = await Promise.all([
      Promise.resolve().then(() => (deps.nativeTool ?? nativeTool)("ocr")).catch(() => null), driveFolder(),
      optional(() => json(path.join(PKG_ROOT, "release.json"))), json(path.join(PKG_ROOT, "package.json")),
    ]);
    return { hasClaude: hasClaude({ ...env, HOME: home }, { homedir: () => home }), hasOcr: Boolean(ocr),
      hasDrive: Boolean(drive), root, version: release?.id ?? pkg.version };
  }

  return { state, listRuns, createRun, addClip, readRun, reveal, copyToDrive, chooseFolder, mediaPath,
    startRun: (id) => start(id), render: (id) => start(id, { from: "render", straight: false }),
    renderOne: async (id, n) => {
      if (!Number.isSafeInteger(n) || n < 1) throw missing("That reel could not be found.");
      return start(id, { from: "render", straight: false, only: n });
    },
    applyEdits: (id, body) => change(id, (dir) => (deps.applyEdits ?? saveEdits)(dir, body, { home, env })),
  };
}

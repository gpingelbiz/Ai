import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { noDashes } from "../text.mjs";
import { PKG_ROOT, readJSON, sha1, slug, writeJSON } from "../util.mjs";

// Older picks may store the caption decision as a mode. Explicit null means it is unknown.
const burnedMode = (pick) => pick?.burned === undefined
  ? ((pick?.mode ?? pick?.type) === "burned" ? true : undefined)
  : pick.burned;

export function editArgs(pick, { hookPosition = 0.05, broll = false } = {}) {
  const { src, dir, hook } = pick;
  const base = ["edit", src, "--out", dir];
  const title = ["--hook", noDashes(hook)];
  if (burnedMode(pick) === true) {
    return [...base, "--no-captions", "--no-cuts", "--no-broll", "--no-graphics", "--no-premise", "--no-slams",
      "--hook-position", String(hookPosition), ...title];
  }
  return [...base, ...title, ...(broll ? [] : ["--no-broll"])];
}

/** Keep both input paths and output paths inside the run, including through existing directory links. */
export function runPath(dir, ...parts) {
  const file = path.resolve(dir, ...parts);
  const relative = path.relative(dir, file);
  const outside = (p) => p === ".." || p.startsWith(`..${path.sep}`) || path.isAbsolute(p);
  if (outside(relative)) throw new Error("Path is outside the run folder");
  const root = fs.realpathSync(dir);
  let current = dir;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const info = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!info) break;
    if (info.isSymbolicLink() && outside(path.relative(root, fs.realpathSync(current)))) {
      throw new Error("Link points outside the run folder");
    }
  }
  return file;
}

/** Share work and delivery naming between rendering and packaging. Pick order defines reel numbers. */
export function pickJobs(dir) {
  const data = readJSON(runPath(dir, "picks.json"));
  const picks = Array.isArray(data) ? data : data?.picks;
  if (!Array.isArray(picks)) throw new Error("picks.json must contain a list of picks");
  return picks.map((pick, i) => {
    const number = String(i + 1).padStart(2, "0");
    const title = noDashes(pick?.title).replace(/[\p{Dash_Punctuation}\\/\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim();
    return { pick, key: `${number}-${slug(pick?.title ?? "")}`, name: `${number} ${title || "Reel"}` };
  });
}

// The installer puts tools in REEL_RUNTIME/bin and adds that directory to PATH. Dev installs may use Homebrew.
function ffmpegPath(env, cwd) {
  if (env.REEL_RUNTIME) return path.resolve(cwd, env.REEL_RUNTIME, "bin", "ffmpeg");
  for (const dir of (env.PATH || "").split(path.delimiter).filter(Boolean)) {
    const file = path.resolve(cwd, dir, "ffmpeg");
    try { if (fs.statSync(file).isFile()) { fs.accessSync(file, fs.constants.X_OK); return file; } } catch {}
  }
  throw new Error("The editor could not find ffmpeg in its runtime or PATH");
}

function execLocal(cmd, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, options);
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
}

async function execLogged(exec, cmd, args, { cwd, env, logFile, action }) {
  const fd = fs.openSync(logFile, "a", 0o600);
  try {
    const result = await exec(cmd, args, { cwd, env, stdio: ["ignore", fd, fd] });
    // Also accept captured output from injected executors.
    for (const output of [result?.out ?? result?.stdout, result?.err ?? result?.stderr]) {
      if (output?.length) fs.writeSync(fd, `${output}\n`);
    }
    const status = result?.code ?? result?.status ?? 0;
    if (result?.signal || status !== 0) throw new Error(`${action} exited with ${result?.signal || status}`);
  } finally { fs.closeSync(fd); }
}

function logGate(log) {
  let passed = false, held = false;
  const reasons = new Set();
  function add(value) {
    for (const reason of value.split(/;\s*/).map(noDashes).filter(Boolean)) reasons.add(reason);
  }
  for (const line of log.split(/\r?\n/)) {
    const message = line.trim().replace(/^\[reel\]\s*(?:warning:\s*)?/i, "");
    const gate = message.match(/^master gate:\s*(HELD|ok|PASS)\b(?:\s*\((.*?)\))?(?:, fixed:.*)?$/i);
    const masterFail = message.match(/^MASTER CHECK FAILED:\s*(.*)$/i);
    const preflight = message.match(/^preflight:\s*(\d+ fails?(?:,\s*\d+ warnings?)?|\d+ warnings?|FAILED|ok)(?::\s*(.*))?$/i);
    if (gate?.[1].toUpperCase() === "HELD") {
      held = true;
      add(gate[2] || "Master gate held the reel");
    } else if (gate || preflight?.[1].toLowerCase() === "ok") {
      passed = true;
    } else if (masterFail || preflight) {
      const failed = masterFail || /fail/i.test(preflight[1]);
      if (failed) held = true;
      add(masterFail?.[1] || preflight?.[2] || (failed ? "Preflight failed" : "Preflight flagged warnings"));
    }
  }
  return { verdict: held ? "HELD" : passed ? "PASS" : "unknown", reasons: [...reasons] };
}

function findRender(dir, key, src) {
  const folder = runPath(dir, "work", key, "renders");
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error("Edit did not produce a render");
  const preferred = `${slug(path.basename(src, path.extname(src)))}.mp4`;
  const names = fs.readdirSync(folder, { withFileTypes: true })
    .filter((f) => f.isFile() && /^(?!\.).+\.mp4$/i.test(f.name) && !/\.(?:failed|loud)\.mp4$/i.test(f.name))
    .map((f) => f.name).sort();
  if (!names.length) throw new Error("Edit did not produce a render");
  return path.join(folder, names.includes(preferred) ? preferred : names[0]);
}

const localFile = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile();
const renderError = (error) => noDashes(String(error?.message || error).split("\n")[0]) || "The reel could not be rendered";

function cachedRender(out, hash) {
  const status = path.join(out, "status.json");
  if (!localFile(status) || !localFile(path.join(out, "final.mp4"))) return false;
  try {
    const saved = readJSON(status);
    return saved?.state === "done" && saved.hash === hash;
  } catch (error) {
    if (error instanceof SyntaxError || error.code === "ENOENT") return false;
    throw error;
  }
}

export async function render(run, deps = {}) {
  const dir = path.resolve(run.dir), exec = deps.exec || execLocal;
  const env = { ...process.env, ...run.env };
  const { hookPosition = 0.05, broll = false } = run.config || {};
  const { only, now = () => new Date() } = deps;
  let jobs = pickJobs(dir);
  if (only !== undefined) {
    if (!Number.isSafeInteger(only) || only < 1 || only > jobs.length) throw new Error("There is no reel with that number");
    jobs = [jobs[only - 1]];
  }
  const work = runPath(dir, "work");
  if (fs.lstatSync(work, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("The work folder cannot be a link");
  const queued = [];
  let rendered = 0;
  for (const { pick, key, name } of jobs) {
    // The picker writes `file`. Older or hand-edited picks may use src or source.
    const source = pick?.src ?? pick?.source ?? pick?.file;
    const hash = sha1(JSON.stringify({
      file: source, start: pick?.start, end: pick?.end, hook: pick?.hook, title: pick?.title,
      burned: burnedMode(pick), hookPosition, broll,
    }));
    try {
      const out = runPath(dir, "work", key);
      const info = fs.lstatSync(out, { throwIfNoEntry: false });
      if (only === undefined && info?.isDirectory() && cachedRender(out, hash)) {
        rendered++;
        continue;
      }
      // Clear stale editor outputs without following any links among the old files.
      fs.rmSync(out, { recursive: true, force: true });
      fs.mkdirSync(out, { recursive: true });
      const statusFile = runPath(dir, "work", key, "status.json");
      const status = { state: "queued", hash, startedAt: null, finishedAt: null, error: null };
      writeJSON(statusFile, status);
      queued.push({ pick, key, name, source, out, statusFile, status });
    } catch (error) {
      run.log?.(`${name} could not render. ${renderError(error)}`);
    }
  }
  for (const { pick, key, name, source, out, statusFile, status } of queued) {
    let logFile, final, failure, log = "";
    try {
      status.state = "rendering";
      status.startedAt = now().toISOString();
      writeJSON(statusFile, status);
      const logPath = runPath(dir, "work", `${key}.log`);
      fs.rmSync(logPath, { force: true });
      fs.writeFileSync(logPath, "", { flag: "wx", mode: 0o600 });
      logFile = logPath;
      final = runPath(dir, "work", key, "final.mp4");
      if (typeof source !== "string" || !source.trim()) throw new Error("Pick is missing a source clip");
      // Source clips are inputs only, so a _source entry may link to the coach's original footage elsewhere.
      const src = path.basename(source) === source ? path.join(dir, "_source", source) : runPath(dir, source);
      await execLogged(exec, process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"),
        ...editArgs({ ...pick, src, dir: out }, { hookPosition, broll })], { cwd: dir, env, logFile, action: "Edit" });
      log = fs.readFileSync(logFile, "utf8");
      const file = findRender(dir, key, src);
      const end = log.match(/\bend-at\s+(\d+(?:\.\d+)?|\.\d+)(?=\s|[.,;)]|$)/)?.[1];
      if (Number(end) > 0) {
        await execLogged(exec, ffmpegPath(env, dir), ["-v", "error", "-y", "-i", file, "-t", end,
          "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-c:a", "aac", "-b:a", "192k",
          "-movflags", "+faststart", final], { cwd: dir, env, logFile, action: "Trim" });
      } else fs.copyFileSync(file, final);
      if (!localFile(final) || !fs.statSync(final).size) throw new Error("Render produced no final video");
    } catch (error) {
      failure = renderError(error);
      if (final && localFile(final)) fs.rmSync(final, { force: true });
      if (logFile && !log) log = fs.readFileSync(logFile, "utf8");
    }
    const gate = logGate(log);
    if (failure) {
      gate.verdict = "HELD";
      gate.reasons.push(failure);
    }
    writeJSON(runPath(dir, "work", key, "gate.json"), gate);
    writeJSON(statusFile, { ...status, state: failure ? "failed" : "done", finishedAt: now().toISOString(), error: failure ?? null });
    if (!failure) rendered++;
    run.log?.(failure ? `${name} could not render. ${failure}` : `${name} rendered. Gate ${gate.verdict}.`);
  }
  if (!rendered) throw new Error("No reels rendered. Check the edit logs and gate reports in work.");
}

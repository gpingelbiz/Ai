import { once } from "node:events";
import { closeSync, constants, fstatSync, lstatSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { readReleaseManifest } from "../release.mjs";
import { noDashes } from "../text.mjs";
import { PKG_ROOT, readJSON, run as execute, writeJSON } from "../util.mjs";
import { loadConfig } from "./config.mjs";
import { fetch, sourceClips } from "./fetch.mjs";
import { startServer } from "./serve.mjs";
import { verifyUpload } from "./verify-upload.mjs";

const USAGE = `Usage
  reel content-test new <dir> [--name "Full Name"] [--brand <brand.json>] [--client-env <client.env>] [--mine]
  reel content-test run <dir> [--from <step>] [--straight] [--only <reel number>]
  reel content-test status <dir>
  reel content-test serve <dir> [--port 8765]
  reel content-test verify-upload <dir> --listing <json>
  reel content-test app
  reel content-test install-app

Steps in order: fetch, transcribe, detect, pick, write, review, render, package.
Review stops the run. Use run <dir> --from render to continue after review.
Use --only with --from render to render one reel and package the run.
`;

const STEPS = Object.freeze({
  fetch,
  transcribe,
  detect: ["burned.mjs", "detect"],
  pick: ["pick.mjs", "pick"],
  write: ["captions.mjs", "write"],
  review: ["docs.mjs", "review"],
  render: ["render.mjs", "render"],
  package: ["package.mjs", "packageRun"],
});
const ORDER = Object.keys(STEPS);
const FOLDERS = ["_source", "transcripts", "work", "captions", "deliver"];
const help = { type: "boolean", short: "h" };
const string = { type: "string" };
const flag = { type: "boolean" };
const OPTIONS = new Map([
  ["new", { name: string, brand: string, "client-env": string, mine: flag }],
  ["run", { from: string, straight: flag, only: string }],
  ["status", {}],
  ["serve", { port: string }],
  ["verify-upload", { listing: string }],
]);
const APP_COMMANDS = new Map([
  ["app", ["./app/main.mjs", "appMain"]],
  ["install-app", ["./app/launcher.mjs", "installApp"]],
]);

async function stat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function folder(dir) {
  await fs.mkdir(dir, { recursive: true });
  if (!(await fs.lstat(dir)).isDirectory()) throw new Error(`Expected a local folder at ${dir}`);
}

async function readObject(file, optional = false) {
  const info = await stat(file);
  if (!info && optional) return null;
  if (!info?.isFile()) throw new Error(`Expected a JSON file at ${file}`);
  const obj = JSON.parse(await fs.readFile(file, "utf8"));
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error(`Expected a JSON object at ${file}`);
  return obj;
}

async function newRun(dir, opts, home, log) {
  if (opts.mine && opts["client-env"] !== undefined) throw new Error("Choose either --mine or --client-env");
  const progressFile = path.join(dir, "progress.json");
  if (await stat(progressFile)) throw new Error(`A content test already exists at ${dir}`);
  const inputBrand = opts.brand != null ? path.resolve(opts.brand) : null;
  const brand = inputBrand ? JSON.parse(await fs.readFile(inputBrand, "utf8")) : null;
  if (inputBrand && (!brand || typeof brand !== "object" || Array.isArray(brand))) throw new Error("Brand must be a JSON object");
  const progress = { name: opts.name || brand?.identity?.name || brand?.name || path.basename(dir), mode: opts.mine ? "mine" : "prospect", steps: {} };
  if (opts["client-env"] != null) {
    progress.clientEnv = path.resolve(opts["client-env"]);
    if (!(await fs.stat(progress.clientEnv)).isFile()) throw new Error("Client environment must be a file");
  }
  if (opts.mine) {
    const envFile = path.join(home, ".reel", "env.sh");
    if (await stat(envFile)) progress.envFile = envFile;
  }
  await folder(dir);
  for (const name of FOLDERS) await folder(path.join(dir, name));
  if (inputBrand && inputBrand !== path.join(dir, "brand.json")) {
    await fs.copyFile(inputBrand, path.join(dir, "brand.json"), constants.COPYFILE_EXCL);
  }
  const sources = path.join(dir, "sources.txt");
  if (!await stat(sources)) await fs.writeFile(sources, "", { flag: "wx" });
  await fs.writeFile(progressFile, JSON.stringify(progress, null, 2) + "\n", { flag: "wx" });
  log(dir);
  return progress;
}

const reelVars = (env) => Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith("REEL_")));
const toolVar = /^REEL_(?:RUNTIME|RELEASE|PYTHON|DEEPFILTER|BROWSER_PATH|CHROME|CLOUDFLARED|FFPROBE|FFMPEG|CLAUDE_BIN|CODEX_BIN|WHISPER_CLI|WHISPER_CPP_MODEL|NATIVE_HELPERS|SW_ENCODE|SW_RENDER|CLIENT_MODE|SKIP_ENV_LOCAL)$/;

async function runtimePath(env, home) {
  if (env.REEL_RUNTIME) return env.REEL_RUNTIME;
  const share = path.join(home, ".local", "share", "reel-editor");
  const manifest = readReleaseManifest(path.join(PKG_ROOT, "release.json")) ||
    readReleaseManifest(path.join(share, "current", "release.json"));
  const id = manifest?.runtime.id;
  if (id && /^[\w.-]+$/.test(id) && id !== "." && id !== "..") {
    const runtime = path.join(share, "runtime", id);
    if ((await stat(path.join(runtime, "bin")))?.isDirectory()) return runtime;
  }
  return null;
}

async function runEnvironment(dir, progress, base, home, exec) {
  let shell = base;
  if (progress.mode === "mine") {
    const file = progress.envFile || path.join(home, ".reel", "env.sh");
    if (await stat(file)) {
      // env.sh is the installed shell setup and may select a runtime or load provider keys.
      const { out } = await exec("/bin/bash", ["-c",
        'set -a; . "$1" >&2; exec "$2" -p "JSON.stringify(process.env)"',
        "content-test", file, process.execPath,
      ], { cwd: dir, env: base, capture: true });
      shell = JSON.parse(out);
    }
  }
  let env = reelVars(shell);
  if (progress.mode !== "mine") {
    env = {
      ...Object.fromEntries(Object.entries(env).filter(([name]) => toolVar.test(name))),
      REEL_CLIENT: progress.name || "Prospect",
      REEL_PRESET: "clean",
      REEL_DICTIONARY: path.join(dir, "dictionary.json"),
    };
    if (progress.clientEnv) {
      const text = await fs.readFile(progress.clientEnv, "utf8");
      const parsed = parseEnv(text);
      // The client writer escapes apostrophes as alternating shell quotes. Read those values without sourcing the file.
      for (const line of text.split(/\r?\n/)) {
        const entry = line.match(/^(?:export\s+)?(REEL_\w+)='(.*)'\s*$/);
        if (entry) parsed[entry[1]] = entry[2].replaceAll("'\\''", "'");
      }
      Object.assign(env, reelVars(parsed));
      env.REEL_PRESET ||= "clean";
      env.REEL_DICTIONARY ||= path.join(dir, "dictionary.json");
    }
  }
  const runtime = await runtimePath(env, home);
  if (runtime) env.REEL_RUNTIME = runtime;
  const commandEnv = {
    ...shell,
    // The repo process helper merges with process.env. Blank out any operator settings kept out of this run.
    ...Object.fromEntries(Object.keys(reelVars(process.env)).map((name) => [name, ""])),
    ...env,
  };
  if (runtime) {
    commandEnv.PATH = [path.join(runtime, "bin"), shell.PATH].filter(Boolean).join(path.delimiter);
    const python = path.join(runtime, "venv", "bin", "python");
    if (!env.REEL_PYTHON && await stat(python)) env.REEL_PYTHON = commandEnv.REEL_PYTHON = python;
  }
  return { env, commandEnv };
}

async function transcribe(run, deps = {}) {
  const dir = path.join(run.dir, "transcripts");
  await folder(dir);
  const files = await sourceClips(run.dir);
  if (!files.length) throw new Error("No usable clips in _source");
  const stems = files.map((file) => path.parse(file).name);
  if (new Set(stems).size !== files.length) throw new Error("Clips in _source must have distinct names before the extension");
  for (const [index, file] of files.entries()) {
    const out = path.join(dir, stems[index] + ".json");
    const saved = await stat(out);
    if (saved?.isFile()) continue;
    if (saved) throw new Error(`Expected a local transcript file at ${out}`);
    try {
      const result = await (deps.exec || execute)(process.execPath, [
        path.join(PKG_ROOT, "bin", "reel.mjs"), "transcribe", path.join(run.dir, "_source", file), "-o", out,
      ], { cwd: run.dir, env: { ...(deps.commandEnv || run.env), TMPDIR: dir } });
      if (result?.code) throw new Error(`Transcription exited ${result.code} for ${file}`);
      if (!(await stat(out))?.isFile()) throw new Error(`No transcript was written for ${file}`);
    } catch (error) {
      if ((await stat(out))?.isFile()) await fs.unlink(out);
      throw error;
    }
  }
}

async function loadFunction([file, key], missing) {
  const url = new URL(file, import.meta.url);
  let mod;
  try { mod = await import(url); }
  catch (error) {
    if (error.code === "ERR_MODULE_NOT_FOUND" && error.url === url.href) throw new Error(missing);
    throw error;
  }
  if (typeof mod[key] !== "function") throw new Error(`Module ${file} does not export ${key}`);
  return mod[key];
}

async function stepFunction(step, overrides) {
  if (overrides && Object.hasOwn(overrides, step)) return overrides[step];
  const spec = STEPS[step];
  return typeof spec === "function" ? spec : loadFunction(spec, `Missing step module ${spec[0]}`);
}

const alreadyWorking = "A run is already working on this folder";
const lockStat = (file) => lstatSync(file, { throwIfNoEntry: false });
const sameFile = (a, b) => b && a.dev === b.dev && a.ino === b.ino && a.birthtimeMs === b.birthtimeMs;

function lockOwner(file) {
  if (!lockStat(file)?.isFile()) return null;
  try {
    const job = readJSON(file);
    return Number.isSafeInteger(job?.pid) && job.pid > 0 ? job : null;
  } catch (error) {
    // Another process might have just created the lock and not finished writing it yet.
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

function pidAlive(pid, kill) {
  try { kill(pid, 0); }
  catch (error) {
    if (error.code === "ESRCH") return false;
    // A process we cannot signal still owns its lock.
    if (error.code !== "EPERM") throw error;
  }
  return true;
}

export function readJob(dir, { kill = process.kill } = {}) {
  const owner = lockOwner(path.join(dir, "run.lock"));
  return owner && { running: pidAlive(owner.pid, kill), pid: owner.pid, args: owner.args };
}

function takeLock(file, job, kill) {
  for (;;) {
    let fd;
    try { fd = openSync(file, "wx", 0o600); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      const stale = lockStat(file);
      if (!stale) continue;
      const owner = lockOwner(file);
      if (!sameFile(stale, lockStat(file))) continue;
      if (!owner || pidAlive(owner.pid, kill)) throw new Error(alreadyWorking);
      // Serialize stale takeovers so two readers cannot both unlink a replacement lock.
      const releaseRecovery = takeLock(path.join(path.dirname(file), `.run-lock-recovery-${stale.ino}`), job, kill);
      try {
        if (sameFile(stale, lockStat(file))) unlinkSync(file);
      } finally { releaseRecovery(); }
      continue;
    }
    const identity = fstatSync(fd);
    const release = () => {
      if (!sameFile(identity, lockStat(file))) return;
      try { unlinkSync(file); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
    };
    try {
      writeFileSync(fd, JSON.stringify(job) + "\n");
    } catch (error) {
      release();
      throw error;
    } finally { closeSync(fd); }
    return release;
  }
}

async function runLocked(dir, file, progress, { from, straight, only }, deps) {
  progress.steps ??= {};
  if (typeof progress.steps !== "object" || Array.isArray(progress.steps)) throw new Error("Invalid progress steps");
  const log = deps.log || console.log;
  const reviewPath = path.join(dir, "REVIEW.html");
  if (progress.stopped === "review" && !from && !straight) {
    log(reviewPath);
    return progress;
  }
  const home = deps.home ?? os.homedir(), base = deps.env ?? process.env;
  const config = await loadConfig({ env: base, home });
  const brand = await readObject(path.join(dir, "brand.json"), true);
  const { env, commandEnv } = await runEnvironment(dir, progress, base, home, deps.exec || execute);
  const run = { dir, progress, config, brand, env, log };
  const steps = from ? ORDER.slice(ORDER.indexOf(from)) : ORDER;
  if (from || progress.stopped || progress.error) {
    if (from) for (const step of steps) delete progress.steps[step];
    delete progress.stopped;
    delete progress.error;
    writeJSON(file, progress);
  }
  for (const step of steps) {
    if (Object.hasOwn(progress.steps, step)) continue;
    try {
      const fn = await stepFunction(step, deps.steps);
      await fn(run, { ...deps, commandEnv, ...(step === "render" ? { only } : {}) });
    } catch (error) {
      const message = `Content test ${step} failed: ${noDashes(error.message)}`;
      progress.error = { step, message };
      writeJSON(file, progress);
      throw new Error(message, { cause: error });
    }
    progress.steps[step] = { finishedAt: (deps.now || (() => new Date()))().toISOString() };
    if (step === "review" && !straight) progress.stopped = "review";
    writeJSON(file, progress);
    if (progress.stopped === "review") {
      log(reviewPath);
      break;
    }
  }
  return progress;
}

export async function runSteps(dir, { from, straight = false, only } = {}, deps = {}) {
  if (only !== undefined) {
    if (from !== "render") throw new Error("Use --only with --from render");
    if (typeof only === "string" && /^\d+$/.test(only)) only = Number(only);
    if (!Number.isSafeInteger(only) || only < 1) throw new Error("Give a positive whole reel number for --only");
  }
  if (from != null && !ORDER.includes(from)) throw new Error(`Unknown content test step ${from}`);
  const file = path.join(dir, "progress.json");
  const args = { ...(from != null ? { from } : {}), straight, ...(only !== undefined ? { only } : {}) };
  const job = { pid: deps.pid ?? process.pid, args, startedAt: (deps.now || (() => new Date()))().toISOString() };
  const release = takeLock(path.join(dir, "run.lock"), job, deps.kill ?? process.kill);
  let progress;
  try {
    progress = await readObject(file);
    progress.job = job;
    writeJSON(file, progress);
    return await runLocked(dir, file, progress, args, deps);
  } finally {
    try {
      if (progress) {
        delete progress.job;
        writeJSON(file, progress);
      }
    } finally { release(); }
  }
}

export async function contentTestMain(argv, deps = {}) {
  const [command, ...args] = argv;
  const log = deps.log || console.log;
  if (!command || ["help", "--help", "-h"].includes(command)) return log(USAGE);
  if (APP_COMMANDS.has(command)) {
    const main = await loadFunction(APP_COMMANDS.get(command), "The desktop app is not available in this installation");
    return main(args, deps);
  }
  if (!OPTIONS.has(command)) throw new Error(`Unknown content test command ${command}. See reel content-test --help`);
  const { values, positionals } = parseArgs({
    args, options: { ...OPTIONS.get(command), help }, allowPositionals: true,
  });
  if (values.help) return log(USAGE);
  if (positionals.length !== 1) throw new Error(`Provide one run folder. See reel content-test ${command} --help`);
  const dir = path.resolve(positionals[0]);
  switch (command) {
    case "new":
      return newRun(dir, values, deps.home ?? os.homedir(), log);
    case "run":
      return runSteps(dir, values, deps);
    case "status": {
      const progress = await readObject(path.join(dir, "progress.json"));
      log(JSON.stringify(progress, null, 2));
      return progress;
    }
    case "serve": {
      const requested = values.port ?? "8765";
      const port = Number(requested);
      if (!/^\d+$/.test(requested) || port > 65535) throw new Error("Invalid server port");
      const server = (deps.startServer || startServer)({ dir, port }, deps);
      await once(server, "listening");
      const { address, port: actual } = server.address();
      log(`http://${address}:${actual}/`);
      return server;
    }
    case "verify-upload": {
      if (!values.listing) throw new Error("Provide a JSON file with --listing");
      const result = await verifyUpload(dir, path.resolve(values.listing));
      if (!result.ok) throw new Error(result.issues.join("\n"));
      log("Upload verified");
      return result;
    }
  }
}

import fs from "node:fs";
import path from "node:path";
import { run, log, warn, PKG_ROOT } from "./util.mjs";

export function hyperframesBin({ app = PKG_ROOT, env = process.env } = {}) {
  const local = path.join(app, "node_modules", ".bin", "hyperframes");
  if (fs.existsSync(local)) return [local];
  if (env.REEL_CLIENT_MODE === "1") throw new Error("The video renderer is missing. Run your kit's installer again to repair this release.");
  let version;
  try { version = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")).dependencies.hyperframes; } catch {}
  const pinned = version ? `hyperframes ${version}, the version pinned in package.json` : "the version pinned in package.json";
  throw new Error(`The video renderer is not installed. Run npm install in reel-editor to get ${pinned}.`);
}

export function renderEnv() {
  const env = {};
  if (process.env.REEL_BROWSER_PATH) env.HYPERFRAMES_BROWSER_PATH = process.env.REEL_BROWSER_PATH;
  // Hardware GPU capture by default (the watcher sets it too); REEL_SW_RENDER=1 forces software.
  if (!process.env.PRODUCER_BROWSER_GPU_MODE) env.PRODUCER_BROWSER_GPU_MODE = process.env.REEL_SW_RENDER === "1" ? "software" : "hardware";
  // Releases ship without sharp (its libvips is LGPL; licences/policy.json). HyperFrames would otherwise fetch it from
  // npm the first time an optional feature wants it; our renders never need it.
  const off = (process.env.HYPERFRAMES_NO_OPTIONAL_INSTALL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!off.includes("1") && !off.includes("sharp")) env.HYPERFRAMES_NO_OPTIONAL_INSTALL = [...off, "sharp"].join(",");
  return env;
}

/** Lint + runtime + layout check. Non-fatal: counts are printed, lint errors are listed. */
export async function check(projectDir) {
  const bin = hyperframesBin();
  let raw = "";
  try {
    const { out } = await run(bin[0], [...bin.slice(1), "check", projectDir, "--json", "--no-contrast", "--samples", "5"], { capture: true, allowFail: true, env: renderEnv() });
    raw = out;
  } catch (e) {
    warn("check could not run:", e.message.split("\n")[0]);
    return null;
  }
  const start = raw.indexOf("{");
  let j = null;
  if (start >= 0) {
    try {
      j = JSON.parse(raw.slice(start));
    } catch {}
  }
  if (!j) {
    warn("check returned no parseable JSON; run `npx hyperframes check " + projectDir + "` to see it");
    return null;
  }
  const flat = [];
  const walk = (v, section) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, section));
    else if (v && typeof v === "object") {
      if (v.severity || v.level) flat.push({ ...v, section });
      else for (const [k, x] of Object.entries(v)) walk(x, section || k);
    }
  };
  walk(j, null);
  const errors = flat.filter((i) => /error/i.test(i.severity || i.level || ""));
  const warnings = flat.length - errors.length;
  log(`check: ${errors.length} error(s), ${warnings} warning(s)`);
  for (const i of errors) log(`  error [${i.section || "check"}]: ${i.rule || i.id || i.code || ""} ${i.message || ""}`.trim());
  if (process.env.REEL_DEBUG) for (const i of flat) if (!errors.includes(i)) log(`  ${i.severity || i.level} [${i.section || ""}]: ${i.rule || i.id || i.code || ""} ${i.message || ""}`.trim());
  return { errors: errors.length, warnings };
}

/** Hidden folders a render writes into before its file is moved into place: `.render-tmp-<pid>-<ms>-<random>`. */
export const RENDER_TMP = ".render-tmp-";

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

/** A render folder a crashed run left behind: the process that made it is gone. A live process's folder is never touched, whatever its age. */
function sweepStaleRenderFolders(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    const m = name.match(/^\.render-tmp-(\d+)-\d+-/);
    if (!m || Number(m[1]) === process.pid || alive(Number(m[1]))) continue;
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
}

// While a render is running, Ctrl-C (SIGINT) or a stop (SIGTERM) removes its folder before the process ends: no `finally`
// runs on a signal. One listener per signal serves every render in this process and is taken off again when the last one
// ends, so renders never pile listeners up. SIGKILL, a crash or a power cut cannot be caught; the next render into that
// folder sweeps what they leave.
const running = new Set();
let listeners = null;
function listen() {
  if (listeners) return;
  listeners = {};
  for (const signal of ["SIGINT", "SIGTERM"]) {
    listeners[signal] = () => {
      unlisten();
      for (const dir of running) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
      running.clear();
      // With nothing else listening the signal now does what it would have done without us (end the process by that signal).
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    };
    process.on(signal, listeners[signal]);
  }
}
function unlisten() {
  if (!listeners) return;
  for (const [signal, listener] of Object.entries(listeners)) process.off(signal, listener);
  listeners = null;
}

/**
 * Make `output` only from a finished file. `produce(file)` writes into a hidden folder beside `output` (same disk, so the
 * move is one atomic rename and a folder watcher never sees a half-written file); the move happens only when it
 * returned and left bytes behind. A render that fails, ends with a SIGINT or SIGTERM to this process, or leaves nothing
 * never touches the last good file at `output`, and its folder is removed. Two renders to one path each get their own
 * folder; the last to finish wins. A symlink at `output` is written through, as before: the file it points to is replaced.
 */
export async function keepLastGood(output, produce, { label = "render" } = {}) {
  let target = output;
  try { if (fs.lstatSync(output).isSymbolicLink()) target = fs.realpathSync(output); } catch {}
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  sweepStaleRenderFolders(dir);
  const tmpDir = fs.mkdtempSync(path.join(dir, `${RENDER_TMP}${process.pid}-${Date.now()}-`));
  const tmp = path.join(tmpDir, path.basename(target));
  running.add(tmpDir);
  listen();
  try {
    await produce(tmp);
    if (!fs.existsSync(tmp) || fs.statSync(tmp).size === 0) throw new Error(`${label} produced no file at ${output}`);
    fs.renameSync(tmp, target);
  } finally {
    running.delete(tmpDir);
    if (!running.size) unlisten();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return output;
}

/** `bin` is the renderer command as hyperframesBin() gives it (a command and any leading arguments); a test hands in a fake. */
export async function render(projectDir, output, { quality = "looks", fps, bin = hyperframesBin() } = {}) {
  const cmd = [].concat(bin);
  return keepLastGood(output, async (tmp) => {
    const args = [...cmd.slice(1), "render", projectDir, "-o", tmp, "-q", quality];
    if (fps) args.push("-f", String(fps));
    // GPU encoding on a Mac (VideoToolbox): same look, faster final encode. REEL_SW_ENCODE=1 keeps libx264.
    if (process.platform === "darwin" && process.env.REEL_SW_ENCODE !== "1") args.push("--gpu");
    await run(cmd[0], args, { env: renderEnv() });
  });
}

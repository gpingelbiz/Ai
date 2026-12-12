import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

/**
 * The "Reels Photos" helper app: the one program that is allowed to read the client's Apple Photos library.
 *
 * Why an app of its own: macOS checks file and AppleEvent permissions against the app that started a process. In a
 * kit the daily posts are started by Claude.app, and the setup page by Terminal; giving either Full Disk Access
 * would be far too broad. A small applet that is started through `open` is checked as itself, and so are the shell
 * commands it runs. The client turns on Full Disk Access for it once and clicks OK once when the Mac asks to let it
 * control Photos; after that it works unattended.
 *
 * The app does one thing: it runs `reel photos apple-job`, which reads the job files other commands left in
 * ~/.reel/photos-jobs, does them, and writes a result file next to each. The same text is built on every Mac.
 *
 * LATER: a Developer ID signed and notarized "Reels Photos" shipped in the release would slot in at installHelper
 * (install that bundle instead of building one, keep the same bundle id local.reels.photos). Its permissions would
 * then survive updates. Until then the app is built on the client's Mac and signed ad hoc, so it is rebuilt only when
 * HELPER_VERSION changes, because a rebuild throws away the permissions the client granted.
 */

export const HELPER_NAME = "Reels Photos";
export const HELPER_ID = "local.reels.photos";
/** Bump only when the app itself must change: a new version means the client grants the permissions again. */
export const HELPER_VERSION = 1;
const APP_FILE = `${HELPER_NAME}.app`;
const MARKER = "Contents/Resources/reels-photos.marker";
const ACTIONS = ["check", "sync"];

const rel = (home) => ({
  app: path.join(home, "Applications", APP_FILE),
  dir: path.join(home, ".reel"),
  jobs: path.join(home, ".reel", "photos-jobs"),
  studios: path.join(home, ".reel", "photos-studios.json"),
});
export const helperPaths = (home = os.homedir()) => rel(home);

/**
 * The app's script. The try and the trailing "true" matter: without them an AppleScript error would put up a dialog
 * and hang an unattended run. No names or paths are in it; $HOME is read when it runs.
 */
export function helperSource() {
  return `use scripting additions

on run
  try
    do shell script "[ -f \\"$HOME/.reel/env.sh\\" ] && . \\"$HOME/.reel/env.sh\\"; \\"$HOME/.local/bin/reel\\" photos apple-job >/dev/null 2>&1; true"
  end try
end run
`;
}

const failed = (r) => !r || r.error || r.signal || (r.status ?? r.code ?? 0) !== 0;

async function realExec(command, args, { timeoutMs } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(command, args, { stdio: "ignore" }); } catch (error) { return resolve({ error, status: 1 }); }
    let timedOut = false;
    const timer = timeoutMs ? setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs) : null;
    child.on("error", (error) => { clearTimeout(timer); resolve({ error, status: 1 }); });
    child.on("close", (status, signal) => { clearTimeout(timer); resolve({ status, signal, timedOut }); });
  });
}

/**
 * Build ~/Applications/Reels Photos.app. Rebuilds only when the app is missing or its marker has a different version.
 * `exec(command, args)` may return a result or a promise of one ({status} or {error}); tests inject it.
 */
export async function installHelper({ home = os.homedir(), exec = realExec } = {}) {
  const p = rel(home);
  try {
    if (fs.readFileSync(path.join(p.app, MARKER), "utf8").trim() === `version ${HELPER_VERSION}`) return { app: p.app, installed: false };
  } catch {}
  const run = async (command, args, message) => {
    let r;
    try { r = await exec(command, args); } catch (cause) { throw new Error(message, { cause }); }
    if (failed(r)) throw new Error(message, { cause: r?.error });
    return r;
  };
  fs.mkdirSync(path.dirname(p.app), { recursive: true });
  const temp = fs.mkdtempSync(path.join(path.dirname(p.app), ".reels-photos-"));
  const app = path.join(temp, APP_FILE), source = path.join(temp, "helper.applescript"), backup = path.join(temp, "Previous.app");
  try {
    const script = helperSource();
    fs.writeFileSync(source, script);
    let r = await exec("osacompile", ["-o", app, source]);
    // A compiler without the Standard Additions dictionary: send the same event by its code.
    if (failed(r) && String(r?.stderr ?? "").includes("(-2741)")) {
      fs.writeFileSync(source, script.replaceAll("do shell script ", "«event sysoexec» "));
      r = await exec("osacompile", ["-o", app, source]);
    }
    if (failed(r)) throw new Error("Could not build the Reels Photos app.", { cause: r?.error });
    const plist = path.join(app, "Contents", "Info.plist");
    for (const [key, type, value] of [
      ["CFBundleIdentifier", "-string", HELPER_ID],
      ["CFBundleName", "-string", HELPER_NAME],
      ["LSUIElement", "-bool", "true"],
      ["NSAppleEventsUsageDescription", "-string", "Reels Photos copies the photos you chose out of the Photos app so your posts can use them."],
    ]) await run("plutil", ["-replace", key, type, value, plist], "Could not set the Reels Photos app details.");
    // The marker goes in before signing, so the signature covers it.
    fs.mkdirSync(path.join(app, "Contents", "Resources"), { recursive: true });
    fs.writeFileSync(path.join(app, MARKER), `version ${HELPER_VERSION}\n`);
    await run("codesign", ["--force", "--deep", "--sign", "-", app], "Could not sign the Reels Photos app.");
    await run("codesign", ["--verify", "--deep", "--strict", app], "Could not verify the Reels Photos app signature.");
    const replacing = fs.existsSync(p.app);
    if (replacing) fs.renameSync(p.app, backup);
    try { fs.renameSync(app, p.app); }
    catch (cause) {
      if (replacing) fs.renameSync(backup, p.app);
      throw new Error("Could not move the Reels Photos app into place.", { cause });
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  return { app: p.app, installed: true };
}

/* ---------- the job queue ---------- */

const secureDir = (dir) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); try { fs.chmodSync(dir, 0o700); } catch {} };
const writePrivate = (file, data) => { fs.writeFileSync(file, `${JSON.stringify(data)}\n`, { mode: 0o600 }); try { fs.chmodSync(file, 0o600); } catch {} };
const readJSON = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const canon = (dir) => { const abs = path.resolve(String(dir)); try { return fs.realpathSync(abs); } catch { return abs; } };

/** Job, claim, result and cancel files older than this are leftovers (a client that gave up, a crashed run). */
const STALE_MS = 10 * 60000;
function sweepStale(dir, now = Date.now()) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!/^[0-9a-f-]{36}\.(json|running|result\.json|cancelled)$/i.test(n)) continue;
    try { if (now - fs.statSync(path.join(dir, n)).mtimeMs > STALE_MS) fs.rmSync(path.join(dir, n), { force: true }); } catch {}
  }
}

/** Only studios named here may be worked on by the helper, which holds the permission to read Photos. */
export function allowStudio({ home = os.homedir(), studio }) {
  const p = rel(home);
  secureDir(p.dir);
  const list = readJSON(p.studios, { studios: [] }).studios || [];
  const next = [...new Set([...list, canon(studio)])];
  writePrivate(p.studios, { studios: next });
  return next;
}

/**
 * Ask the helper to do a job and (unless wait is false) wait for its answer: {ok, ...result} or {ok:false, error}.
 * REEL_PHOTOS_HELPER=direct (or an injected `handle`) runs the job in this process instead, for tests and checks.
 */
export async function requestJob({ home = os.homedir(), studio, action, automation = false, timeoutMs = 600000, wait = true, exec = realExec, handle, env = process.env } = {}) {
  if (!ACTIONS.includes(action)) return { ok: false, error: `unknown Apple Photos action: ${action}` };
  const job = { id: randomUUID(), studio: path.resolve(String(studio)), action, ...(automation ? { automation: true } : {}), at: new Date().toISOString() };
  if (handle || env.REEL_PHOTOS_HELPER === "direct") {
    try {
      const run = handle || (await import("./apple-photos.mjs")).handleJob;
      return { ok: true, ...(await run(job)) };
    } catch (e) { return { ok: false, error: String(e?.message || e).split("\n")[0] }; }
  }
  const p = rel(home);
  if (!fs.existsSync(p.app)) return { ok: false, error: "Reels Photos is not installed on this Mac yet. Run reel setup and open Your photos." };
  secureDir(p.jobs);
  sweepStale(p.jobs);
  const jobFile = path.join(p.jobs, `${job.id}.json`), resultFile = path.join(p.jobs, `${job.id}.result.json`), cancelFile = path.join(p.jobs, `${job.id}.cancelled`);
  writePrivate(jobFile, job);
  let answered = !wait;
  try {
    if (!wait) {
      await exec("/usr/bin/open", ["-n", "-g", p.app]);
      return { ok: true, started: true };
    }
    const r = await exec("/usr/bin/open", ["-n", "-g", "-W", p.app], { timeoutMs });
    if (r?.timedOut || r?.error?.code === "ETIMEDOUT") return { ok: false, error: "Reels Photos did not finish in time. Try again in a few minutes." };
    if (failed(r) && !fs.existsSync(resultFile)) return { ok: false, error: "Reels Photos could not be opened. Run reel setup and open Your photos." };
    const result = readJSON(resultFile, null);
    answered = !!result;
    return result || { ok: false, error: "Reels Photos did not report back. Check that it has Full Disk Access, then try again." };
  } finally {
    // Nobody is waiting any more: tell the helper not to write (or keep) an answer, which may hold names and previews.
    if (!answered) { try { writePrivate(cancelFile, { id: job.id, at: new Date().toISOString() }); } catch {} }
    if (wait) { fs.rmSync(jobFile, { force: true }); fs.rmSync(`${jobFile.slice(0, -5)}.running`, { force: true }); fs.rmSync(resultFile, { force: true }); }
  }
}

/**
 * What the helper app runs (through `reel photos apple-job`): every job waiting in the queue, once. A job is claimed by
 * renaming it, a studio that is not on the allow list is refused, every job gets a result file, and nothing throws.
 */
export async function runJobs({ home = os.homedir(), handle } = {}) {
  const p = rel(home);
  let done = 0;
  try {
    sweepStale(p.jobs);
    const allowed = new Set((readJSON(p.studios, { studios: [] }).studios || []).map(canon));
    let names = [];
    try { names = fs.readdirSync(p.jobs).filter((n) => /^[0-9a-f-]{36}\.json$/i.test(n)).sort(); } catch { return 0; }
    for (const name of names) {
      const id = name.slice(0, -5), claimed = path.join(p.jobs, `${id}.running`), result = path.join(p.jobs, `${id}.result.json`);
      const cancel = path.join(p.jobs, `${id}.cancelled`);
      try { fs.renameSync(path.join(p.jobs, name), claimed); } catch { continue; }
      if (fs.existsSync(cancel)) { for (const f of [claimed, cancel, result]) fs.rmSync(f, { force: true }); continue; }
      let answer;
      try {
        const job = readJSON(claimed, null);
        if (!job || typeof job.studio !== "string" || !ACTIONS.includes(job.action)) answer = { ok: false, error: "That job was not understood." };
        else if (!allowed.has(canon(job.studio))) answer = { ok: false, error: "This studio is not allowed to use Reels Photos. Run reel setup and open Your photos." };
        else answer = { ok: true, ...(await handle({ ...job, id })) };
      } catch (e) { answer = { ok: false, error: String(e?.message || e).split("\n")[0] }; }
      // The client may have given up while this ran: then there is nobody to read the answer, so none is kept.
      if (fs.existsSync(cancel)) { for (const f of [claimed, cancel, result]) fs.rmSync(f, { force: true }); }
      else { try { writePrivate(result, answer); } catch {} }
      done++;
    }
  } catch {}
  return done;
}

/* ---------- System Settings shortcuts ---------- */

const PANES = { files: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles", automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation" };

/** Open Full Disk Access, and show Reels Photos in Finder so it can be dragged into the list or picked with the plus button. */
export async function openFullDiskSettings({ home = os.homedir(), exec = realExec } = {}) {
  await exec("/usr/bin/open", [PANES.files]);
  await exec("/usr/bin/open", ["-R", rel(home).app]);
}

export async function openAutomationSettings({ exec = realExec } = {}) {
  await exec("/usr/bin/open", [PANES.automation]);
}

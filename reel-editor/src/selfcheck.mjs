import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { listJobs, STUCK_MINUTES as STAGE_STUCK_MINUTES } from "./progress.mjs";

/**
 * `reel selfcheck`: a read only checklist a client runs from their own Claude to see that the reel system works.
 * It never posts, never sends the check-in to Greg and never changes a setting. Everything it reads or runs is
 * injectable (home folder, launchctl, tool rows, studioHealth, the test render) so tests use a fake home.
 */

export const WATCH_LABEL = "com.pingel.reel-watch";
export const STUCK_MINUTES = 45;
const POSTING_TIMEOUT_MS = 90000;

// The Raw links install.sh puts in Desktop/Reels, and the real folder each one points at.
export const RAW_LINKS = [
  ["Raw - Reel", "raw"],
  ["Raw - Reel with B-roll", "raw-broll"],
  ["Raw - My B-roll clips", "raw-own-broll"],
  ["Raw - Carousel", "raw-carousel"],
  ["Raw - Clips from Long Video", "raw-long"],
  ["Raw - Full YouTube Edit", "raw-youtube"],
  ["Raw - VSL Editor", "raw-vsl"],
  ["Raw - Reel with Runway B-roll", "raw-runway"],
];

const VIDEO = /\.(mov|mp4|m4v)$/i;
const row = (name, ok, detail, fix = "") => ({ name, ok, detail, fix: ok ? "" : fix });

const TOOL_FIX = {
  ffmpeg: "Run the Reel Editor installer again. It puts the video tools back.",
  ffprobe: "Run the Reel Editor installer again. It puts the video tools back.",
  fonts: "Run the Reel Editor installer again. It puts the fonts back.",
  hyperframes: "Run the Reel Editor installer again. It puts the video maker back.",
  "built-in tools": "Run the Reel Editor installer again. It rebuilds the built in tools.",
};

function ago(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} days ago`;
}

export function launchctlRunner(args) {
  const r = spawnSync("launchctl", args, { encoding: "utf8", timeout: 15000 });
  return { status: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
}

async function toolChecks(deps) {
  const { rows } = await (deps.toolRows || (async () => (await import("./doctor.mjs")).toolRows()))();
  const out = [];
  for (const r of rows.filter((x) => x.required)) {
    const key = Object.keys(TOOL_FIX).find((k) => r.k.startsWith(k));
    out.push(row(r.k.includes("faster-whisper") ? "Speech reader (Whisper)" : r.k === "hyperframes" ? "Video maker" : r.k, r.ok, r.ok ? "ok" : r.v,
      key ? TOOL_FIX[key] : r.k.includes("faster-whisper") ? "Run the Reel Editor installer again. It puts Whisper back." : "Run the Reel Editor installer again."));
  }
  return out;
}

function watcherCheck({ launchctl, uid }) {
  let r;
  try { r = launchctl(["print", `gui/${uid}/${WATCH_LABEL}`]); } catch (e) { r = { status: 1, stderr: String(e.message) }; }
  return row("Folder watcher", r.status === 0, r.status === 0 ? "running in the background" : "not loaded",
    "Run the Reel Editor installer again. It turns the folder watcher back on.");
}

function dropFolderChecks({ home, now }) {
  const desk = path.join(home, "Desktop/Reels");
  const missing = [], broken = [], stuck = [];
  for (const [link, real] of RAW_LINKS) {
    const shortcut = path.join(desk, link);
    let target;
    try { fs.lstatSync(shortcut); } catch { missing.push(link); continue; }
    try { target = fs.realpathSync(shortcut); if (!fs.statSync(target).isDirectory()) throw new Error("not a folder"); }
    catch { broken.push(link); continue; }
    let entries = [];
    try { entries = fs.readdirSync(target, { withFileTypes: true }); } catch { broken.push(link); continue; }
    for (const e of entries.filter((x) => x.isFile() && !x.name.startsWith(".") && VIDEO.test(x.name))) {
      try {
        const age = now - fs.statSync(path.join(target, e.name)).mtimeMs;
        if (age > STUCK_MINUTES * 60000) stuck.push(`${e.name} in ${link} (${ago(age)})`);
      } catch { /* a clip that vanished is not stuck */ }
    }
  }
  const folders = row("Drop folders", !missing.length && !broken.length,
    missing.length || broken.length ? [missing.length && `missing: ${missing.join(", ")}`, broken.length && `not working: ${broken.join(", ")}`].filter(Boolean).join("; ") : `${RAW_LINKS.length} Raw folders ready in Desktop/Reels`,
    "Run the Reel Editor installer again. It puts the Raw folders back on your Desktop.");
  const waiting = row("Clips waiting", !stuck.length, stuck.length ? `stuck more than ${STUCK_MINUTES} minutes: ${stuck.join("; ")}` : "no clips stuck",
    "Look for a note called \"why it failed\" next to the clip. If there is none, run the installer again, or message Greg with the clip name.");
  return [folders, waiting];
}

/** Reels and posts being made now, from the progress files (read only: nothing is pruned or written). */
function progressCheck({ home, env, now }) {
  let report;
  try { report = listJobs({ env, home, now, prune: false }); } catch { return { row: row("Reels in progress", true, "could not be read, which does not stop anything"), list: [] }; }
  const list = report.inFlight.map((j) => ({ name: j.name, type: j.folder, stage: j.stage, step: j.stepIndex, steps: j.steps.length, minutesSoFar: j.minutesSoFar, minutesOnStage: j.minutesOnStage, etaMin: j.etaMin, route: j.route }));
  const stuck = list.filter((j) => j.minutesOnStage > STAGE_STUCK_MINUTES);
  if (stuck.length) {
    return { list, row: row("Reels in progress", false, stuck.map((j) => `${j.name} has been on "${j.stage}" for ${j.minutesOnStage} minutes`).join("; "),
      stuck.every((j) => j.route === "stitch")
        ? "Look for a note called \"why it failed\" or \"why it's held\" in the clips folder. If there is none, message Greg with the folder name."
        : "Ask the Content desk to read the end of your watch log (Reels folder, watch.log) for this clip. Renaming the clip in its Raw folder makes the editor try it again. If it stops again, message Greg with the clip name.") };
  }
  const detail = list.length ? `${list.length} being made: ${list.map((j) => `${j.name} (${j.type}): ${j.stage}, step ${j.step} of ${j.steps}, about ${j.etaMin} min left`).join("; ")}` : "nothing is being made right now";
  return { list, row: row("Reels in progress", true, detail) };
}

function lastReelCheck({ home, env, now }) {
  const roots = [...new Set([env.REEL_WATCH_DONE || path.join(home, "Desktop/Reels"), path.join(home, "Reels/done")])];
  let newest = null;
  const visit = (dir, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const file = path.join(dir, e.name);
      if (e.isDirectory() && depth < 2 && !/^(raw|music)\b/i.test(e.name)) visit(file, depth + 1);
      else if (e.isFile() && /\.mp4$/i.test(e.name)) {
        try { const m = fs.statSync(file).mtimeMs; if (!newest || m > newest.mtime) newest = { file, mtime: m }; } catch { /* skip */ }
      }
    }
  };
  for (const root of roots) visit(root, 0);
  if (!newest) return row("Last finished reel", false, "no finished reel found yet", "Drop a clip into Raw - Reel on your Desktop and wait for the notification. Then run this check again.");
  return row("Last finished reel", true, `${path.basename(newest.file)} (${ago(now - newest.mtime)})`);
}

async function postingChecks({ home, env, now, deps }) {
  const dir = env.REEL_STUDIO || path.join(home, "Content Studio");
  const configFile = path.join(dir, "studio.json");
  if (!fs.existsSync(configFile)) return [];
  let config;
  try { config = JSON.parse(fs.readFileSync(configFile, "utf8")); }
  catch { return [row("Posting settings", false, "studio.json could not be read", "Message Greg. Your posting settings file needs a repair.")]; }
  const out = [];
  const brand = config.metricool?.blogId;
  out.push(row("Metricool brand", Boolean(brand), brand ? `chosen (${config.metricool.brand || brand})` : "no brand chosen",
    "Open Terminal, type  reel setup  and pick your brand on the Metricool step."));
  const mode = config.autoPost || "off";
  out.push(row("Auto posting", true, mode === "on" ? "on: finished reels post on their own" : mode === "draft" ? "draft: finished reels go to Metricool as drafts" : "off: reels only post when you drag them into Publish (your choice; type reel setup to change it)",
    ""));
  const health = deps.studioHealth || (async (d, o) => (await import("./studio-health.mjs")).studioHealth(d, o));
  let timer;
  try {
    const result = await Promise.race([
      health(dir, { now: new Date(now), home, env, readOnly: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), deps.postingTimeoutMs ?? POSTING_TIMEOUT_MS); }),
    ]);
    const issues = result.issues || [];
    const reach = issues.find((i) => /Metricool health check failed|Metricool is disconnected/i.test(i));
    if (reach) out.push(row("Metricool connection", false, "could not reach Metricool", "Open Claude, check that the Metricool connector is connected, then run this check again."));
    out.push(row("Posting health", !issues.filter((i) => i !== reach).length, issues.filter((i) => i !== reach).join("; ") || "all good",
      "Open the Claude app and check your posts and tasks. If it stays red, message Greg."));
  } catch (e) {
    out.push(row("Metricool connection", false, "could not reach Metricool", "Check your internet, open Claude, and run this check again."));
  } finally { clearTimeout(timer); }
  return out;
}

async function testReelCheck({ home, env, deps }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-selfcheck-"));
  let passed = false;
  try {
    const accept = deps.accept || (async (o) => (await import("./acceptance.mjs")).runAcceptance(o));
    const result = await accept({ home, env, outDir: dir });
    passed = Boolean(result.ok);
    // Kept in the temp folder so the client can open it; the OS clears temp folders on its own.
    return row("Test reel", Boolean(result.ok), result.ok ? `made and checked (${result.output || dir})` : result.detail || result.error || "the test render did not finish",
      "Run the Reel Editor installer again. If the test still fails, message Greg.");
  } catch (e) {
    return row("Test reel", false, String(e.message).split("\n")[0], "Run the Reel Editor installer again. If the test still fails, message Greg.");
  } finally { if (!passed) fs.rmSync(dir, { recursive: true, force: true }); }
}

export async function runSelfcheck({ home = os.homedir(), env = process.env, now = Date.now(), testReel = false, deps = {} } = {}) {
  const uid = deps.uid ?? (process.getuid ? process.getuid() : 501);
  const launchctl = deps.launchctl || launchctlRunner;
  const checks = [];
  checks.push(...await toolChecks(deps));
  checks.push(watcherCheck({ launchctl, uid }));
  checks.push(...dropFolderChecks({ home, now }));
  const progress = progressCheck({ home, env, now });
  checks.push(progress.row);
  checks.push(lastReelCheck({ home, env, now }));
  checks.push(...await postingChecks({ home, env, now, deps }));
  if (testReel) checks.push(await testReelCheck({ home, env, deps }));
  const failed = checks.filter((c) => !c.ok).length;
  return { ok: failed === 0, failed, summary: failed ? `${failed} thing${failed === 1 ? "" : "s"} need${failed === 1 ? "s" : ""} you` : "All good", inProgress: progress.list, checks };
}

export function formatSelfcheck(result) {
  const lines = [];
  for (const c of result.checks) {
    lines.push(`${c.ok ? "✓" : "✗"} ${c.name}: ${c.detail}`);
    if (!c.ok && c.fix) lines.push(`    Fix: ${c.fix}`);
  }
  lines.push("", result.summary);
  return lines.join("\n");
}

export async function selfcheckCommand(args = [], { run = runSelfcheck, print = console.log } = {}) {
  const known = new Set(["--test-reel", "--json"]);
  const bad = args.find((a) => !known.has(a));
  if (bad) throw new Error("Use reel selfcheck [--test-reel] [--json].");
  const result = await run({ testReel: args.includes("--test-reel") });
  print(args.includes("--json") ? JSON.stringify(result) : formatSelfcheck(result));
  return result.ok ? 0 : 1;
}

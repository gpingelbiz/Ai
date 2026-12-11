#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { updateClient } from "../src/client-update.mjs";
import { studioHealth } from "../src/studio-health.mjs";
import { recordUpdate, sendCheckin } from "../src/checkin.mjs";
import { ensureDir, readJSON, writeJSON, PKG_ROOT } from "../src/util.mjs";
import { launcherPath } from "../src/launcher.mjs";
import { isMain } from "../src/util.mjs";

const xml = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const stableApp = (app, home) => path.resolve(app).startsWith(path.join(home, ".local/share/reel-editor") + path.sep) ? path.join(home, "Ai/reel-editor") : app;
const agentSuffix = (app) => createHash("sha256").update(path.resolve(app)).digest("hex").slice(0, 12);
export function maintenanceAgents({ app = PKG_ROOT, home = os.homedir(), state = path.join(home, ".reel", "maintenance"), studio = false } = {}) {
  app = stableApp(app, home);
  const suffix = agentSuffix(app);
  return ["update", ...studio ? [] : ["health"]].map((job) => {
    const label = `com.pingel.reel-client.${job}.${suffix}`;
    // launchd starts with a small environment; source the same file as the user's shell.
    const shell = 'if [ -f "$HOME/.reel/env.sh" ]; then . "$HOME/.reel/env.sh" || exit 1; fi\nexec node "$1/scripts/client-maintenance.mjs" "${@:2}"';
    const args = ["/bin/bash", "-c", shell, "reel-maintenance", app, job, "--state", state];
    const schedule = job === "update" ? "<dict><key>Weekday</key><integer>2</integer><key>Hour</key><integer>5</integer><key>Minute</key><integer>17</integer></dict>" : [9, 13, 18].map((h) => `<dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>23</integer></dict>`).join("");
    return { label, plist: `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array><key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(home)}</string><key>PATH</key><string>${xml([path.join(home, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":"))}</string></dict><key>StartCalendarInterval</key><array>${schedule}</array><key>StandardOutPath</key><string>${xml(path.join(state, `${job}.log`))}</string><key>StandardErrorPath</key><string>${xml(path.join(state, `${job}.log`))}</string></dict></plist>\n` };
  });
}

export function installMaintenance({ app = PKG_ROOT, home = os.homedir(), state = path.join(home, ".reel", "maintenance"), studio = false, watch = true, run = spawnSync } = {}) {
  ensureDir(state);
  let previous = null;
  try { previous = readJSON(path.join(state, "client.json")); } catch {}
  writeJSON(path.join(state, "client.json"), { app: stableApp(app, home), dropFolders: watch ? ["raw", "raw-broll", "raw-carousel", "raw-long", "raw-youtube", "raw-runway"].map((d) => path.join(home, "Reels", d)) : [] });
  const agents = maintenanceAgents({ app, home, state, studio });
  const all = [...new Map([
    ...maintenanceAgents({ app, home, state }),
    ...previous?.app && previous.app !== app ? maintenanceAgents({ app: previous.app, home, state }) : [],
    ...[app, previous?.app].filter(Boolean).flatMap((old) => ["update", "health"].map((job) => ({ label: `com.pingel.reel-client.${job}.${agentSuffix(old)}` }))),
    ...agents,
  ].map((a) => [a.label, a])).values()];
  const dir = ensureDir(path.join(home, "Library", "LaunchAgents"));
  for (const a of all) {
    const file = path.join(dir, `${a.label}.plist`);
    run("launchctl", ["bootout", `gui/${process.getuid()}/${a.label}`], { stdio: "ignore" });
    if (!agents.some((x) => x.label === a.label)) { fs.rmSync(file, { force: true }); continue; }
    fs.writeFileSync(file, a.plist);
    const r = run("launchctl", ["bootstrap", `gui/${process.getuid()}`, file], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`Could not start ${a.label}: ${r.stderr || r.error?.message || r.status}`);
  }
  return agents;
}

// The Content Test desktop app reaches clients who installed before it shipped: once, after a good weekly update,
// put the app in ~/Applications if it is not there. A client who deletes it is not given it again.
export function offerContentTestApp({ home = os.homedir(), state = path.join(home, ".reel", "maintenance"), run = spawnSync } = {}) {
  const marker = path.join(state, "content-test-app.json");
  if (fs.existsSync(marker)) return { status: "already-offered" };
  const reel = path.join(home, ".local", "bin", "reel");
  if (!fs.existsSync(reel)) return { status: "no-reel" };
  if (fs.existsSync(path.join(home, "Applications", "Content Test.app"))) { writeJSON(marker, { at: new Date().toISOString(), status: "present" }); return { status: "present" }; }
  const r = run(reel, ["content-test", "install-app"], { encoding: "utf8", timeout: 120000 });
  if (r.status !== 0) return { status: "failed", error: String(r.stderr || r.error?.message || r.status).trim().slice(0, 300) };
  writeJSON(marker, { at: new Date().toISOString(), status: "installed" });
  return { status: "installed" };
}

// After a good weekly update, point the routines at the launcher. This job still runs the OLD release's code, so the
// launcher is spawned: the NEW release then renders the prompt. Whatever happens here never fails the update job.
export function refreshAfterUpdate({ home = os.homedir(), state = path.join(home, ".reel", "maintenance"), run = spawnSync, result } = {}) {
  const log = (line) => { try { ensureDir(state); fs.appendFileSync(path.join(state, "updates.log"), `${new Date().toISOString()} ${line}\n`); } catch {} };
  try {
    if (!["updated", "unchanged", "recovered"].includes(result?.status)) return { status: "skipped" };
    const launcher = launcherPath({ home });
    if (!launcher) return { status: "no-launcher" };
    const r = run(launcher, ["studio", "refresh-routines"], { encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) { const why = String(r.stderr || r.error?.message || r.status).trim().slice(0, 300); log(`Routine refresh failed: ${why}`); return { status: "failed", error: why }; }
    log(`Routine refresh: ${String(r.stdout || "").replace(/\s+/g, " ").trim().slice(0, 300)}`);
    return { status: "refreshed" };
  } catch (e) { log(`Routine refresh failed: ${e.message}`); return { status: "failed", error: e.message }; }
}

async function main() {
  const [job, ...args] = process.argv.slice(2);
  const option = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
  const state = option("--state") || path.join(os.homedir(), ".reel", "maintenance");
  if (job === "install") { installMaintenance({ app: option("--app") || PKG_ROOT, state, studio: args.includes("--studio"), watch: !args.includes("--no-watch") }); return; }
  const config = readJSON(path.join(state, "client.json"));
  if (job === "update") {
    const result = await updateClient({ app: config.app, state });
    // Tell Greg how this week's update went (kit/checkin.json; the client can turn it off with reel checkin off).
    try { recordUpdate(state, result); } catch {}
    await sendCheckin({ state, trigger: "update", updateResult: result });
    if (result.status === "failed") { process.exitCode = 1; return; }
    refreshAfterUpdate({ state, result });
    try { const app = offerContentTestApp({ state }); if (app.status !== "already-offered") console.log(`content test app: ${app.status}${app.error ? ` (${app.error})` : ""}`); } catch (e) { console.log(`content test app: ${e.message}`); }
    return;
  }
  if (job === "health") {
    const r = await studioHealth(state, { dropFolders: config.dropFolders });
    await sendCheckin({ state });
    if (r.issues.length) process.exitCode = 1;
    return;
  }
  if (job === "checkin") { const r = await sendCheckin({ state }); console.log(r.sent ? "check-in sent" : `no check-in: ${r.why}`); return; }
  throw new Error("client-maintenance: install, update or health");
}
if (isMain(import.meta.url)) main().catch((e) => { console.error(e.message); process.exitCode = 1; });

// Kit check-in (2026-11-29). Until now nothing on a client's Mac reported back to Greg: every client's weekly
// update failed its own smoke check and rolled back for weeks (fixed in #197) and nobody knew. With each health check
// (three times a day, at most one every MIN_GAP_HOURS), and right after a weekly update installs or fails, a client kit sends Greg one short status line: which kit, which release,
// how the last update went and whether each part of the kit needs attention. Never a file name, caption, message
// text, key, account name or anything the client made. Off until Greg sets the receiver in kit/checkin.json; the
// client can turn it off with `reel checkin off`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PKG_ROOT } from "./util.mjs";
import { currentRelease } from "./release.mjs";

export const CHECKIN_VERSION = 1;
// The receiver marks a kit down after 24 hours plus 1 hour without a check-in. Sending with each of the three daily
// health checks keeps a Mac that is merely asleep at 9:23 from flapping down and up; a kit goes down only after a
// whole day with no contact (2026-11-29: once a day would have emailed Greg whenever a client's Mac woke late).
export const MIN_GAP_HOURS = 3;
const PARTS = ["storage", "editing", "posting", "updates"];
// Update results worth sending at once (the rest wait for the daily send).
const UPDATE_NOW = new Set(["updated", "failed", "recovered", "failed-id", "dirty"]);
// Results that mean the client's Mac is not on the newest release: the receiver marks the kit as failing.
const UPDATE_FAILED = new Set(["failed", "recovered", "failed-id", "dirty"]);

const read = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const writeAtomic = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n"); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
};
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const slugify = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "kit";

export const checkinFiles = (state) => ({
  local: path.join(state, "checkin.json"),       // the client's own switch: {"off": true}
  id: path.join(state, "checkin-id"),            // random id made on this Mac, never tied to a person
  sent: path.join(state, "checkin-state.json"),  // when the last check-in went out
  update: path.join(state, "last-update.json"),  // the last weekly update result, written by client-maintenance
  log: path.join(state, "checkin.log"),
});

/** Only client kits check in: client-maintenance writes state/client.json for kit installs, never on Greg's Macs. */
export const isKitInstall = (state) => fs.existsSync(path.join(state, "client.json"));

export function validReceiver(url) {
  try {
    const u = new URL(String(url).replace("{slug}", "kit"));
    // Plain http only to this Mac itself (the tests' stand-in receiver); anything that leaves the Mac is https.
    const loopback = u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    return (u.protocol === "https:" || loopback) && !u.username && !u.password && !u.hash;
  } catch { return false; }
}

/** Where check-ins go, or why they are off. The release's kit/checkin.json is Greg's switch for every kit at once. */
export function checkinConfig({ state, app = PKG_ROOT, env = process.env } = {}) {
  if (env.REEL_CHECKIN === "0") return { on: false, why: "turned off for this run (REEL_CHECKIN=0)" };
  // Test runs never reach the real receiver (fake kit homes would become real checks); a test passes its own URL.
  if (env.NODE_TEST_CONTEXT && !env.REEL_CHECKIN_URL) return { on: false, why: "test run" };
  const local = read(checkinFiles(state).local, {});
  if (local?.off) return { on: false, why: "turned off on this Mac (reel checkin on turns it back on)" };
  const shipped = read(path.join(app, "kit", "checkin.json"), {}) || {};
  const url = env.REEL_CHECKIN_URL || shipped.url || "";
  if (!url) return { on: false, why: "no receiver set in this release" };
  if (!validReceiver(url)) return { on: false, why: "the receiver address is not a plain https address" };
  return { on: true, url, failSuffix: shipped.failSuffix ?? "/fail" };
}

export function installId(state) {
  const file = checkinFiles(state).id;
  try { const v = fs.readFileSync(file, "utf8").trim(); if (/^[0-9a-f-]{36}$/.test(v)) return v; } catch {}
  const v = randomUUID();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, v + "\n");
  return v;
}

function kitName(home) {
  for (const f of ["brand.json", ".kit-my-brand.json", "my-brand.json"]) {
    const b = read(path.join(home, ".reel", f));
    if (b?.name) return slugify(b.name);
  }
  return "unknown-kit";
}

/** Each part of the kit as ok / needs action / not checked, from the same status files STATUS.txt is made from. */
function partStates(home, state) {
  const dir = fs.existsSync(path.join(home, ".reel/maintenance/status")) ? path.join(home, ".reel/maintenance/status") : path.join(state, "status");
  const out = {};
  for (const part of PARTS) {
    const entries = Object.values(read(path.join(dir, `${part}.json`), {}) || {});
    if (!entries.length) { out[part] = { state: "not checked" }; continue; }
    const checked = entries.map((e) => e.checked).filter(Boolean).sort().at(-1) || null;
    out[part] = { state: entries.some((e) => e.action && e.action !== "All good") ? "needs action" : "ok", checked };
  }
  return out;
}

/** The whole check-in. Every field is listed here on purpose: nothing from the client's work is ever added. */
export function checkinPayload({ state, home = os.homedir(), now = new Date(), env = process.env, release } = {}) {
  let releaseId = release;
  if (!releaseId) { try { releaseId = currentRelease().id; } catch { releaseId = "unknown"; } }
  const id = installId(state);
  const kit = kitName(home);
  const studio = fs.existsSync(path.join(env.REEL_STUDIO || path.join(home, "Content Studio"), "studio.json"));
  const last = read(checkinFiles(state).update);
  const failed = read(path.join(state, "failed-release.json"));
  return {
    v: CHECKIN_VERSION,
    install: id,
    kit,
    kind: studio ? "reels-and-posts" : "reel-editor",
    release: String(releaseId),
    update: last?.result ? { result: String(last.result), at: last.at || null, ...(last.from ? { from: String(last.from) } : {}), ...(last.to ? { to: String(last.to) } : {}) } : { result: "not recorded yet" },
    ...(failed?.id ? { lastFailedRelease: { id: String(failed.id), at: failed.at || null } } : {}),
    parts: partStates(home, state),
    sent: now.toISOString(),
  };
}

export const checkinSlug = (payload) => `${payload.kit}-${payload.install.slice(0, 8)}`;

/** The receiver address for this kit, with /fail added when its last update did not go in (healthchecks.io style). */
export function receiverURL(config, payload) {
  const u = new URL(config.url.replace("{slug}", encodeURIComponent(checkinSlug(payload))));
  if (config.failSuffix && UPDATE_FAILED.has(payload.update.result)) u.pathname = u.pathname.replace(/\/$/, "") + config.failSuffix;
  return u.toString();
}

/** Record a weekly update result for the next check-in (only the status word and release ids). */
export function recordUpdate(state, result, now = new Date()) {
  // "locked" and "busy" only mean another run or an edit was in the way: they must not hide a real result.
  if (!result?.status || ["locked", "busy"].includes(result.status)) return;
  writeAtomic(checkinFiles(state).update, {
    result: result.status, at: now.toISOString(),
    ...(result.before ? { from: String(result.before) } : {}), ...(result.after ? { to: String(result.after) } : {}),
  });
}

/**
 * Send a check-in if one is due. Never throws and never blocks the job that called it: a missed check-in is only a gap
 * on Greg's list. trigger "update" sends at once after an update that installed or failed; otherwise at most one every
 * MIN_GAP_HOURS.
 */
export async function sendCheckin({ state, home = os.homedir(), app = PKG_ROOT, env = process.env, now = new Date(), trigger = "health",
  updateResult = null, fetcher = fetch, release } = {}) {
  const files = checkinFiles(state);
  const log = (line) => { try { fs.appendFileSync(files.log, `${now.toISOString()} ${line}\n`); } catch {} };
  try {
    if (!isKitInstall(state)) return { sent: false, why: "not a client kit install" };
    const config = checkinConfig({ state, app, env });
    if (!config.on) return { sent: false, why: config.why };
    const last = read(files.sent, {}) || {};
    const urgent = trigger === "update" && UPDATE_NOW.has(updateResult?.status);
    const since = last.at ? (now - new Date(last.at)) / 3600000 : Infinity;
    if (!urgent && since >= 0 && since < MIN_GAP_HOURS) return { sent: false, why: `checked in ${Math.round(since * 60)} min ago` };
    const payload = checkinPayload({ state, home, now, env, release });
    const r = await fetcher(receiverURL(config, payload), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
    });
    if (!r.ok) { log(`check-in not accepted (${r.status})`); return { sent: false, why: `receiver answered ${r.status}` }; }
    writeAtomic(files.sent, { day: localDay(now), at: now.toISOString(), release: payload.release, update: payload.update.result });
    log(`check-in sent (${trigger}, release ${payload.release}, update ${payload.update.result})`);
    return { sent: true, payload };
  } catch (e) {
    log(`check-in not sent: ${e.message}`);
    return { sent: false, why: e.message };
  }
}

/** `reel checkin [on|off|show]` on the client's Mac. */
export function checkinCommand(args, { state = path.join(os.homedir(), ".reel", "maintenance"), home = os.homedir(), env = process.env, out = console.log } = {}) {
  const files = checkinFiles(state);
  const sub = args[0] || "show";
  if (sub === "off" || sub === "on") {
    writeAtomic(files.local, sub === "off" ? { off: true, at: new Date().toISOString() } : { off: false, at: new Date().toISOString() });
    out(sub === "off" ? "Check-in is off on this Mac. Nothing is sent. Type  reel checkin on  to turn it back on."
      : "Check-in is on. With each health check (three times a day) this Mac sends Greg which kit and release it runs and whether updates and checks passed. No files, captions or account details.");
    return 0;
  }
  if (sub !== "show") { out("usage: reel checkin [show|on|off]"); return 2; }
  const config = checkinConfig({ state, env });
  out(`Check-in: ${config.on ? "on" : "off"}${config.on ? "" : ` (${config.why})`}`);
  if (!isKitInstall(state)) { out("This Mac is not a client kit install, so it never checks in."); return 0; }
  const last = read(files.sent);
  out(last?.at ? `Last sent: ${last.at}` : "Last sent: never");
  out("This is everything it sends:");
  out(JSON.stringify(checkinPayload({ state, home, env }), null, 2));
  return 0;
}

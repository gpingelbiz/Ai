#!/usr/bin/env node
/**
 * Pilot a published release candidate before it becomes stable (kit-sync, 2026-11-28).
 *
 *   node scripts/pilot.mjs <candidate release.json> <neutral starter kit zip> [--root dir] [--stable-feed url]
 *
 * Two installs in throwaway homes on the build Mac, the way a client gets them. launchctl, open and osascript are
 * stubbed, so nothing is registered on Greg's account.
 * 1. Fresh: unzip the starter kit and run its installer exactly as "Install Reels.command" does. It downloads the
 *    candidate's published archive, checks every file and makes the offline test reel ("Editing ready").
 * 2. Update: a pilot home that holds the current stable release runs its OWN installed updater, pointed at the
 *    candidate, then makes the test reel again.
 * Both test reels must also have read the speech the way a kit edit does (the terms for every window, as hotwords)
 * and got punctuation back: `speechProven`. The installer's own check does not stop on that; the pilot does.
 * Exit 0 only when both pass. Each runtime (about 2 GB of pinned tools and the speech model) is downloaded once per
 * runtime id into a pilot home that keeps it. Later pilot homes link to it; the installer still rechecks every file.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { STABLE_FEED, stableRelease, releaseManifest, releaseId } from "../src/release-feed.mjs";
import { FEED_KEYS, feedBytes, signatureFile } from "../src/release-sign.mjs";
import { signingKey } from "./signing-key.mjs";
import { isMain } from "../src/util.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const STUBS = { launchctl: "exit 0", open: "exit 0", osascript: "exit 0" };

export function defaultRoot(home = os.homedir()) { return path.join(home, "Reels/kit-sync/pilot"); }

function exec(cmd, args, { env, cwd, log, timeout = 3 * 3600 * 1000 }) {
  const r = spawnSync(cmd, args, { env, cwd, encoding: "utf8", timeout, maxBuffer: 256 * 1024 * 1024, input: "" });
  fs.appendFileSync(log, `$ ${cmd} ${args.join(" ")}\n${r.stdout || ""}${r.stderr || ""}${r.error ? r.error.message + "\n" : ""}exit ${r.status}\n`);
  return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
}

/** A clean pilot home: stub tools first on PATH, nothing from Greg's shell, no keys. */
export function pilotEnv(home, root) {
  return { HOME: home, USER: process.env.USER || "pilot", LOGNAME: process.env.USER || "pilot", LANG: "en_US.UTF-8",
    TMPDIR: path.join(home, "tmp") + "/", PATH: `${path.join(root, "bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
    REEL_CHECKIN: "0" }; // a pilot home is not a client: it must never appear on Greg's check-in list
}

export function prepare(root) {
  for (const dir of ["bin", "homes", "runtimes", "logs"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    const file = path.join(root, "bin", name);
    fs.writeFileSync(file, `#!/bin/bash\necho "${name} $*" >> "${path.join(root, "logs", "stubs.log")}"\n${body}\n`, { mode: 0o755 });
  }
}

/** Point HOME's runtime/<id> at the pilot home that owns that runtime, when one is complete. */
export function linkRuntime(home, root, runtimeId) {
  const owner = path.join(root, "runtimes", runtimeId, ".local/share/reel-editor/runtime", runtimeId);
  const here = path.join(home, ".local/share/reel-editor/runtime", runtimeId);
  if (!exists(path.join(owner, ".complete")) || exists(here)) return false;
  fs.mkdirSync(path.dirname(here), { recursive: true });
  fs.symlinkSync(owner, here);
  return true;
}

function unzipKit(zip, dest, run, log) {
  fs.mkdirSync(dest, { recursive: true });
  const r = run("/usr/bin/ditto", ["-x", "-k", zip, dest], { env: process.env, cwd: dest, log });
  if (r.status !== 0) throw new Error("The starter kit could not be unzipped.");
  const kits = fs.readdirSync(dest).filter((n) => fs.existsSync(path.join(dest, n, "install.sh")));
  if (kits.length !== 1) throw new Error("The starter kit does not hold exactly one kit folder.");
  return path.join(dest, kits[0]);
}

/**
 * Why a test reel's result does not prove the real speech path, or null when it does. The result is `reel accept`'s
 * (also kept in ~/Reels/install-test/accept.json): its `checks.prompted` is the reading told the terms ending in a
 * full stop for every window, which is how every edit asks since 2026-12-01.
 */
export function speechProven(result) {
  const p = result?.checks?.prompted;
  if (!p) return "the test reel did not read the speech the way an edit does";
  if (p.given !== "hotwords") return `the terms did not reach faster-whisper for every window (${p.given || "not given"})`;
  if (p.noPunctuation) return "the speech read the way an edit does was flagged as having no punctuation";
  if (!(p.marks > 0)) return "the speech read the way an edit does came back with no punctuation marks";
  return null;
}

function installState(home) {
  try { return JSON.parse(fs.readFileSync(path.join(home, ".reel/install-state.json"), "utf8")); } catch { return null; }
}

/**
 * Install `manifestFile` into `home` with the kit's own installer, the way the kit's launcher does. `prove`: the
 * release is the candidate, so its test reel must also prove the real speech path (not asked of stable, which may
 * be older than that check).
 */
export function kitInstall({ home, root, kit, manifestFile, id, run, log, prove = false }) {
  fs.mkdirSync(path.join(home, "tmp"), { recursive: true });
  const r = run("/bin/bash", [path.join(kit, "install.sh"), "--brand", path.join(kit, "Brand"), "--studio", "--release", manifestFile, "--yes", "--no-watch"],
    { env: pilotEnv(home, root), cwd: home, log });
  const state = installState(home);
  const ok = r.status === 0 && r.out.includes(`Editing ready (release ${id})`) && state?.release === id && Boolean(state?.phases?.acceptance);
  if (!ok) return { ok, why: r.status !== 0 ? `installer stopped (exit ${r.status})` : "no passing test reel was recorded" };
  if (!prove) return { ok, why: null };
  let result = null;
  try { result = JSON.parse(fs.readFileSync(path.join(home, "Reels/install-test/accept.json"), "utf8")); } catch { /* reported below */ }
  const unproven = result?.release === id ? speechProven(result) : "the test reel's result was not kept";
  return { ok: !unproven, why: unproven };
}

/** The test reel again, with the settings the installed release wrote for that home. */
export function acceptIn({ home, root, id, run, log }) {
  const r = run("/bin/bash", ["-c", '. "$HOME/.reel/env.sh" && node "$HOME/.local/share/reel-editor/current/bin/reel.mjs" accept --json'], { env: pilotEnv(home, root), cwd: home, log });
  let result = null;
  try { result = JSON.parse(r.out.trim().split("\n").filter((l) => l.startsWith("{")).pop()); } catch { /* reported below */ }
  const made = r.status === 0 && result?.ok === true && result.release === id;
  if (!made) return { ok: false, why: result?.error || result?.detail || `test reel failed (exit ${r.status})` };
  const unproven = speechProven(result);
  return { ok: !unproven, why: unproven };
}

/** Run the home's installed updater (old code) against a signed feed that names the candidate. */
export function updateIn({ home, root, feed, run, log }) {
  const runner = path.join(root, "update-runner.mjs");
  fs.writeFileSync(runner, `import path from "node:path";
const [home, feedB64, sigB64] = process.argv.slice(2);
const feedBytes = Buffer.from(feedB64, "base64"), sigBytes = Buffer.from(sigB64, "base64");
const current = path.join(home, ".local/share/reel-editor/current");
const { updateRelease } = await import(path.join(current, "src/client-update.mjs"));
const feed = "https://pilot.invalid/reel-stable/stable.json";
const fetcher = (url, options) => url === feed ? Promise.resolve(new Response(feedBytes)) : url === feed + ".sig" ? Promise.resolve(new Response(sigBytes)) : fetch(url, options);
const result = await updateRelease({ app: current, state: path.join(home, ".reel", "maintenance"), home, feed, fetcher, notify: () => {}, wait: async () => {}, lockWaitMs: 0 });
console.log("PILOT_RESULT " + JSON.stringify(result));
`);
  const r = run("/bin/bash", ["-c", '. "$HOME/.reel/env.sh" && node "$0" "$HOME" "$1" "$2"', runner, feed.bytes.toString("base64"), feed.sig.toString("base64")], { env: pilotEnv(home, root), cwd: home, log });
  let result = null;
  try { result = JSON.parse(r.out.split("\n").find((l) => l.startsWith("PILOT_RESULT ")).slice(13)); } catch { /* reported below */ }
  return { ok: r.status === 0 && result?.status === "updated", result, why: result ? `updater said ${result.status}${result.why ? ": " + result.why : ""}` : `updater stopped (exit ${r.status})` };
}

export async function runPilot({ candidate, kitZip, root = defaultRoot(), stableFeed = STABLE_FEED, fetcher = globalThis.fetch, run = exec, now = new Date(),
  feedKeys = FEED_KEYS, signer = () => signingKey("reel") }) {
  const bytes = fs.readFileSync(candidate), manifest = JSON.parse(bytes);
  const id = manifest.id, runtimeId = manifest.runtime?.id;
  if (!releaseId(id) || !runtimeId) throw new Error("The candidate release.json is not a release.");
  prepare(root);
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const log = path.join(root, "logs", `${id}-${stamp}.log`);
  const report = { id, at: now.toISOString(), fresh: null, update: null };
  const write = () => fs.writeFileSync(path.join(root, "logs", `${id}-${stamp}.json`), JSON.stringify(report, null, 2) + "\n");

  // 1. Fresh install from the starter kit. The first pilot of a runtime id downloads it into the home that keeps it.
  const owner = path.join(root, "runtimes", runtimeId);
  const firstOfRuntime = !exists(path.join(owner, ".local/share/reel-editor/runtime", runtimeId, ".complete"));
  const fresh = firstOfRuntime ? owner : path.join(root, "homes", `${id}-fresh`);
  if (!firstOfRuntime) { fs.rmSync(fresh, { recursive: true, force: true }); fs.mkdirSync(fresh, { recursive: true }); linkRuntime(fresh, root, runtimeId); }
  else fs.rmSync(path.join(owner, ".local/share/reel-editor/releases"), { recursive: true, force: true });
  const kit = unzipKit(kitZip, path.join(fresh, "kit-" + stamp), run, log);
  report.fresh = { home: fresh, downloadedRuntime: firstOfRuntime, ...kitInstall({ home: fresh, root, kit, manifestFile: path.join(kit, "release.json"), id, run, log, prove: true }) };
  write();
  if (!report.fresh.ok) return { ok: false, report, log };

  // 2. Update from the current stable release, using the stable release's own updater.
  const stable = await stableRelease({ feed: stableFeed, fetcher, feedKeys });
  if (stable.id === id) report.update = { ok: true, why: "candidate is already stable; nothing to update from" };
  else {
    const home = path.join(root, "homes", "update");
    const active = (() => { try { return path.basename(fs.realpathSync(path.join(home, ".local/share/reel-editor/current"))); } catch { return null; } })();
    if (active !== stable.id) {
      // Put the pilot home back on stable first (also proves stable still installs).
      fs.rmSync(home, { recursive: true, force: true }); fs.mkdirSync(home, { recursive: true });
      const { manifest: stableManifest, bytes: stableBytes } = await releaseManifest(stable, { fetcher });
      linkRuntime(home, root, stableManifest.runtime.id);
      const file = path.join(root, `stable-${stable.id}.json`);
      fs.writeFileSync(file, stableBytes);
      const base = kitInstall({ home, root, kit, manifestFile: file, id: stable.id, run, log });
      if (!base.ok) { report.update = { ok: false, why: `could not install stable ${stable.id} to update from: ${base.why}` }; write(); return { ok: false, report, log }; }
    }
    // Signed like the real channel: an editor that checks signatures must accept it, exactly as clients will.
    const feed = feedBytes({ id, releaseJson: `https://github.com/gpingelbiz/Ai/releases/download/reel-${id}/release.json`, sha256: sha(bytes), revision: Math.floor(now.getTime() / 1000), now });
    const { key, keyId } = signer();
    const updated = updateIn({ home, root, feed: { bytes: feed, sig: signatureFile(feed, key, keyId) }, run, log });
    report.update = { home, from: stable.id, ...updated };
    if (updated.ok) {
      const accepted = acceptIn({ home, root, id, run, log });
      report.update = { ...report.update, ok: accepted.ok, why: accepted.why, accept: accepted.ok };
    }
  }
  write();
  // Keep the newest two fresh homes for a look afterwards.
  const homes = fs.readdirSync(path.join(root, "homes")).filter((n) => n.endsWith("-fresh")).sort();
  for (const old of homes.slice(0, -2)) fs.rmSync(path.join(root, "homes", old), { recursive: true, force: true });
  return { ok: Boolean(report.fresh.ok && report.update?.ok), report, log };
}

export async function main(args = process.argv.slice(2)) {
  const [candidate, kitZip] = args;
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  if (!candidate || !kitZip || !fs.existsSync(candidate) || !fs.existsSync(kitZip)) throw new Error("Use: pilot.mjs <candidate release.json> <starter kit zip> [--root dir] [--stable-feed url]");
  const { ok, report, log } = await runPilot({ candidate, kitZip, root: opt("--root") || defaultRoot(), stableFeed: opt("--stable-feed") || STABLE_FEED });
  console.log(`pilot ${report.id}: fresh install ${report.fresh?.ok ? "ok" : "FAILED (" + report.fresh?.why + ")"}; update ${report.update ? (report.update.ok ? "ok" : "FAILED (" + report.update.why + ")") : "not run"}\nlog: ${log}`);
  if (!ok) process.exitCode = 1;
}

if (isMain(import.meta.url)) main().catch((error) => { console.error(error.message); process.exitCode = 1; });

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runPilot as realRunPilot, pilotEnv, linkRuntime, speechProven } from "../scripts/pilot.mjs";
import { generateKeyPairSync } from "node:crypto";
import { feedBytes, signatureFile, verifyFeed } from "../src/release-sign.mjs";

// A throwaway signing key; the real one lives only in Greg's MacBook Keychain.
const KEY = generateKeyPairSync("ed25519");
const KEYS = { "test-key": KEY.publicKey.export({ type: "spki", format: "der" }).toString("base64") };
const runPilot = (options) => realRunPilot({ feedKeys: KEYS, signer: () => ({ key: KEY.privateKey, keyId: "test-key" }), ...options });

const CANDIDATE = "2026.11.29.1", STABLE = "2026.11.28.1", RT = "rt-test";
function tmp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reel-pilot-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function put(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); return file; }
const manifest = (id, runtime = RT) => ({ schema: 1, id, commit: "a".repeat(40), runtime: { id: runtime, tools: { node: { version: "24.22.3" } } }, files: { "src/x.mjs": "b".repeat(64) },
  artifact: { name: `reel-editor-${id}.tar.gz`, url: `https://github.com/gpingelbiz/Ai/releases/download/reel-${id}/reel-editor-${id}.tar.gz`, sha256: "c".repeat(64), bytes: 10 } });

/** A starter kit zip holding install.sh and the candidate release.json, like brand-kit.mjs makes. */
function kitZip(dir, id) {
  const kit = path.join(dir, "zipsrc", "Your Brand Reels and Posts Kit");
  put(path.join(kit, "install.sh"), "#!/bin/bash\n"); put(path.join(kit, "Brand/brand.json"), "{}");
  put(path.join(kit, "release.json"), JSON.stringify(manifest(id)));
  const zip = path.join(dir, "kit.zip");
  assert.equal(spawnSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", kit, zip]).status, 0);
  return zip;
}

// What a test reel records when it read the speech the way an edit does and got sentences back.
const PROVEN = { matched: 17, expected: 17, ratio: 1, timings: true, told: "editing check, clear words.", given: "hotwords", words: 17, marks: 2, noPunctuation: false };

/**
 * Plays the kit installer, the home's updater and reel accept. `fail` names a step to break. `prompted` is what
 * the candidate's test reels record for the reading told the way an edit does: after the fresh install, and after
 * the update (null: an old test reel that does not make that reading). Stable's own test reel never has it.
 */
function fakeTools({ fail = new Set(), calls = [], prompted = { fresh: PROVEN, update: PROVEN }, candidate = CANDIDATE } = {}) {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env, cwd: opts.cwd });
    if (cmd === "/usr/bin/ditto") return { status: spawnSync(cmd, args).status, out: "" };
    const home = opts.env.HOME;
    if (args[0]?.endsWith("install.sh")) {
      const m = JSON.parse(fs.readFileSync(args[args.indexOf("--release") + 1], "utf8"));
      if (fail.has(`install ${m.id}`)) return { status: 1, out: "The release download does not match its check." };
      const rt = path.join(home, ".local/share/reel-editor/runtime", m.runtime.id);
      if (!fs.existsSync(rt)) put(path.join(rt, ".complete"), "{}"); // the first install of a runtime downloads it
      const app = put(path.join(home, ".local/share/reel-editor/releases", m.id, "release.json"), JSON.stringify(m));
      fs.rmSync(path.join(home, ".local/share/reel-editor/current"), { force: true });
      fs.symlinkSync(path.dirname(app), path.join(home, ".local/share/reel-editor/current"));
      put(path.join(home, ".reel/install-state.json"), JSON.stringify({ release: m.id, phases: { acceptance: true } }));
      const reading = m.id === candidate ? prompted.fresh : null;
      put(path.join(home, "Reels/install-test/accept.json"), JSON.stringify({ ok: true, release: m.id, checks: { speech: { ratio: 1 }, ...(reading ? { prompted: reading } : {}) } }));
      put(path.join(home, ".reel/env.sh"), "true\n");
      return { status: 0, out: `Editing ready (release ${m.id})\n` };
    }
    if (args.some((a) => String(a).includes("update-runner.mjs"))) {
      // The candidate feed reaches the updater signed; check it the way a signature-checking editor would.
      const feed = verifyFeed(Buffer.from(args.at(-2), "base64"), Buffer.from(args.at(-1), "base64"), { keys: KEYS });
      if (fail.has("update")) return { status: 0, out: `PILOT_RESULT ${JSON.stringify({ status: "failed", why: "smoke test failed" })}\n` };
      const base = path.join(home, ".local/share/reel-editor");
      fs.mkdirSync(path.join(base, "releases", feed.id), { recursive: true });
      fs.rmSync(path.join(base, "current"), { force: true });
      fs.symlinkSync(path.join(base, "releases", feed.id), path.join(base, "current"));
      return { status: 0, out: `PILOT_RESULT ${JSON.stringify({ status: "updated", before: STABLE, after: feed.id })}\n` };
    }
    if (args[1]?.includes("accept --json")) {
      if (fail.has("accept")) return { status: 1, out: JSON.stringify({ ok: false, error: "Reading the speech on this Mac did not finish." }) + "\n" };
      const active = path.basename(fs.realpathSync(path.join(home, ".local/share/reel-editor/current")));
      return { status: 0, out: JSON.stringify({ ok: true, release: active, checks: { speech: { ratio: 1 }, ...(prompted.update ? { prompted: prompted.update } : {}) } }) + "\n" };
    }
    throw new Error(`unexpected command ${cmd} ${args.join(" ")}`);
  };
}
function feedFetcher(stableId = STABLE) {
  const stableBytes = JSON.stringify(manifest(stableId));
  const hash = (s) => require_sha(s);
  const feed = feedBytes({ id: stableId, releaseJson: `https://example.invalid/reel-${stableId}/release.json`, sha256: hash(stableBytes), revision: 5 });
  return async (url) => {
    if (url.endsWith("reel-stable/stable.json")) return new Response(feed);
    if (url.endsWith("reel-stable/stable.json.sig")) return new Response(signatureFile(feed, KEY.privateKey, "test-key"));
    if (url.endsWith(`reel-${stableId}/release.json`)) return new Response(stableBytes);
    return new Response("missing", { status: 404 });
  };
}
import { createHash } from "node:crypto";
function require_sha(s) { return createHash("sha256").update(s).digest("hex"); }

function setup(t, id = CANDIDATE) {
  const dir = tmp(t), root = path.join(dir, "pilot");
  const candidate = put(path.join(dir, "dist", id, "release.json"), JSON.stringify(manifest(id)));
  return { dir, root, candidate, zip: kitZip(dir, id) };
}

test("pilot passes only after a fresh kit install and an update from stable both make the test reel", async (t) => {
  const s = setup(t), calls = [];
  const { ok, report } = await runPilot({ candidate: s.candidate, kitZip: s.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools({ calls }) });
  assert.equal(ok, true, JSON.stringify(report));
  assert.equal(report.fresh.downloadedRuntime, true, "the first pilot of a runtime downloads it into the home that keeps it");
  assert.equal(report.update.from, STABLE);
  const installs = calls.filter((c) => c.args[0]?.endsWith("install.sh"));
  assert.equal(installs.length, 2, "the fresh kit install, then stable into the update home");
  for (const c of installs) for (const flag of ["--brand", "--studio", "--release", "--yes", "--no-watch"]) assert.ok(c.args.includes(flag), flag);
  for (const c of calls.filter((x) => x.cmd !== "/usr/bin/ditto")) {
    assert.ok(c.env.PATH.startsWith(path.join(s.root, "bin") + ":"), "stub launchctl/open/osascript come first");
    assert.ok(!c.env.HOME.startsWith(os.homedir() + "/") || c.env.HOME.startsWith(s.root), "never Greg's home");
  }
  for (const stub of ["launchctl", "open", "osascript"]) assert.ok(fs.statSync(path.join(s.root, "bin", stub)).mode & 0o111);
  assert.equal(fs.readdirSync(path.join(s.root, "logs")).filter((f) => f.endsWith(".json")).length, 1, "a report is kept");
});

test("a later candidate links the kept runtime instead of downloading it again", async (t) => {
  const s = setup(t);
  await runPilot({ candidate: s.candidate, kitZip: s.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools() });
  const s2 = setup(t, "2026.11.30.1");
  const { ok, report } = await runPilot({ candidate: s2.candidate, kitZip: s2.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools({ candidate: "2026.11.30.1" }) });
  assert.equal(ok, true);
  assert.equal(report.fresh.downloadedRuntime, false);
  const linked = path.join(report.fresh.home, ".local/share/reel-editor/runtime", RT);
  assert.equal(fs.lstatSync(linked).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(linked), fs.realpathSync(path.join(s.root, "runtimes", RT, ".local/share/reel-editor/runtime", RT)));
});

test("a failed fresh install, update or test reel fails the pilot", async (t) => {
  for (const [step, part] of [[`install ${CANDIDATE}`, "fresh"], ["update", "update"], ["accept", "update"], [`install ${STABLE}`, "update"]]) {
    const s = setup(t);
    const { ok, report } = await runPilot({ candidate: s.candidate, kitZip: s.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools({ fail: new Set([step]) }) });
    assert.equal(ok, false, step);
    assert.equal(report[part].ok, false, step);
    if (part === "fresh") assert.equal(report.update, null, "no update test after a failed fresh install");
  }
});

test("an update home already on stable is reused; a candidate that is already stable skips the update", async (t) => {
  const s = setup(t), calls = [];
  await runPilot({ candidate: s.candidate, kitZip: s.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools({ calls }) });
  const home = path.join(s.root, "homes", "update");
  // The update home now runs the candidate; when the candidate becomes stable, the next pilot keeps that home.
  fs.rmSync(path.join(home, ".local/share/reel-editor/current"));
  fs.symlinkSync(path.join(home, ".local/share/reel-editor/releases", STABLE), path.join(home, ".local/share/reel-editor/current"));
  const again = [];
  const s2 = setup(t, "2026.11.30.1");
  await runPilot({ candidate: s2.candidate, kitZip: s2.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools({ calls: again }) });
  assert.equal(again.filter((c) => c.args[0]?.endsWith("install.sh")).length, 1, "only the fresh install; stable was already in the update home");
  const s3 = setup(t, CANDIDATE);
  const r = await runPilot({ candidate: s3.candidate, kitZip: s3.zip, root: path.join(s3.dir, "other"), fetcher: feedFetcher(CANDIDATE), run: fakeTools() });
  assert.equal(r.ok, true); assert.match(r.report.update.why, /already stable/);
});

test("pilot homes get no keys or settings from the build shell", () => {
  const saved = process.env.ELEVENLABS_API_KEY;
  process.env.ELEVENLABS_API_KEY = "fake-eleven-not-real-9";
  try {
    const env = pilotEnv("/tmp/home", "/tmp/root");
    assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "LOGNAME", "PATH", "REEL_CHECKIN", "TMPDIR", "USER"]);
    assert.equal(env.REEL_CHECKIN, "0", "a fixed off switch written by the pilot, never taken from the build shell");
  } finally { if (saved === undefined) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = saved; }
  assert.equal(linkRuntime("/tmp/nowhere-home", "/tmp/nowhere-root", "rt-x"), false, "nothing to link when no complete runtime is kept");
});

test("a test reel proves the real speech path only when the terms reached every window and sentences came back", () => {
  const reel = (prompted) => ({ ok: true, release: CANDIDATE, checks: { speech: { ratio: 1 }, ...(prompted ? { prompted } : {}) } });
  assert.equal(speechProven(reel(PROVEN)), null);
  assert.match(speechProven(reel(null)), /did not read the speech the way an edit does/, "a release from before 2026-12-01");
  assert.match(speechProven(reel({ ...PROVEN, marks: 0 })), /no punctuation marks/);
  assert.match(speechProven(reel({ ...PROVEN, marks: undefined })), /no punctuation marks/);
  assert.match(speechProven(reel({ ...PROVEN, noPunctuation: true })), /flagged as having no punctuation/);
  assert.match(speechProven(reel({ ...PROVEN, given: "prompt" })), /did not reach faster-whisper for every window \(prompt\)/, "an old faster-whisper took it as a first-window prompt");
  assert.match(speechProven(reel({ ...PROVEN, given: null })), /every window \(not given\)/);
  assert.match(speechProven(null), /did not read the speech/);
});

test("the pilot fails a candidate whose test reel does not prove the real speech path, fresh or after the update", async (t) => {
  const cases = [
    ["fresh", { fresh: null, update: PROVEN }, /did not read the speech the way an edit does/],
    ["fresh", { fresh: { ...PROVEN, marks: 0 }, update: PROVEN }, /no punctuation marks/],
    ["fresh", { fresh: { ...PROVEN, noPunctuation: true }, update: PROVEN }, /flagged as having no punctuation/],
    ["fresh", { fresh: { ...PROVEN, given: "prompt" }, update: PROVEN }, /every window/],
    ["update", { fresh: PROVEN, update: null }, /did not read the speech the way an edit does/],
    ["update", { fresh: PROVEN, update: { ...PROVEN, marks: 0 } }, /no punctuation marks/],
  ];
  for (const [part, prompted, why] of cases) {
    const s = setup(t);
    const { ok, report } = await runPilot({ candidate: s.candidate, kitZip: s.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools({ prompted }) });
    assert.equal(ok, false, JSON.stringify(prompted));
    assert.equal(report[part].ok, false);
    assert.match(report[part].why, why);
    if (part === "fresh") assert.equal(report.update, null, "no update test after a fresh install that proved nothing");
    else assert.equal(report.fresh.ok, true);
  }
  // Stable is older than this check: installing it into the update home asks for no such proof.
  const s = setup(t), calls = [];
  const { ok, report } = await runPilot({ candidate: s.candidate, kitZip: s.zip, root: s.root, fetcher: feedFetcher(), run: fakeTools({ calls }) });
  assert.equal(ok, true, JSON.stringify(report));
  const stableReel = JSON.parse(fs.readFileSync(path.join(s.root, "homes/update/Reels/install-test/accept.json"), "utf8"));
  assert.equal(stableReel.release, STABLE); assert.equal(stableReel.checks.prompted, undefined);
  // A fresh install whose kept result is another release's proves nothing either.
  const s3 = setup(t);
  const stale = fakeTools();
  const swap = (cmd, args, opts) => {
    const r = stale(cmd, args, opts);
    if (args[0]?.endsWith("install.sh") && opts.env.HOME.includes("runtimes")) put(path.join(opts.env.HOME, "Reels/install-test/accept.json"), JSON.stringify({ ok: true, release: STABLE, checks: { prompted: PROVEN } }));
    return r;
  };
  const kept = await runPilot({ candidate: s3.candidate, kitZip: s3.zip, root: s3.root, fetcher: feedFetcher(), run: swap });
  assert.equal(kept.ok, false);
  assert.match(kept.report.fresh.why, /result was not kept/);
});


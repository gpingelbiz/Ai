// A HyperFrames-only release keeps the same tools folder (2026-11-29). HyperFrames lives in the editor's
// node_modules, not in ~/.local/share/reel-editor/runtime/<id>, so a new HyperFrames pin in runtime.json must not make
// a finished tools folder look unfinished. Before this, 2026.11.29.1 (HyperFrames 0.9.104, same rt-2026.11.23-1)
// stopped every reinstall on a Mac that already had the tools: "An unfinished tools folder needs checking".
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";
import { prepareSpeech, toolsIdentity } from "../scripts/runtime.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const BASE = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "runtime/runtime.json"), "utf8"));
const withPin = (version, extra = {}) => ({ ...BASE, hyperframes: { version, _note: `pinned ${version}` }, ...extra });
const OLD = withPin("0.9.86"), NEW = withPin("0.9.104");
const BOOT = path.join(PKG_ROOT, "scripts/bootstrap-runtime.sh");

function home(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-rt-identity-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function put(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content); }

// A tools folder exactly as bootstrap-runtime.sh leaves it after a finished install from a release with `runtime`.
function finishedTools(h, runtime) {
  const rt = path.join(h, ".local/share/reel-editor/runtime", runtime.id);
  for (const bin of ["node", "npm", "npx"]) {
    put(path.join(rt, "node/bin", bin), `#!/bin/sh\necho ${bin}\n`);
    fs.mkdirSync(path.join(rt, "bin"), { recursive: true });
    fs.symlinkSync(`../node/bin/${bin}`, path.join(rt, "bin", bin));
  }
  const sums = spawnSync("shasum", ["-a", "256", "node/bin/node", "node/bin/npm", "node/bin/npx"], { cwd: rt, encoding: "utf8" });
  put(path.join(rt, ".tools-files.sha256"), sums.stdout);
  const release = path.join(h, "old-release.json");
  put(release, JSON.stringify({ runtime }));
  // The installer records the runtime with plutil, which may reorder keys.
  assert.equal(spawnSync("plutil", ["-extract", "runtime", "json", "-o", path.join(rt, ".runtime.json"), release]).status, 0);
  put(path.join(rt, ".tools-complete"), "");
  return rt;
}
function bootstrap(h, runtime) {
  const release = path.join(h, "release.json");
  put(release, JSON.stringify({ runtime }));
  // No network: a download attempt fails loudly instead of fetching anything.
  put(path.join(h, "fakebin/curl"), "#!/bin/sh\necho 'curl was called' >&2\nexit 7\n");
  fs.chmodSync(path.join(h, "fakebin/curl"), 0o755);
  return spawnSync("/bin/bash", [BOOT, release], { encoding: "utf8",
    env: { HOME: h, PATH: `${path.join(h, "fakebin")}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: os.tmpdir() } });
}

test("a reinstall with only a new HyperFrames pin keeps the finished tools folder", (t) => {
  const h = home(t);
  finishedTools(h, OLD);
  const r = bootstrap(h, NEW);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /curl was called|unfinished/);
});

test("a real tools change with the same id still stops before any download", (t) => {
  const h = home(t);
  finishedTools(h, OLD);
  const changed = withPin("0.9.104", { tools: { ...BASE.tools, node: { ...BASE.tools.node, sha256: "0".repeat(64) } } });
  const r = bootstrap(h, changed);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /An unfinished tools folder needs checking/);
  assert.doesNotMatch(r.stderr, /curl was called/);
});

test("changed tool bytes are still caught on a HyperFrames-only reinstall", (t) => {
  const h = home(t);
  const rt = finishedTools(h, OLD);
  fs.appendFileSync(path.join(rt, "node/bin/node"), "tampered\n");
  const r = bootstrap(h, NEW);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /The installed tools have changed/);
});

// The speech step's marker (runtime/<id>/.complete) as prepareSpeech wrote it before 2026-11-29: a hash of the whole
// runtime, HyperFrames pin included.
function finishedSpeech(h, runtime, { marker } = {}) {
  const rt = finishedTools(h, runtime);
  put(path.join(rt, "models/model.bin"), "weights");
  const lock = "requirements lock\n";
  put(path.join(rt, ".complete"), JSON.stringify(marker || { manifest: sha(JSON.stringify(runtime)), requirements: sha(lock),
    files: { "models/model.bin": sha("weights") } }));
  return { rt, lock };
}
function release(h, runtime, lock) {
  const m = { id: "2026.11.29.1", runtime, files: { [runtime.python.requirements]: sha(lock) } };
  put(path.join(h, ".local/share/reel-editor/releases", m.id, runtime.python.requirements), lock);
  return m;
}

test("an old speech marker is accepted when only the HyperFrames pin changed", (t) => {
  const h = home(t);
  const { lock } = finishedSpeech(h, OLD);
  prepareSpeech(h, release(h, NEW, lock));
  const state = JSON.parse(fs.readFileSync(path.join(h, ".reel/install-state.json"), "utf8"));
  assert.ok(state.phases.speech, "the speech step counts as done without reinstalling Python or the model");
});

test("an old speech marker from different speech tools is still refused", (t) => {
  const h = home(t);
  const { lock } = finishedSpeech(h, OLD);
  const other = withPin("0.9.104", { whisper: { ...BASE.whisper, revision: "f".repeat(40) } });
  assert.throws(() => prepareSpeech(h, release(h, other, lock)), /The installed speech tools have changed/);
});

test("a new speech marker carries the tools identity, which ignores HyperFrames and key order", (t) => {
  assert.equal(toolsIdentity(OLD), toolsIdentity(NEW));
  assert.equal(toolsIdentity(Object.fromEntries(Object.entries(NEW).reverse())), toolsIdentity(NEW));
  assert.notEqual(toolsIdentity({ ...NEW, python: { ...NEW.python, version: "3.12.99" } }), toolsIdentity(NEW));
  const h = home(t);
  const lock = "requirements lock\n";
  const { rt } = finishedSpeech(h, OLD, { marker: { manifest: "written by a later release", tools: toolsIdentity(OLD),
    requirements: sha(lock), files: { "models/model.bin": sha("weights") } } });
  assert.ok(fs.existsSync(path.join(rt, ".complete")));
  prepareSpeech(h, release(h, NEW, lock));
  assert.ok(JSON.parse(fs.readFileSync(path.join(h, ".reel/install-state.json"), "utf8")).phases.speech);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freezeCheck, freezeSpans } from "../src/freeze.mjs";

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "freeze-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
// A fake runner: `import cv2` probes answer by python name; the script run answers with `script`.
const runner = ({ cv2 = true, script }) => {
  const calls = [];
  const fn = async (cmd, args) => {
    calls.push([cmd, args]);
    if (args[0] === "-c") return { out: "", err: "", code: cv2 ? 0 : 1 };
    return script;
  };
  fn.calls = calls;
  return fn;
};
const frozenOut = { out: JSON.stringify({ video: "v.mp4", duration: 30, frozen: [[2.9, 5.3], [20.5, 21.6]] }) + "\n", err: "", code: 2 };
const cleanOut = { out: JSON.stringify({ video: "v.mp4", duration: 30, frozen: [] }) + "\n", err: "", code: 0 };
const args = (dir, extra = {}) => ({ workDir: dir, env: {}, faces: "/bin/faces", ...extra });

test("clean: exit 0 gives clean and writes freeze.json and freeze.txt", async (t) => {
  const dir = tmp(t); const run = runner({ script: cleanOut });
  const r = await freezeCheck("v.mp4", { ...args(dir), run });
  assert.equal(r.verdict, "clean");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "freeze.json"), "utf8")).verdict, "clean");
  assert.match(fs.readFileSync(path.join(dir, "freeze.txt"), "utf8"), /CLEAN/);
  const scriptCall = run.calls.find((c) => c[1][0] !== "-c");
  assert.ok(scriptCall[1].includes("--faces") && scriptCall[1].includes("--json") && scriptCall[1].includes("/bin/faces"));
});

test("frozen: exit 2 gives frozen with the spans", async (t) => {
  const dir = tmp(t);
  const r = await freezeCheck("v.mp4", { ...args(dir), run: runner({ script: frozenOut }) });
  assert.equal(r.verdict, "frozen");
  assert.deepEqual(r.frozen, [[2.9, 5.3], [20.5, 21.6]]);
  assert.equal(freezeSpans(r.frozen), "2.9-5.3s, 20.5-21.6s");
  assert.match(fs.readFileSync(path.join(dir, "freeze.txt"), "utf8"), /FROZEN 2\.9-5\.3s, 20\.5-21\.6s/);
});

test("overridden: a freeze with override true", async (t) => {
  const dir = tmp(t);
  const r = await freezeCheck("v.mp4", { ...args(dir, { override: true }), run: runner({ script: frozenOut }) });
  assert.equal(r.verdict, "overridden");
  assert.equal(r.frozen.length, 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "freeze.json"), "utf8")).verdict, "overridden");
});

test("override on a clean source stays clean", async (t) => {
  const r = await freezeCheck("v.mp4", { ...args(tmp(t), { override: true }), run: runner({ script: cleanOut }) });
  assert.equal(r.verdict, "clean");
});

test("unchecked: no python with cv2, or an exit that is not 0 or 2", async (t) => {
  const none = await freezeCheck("v.mp4", { ...args(tmp(t)), run: runner({ cv2: false, script: cleanOut }) });
  assert.equal(none.verdict, "unchecked");
  const crash = await freezeCheck("v.mp4", { ...args(tmp(t)), run: runner({ script: { out: "", err: "boom", code: 1 } }) });
  assert.equal(crash.verdict, "unchecked");
  assert.match(crash.reason, /exited 1/);
});

test("python is chosen in order: REEL_FREEZE_PYTHON first", async (t) => {
  const run = runner({ script: cleanOut });
  await freezeCheck("v.mp4", { ...args(tmp(t), { env: { REEL_FREEZE_PYTHON: "/opt/py" } }), run });
  assert.equal(run.calls[0][0], "/opt/py");
  assert.equal(run.calls.find((c) => c[1][0] !== "-c")[0], "/opt/py");
});

test("off: REEL_FREEZE=0 never starts python", async (t) => {
  const run = runner({ script: frozenOut });
  const r = await freezeCheck("v.mp4", { ...args(tmp(t), { env: { REEL_FREEZE: "0" } }), run });
  assert.equal(r.verdict, "off");
  assert.equal(run.calls.length, 0);
});

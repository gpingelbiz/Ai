import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { offerContentTestApp } from "../scripts/client-maintenance.mjs";

function home() {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "ct-offer-"));
  fs.mkdirSync(path.join(h, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(h, ".local", "bin", "reel"), "#!/bin/sh\n", { mode: 0o755 });
  return h;
}

test("installs the app once after an update, then never again", () => {
  const h = home(); const state = path.join(h, "state"); fs.mkdirSync(state);
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args]); return { status: 0 }; };
  assert.equal(offerContentTestApp({ home: h, state, run }).status, "installed");
  assert.deepEqual(calls, [[path.join(h, ".local", "bin", "reel"), "content-test", "install-app"]]);
  assert.equal(offerContentTestApp({ home: h, state, run }).status, "already-offered");
  assert.equal(calls.length, 1);
});

test("a client who already has the app is only marked", () => {
  const h = home(); const state = path.join(h, "state"); fs.mkdirSync(state);
  fs.mkdirSync(path.join(h, "Applications", "Content Test.app"), { recursive: true });
  let ran = false;
  assert.equal(offerContentTestApp({ home: h, state, run: () => { ran = true; return { status: 0 }; } }).status, "present");
  assert.equal(ran, false);
});

test("a failed install is tried again next week", () => {
  const h = home(); const state = path.join(h, "state"); fs.mkdirSync(state);
  const r = offerContentTestApp({ home: h, state, run: () => ({ status: 1, stderr: "osacompile broke" }) });
  assert.equal(r.status, "failed");
  assert.match(r.error, /osacompile/);
  assert.equal(fs.existsSync(path.join(state, "content-test-app.json")), false);
});

test("no reel command means nothing to do", () => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "ct-offer-"));
  assert.equal(offerContentTestApp({ home: h, state: h, run: () => { throw new Error("should not run"); } }).status, "no-reel");
});

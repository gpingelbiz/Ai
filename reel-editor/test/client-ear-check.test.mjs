import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLIENT_BASE, loadPreset } from "../src/presets.mjs";
import { deepMerge } from "../src/util.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "client-ear-check-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const folder = () => fs.mkdtempSync(path.join(root, "case-"));

// Greg's Macs leave REEL_CLIENT_MODE unset; a client machine sets it to 1. Both must give the same answer.
function withClientMode(value, fn) {
  const saved = process.env.REEL_CLIENT_MODE;
  if (value === undefined) delete process.env.REEL_CLIENT_MODE; else process.env.REEL_CLIENT_MODE = value;
  try { return fn(); } finally { if (saved === undefined) delete process.env.REEL_CLIENT_MODE; else process.env.REEL_CLIENT_MODE = saved; }
}
const brand = (extra = {}) => {
  const file = path.join(folder(), "brand-x.json");
  fs.writeFileSync(file, JSON.stringify({ name: "brand-x", extends: "pingel-brand", ...extra }));
  return file;
};

// _defaults.json carries no earCheck key at all (so a case the plan-check golden-plan harness replays from an old,
// dumped preset — which has no earCheck key and no extends to reach pingel-brand's — gets no new key either, byte
// for byte as before, REEL_EAR_CHECK=0 or not). earCheckStep (src/edit/ear-check.mjs) supplies every numeric
// default itself (window, maxWindows, maxSeconds, stretchedWord) when a preset only says enabled, and treats a
// missing earCheck block the same as `{enabled: false}`.

test("CLIENT_BASE turns the ear check off", () => {
  assert.equal(CLIENT_BASE.earCheck.enabled, false);
});

test("a client brand resolves the ear check to off, with REEL_CLIENT_MODE unset or set", () => {
  const file = brand();
  for (const mode of [undefined, "1"]) {
    withClientMode(mode, () => assert.equal(loadPreset(file).earCheck.enabled, false, `REEL_CLIENT_MODE=${mode}`));
  }
});

test("pingel-brand turning the ear check on does not reach a client brand", () => {
  // loadPreset's order for a client brand: pingel-brand, then CLIENT_BASE, then the client's own preset.
  const greg = { earCheck: { enabled: true } };
  assert.equal(deepMerge(deepMerge(greg, CLIENT_BASE), { name: "brand-x" }).earCheck.enabled, false);
});

test("a client brand that explicitly turns the ear check on for itself still wins over CLIENT_BASE", () => {
  const file = brand({ earCheck: { enabled: true } });
  assert.equal(loadPreset(file).earCheck.enabled, true);
});

test("pingel-brand itself is on, and reaches the presets built on it", () => {
  // Greg's own presets, read the way Greg's Macs read them (REEL_CLIENT_MODE unset) even when this file is run
  // with it set, which is how the done list checks it never leaks into a client's actual cuts.
  withClientMode(undefined, () => {
    assert.equal(loadPreset("pingel-brand").earCheck.enabled, true);
    for (const name of ["pingel-pro", "pingel-bold", "pingel-runway", "pingel-v2"]) {
      assert.equal(loadPreset(name).earCheck.enabled, true, name);
    }
  });
});

test("_defaults has no earCheck key at all, and the presets that don't extend pingel-brand stay off", () => {
  const base = JSON.parse(fs.readFileSync(new URL("../presets/_defaults.json", import.meta.url), "utf8"));
  assert.equal("earCheck" in base, false, "a plan replayed from an old dumped preset must pick up nothing new");
  for (const name of ["clean", "vsl", "youtube", "speaker"]) assert.ok(!loadPreset(name).earCheck?.enabled, name);
});

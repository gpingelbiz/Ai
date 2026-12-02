import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLIENT_BASE, loadPreset } from "../src/presets.mjs";
import { localEngineOf } from "../src/review.mjs";
import { deepMerge } from "../src/util.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "client-local-engine-"));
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

test("CLIENT_BASE names faster-whisper as the local engine", () => {
  assert.equal(CLIENT_BASE.transcribe.localEngine, "faster-whisper");
});

test("a client brand resolves to faster-whisper with REEL_CLIENT_MODE unset or set", () => {
  const file = brand();
  for (const mode of [undefined, "1"]) {
    withClientMode(mode, () => assert.equal(localEngineOf(loadPreset(file)), "faster-whisper", `REEL_CLIENT_MODE=${mode}`));
  }
  // Said out loud, not left to localEngineOf's fallback, so it holds when pingel-brand names an engine.
  assert.equal(loadPreset(file).transcribe.localEngine, "faster-whisper");
});

test("pingel-brand switching to whisper.cpp does not reach a client brand", () => {
  // loadPreset's order for a client brand: pingel-brand, then CLIENT_BASE, then the client's own preset.
  const greg = { transcribe: { localEngine: "whisper-cpp" } };
  assert.equal(localEngineOf(deepMerge(deepMerge(greg, CLIENT_BASE), { name: "brand-x" })), "faster-whisper");
});

test("a client brand that sets its own local engine still wins over CLIENT_BASE", () => {
  const file = brand({ transcribe: { localEngine: "whisper-cpp" } });
  assert.equal(localEngineOf(loadPreset(file)), "whisper-cpp");
});

test("pingel-brand itself is untouched by the client default", () => {
  const own = JSON.parse(fs.readFileSync(new URL("../presets/pingel-brand.json", import.meta.url), "utf8"));
  const expected = own.transcribe?.localEngine === "whisper-cpp" ? "whisper-cpp" : "faster-whisper";
  assert.equal(localEngineOf(loadPreset("pingel-brand")), expected);
  assert.equal(loadPreset("pingel-brand").transcribe.localEngine, own.transcribe?.localEngine);
});

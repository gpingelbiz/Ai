import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

// The kit installer refuses a release whose installed HyperFrames differs from runtime.json
// (scripts/runtime.mjs, "The render tool did not match this release"), so a bump must change all three together.
test("HyperFrames is pinned to one exact version in package.json, the lock and runtime.json", () => {
  const wanted = read("package.json").dependencies.hyperframes;
  assert.match(wanted, /^\d+\.\d+\.\d+$/, "package.json pins an exact version, no range");
  assert.equal(read("package-lock.json").packages["node_modules/hyperframes"].version, wanted);
  assert.equal(read("runtime/runtime.json").hyperframes.version, wanted);
});

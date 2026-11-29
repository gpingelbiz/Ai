import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// Steps and pipeline.mjs import each other (a step's default services, the finish's gate retry). Each step module
// must load first in a fresh process without touching a binding that is not ready yet.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "edit");
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"))) {
  test(`src/edit/${file} loads on its own`, () => {
    const url = pathToFileURL(path.join(dir, file)).href;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(url)}); console.log("ok");`], { encoding: "utf8" });
    assert.equal(out.trim(), "ok");
  });
}

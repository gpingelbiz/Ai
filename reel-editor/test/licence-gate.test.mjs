import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spdxPasses, checkLicences, dropPackages, readPolicy, licenceGate, syftBin, SBOM_NAME, LICENCES_NAME } from "../scripts/licence-gate.mjs";
import { renderEnv } from "../src/render.mjs";
import { PKG_ROOT } from "../src/util.mjs";
import { fakeSyft } from "./fixtures/fake-syft.mjs";

const policy = readPolicy(PKG_ROOT);
function put(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); return file; }
function tmp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reel-licence-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const pkg = (stage, name, license, extra = {}) => put(path.join(stage, "node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0", ...(license ? { license } : {}), ...extra }));
function syftOf(stage, options) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "reel-licence-syft-"));
  try {
    fakeSyft(["scan", `dir:${stage}`, "-o", `syft-json=${out}/s.json`, "-o", `spdx-json=${out}/b.json`], options);
    return JSON.parse(fs.readFileSync(`${out}/s.json`, "utf8"));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
}

/** The shape of the 2026.11.27.1 release: sharp's macOS binding plus the LGPL libvips it loads. */
function release1127(t) {
  const stage = tmp(t);
  put(path.join(stage, "src/main.mjs"), "export {};\n");
  put(path.join(stage, "package.json"), JSON.stringify({ name: "reel-editor", version: "1.0.0" }));
  pkg(stage, "hyperframes", "Apache-2.0", { optionalDependencies: { sharp: "^0.35.5" } });
  pkg(stage, "sharp", "Apache-2.0");
  pkg(stage, "@img/sharp-darwin-arm64", "Apache-2.0");
  pkg(stage, "@img/sharp-libvips-darwin-arm64", "LGPL-3.0-or-later");
  put(path.join(stage, "node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.18.7.dylib"), "fake dylib");
  pkg(stage, "mdn-data", "CC0-1.0");
  put(path.join(stage, "node_modules/.package-lock.json"), JSON.stringify({ packages: { "node_modules/sharp": {}, "node_modules/@img/sharp-libvips-darwin-arm64": {}, "node_modules/@img/sharp-darwin-arm64": {}, "node_modules/hyperframes": {} } }));
  put(path.join(stage, "assets/fonts/Inter.ttf"), "fake font");
  put(path.join(stage, "assets/vendor/gsap.min.js"), "/*! GSAP 3.15.0\n * Subject to the terms at https://gsap.com/standard-license.\n */\n");
  put(path.join(stage, "assets/browser/chrome-headless-shell-mac-arm64/chrome-headless-shell"), "fake chrome");
  put(path.join(stage, "assets/browser/chrome-headless-shell-mac-arm64/LICENSE.headless_shell"), "fake notices");
  return stage;
}
const problemsOf = (stage, options) => checkLicences({ stage, syft: syftOf(stage, options), policy }).problems;

test("SPDX expressions: OR needs one allowed side, AND needs both, WITH only adds permissions", () => {
  const ok = (id) => ["MIT", "Apache-2.0", "BSD-3-Clause"].includes(id);
  assert.equal(spdxPasses("MIT", ok), true);
  assert.equal(spdxPasses("(MIT OR GPL-3.0-only)", ok), true);
  assert.equal(spdxPasses("MIT and LGPL-3.0-or-later", ok), false);
  assert.equal(spdxPasses("Apache-2.0 WITH LLVM-exception", ok), true);
  assert.equal(spdxPasses("(MIT AND BSD-3-Clause) OR GPL-2.0", ok), true);
  assert.equal(spdxPasses("LicenseRef-Custom", ok), false);
  for (const bad of ["", "MIT AND", "(MIT", "OR MIT", "SEE LICENSE IN LICENSE"]) assert.throws(() => spdxPasses(bad, ok));
});

test("failing fixture: the 11-27 release shape is refused on the LGPL libvips, and only on that", (t) => {
  const problems = problemsOf(release1127(t));
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0], /@img\/sharp-libvips-darwin-arm64 1\.0\.0 .* is LGPL-3\.0-or-later, which is outside the licence list/);
});

test("passing fixture: dropping sharp removes the binding, the LGPL library and their lock entries, then the gate passes", (t) => {
  const stage = release1127(t);
  assert.deepEqual(dropPackages(stage, policy), ["node_modules/@img/sharp-darwin-arm64", "node_modules/@img/sharp-libvips-darwin-arm64", "node_modules/sharp"]);
  assert.equal(fs.existsSync(path.join(stage, "node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.18.7.dylib")), false);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(stage, "node_modules/.package-lock.json"), "utf8")).packages), ["node_modules/hyperframes"]);
  const { problems, components } = checkLicences({ stage, syft: syftOf(stage), policy });
  assert.deepEqual(problems, []);
  const by = Object.fromEntries(components.map((c) => [c.name, c.decision]));
  assert.equal(by["mdn-data"], "allowed", "CC0 is fine for a data-only package");
  assert.match(by["GSAP 3"], /^exception \(Greg 2026-11-28\)$/);
  assert.match(by["Chrome for Testing headless shell (render browser)"], /^exception/);
  assert.equal(by.Inter, "allowed");
});

test("unknown files, unlisted packages, missing or unreadable licences and CC0 code all stop the gate", (t) => {
  let stage = release1127(t); dropPackages(stage, policy);
  put(path.join(stage, "assets/vendor/mystery.js"), "who wrote this?");
  assert.match(problemsOf(stage).join("\n"), /1 file\(s\) have no licence on record: assets\/vendor\/mystery\.js/);

  stage = release1127(t); dropPackages(stage, policy);
  pkg(stage, "hidden-dep", "MIT");
  assert.match(problemsOf(stage, { hide: ["hidden-dep"] }).join("\n"), /Syft did not list the installed package in node_modules\/hidden-dep\//);

  stage = release1127(t); dropPackages(stage, policy);
  pkg(stage, "no-licence", null);
  pkg(stage, "custom", "SEE LICENSE IN EULA.txt");
  pkg(stage, "broken", "MIT AND");
  pkg(stage, "cc0-code", "CC0-1.0");
  const text = problemsOf(stage).join("\n");
  assert.match(text, /no-licence 1\.0\.0 .* has no licence on record/);
  assert.match(text, /custom 1\.0\.0 .* cannot be read: "SEE LICENSE IN EULA\.txt"/);
  assert.match(text, /broken 1\.0\.0 .* cannot be read/);
  assert.match(text, /cc0-code 1\.0\.0 .* is CC0-1\.0, which is outside/, "CC0 is an asset licence, not for code packages");
});

test("an approved exception still needs its notice and its copyright header", (t) => {
  let stage = release1127(t); dropPackages(stage, policy);
  fs.rmSync(path.join(stage, "assets/browser/chrome-headless-shell-mac-arm64/LICENSE.headless_shell"));
  assert.match(problemsOf(stage).join("\n"), /LICENSE\.headless_shell is missing/);
  stage = release1127(t); dropPackages(stage, policy);
  put(path.join(stage, "assets/vendor/gsap.min.js"), "!function(){}();\n");
  assert.match(problemsOf(stage).join("\n"), /GSAP 3 is allowed only with its copyright header/);
});

test("every client-downloaded runtime tool needs a licence record; the real policy covers today's runtime", (t) => {
  const stage = release1127(t); dropPackages(stage, policy);
  const runtime = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "runtime/runtime.json"), "utf8"));
  const ok = checkLicences({ stage, syft: syftOf(stage), policy, runtime });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.downloaded.map((d) => d.name), ["node", "ffmpeg", "ffprobe", "uv", "yt-dlp", "cloudflared", "python", "whisper"]);
  const added = { ...runtime, tools: { ...runtime.tools, newtool: { version: "1" } } };
  assert.match(checkLicences({ stage, syft: syftOf(stage), policy, runtime: added }).problems.join("\n"), /pins newtool, but licences\/policy\.json has no licence/);
});

test("the gate writes the SBOM and report, and fails closed when Syft is missing", (t) => {
  const stage = release1127(t), out = tmp(t);
  const run = (cmd, args) => { assert.equal(path.basename(cmd), "syft"); return fakeSyft(args); };
  assert.throws(() => licenceGate({ stage, outDir: out, policy, run }), /licence check stopped the release:\n- @img\/sharp-libvips/);
  assert.match(JSON.parse(fs.readFileSync(path.join(out, LICENCES_NAME), "utf8")).problems[0], /LGPL/);
  dropPackages(stage, policy);
  const result = licenceGate({ stage, outDir: out, policy, run });
  assert.equal(result.sbom.name, SBOM_NAME); assert.match(result.sbom.sha256, /^[a-f0-9]{64}$/);
  assert.ok(fs.existsSync(path.join(out, SBOM_NAME)));
  assert.equal(fs.existsSync(path.join(out, "syft.json")), false, "the working file is not left behind");
  assert.deepEqual(result.licences.exceptions.sort(), ["Chrome for Testing headless shell (render browser)", "GSAP 3"]);
  const missing = () => { throw new Error("spawn syft ENOENT"); };
  assert.throws(() => licenceGate({ stage, outDir: tmp(t), policy, run: missing }), /Syft must be on the build Mac/);
  assert.equal(syftBin({ REEL_SYFT: "/x/syft" }), "/x/syft");
  assert.equal(syftBin({}, () => false), "syft");
});

test("renders never let HyperFrames download sharp, and keep any other opt-outs", (t) => {
  const saved = process.env.HYPERFRAMES_NO_OPTIONAL_INSTALL;
  t.after(() => { if (saved === undefined) delete process.env.HYPERFRAMES_NO_OPTIONAL_INSTALL; else process.env.HYPERFRAMES_NO_OPTIONAL_INSTALL = saved; });
  delete process.env.HYPERFRAMES_NO_OPTIONAL_INSTALL;
  assert.equal(renderEnv().HYPERFRAMES_NO_OPTIONAL_INSTALL, "sharp");
  process.env.HYPERFRAMES_NO_OPTIONAL_INSTALL = "@google/genai";
  assert.equal(renderEnv().HYPERFRAMES_NO_OPTIONAL_INSTALL, "@google/genai,sharp");
  process.env.HYPERFRAMES_NO_OPTIONAL_INSTALL = "1";
  assert.equal(renderEnv().HYPERFRAMES_NO_OPTIONAL_INSTALL, undefined, "1 already turns every optional install off");
});

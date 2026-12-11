// Shared helpers for the installer app tests. Every Apple and signing tool is a fake on PATH: no test calls the real
// xcrun, notarytool, codesign, stapler or spctl, and every cache lives in the test's own temp folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../../src/util.mjs";

export function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "firstopen-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
export function put(file, body, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode });
}
export function run(cmd, args, env) {
  return spawnSync(cmd, args, { cwd: PKG_ROOT, env, encoding: "utf8" });
}
export function kitAt(root, studio) {
  const kit = path.join(root, `Zack and Kat's "Reels" $kit`);
  fs.mkdirSync(path.join(kit, "Brand"), { recursive: true });
  const name = studio ? "Install Reels" : "Install Reel Editor";
  fs.copyFileSync(path.join(PKG_ROOT, "kit", `${name}.command`), path.join(kit, `${name}.command`));
  put(path.join(kit, "release.json"), "{}");
  for (const file of ["my-brand.json", "brand.json"]) put(path.join(kit, "Brand", file), "{}");
  return { kit, name };
}
// Fake tool switches (environment variables, so a test can change them between runs):
//   FAKE_INFO   = Accepted | "In Progress" | Invalid | fail   what `notarytool info` answers (default: Accepted, or
//                 Invalid when the tools were made with accepted:false)
//   FAKE_STAPLE = fail                                         `stapler staple` fails
//   FAKE_SLOW   = <tool>                                       that tool sleeps 2 seconds
//   FAKE_HANG   = <tool>                                       that tool hangs for 30 seconds
//   FAKE_FAIL_ONCE = <tool>                                    that tool's first call fails
export function signingTools(t, { identity = true, profile = true, accepted = true, fail = "" } = {}) {
  const root = temporary(t), bin = path.join(root, "bin"), log = path.join(root, "calls.jsonl");
  const fake = `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const tool = path.basename(process.argv[1]), args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({tool, args}) + '\\n');
if (process.env.FAKE_SLOW === tool) execFileSync('/bin/sleep', ['2']);
if (tool === 'security') console.log(${JSON.stringify(identity ? '  1) ABCDEF "Developer ID Application: Test (TEAM)"\n  1 valid identities found' : '  0 valid identities found')});
if (tool === 'xcrun' && args[0] === 'notarytool') {
  if (args[1] === 'history') process.exit(${profile ? 0 : 1});
  if (args[1] === 'submit') console.log(JSON.stringify({ id: '11111111-2222-3333-4444-555555555555', message: 'Successfully uploaded file' }));
  if (args[1] === 'info') {
    const answer = process.env.FAKE_INFO || ${JSON.stringify(accepted ? "Accepted" : "Invalid")};
    if (answer === 'fail') process.exit(1);
    console.log(JSON.stringify({ id: args[2], status: answer }));
  }
  if (args[1] === 'log') fs.writeFileSync(args.at(-1), JSON.stringify({ status: 'Invalid', issues: [] }));
}
if (tool === 'xcrun' && args[0] === 'stapler' && args[1] === 'staple' && process.env.FAKE_STAPLE === 'fail') process.exit(1);
if (tool === 'osacompile') {
  const app = args[args.indexOf('-o') + 1];
  fs.mkdirSync(app, {recursive: true});
  fs.copyFileSync(args.at(-1), path.join(app, 'source.applescript'));
}
if (tool === 'codesign' && args.includes('--entitlements')) fs.copyFileSync(args[args.indexOf('--entitlements') + 1], path.join(args.at(-1), 'signed-entitlements.plist'));
if (tool === 'ditto') {
  if (args.includes('--norsrc')) execFileSync('/usr/bin/ditto', args);
  else fs.writeFileSync(args.at(-1), 'fake zip');
}
if (tool === ${JSON.stringify(fail)}) process.exit(1);
if (process.env.FAKE_HANG === tool) { const end = Date.now() + 30000; while (Date.now() < end) {} }
const once = process.env.FAKE_FAIL_ONCE, marker = process.env.FAKE_LOG + '.failed-once';
if (once === tool && !fs.existsSync(marker)) { fs.writeFileSync(marker, ''); process.exit(1); }
`;
  for (const tool of ["security", "xcrun", "codesign", "osacompile", "plutil", "ditto", "spctl"]) put(path.join(bin, tool), fake, 0o755);
  // The cache stays in the test's temp folder: npm test runs inside the nightly release build and must never put a
  // fake app in the real cache.
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, REEL_NOTARY_PROFILE: "reel saved profile", REEL_INSTALLER_CACHE: path.join(root, "installer-cache") };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  return { root, env, calls };
}

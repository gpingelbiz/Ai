import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { APP_NAME, appletSource, installApp } from "../src/content-test/app/launcher.mjs";

const APP_FILE = "Content Test.app";
const MARKER = "Contents/Resources/content-test-app.marker";

test("applet quotes both path layers and passes all dropped paths to one shell call", () => {
  assert.equal(APP_NAME, "Content Test");
  const source = appletSource({ envFile: "/tmp/Coach's settings/env.sh", reelBin: '/tmp/Coach\'s "Local" \\tools/reel' });
  const prefix = String.raw`if [ -f '/tmp/Coach'\\''s settings/env.sh' ]; then . '/tmp/Coach'\\''s settings/env.sh'; fi; nohup '/tmp/Coach'\\''s \"Local\" \\tools/reel' content-test app`;
  assert.ok(source.includes(`on run\n    do shell script "${prefix} >/dev/null 2>&1 &"\nend run`));
  assert.ok(source.includes(`on open theItems\n    set launchCommand to "${prefix}"`));
  assert.match(source, /set launchCommand to launchCommand & " --add"[\s\S]+repeat with anItem in theItems\n\s+set launchCommand to launchCommand & " " & \(quoted form of \(POSIX path of \(contents of anItem\)\)\)/);
  assert.match(source, /do shell script \(launchCommand & " >\/dev\/null 2>&1 &"\)\nend open/);
  assert.equal((source.match(/do shell script/g) ?? []).length, 2);
  assert.doesNotMatch(source, /pingel|greg|tell application/i);
});

async function tempHome(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "content-test-launcher-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  return home;
}

async function fixture(t) {
  const home = await tempHome(t);
  const calls = [], logs = [];
  let source;
  const deps = {
    homedir: () => home,
    log: (line) => logs.push(line),
    async exec(command, args) {
      calls.push([command, ...args]);
      if (command === "osacompile") {
        source = await fs.readFile(args[2], "utf8");
        await fs.mkdir(path.join(args[1], "Contents", "Resources"), { recursive: true });
      }
      if (command === "codesign" && args[0] === "--force") {
        assert.ok((await fs.lstat(path.join(args.at(-1), MARKER))).isFile());
      }
      return { status: 0 };
    },
  };
  return { home, deps, calls, logs, get source() { return source; },
    installed: path.join(home, "Applications", APP_FILE), link: path.join(home, "Desktop", "Reels", APP_FILE) };
}

test("installer builds, names, signs, verifies and links the app", async (t) => {
  const f = await fixture(t);
  assert.equal(await installApp([], f.deps), f.installed);
  const [, , app, source] = f.calls[0];
  assert.equal(path.basename(app), APP_FILE);
  assert.equal(path.extname(source), ".applescript");
  const plist = path.join(app, "Contents", "Info.plist");
  assert.deepEqual(f.calls, [
    ["osacompile", "-o", app, source],
    ["plutil", "-replace", "CFBundleIdentifier", "-string", "local.reels.content-test", plist],
    ["plutil", "-replace", "CFBundleName", "-string", "Content Test", plist],
    ["codesign", "--force", "--deep", "--sign", "-", app],
    ["codesign", "--verify", "--deep", "--strict", app],
  ]);
  assert.equal(f.source, appletSource({ envFile: path.join(f.home, ".reel", "env.sh"), reelBin: path.join(f.home, ".local", "bin", "reel") }));
  assert.ok((await fs.lstat(path.join(f.installed, MARKER))).isFile());
  assert.deepEqual(await fs.readdir(path.dirname(f.installed)), [APP_FILE]);
  assert.equal(await fs.readlink(f.link), f.installed);
  assert.deepEqual(f.logs, [f.installed]);
});

test("installer leaves an app without the marker alone", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(f.installed, { recursive: true });
  const old = path.join(f.installed, "original");
  await fs.writeFile(old, "keep me");
  await assert.rejects(installApp([], f.deps), /was not installed by this installer/);
  assert.equal(await fs.readFile(old, "utf8"), "keep me");
  assert.deepEqual(f.calls, []);
});

test("installer replaces a marked app and updates an existing desktop symlink", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.dirname(path.join(f.installed, MARKER)), { recursive: true });
  await fs.writeFile(path.join(f.installed, MARKER), "previous marker");
  await fs.writeFile(path.join(f.installed, "old"), "previous app");
  await fs.mkdir(path.dirname(f.link), { recursive: true });
  await fs.symlink(path.join(f.home, "other app"), f.link);
  await installApp([], f.deps);
  await assert.rejects(fs.lstat(path.join(f.installed, "old")), { code: "ENOENT" });
  assert.equal(await fs.readFile(path.join(f.installed, MARKER), "utf8"), "Content Test\n");
  assert.equal(await fs.readlink(f.link), f.installed);
});

test("installer preserves a marked app when verification fails", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.dirname(path.join(f.installed, MARKER)), { recursive: true });
  await fs.writeFile(path.join(f.installed, MARKER), "previous marker");
  const exec = f.deps.exec;
  f.deps.exec = (command, args) => command === "codesign" && args[0] === "--verify" ? { status: 1 } : exec(command, args);
  await assert.rejects(installApp([], f.deps), /Could not verify the Content Test app signature/);
  assert.equal(await fs.readFile(path.join(f.installed, MARKER), "utf8"), "previous marker");
  assert.deepEqual(await fs.readdir(path.dirname(f.installed)), [APP_FILE]);
  assert.deepEqual(f.logs, []);
});

test("installer does not overwrite a regular desktop item", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.dirname(f.link), { recursive: true });
  await fs.writeFile(f.link, "keep me");
  await installApp([], f.deps);
  assert.equal(await fs.readFile(f.link, "utf8"), "keep me");
});

test("installer honors a custom destination and skips the desktop with --no-desktop", async (t) => {
  const f = await fixture(t);
  const dest = path.join(f.home, "Other Apps");
  assert.equal(await installApp(["--dest", dest, "--no-desktop"], f.deps), path.join(dest, APP_FILE));
  await assert.rejects(fs.lstat(path.join(f.home, "Desktop")), { code: "ENOENT" });
});

test("macOS builds a signed droplet that still verifies after installation", async (t) => {
  if (process.platform !== "darwin") return t.skip("AppleScript app bundles require macOS");
  try { await fs.access("/usr/bin/osacompile", constants.X_OK); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "EACCES") return t.skip("osacompile is not available");
    throw error;
  }
  const home = await tempHome(t);
  const deps = { home, log() {}, exec(tool, args) {
    const result = spawnSync(path.join("/usr/bin", tool), args, { encoding: "utf8" });
    if (result.status !== 0) t.diagnostic(`${tool} ${result.error?.message ?? result.stderr}`);
    return result;
  } };
  const installed = await installApp(["--dest", path.join(home, `Coach's "Apps"`), "--no-desktop"], deps);
  const verify = deps.exec("codesign", ["--verify", "--deep", "--strict", installed]);
  assert.equal(verify.status, 0, verify.stderr || verify.error?.message);
  const plist = path.join(installed, "Contents", "Info.plist");
  const metadata = deps.exec("plutil", ["-convert", "json", "-o", "-", plist]);
  assert.equal(metadata.status, 0, metadata.stderr || metadata.error?.message);
  const info = JSON.parse(metadata.stdout);
  assert.equal(info.CFBundleIdentifier, "local.reels.content-test");
  assert.equal(info.CFBundleName, APP_NAME);
  assert.ok(info.CFBundleDocumentTypes?.length, "the app registers for dropped files");
});

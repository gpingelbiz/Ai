import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";
import { LAUNCHER_SCRIPT, launcherPath, ensureLauncher } from "../src/launcher.mjs";

const tmp = (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "launcher-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
};
const file = (home) => path.join(home, ".local", "bin", "reel");
const withRelease = (home) => fs.mkdirSync(path.join(home, ".local", "share", "reel-editor", "current"), { recursive: true });

test("launcher: the text is the heredoc in install.sh, byte for byte", () => {
  const lines = fs.readFileSync(path.join(PKG_ROOT, "install.sh"), "utf8").split("\n");
  const start = lines.findIndex((l) => /<<'LAUNCHER'/.test(l));
  const end = lines.findIndex((l, i) => i > start && l === "LAUNCHER");
  assert.ok(start > 0 && end > start);
  assert.equal(lines.slice(start + 1, end).join("\n") + "\n", LAUNCHER_SCRIPT);
});

test("launcher: written once when a release is there, never over a symlink or a file it did not write", (t) => {
  const home = tmp(t);
  assert.equal(launcherPath({ home }), null);
  assert.equal(ensureLauncher({ home }).status, "no-release");
  assert.equal(fs.existsSync(file(home)), false);
  withRelease(home);
  assert.equal(ensureLauncher({ home }).status, "written");
  assert.equal(fs.readFileSync(file(home), "utf8"), LAUNCHER_SCRIPT);
  assert.equal(fs.statSync(file(home)).mode & 0o777, 0o755);
  assert.equal(launcherPath({ home }), file(home));
  assert.equal(ensureLauncher({ home }).status, "present");
  assert.deepEqual(fs.readdirSync(path.dirname(file(home))), ["reel"]);

  // An npm install leaves a symlink here (Greg's MacBook). It is never replaced, even with the same text behind it.
  const other = tmp(t);
  withRelease(other);
  fs.mkdirSync(path.dirname(file(other)), { recursive: true });
  const target = path.join(other, "npm-reel.mjs");
  fs.writeFileSync(target, LAUNCHER_SCRIPT);
  fs.symlinkSync(target, file(other));
  assert.equal(launcherPath({ home: other }), null);
  assert.equal(ensureLauncher({ home: other }).status, "foreign");
  assert.equal(fs.lstatSync(file(other)).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(file(other)), target);

  // A file someone else wrote stays exactly as it is.
  const third = tmp(t);
  withRelease(third);
  fs.mkdirSync(path.dirname(file(third)), { recursive: true });
  fs.writeFileSync(file(third), "#!/bin/sh\necho mine\n");
  assert.equal(launcherPath({ home: third }), null);
  assert.equal(ensureLauncher({ home: third }).status, "foreign");
  assert.equal(fs.readFileSync(file(third), "utf8"), "#!/bin/sh\necho mine\n");
});

test("launcher: runs a command through current, and still does after current moves and the old release is gone", (t) => {
  const home = tmp(t);
  const share = path.join(home, ".local", "share", "reel-editor");
  const runtime = path.join(share, "runtime", "rt1");
  fs.mkdirSync(path.join(runtime, "bin"), { recursive: true });
  fs.symlinkSync(process.execPath, path.join(runtime, "bin", "node"));
  fs.mkdirSync(path.join(home, ".reel"), { recursive: true });
  fs.writeFileSync(path.join(home, ".reel", "env.sh"), `export REEL_RUNTIME='${runtime}'\n`);
  fs.mkdirSync(path.join(share, "releases"), { recursive: true });
  const release = (id) => fs.symlinkSync(PKG_ROOT, path.join(share, "releases", id));
  const point = (id) => { const link = path.join(share, "current"); fs.rmSync(link, { force: true }); fs.symlinkSync(path.join(share, "releases", id), link); };
  release("R1"); point("R1");
  assert.equal(ensureLauncher({ home }).status, "written");
  const folder = path.join(home, "publish");
  fs.mkdirSync(folder);
  const run = () => spawnSync(launcherPath({ home }), ["studio", "publish", "scan", "--profile", "greg", "--folder", folder], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home }, timeout: 60000 });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).profile, "greg");
  release("R2"); point("R2");
  fs.rmSync(path.join(share, "releases", "R1"), { force: true });
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout).ready, []);
});

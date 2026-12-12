// The installer app's AppleScript handlers, run for real with osascript on temp folders. The run handler is never
// called, and nothing here touches mount, Spotlight or the real home folder. Skipped off macOS.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { put, run, kitAt, signingTools } from "./fixtures/installer-tools.mjs";

const OSACOMPILE = "/usr/bin/osacompile", OSASCRIPT = "/usr/bin/osascript";
const skip = process.platform !== "darwin" || !fs.existsSync(OSACOMPILE) || !fs.existsSync(OSASCRIPT) ? "needs macOS osacompile" : false;
const FIX = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "translocation-mount-lines.json"), "utf8"));

const lit = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').split("\n").join('" & linefeed & "')}"`;
const arg = (v) => Array.isArray(v) ? `{${v.map(lit).join(", ")}}` : lit(v);

// Builds a real kit with the fake signing tools, then compiles the generated AppleScript with the real osacompile.
function applet(t, studio) {
  const tools = signingTools(t), k = kitAt(path.join(tools.root, "kit"), studio);
  put(path.join(k.kit, "install.sh"), "unused");
  const result = run("/bin/bash", ["scripts/make-installer-app.sh", k.kit], tools.env);
  assert.equal(result.status, 0, result.stderr);
  const source = fs.readFileSync(path.join(k.kit, `${k.name}.app`, "source.applescript"), "utf8");
  const file = path.join(tools.root, "installer.applescript"), compiled = path.join(tools.root, "installer.scpt");
  fs.writeFileSync(file, source);
  const c = spawnSync(OSACOMPILE, ["-o", compiled, file], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stderr);
  const call = (expr) => {
    const r = spawnSync(OSASCRIPT, ["-e", `set s to load script POSIX file ${lit(compiled)}`, "-e", "tell s", "-e",
      `set r to ${expr}`, "-e", "end tell", "-e", "if class of r is list then set AppleScript's text item delimiters to linefeed", "-e", "return (r as text)"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr + expr);
    return r.stdout.replace(/\n$/, "");
  };
  return { ...tools, call, source, name: k.name };
}
const handler = (name, ...args) => `${name}(${args.map(arg).join(", ")})`;

const mountLine = (source, mountPoint = FIX.mountPoint) => `${source} on ${mountPoint} ${FIX.flags}`;
const other = "/dev/disk3s1 on / (apfs, sealed, local, read-only, journaled)";
const NAMES = ["Plain Kit", `Zack and Kat's "Reels" Kit`, "Kit (1)", "A & B's Kit (2)", "Kit $HOME `x`"];

for (const studio of [false, true]) {
  test(`the generated applet compiles, and translocatedOriginal finds the real folder in both mount forms: studio=${studio}`, { skip }, (t) => {
    const a = applet(t, studio), app = `${a.name}.app`;
    for (const name of NAMES) {
      const real = `/Users/someone/Downloads/${name}`;
      const translocated = `${FIX.mountPoint}/${app}/`;
      const wanted = `${real}/${app}`;
      // Form 1: the mount source is the .app itself.
      assert.equal(a.call(handler("translocatedOriginal", translocated, [other, mountLine(`${real}/${app}`)].join("\n"))), wanted, name);
      // Form 2: the mount source is the folder that holds the app.
      assert.equal(a.call(handler("translocatedOriginal", translocated, [other, mountLine(real)].join("\n"))), wanted, name);
      // The running path may or may not carry /private.
      const bare = translocated.replace(/^\/private/, "");
      assert.equal(a.call(handler("translocatedOriginal", bare, mountLine(real))), wanted, name);
      assert.equal(a.call(handler("translocatedOriginal", translocated, mountLine(real, FIX.mountPoint.replace(/^\/private/, "")))), wanted, name);
    }
    // The mount point may be the app folder's parent (no /d): same answer.
    const flat = FIX.mountPoint.replace(/\/d$/, "");
    assert.equal(a.call(handler("translocatedOriginal", `${flat}/${app}/`, mountLine("/Users/s/Downloads/Kit", flat))), `/Users/s/Downloads/Kit/${app}`);
    // No match, another translocation, a normal path, and empty mount text all give "".
    assert.equal(a.call(handler("translocatedOriginal", `${FIX.mountPoint}/${app}/`, other)), "");
    assert.equal(a.call(handler("translocatedOriginal", `${FIX.mountPoint}/${app}/`, mountLine("/x/Kit", FIX.mountPoint.replace("6B0AEBA7", "11111111")))), "");
    assert.equal(a.call(handler("translocatedOriginal", `/Users/s/Downloads/Kit/${app}/`, mountLine("/x/Kit"))), "");
    assert.equal(a.call(handler("translocatedOriginal", `${FIX.mountPoint}/${app}/`, "")), "");
    // plausibleOriginal: only a real path with this app's name that is not itself a translocation.
    assert.equal(a.call(handler("plausibleOriginal", `/Users/s/Downloads/Kit/${app}`)), "true");
    assert.equal(a.call(handler("plausibleOriginal", `${FIX.mountPoint}/${app}`)), "false");
    assert.equal(a.call(handler("plausibleOriginal", `Kit/${app}`)), "false");
    assert.equal(a.call(handler("plausibleOriginal", "/Users/s/Downloads/Kit/Other.app")), "false");
    // The real shape captured on this Mac: the source is the .app, the mount point has no /d, the app runs from <mount>/d/.
    const C = FIX.captured;
    const capSource = C.source.replace("Install Reels.app", app);
    const capRunning = C.runningApp.replace("Install Reels.app", app);
    const capLine = `${capSource} on ${C.mountPoint} ${C.flags}`;
    assert.equal(a.call(handler("translocatedOriginal", capRunning, [other, capLine].join("\n"))), capSource);
    assert.equal(a.call(handler("translocatedOriginal", capRunning.replace(/^\/private/, ""), capLine)), capSource);
    assert.equal(a.call(handler("plausibleOriginal", capSource)), "true");
  });

  test(`kitOK needs the Install file, release.json, Brand and this kit's own .command: studio=${studio}`, { skip }, (t) => {
    const a = applet(t, studio), good = kitAt(path.join(a.root, "good"), studio);
    put(path.join(good.kit, "install.sh"), "x");
    assert.equal(a.call(handler("kitOK", good.kit)), "true");
    const noBrand = kitAt(path.join(a.root, "nobrand"), studio);
    put(path.join(noBrand.kit, "install.sh"), "x");
    fs.rmSync(path.join(noBrand.kit, "Brand"), { recursive: true });
    assert.equal(a.call(handler("kitOK", noBrand.kit)), "false");
    const noInstall = kitAt(path.join(a.root, "noinstall"), studio);
    assert.equal(a.call(handler("kitOK", noInstall.kit)), "false");
    const wrongKind = kitAt(path.join(a.root, "wrong"), !studio);
    put(path.join(wrongKind.kit, "install.sh"), "x");
    assert.equal(a.call(handler("kitOK", wrongKind.kit)), "false", "a studio app never takes an editor kit, nor the reverse");
    assert.equal(a.call(handler("kitOK", path.join(a.root, "missing"))), "false");
  });

  test(`keepKits drops translocation copies and non-kits, and sorts newest first: studio=${studio}`, { skip }, (t) => {
    const a = applet(t, studio), app = `${a.name}.app`, kits = [];
    for (const [i, age] of [[0, 300], [1, 10], [2, 100]]) {
      const k = kitAt(path.join(a.root, `k${i}`), studio);
      put(path.join(k.kit, "install.sh"), "x");
      const when = new Date(Date.now() - age * 1000);
      fs.utimesSync(k.kit, when, when);
      kits.push(k.kit);
    }
    const bare = path.join(a.root, "bare");
    fs.mkdirSync(bare);
    const lines = [
      path.join(kits[0], app), path.join(kits[1], app), `${FIX.mountPoint}/${app}`, path.join(bare, app),
      path.join(kits[2], app) + "/", path.join(kits[1], app), "", path.join(kits[0], "Other.app"),
    ].join("\n");
    assert.equal(a.call(handler("keepKits", lines)), [kits[1], kits[2], kits[0]].join("\n"));
    assert.equal(a.call(handler("keepKits", "")), "");
  });

  test(`scanFolders stops at the first folder with a kit and looks three levels down: studio=${studio}`, { skip }, (t) => {
    const a = applet(t, studio), app = `${a.name}.app`;
    const first = path.join(a.root, "first"), second = path.join(a.root, "second"), empty = path.join(a.root, "empty"), deep = path.join(a.root, "deep");
    fs.mkdirSync(empty);
    const make = (dir, name) => { const k = kitAt(path.join(dir, name), studio); put(path.join(k.kit, "install.sh"), "x"); fs.mkdirSync(path.join(k.kit, app), { recursive: true }); return k.kit; };
    const inSecond = make(second, "one");
    const inFirst = make(first, "two");
    make(path.join(deep, "a", "b", "c"), "too deep");
    assert.equal(a.call(handler("scanFolders", [empty, first, second])), inFirst, "the first folder with a match wins");
    assert.equal(a.call(handler("scanFolders", [empty, second, first])), inSecond);
    assert.equal(a.call(handler("scanFolders", [empty, deep, path.join(a.root, "nothing here")])), "");
  });

  test(`the generated applet source keeps every shell value quoted: studio=${studio}`, { skip }, (t) => {
    const a = applet(t, studio);
    assert.match(a.source, new RegExp(`^property appName : "${a.name}"$`, "m"));
    assert.match(a.source, new RegExp(`^property studioFlag : "${studio ? " --studio" : ""}"$`, "m"));
    assert.doesNotMatch(a.source, new RegExp(a.root));
  });
}

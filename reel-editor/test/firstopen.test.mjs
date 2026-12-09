import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { personalizeStartHere, personalizeSetupGuide } from "../src/brandkit.mjs";
import { copyApp } from "../scripts/release.mjs";
import { fileHash } from "../src/release.mjs";
import { PKG_ROOT } from "../src/util.mjs";

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "firstopen-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function put(file, body, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode });
}
function run(cmd, args, env) {
  return spawnSync(cmd, args, { cwd: PKG_ROOT, env, encoding: "utf8" });
}
function kitAt(root, studio) {
  const kit = path.join(root, `Zack and Kat's "Reels" $kit`);
  fs.mkdirSync(path.join(kit, "Brand"), { recursive: true });
  const name = studio ? "Install Reels" : "Install Reel Editor";
  fs.copyFileSync(path.join(PKG_ROOT, "kit", `${name}.command`), path.join(kit, `${name}.command`));
  put(path.join(kit, "release.json"), "{}");
  for (const file of ["my-brand.json", "brand.json"]) put(path.join(kit, "Brand", file), "{}");
  return { kit, name };
}
function signingTools(t, { identity = true, profile = true, accepted = true, fail = "" } = {}) {
  const root = temporary(t), bin = path.join(root, "bin"), log = path.join(root, "calls.jsonl");
  const fake = `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const tool = path.basename(process.argv[1]), args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({tool, args}) + '\\n');
if (tool === 'security') console.log(${JSON.stringify(identity ? '  1) ABCDEF "Developer ID Application: Test (TEAM)"\n  1 valid identities found' : '  0 valid identities found')});
if (tool === 'xcrun' && args[0] === 'notarytool') {
  if (args[1] === 'history') process.exit(${profile ? 0 : 1});
  console.log(${JSON.stringify(JSON.stringify({ status: accepted ? "Accepted" : "Invalid" }))});
}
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
// FAKE_FAIL_ONCE=<tool> fails that tool's first call only (a stale cached app, then a good rebuild).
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

for (const studio of [false, true]) {
  test(`guides lead with Terminal and illustrate the matching Install file: studio=${studio}`, () => {
    for (const [file, personalize] of [["Start Here.html", personalizeStartHere], ["Setup Guide.html", personalizeSetupGuide]]) {
      const html = fs.readFileSync(path.join(PKG_ROOT, "kit", file), "utf8");
      for (const page of [html, personalize(html, { name: `Zack & Kat's "Reels"` }, { studio })]) {
        const text = page.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
        assert.match(text, /Open Terminal \(Applications, Utilities\)\./);
        assert.match(text, /Type bash and a space\./);
        assert.match(text, /Drag Install .*?\.command from the kit folder into the Terminal window\./);
        assert.match(text, /Press Return\./);
        assert.ok(text.indexOf("Type bash") < text.indexOf("You can also double click"));
        assert.match(text, /never change your security settings/i);
        assert.doesNotMatch(page, /Open Anyway|Privacy\s*(?:&amp;|&)\s*Security|password/i);
        assert.match(page, /<figure class="terminal-picture"/);
        assert.doesNotMatch(page, /<img\b/);
      }
      const page = personalize(html, { name: "Zack and Kat Straughn" }, { studio });
      assert.doesNotMatch(page, /\.app\b/, "a kit without the app never names one");
      const withApp = personalize(html, { name: "Zack and Kat Straughn" }, { studio, app: true });
      const appName = studio ? "Install Reels.app" : "Install Reel Editor.app";
      assert.ok(withApp.indexOf(`Double click <b>${appName}</b>`) >= 0, "the app leads");
      assert.ok(withApp.indexOf(`Double click <b>${appName}</b>`) < withApp.indexOf("Type <code>bash</code>"));
      assert.ok(withApp.indexOf("can't be opened") < withApp.indexOf("Type <code>bash</code>"), "then the Terminal fallback");
      assert.doesNotMatch(withApp, /You can also double click/);
      assert.doesNotMatch(withApp, /Open Anyway|Privacy\s*(?:&amp;|&)\s*Security|password/i);
      for (const p of [page, withApp]) assert.doesNotMatch(p, /<!-- \/?(?:no-)?app -->/);
      if (studio) for (const p of [page, withApp]) assert.doesNotMatch(p, /Install Reel Editor\.(app|command)/);
    }
  });

  test(`Terminal launcher preserves exact paths and arguments with quotes: studio=${studio}`, (t) => {
    const root = temporary(t), { kit, name } = kitAt(root, studio), log = path.join(root, "args");
    put(path.join(kit, "install.sh"), '#!/bin/bash\nprintf "%s\\0" "$@" > "$ARGS_FILE"\nexit 23\n');
    const result = run("/bin/bash", [path.join(kit, `${name}.command`)], { ...process.env, HOME: root, TERM: "dumb", ARGS_FILE: log });
    assert.equal(result.status, 23);
    assert.match(result.stdout, /This works the same when started from Terminal\./);
    assert.deepEqual(fs.readFileSync(log, "utf8").split("\0").slice(0, -1), ["--brand", path.join(kit, "Brand"), ...(studio ? ["--studio"] : []), "--release", path.join(kit, "release.json")]);
  });

  test(`signed app is compiled, signed, notarized, stapled and assessed: studio=${studio}`, (t) => {
    const { root, env, calls } = signingTools(t), { kit, name } = kitAt(root, studio);
    put(path.join(kit, "install.sh"), "unused");
    const result = run("/bin/bash", ["scripts/make-installer-app.sh", kit], env);
    assert.equal(result.status, 0, result.stderr);
    const app = path.join(kit, `${name}.app`);
    assert.ok(fs.existsSync(app));
    const c = calls();
    assert.deepEqual(c.map(x => [x.tool, ...x.args.slice(0, x.tool === "xcrun" ? 2 : 1)]), [
      ["security", "find-identity"], ["xcrun", "notarytool", "history"], ["osacompile", "-o"],
      ["plutil", "-replace"], ["plutil", "-replace"], ["codesign", "--force"], ["codesign", "--verify"], ["ditto", "-c"],
      ["xcrun", "notarytool", "submit"], ["xcrun", "stapler", "staple"], ["xcrun", "stapler", "validate"], ["spctl", "-a"],
    ]);
    assert.deepEqual(c[0].args, ["find-identity", "-v", "-p", "codesigning"]);
    const stagedApp = c[2].args[1];
    assert.deepEqual(c[5].args, ["--force", "--options", "runtime", "--timestamp", "--entitlements", path.join(path.dirname(stagedApp), "entitlements.plist"), "--sign", "Developer ID Application: Test (TEAM)", stagedApp]);
    assert.deepEqual(c[8].args, ["notarytool", "submit", path.join(path.dirname(stagedApp), "installer.zip"), "--keychain-profile", "reel saved profile", "--wait", "--timeout", "20m", "--output-format", "json"]);
    assert.deepEqual(c[9].args, ["stapler", "staple", stagedApp]);
    assert.deepEqual(c[11].args, ["-a", "-vv", "--type", "execute", stagedApp]);
    assert.deepEqual(c[4].args, ["-replace", "NSAppleEventsUsageDescription", "-string", "Opens Terminal to install Reels in your account.", `${stagedApp}/Contents/Info.plist`]);
    assert.match(fs.readFileSync(path.join(app, "signed-entitlements.plist"), "utf8"), /<key>com.apple.security.automation.apple-events<\/key><true\/>/);
    const source = fs.readFileSync(path.join(app, "source.applescript"), "utf8");
    assert.match(source, /path to me/);
    assert.match(source, /quoted form of \(kitPath & "\/install.sh"\)/);
    assert.match(source, /quoted form of \(kitPath & "\/Brand"\)/);
    assert.match(source, /quoted form of \(kitPath & "\/release.json"\)/);
    assert.equal(source.includes(" --studio"), studio);
    assert.match(source, /choose folder with prompt/);
    assert.doesNotMatch(source, new RegExp(root));
    assert.match(source, /tell application "Terminal"/);
    assert.equal(fs.existsSync(path.dirname(stagedApp)), false, "temporary notarization files cleaned");
  });
}

test("without a Developer ID builds nothing and says so quietly (exit 0)", (t) => {
  const { root, env, calls } = signingTools(t, { identity: false }), { kit } = kitAt(root, false);
  const result = run("/bin/bash", ["scripts/make-installer-app.sh", kit], env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "No Developer ID on this Mac: kits ship the Terminal steps.\n");
  assert.deepEqual(calls().map(c => c.tool), ["security"]);
  assert.ok(!fs.readdirSync(kit).some(f => f.endsWith(".app")));
});

test("an unreadable notary sign-in (a locked Mac at night) is exit 3, reported, with no app", (t) => {
  const { root, env, calls } = signingTools(t, { profile: false }), { kit } = kitAt(root, false);
  put(path.join(kit, "install.sh"), "unused");
  const result = run("/bin/bash", ["scripts/make-installer-app.sh", kit], env);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /could not be read \(macOS hides it while the Mac is locked\)/);
  assert.ok(!calls().some(c => c.tool === "osacompile" || (c.tool === "xcrun" && c.args[1] === "submit")));
  assert.ok(!fs.readdirSync(kit).some(f => f.endsWith(".app")));
});

test("a cached notarized app reaches the kit even when the notary sign-in cannot be read", (t) => {
  const built = signingTools(t), first = kitAt(path.join(built.root, "one"), true);
  put(path.join(first.kit, "install.sh"), "unused");
  assert.equal(run("/bin/bash", ["scripts/make-installer-app.sh", first.kit], built.env).status, 0);
  const locked = signingTools(t, { profile: false }), second = kitAt(path.join(locked.root, "two"), true);
  put(path.join(second.kit, "install.sh"), "unused");
  const result = run("/bin/bash", ["scripts/make-installer-app.sh", second.kit], { ...locked.env, REEL_INSTALLER_CACHE: built.env.REEL_INSTALLER_CACHE });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /reused the notarized copy/);
  assert.ok(fs.existsSync(path.join(second.kit, "Install Reels.app")));
  assert.ok(!locked.calls().some(c => c.tool === "xcrun" && c.args[0] === "notarytool"), "the sign-in is never needed for a cached app");
});

test("no stored profile name skips before touching the keychain profile", (t) => {
  const { root, env, calls } = signingTools(t), { kit } = kitAt(root, false);
  const result = run("/bin/bash", ["scripts/make-installer-app.sh", kit], { ...env, REEL_NOTARY_PROFILE: "" });
  assert.equal(result.status, 0);
  assert.deepEqual(calls().map(c => c.tool), ["security"]);
});

for (const options of [{ accepted: false }, { fail: "codesign" }, { fail: "spctl" }]) {
  test(`a failed signing step never leaves an unsigned or unapproved app: ${JSON.stringify(options)}`, (t) => {
    const { root, env } = signingTools(t, options), { kit } = kitAt(root, false);
    put(path.join(kit, "install.sh"), "unused");
    const result = run("/bin/bash", ["scripts/make-installer-app.sh", kit], env);
    assert.equal(result.status, 3, "a signing or Apple failure is exit 3, so the kit still ships");
    assert.ok(!fs.readdirSync(kit).some(f => f.endsWith(".app")));
    const cached = fs.existsSync(path.join(root, "installer-cache")) ? fs.readdirSync(path.join(root, "installer-cache")) : [];
    assert.ok(cached.every(f => f.endsWith(".failed")), `no unapproved app is cached: ${cached}`);
  });
}

test("a step that hangs (an unanswered Keychain prompt, a slow Apple server) ends in exit 3 with no app", (t) => {
  const { root, env } = signingTools(t), { kit } = kitAt(root, false);
  put(path.join(kit, "install.sh"), "unused");
  const started = Date.now();
  const result = run("/bin/bash", ["scripts/make-installer-app.sh", kit], { ...env, FAKE_HANG: "codesign", REEL_INSTALLER_TIME_LIMIT: "2" });
  assert.equal(result.status, 3, result.stderr);
  assert.ok(Date.now() - started < 20000, "the time limit stopped it");
  assert.ok(!fs.readdirSync(kit).some(f => f.endsWith(".app")));
});

test("after a failure Apple is skipped for 6 hours, so one slow night costs one wait, not one per kit", (t) => {
  const { root, env, calls } = signingTools(t, { accepted: false });
  const first = kitAt(path.join(root, "one"), false), second = kitAt(path.join(root, "two"), false);
  for (const k of [first, second]) put(path.join(k.kit, "install.sh"), "unused");
  assert.equal(run("/bin/bash", ["scripts/make-installer-app.sh", first.kit], env).status, 3);
  const before = calls().length;
  const skipped = run("/bin/bash", ["scripts/make-installer-app.sh", second.kit], env);
  assert.equal(skipped.status, 3);
  assert.match(skipped.stderr, /Apple failed for this installer app in the last 6 hours/);
  assert.ok(!calls().slice(before).some(c => c.tool === "xcrun" && c.args[1] === "submit"), "no second submit");
  const marker = fs.readdirSync(path.join(root, "installer-cache")).find(f => f.endsWith(".failed"));
  const old = new Date(Date.now() - 7 * 3600 * 1000);
  fs.utimesSync(path.join(root, "installer-cache", marker), old, old);
  const third = kitAt(path.join(root, "three"), false);
  put(path.join(third.kit, "install.sh"), "unused");
  const retried = run("/bin/bash", ["scripts/make-installer-app.sh", third.kit], env);
  assert.equal(retried.status, 3);
  assert.ok(calls().some((c, i) => i >= before && c.tool === "xcrun" && c.args[1] === "submit"), "after 6 hours Apple is tried again");
});

test("a launcher that does not match the kit stays a hard stop (exit 1)", (t) => {
  const { root, env } = signingTools(t), { kit, name } = kitAt(root, false);
  put(path.join(kit, "install.sh"), "unused");
  fs.writeFileSync(path.join(kit, `${name}.command`), "#!/bin/bash\necho changed\n");
  const result = run("/bin/bash", ["scripts/make-installer-app.sh", kit], env);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /do not match its installer/);
});

test("unset REEL_NOTARY_PROFILE means the pingel-notary profile; the test runner never gets that default", (t) => {
  const { root, env, calls } = signingTools(t), { kit } = kitAt(root, false);
  put(path.join(kit, "install.sh"), "unused");
  const plain = { ...env };
  delete plain.REEL_NOTARY_PROFILE;
  delete plain.NODE_TEST_CONTEXT;
  assert.equal(run("/bin/bash", ["scripts/make-installer-app.sh", kit], plain).status, 0);
  const profiles = calls().filter(c => c.tool === "xcrun" && c.args[0] === "notarytool").map(c => c.args[c.args.indexOf("--keychain-profile") + 1]);
  assert.deepEqual(profiles, ["pingel-notary", "pingel-notary"]);
  const { root: r2, env: e2, calls: c2 } = signingTools(t), { kit: k2 } = kitAt(r2, false);
  const underTest = { ...e2, NODE_TEST_CONTEXT: "child" };
  delete underTest.REEL_NOTARY_PROFILE;
  const skipped = run("/bin/bash", ["scripts/make-installer-app.sh", k2], underTest);
  assert.equal(skipped.stdout, "No Developer ID on this Mac: kits ship the Terminal steps.\n");
  assert.deepEqual(c2().map(c => c.tool), ["security"], "no notarytool call from a test");
});

for (const studio of [false, true]) {
  test(`a notarized app is reused for the next kit after it passes every check again: studio=${studio}`, (t) => {
    const { root, env, calls } = signingTools(t);
    const first = kitAt(path.join(root, "one"), studio), second = kitAt(path.join(root, "two"), studio);
    for (const k of [first, second]) put(path.join(k.kit, "install.sh"), "unused");
    assert.equal(run("/bin/bash", ["scripts/make-installer-app.sh", first.kit], env).status, 0);
    const before = calls().length;
    const reused = run("/bin/bash", ["scripts/make-installer-app.sh", second.kit], env);
    assert.equal(reused.status, 0, reused.stderr);
    assert.match(reused.stdout, /reused the notarized copy/);
    assert.ok(fs.existsSync(path.join(second.kit, `${second.name}.app`)));
    const again = calls().slice(before).map(c => [c.tool, ...c.args.slice(0, 2)].join(" "));
    assert.ok(!again.some(c => /^osacompile|notarytool submit/.test(c)), again.join("; "));
    assert.ok(again.some(c => c.startsWith("codesign --verify")) && again.some(c => c === "xcrun stapler validate") && again.some(c => c.startsWith("spctl")));
  });
}

test("a cached copy that fails its checks is rebuilt and the cache refreshed", (t) => {
  const { root, env, calls } = signingTools(t);
  const first = kitAt(path.join(root, "one"), false), second = kitAt(path.join(root, "two"), false);
  for (const k of [first, second]) put(path.join(k.kit, "install.sh"), "unused");
  assert.equal(run("/bin/bash", ["scripts/make-installer-app.sh", first.kit], env).status, 0);
  const before = calls().length;
  const rebuilt = run("/bin/bash", ["scripts/make-installer-app.sh", second.kit], { ...env, FAKE_FAIL_ONCE: "spctl" });
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.match(rebuilt.stdout, /^Signed installer app added to the kit\.$/m);
  assert.ok(calls().slice(before).some(c => c.tool === "xcrun" && c.args[1] === "submit"), "Apple checked the rebuild");
  assert.ok(fs.existsSync(path.join(second.kit, `${second.name}.app`)));
  const cache = path.join(root, "installer-cache");
  assert.equal(fs.readdirSync(cache).filter(d => !d.includes(".tmp.")).length, 1);
});

test("kit names with apostrophes and quotes produce safe short folders and runnable launchers", (t) => {
  const root = temporary(t), brandFile = path.join(root, "brand.json");
  for (const name of ['Zack and Kat Straughn', `Zack's "Reels" $(false)`, "A".repeat(180)]) {
    put(brandFile, JSON.stringify({ name, handle: "@test", colors: { text: "#FFFFFF", accent: "#E94B8A" } }));
    const out = fs.mkdtempSync(path.join(root, "out-"));
    const result = run(process.execPath, ["scripts/brand-kit.mjs", brandFile, "--dev", "--out", out], { ...process.env, REEL_NOTARY_PROFILE: "" });
    assert.equal(result.status, 0, result.stderr);
    const zipName = fs.readdirSync(out).find(f => f.endsWith(".zip"));
    assert.match(zipName, /^[a-zA-Z0-9 ]+\.zip$/);
    assert.ok(zipName.length < 80);
    const extract = path.join(out, "extracted");
    assert.equal(run("unzip", ["-q", path.join(out, zipName), "-d", extract], process.env).status, 0);
    const kit = path.join(extract, zipName.slice(0, -4)), log = path.join(out, "args");
    put(path.join(kit, "release.json"), "{}");
    put(path.join(kit, "install.sh"), '#!/bin/bash\nprintf "%s\\0" "$@" > "$ARGS_FILE"\n');
    const launcher = run("bash", [path.join(kit, "Install Reel Editor.command")], { ...process.env, HOME: root, TERM: "dumb", ARGS_FILE: log });
    assert.equal(launcher.status, 0, launcher.stderr);
    assert.deepEqual(fs.readFileSync(log, "utf8").split("\0").slice(0, -1), ["--brand", path.join(kit, "Brand"), "--release", path.join(kit, "release.json")]);
    const message = fs.readFileSync(path.join(out, zipName.slice(0, -4) + " - send-out message.txt"), "utf8");
    assert.match(message, /Open Terminal \(Applications, Utilities\)\. Type bash and a space\. Drag the Install file from the kit folder into the Terminal window\. Press Return\./);
    assert.doesNotMatch(message, /password|Open Anyway|Privacy\s*(?:&amp;|&)\s*Security|[\u2013\u2014]/i);
  }
});

for (const options of [{ identity: false }, { identity: true }, { fail: "codesign" }]) {
  test(`release kit builder uses signing route safely: ${JSON.stringify(options)}`, (t) => {
    const { root, env, calls } = signingTools(t, options), source = path.join(root, "release-app"), out = path.join(root, "out");
    copyApp(PKG_ROOT, source);
    const manifest = path.join(source, "release.json");
    put(manifest, JSON.stringify({ schema: 1, id: "2026.11.08.1", commit: "a".repeat(40), runtime: { id: "fake" }, files: { "install.sh": fileHash(path.join(source, "install.sh")) }, artifact: { name: "fake.tar.gz", url: "https://example.invalid/fake.tar.gz" } }));
    const brand = path.join(root, "brand.json");
    put(brand, JSON.stringify({ name: `Zack's "Reels"`, handle: "@test", colors: { text: "#FFFFFF", accent: "#E94B8A" } }));
    const result = run(process.execPath, [path.join(source, "scripts/brand-kit.mjs"), brand, "--release", manifest, "--out", out], env);
    assert.equal(calls().some(c => c.tool === "security"), true);
    assert.equal(result.status, 0, result.stderr);
    if (options.fail) assert.match(result.stderr, /Installer app skipped for .*: the kit ships the Terminal steps\./);
    assert.doesNotMatch(result.stdout + result.stderr, /No Developer ID on this Mac/);
    const zip = path.join(out, fs.readdirSync(out).find(f => f.endsWith(".zip")));
    const listing = run("unzip", ["-Z1", zip], process.env);
    assert.equal(listing.status, 0, listing.stderr);
    const hasApp = !!options.identity && !options.fail;
    assert.equal(listing.stdout.includes("Install Reel Editor.app/"), hasApp);
    for (const file of ["Brand/my-brand.json", "release.json", "install.sh", "Start Here.html", "Setup Guide.html", "Install Reel Editor.command"]) assert.ok(listing.stdout.includes(file));
    const kitDir = listing.stdout.split("\n")[0].split("/")[0];
    const guide = run("unzip", ["-p", zip, `${kitDir}/Setup Guide.html`], process.env).stdout;
    const message = fs.readFileSync(path.join(out, fs.readdirSync(out).find(f => f.endsWith("send-out message.txt"))), "utf8");
    if (hasApp) {
      assert.ok(guide.indexOf("Double click <b>Install Reel Editor.app</b>") >= 0 && guide.indexOf("Double click <b>Install Reel Editor.app</b>") < guide.indexOf("Type <code>bash</code>"));
      assert.match(message, /Double click Install Reel Editor\.app in the kit folder and click Open if your Mac asks\. If it can't be opened, use the Terminal steps instead: Open Terminal/);
    } else {
      assert.doesNotMatch(guide, /\.app\b/);
      assert.doesNotMatch(message, /\.app\b/);
    }
    assert.doesNotMatch(message, /password|Open Anyway|Privacy\s*(?:&amp;|&)\s*Security|[\u2013\u2014]/i);
  });
}

test("release kit builder still stops when the kit's launcher does not match its installer", (t) => {
  const { root, env } = signingTools(t), source = path.join(root, "release-app"), out = path.join(root, "out");
  copyApp(PKG_ROOT, source);
  fs.writeFileSync(path.join(source, "kit", "Install Reel Editor.command"), "#!/bin/bash\necho changed\n");
  const manifest = path.join(source, "release.json");
  put(manifest, JSON.stringify({ schema: 1, id: "2026.11.08.1", commit: "a".repeat(40), runtime: { id: "fake" }, files: { "install.sh": fileHash(path.join(source, "install.sh")) }, artifact: { name: "fake.tar.gz", url: "https://example.invalid/fake.tar.gz" } }));
  const brand = path.join(root, "brand.json");
  put(brand, JSON.stringify({ name: "Jane Doe", handle: "@test", colors: { text: "#FFFFFF", accent: "#E94B8A" } }));
  const result = run(process.execPath, [path.join(source, "scripts/brand-kit.mjs"), brand, "--release", manifest, "--out", out], env);
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(out), false);
});

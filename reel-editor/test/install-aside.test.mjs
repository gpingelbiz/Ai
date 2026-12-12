import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";

const script = path.join(PKG_ROOT, "scripts", "install-aside.sh");
const DMG_BYTES = "fake disk image bytes\n";
const DMG_SHA = crypto.createHash("sha256").update(DMG_BYTES).digest("hex");
const GOOD_DMG_URL = "https://releases.aside.com/dev-updater/Aside-1.2.3-arm64.dmg";

// Fake macOS tools on PATH: they log what they are asked and read their behaviour from FAKE_* variables.
const FAKES = {
  uname: `#!/bin/bash
if [ "$1" = "-m" ]; then echo arm64; else /usr/bin/uname "$@"; fi
`,
  curl: `#!/bin/bash
url=""; out=""
while [ $# -gt 0 ]; do
  case "$1" in https://*) url="$1" ;; -o) out="$2"; shift ;; esac
  shift
done
echo "curl $url" >> "$FAKE_LOG"
[ -z "$FAKE_NET_DOWN" ] || exit 6
case "$url" in
  *formulae.brew.sh*) printf '%s' "$FAKE_CASK" > "$out" ;;
  *.dmg) printf '%s' "$FAKE_DMG_BYTES" > "$out" ;;
  *latest.json) printf '{"version":"9.8.7"}' > "$out" ;;
  *AsideCLI-darwin-arm64-9.8.7.zip) printf 'zip' > "$out" ;;
  *) exit 22 ;;
esac
`,
  hdiutil: `#!/bin/bash
echo "hdiutil $*" >> "$FAKE_LOG"
case "$1" in
  attach)
    mp=""; while [ $# -gt 0 ]; do [ "$1" = "-mountpoint" ] && mp="$2"; shift; done
    [ -z "$FAKE_ATTACH_FAIL" ] || exit 1
    if [ -n "$FAKE_SYMLINK_APP" ]; then mkdir -p "$mp/real" && ln -s "$mp/real" "$mp/Aside.app"; exit 0; fi
    mkdir -p "$mp/Aside.app/Contents"
    printf 'Identifier=at.studio.AsideBrowser\\nTeamIdentifier=%s\\n' "\${FAKE_TEAM:-8CPD4K4TBB}" > "$mp/Aside.app/sig.txt"
    ;;
esac
exit 0
`,
  codesign: `#!/bin/bash
echo "codesign $*" >> "$FAKE_LOG"
if [ "$1" = "--verify" ]; then [ -z "$FAKE_VERIFY_FAIL" ] && exit 0 || exit 1; fi
bundle="\${@: -1}"
[ -f "$bundle/sig.txt" ] || exit 1
cat "$bundle/sig.txt" >&2
`,
  spctl: `#!/bin/bash
echo "spctl $*" >> "$FAKE_LOG"
[ -z "$FAKE_SPCTL_FAIL" ]
`,
  ditto: `#!/bin/bash
echo "ditto $*" >> "$FAKE_LOG"
if [ "$1" = "-x" ]; then
  dest="$4"
  mkdir -p "$dest/Aside CLI.app/Contents/MacOS"
  printf 'Identifier=at.studio.AsideBrowser.cli\\nTeamIdentifier=%s\\n' "\${FAKE_TEAM:-8CPD4K4TBB}" > "$dest/Aside CLI.app/sig.txt"
  printf '#!/bin/sh\\necho 9.8.7\\n' > "$dest/Aside CLI.app/Contents/MacOS/aside"
  chmod 755 "$dest/Aside CLI.app/Contents/MacOS/aside"
else
  cp -R "$1" "$2"
fi
`,
};

function rig(t, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reel-aside-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin"), home = path.join(root, "home"), apps = path.join(root, "apps"), tmp = path.join(root, "tmp"), log = path.join(root, "log.txt");
  for (const dir of [bin, home, apps, tmp]) fs.mkdirSync(dir);
  fs.writeFileSync(log, "");
  for (const [name, body] of Object.entries(FAKES)) { fs.writeFileSync(path.join(bin, name), body); fs.chmodSync(path.join(bin, name), 0o755); }
  const cask = (url = GOOD_DMG_URL, sha = DMG_SHA) => JSON.stringify({ token: "aside", version: "1.2.3", url, sha256: sha });
  const run = (args = [], extra = {}) => {
    const r = spawnSync("/bin/bash", [script, ...args], {
      encoding: "utf8",
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: tmp, REEL_ASIDE_APPS_DIRS: apps, FAKE_LOG: log, FAKE_CASK: cask(), FAKE_DMG_BYTES: DMG_BYTES, FAKE_NET_DOWN: "", FAKE_ATTACH_FAIL: "", FAKE_VERIFY_FAIL: "", FAKE_SPCTL_FAIL: "", FAKE_SYMLINK_APP: "", ...env, ...extra },
    });
    return { ...r, log: fs.readFileSync(log, "utf8"), results: Object.fromEntries([...r.stdout.matchAll(/^RESULT (\w+)=(.*)$/gm)].map((m) => [m[1], m[2]])) };
  };
  return { root, home, apps, tmp, log, run, cask };
}
const left = (dir) => fs.readdirSync(dir);

test("an Aside app that is already there is left alone and nothing is downloaded", (t) => {
  const r = rig(t);
  fs.mkdirSync(path.join(r.apps, "Aside.app"));
  const out = r.run(["--app-only"]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.results.app, "present");
  assert.doesNotMatch(out.log, /curl|hdiutil/);
  assert.deepEqual(left(r.tmp), []);
});

test("a fresh install downloads, checks and copies the app, then detaches and cleans up", (t) => {
  const r = rig(t);
  const out = r.run(["--app-only"]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.results.app, "installed");
  assert.ok(fs.existsSync(path.join(r.apps, "Aside.app", "sig.txt")));
  assert.match(out.log, /curl https:\/\/formulae\.brew\.sh\/api\/cask\/aside\.json/);
  assert.match(out.log, /hdiutil attach -nobrowse -readonly -noautoopen -mountpoint/);
  assert.match(out.log, /hdiutil detach/);
  assert.match(out.log, /spctl -a -t exec/);
  assert.deepEqual(left(r.tmp), []);
  assert.deepEqual(left(r.apps), ["Aside.app"], "no leftover temporary copy");
  // A second run finds it and downloads nothing more.
  const again = r.run(["--app-only"]);
  assert.equal(again.results.app, "present");
  assert.equal((again.log.match(/curl/g) || []).length, (out.log.match(/curl/g) || []).length);
});

for (const [name, env, reason, mounted] of [
  ["a sha256 mismatch", { FAKE_CASK: JSON.stringify({ version: "1", url: GOOD_DMG_URL, sha256: "0".repeat(64) }) }, "checksum-mismatch", false],
  ["a wrong team", { FAKE_TEAM: "ABCDE12345" }, "signature", true],
  ["a macOS rejection", { FAKE_SPCTL_FAIL: "1" }, "not-accepted-by-macos", true],
  ["a signature that does not verify", { FAKE_VERIFY_FAIL: "1" }, "signature", true],
  ["a download address outside releases.aside.com", { FAKE_CASK: JSON.stringify({ version: "1", url: "https://example.com/dev-updater/Aside-1.2.3-arm64.dmg", sha256: DMG_SHA }) }, "unexpected-download-address", false],
  ["a download address that is only a look-alike", { FAKE_CASK: JSON.stringify({ version: "1", url: "https://releases.aside.com.example.com/dev-updater/Aside-1.2.3-arm64.dmg", sha256: DMG_SHA }) }, "unexpected-download-address", false],
  ["a missing checksum", { FAKE_CASK: JSON.stringify({ version: "1", url: GOOD_DMG_URL, sha256: "no_check" }) }, "no-checksum", false],
  ["an Aside.app that is only a link inside the image", { FAKE_SYMLINK_APP: "1" }, "app-not-in-image", true],
  ["an image that will not open", { FAKE_ATTACH_FAIL: "1" }, "open-image", false],
]) {
  test(`${name}: nothing is installed, the image is detached and the temp folder is removed`, (t) => {
    const r = rig(t);
    const out = r.run(["--app-only"], env);
    assert.equal(out.status, 1);
    assert.equal(out.results.app, `failed:${reason}`);
    assert.deepEqual(left(r.apps), []);
    assert.deepEqual(left(r.tmp), []);
    if (mounted) assert.match(out.log, /hdiutil detach/);
    if (!mounted && reason !== "open-image") assert.doesNotMatch(out.log, /hdiutil attach/);
  });
}

test("a network failure fails softly with nothing installed", (t) => {
  const r = rig(t);
  const out = r.run(["--app-only"], { FAKE_NET_DOWN: "1" });
  assert.equal(out.status, 1);
  assert.equal(out.results.app, "failed:no-network");
  assert.deepEqual(left(r.apps), []);
  assert.deepEqual(left(r.tmp), []);
});

function makeCli(home, { team = "8CPD4K4TBB", id = "at.studio.AsideBrowser.cli", link = true } = {}) {
  const bundle = path.join(home, ".aside", "cli", "Aside CLI.app");
  fs.mkdirSync(path.join(bundle, "Contents", "MacOS"), { recursive: true });
  fs.writeFileSync(path.join(bundle, "sig.txt"), `Identifier=${id}\nTeamIdentifier=${team}\n`);
  const exe = path.join(bundle, "Contents", "MacOS", "aside");
  fs.writeFileSync(exe, "#!/bin/sh\necho 1.0.0\n"); fs.chmodSync(exe, 0o755);
  if (link) { fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true }); fs.symlinkSync(exe, path.join(home, ".local", "bin", "aside")); }
  return bundle;
}

test("a signed CLI that is already linked is present and nothing is downloaded", (t) => {
  const r = rig(t);
  makeCli(r.home);
  const out = r.run(["--cli-only"]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.results.cli, "present");
  assert.doesNotMatch(out.log, /curl/);
});

test("something else at the aside link is reported foreign and left alone", (t) => {
  const r = rig(t);
  fs.mkdirSync(path.join(r.home, ".local", "bin"), { recursive: true });
  const other = path.join(r.home, ".local", "bin", "aside");
  fs.writeFileSync(other, "#!/bin/sh\necho mine\n"); fs.chmodSync(other, 0o755);
  const out = r.run(["--cli-only"]);
  assert.equal(out.status, 1);
  assert.equal(out.results.cli, "foreign");
  assert.equal(fs.readFileSync(other, "utf8"), "#!/bin/sh\necho mine\n");
  assert.doesNotMatch(out.log, /curl/);
});

test("a linked CLI signed by someone else is foreign", (t) => {
  const r = rig(t);
  makeCli(r.home, { team: "ZZZZZZZZZZ" });
  const out = r.run(["--cli-only"]);
  assert.equal(out.results.cli, "foreign");
  assert.equal(out.status, 1);
});

test("a fresh CLI is downloaded, checked, moved into place and linked", (t) => {
  const r = rig(t);
  const out = r.run(["--cli-only"]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.results.cli, "installed");
  const link = path.join(r.home, ".local", "bin", "aside");
  assert.equal(fs.readlinkSync(link), path.join(r.home, ".aside", "cli", "Aside CLI.app", "Contents", "MacOS", "aside"));
  assert.equal(spawnSync(link, ["--version"], { encoding: "utf8" }).stdout.trim(), "9.8.7");
  assert.match(out.log, /curl https:\/\/releases\.aside\.com\/cli\/AsideCLI-darwin-arm64-9\.8\.7\.zip/);
  assert.deepEqual(left(r.tmp), []);
});

test("a fresh CLI with the wrong team is not installed", (t) => {
  const r = rig(t);
  const out = r.run(["--cli-only"], { FAKE_TEAM: "ZZZZZZZZZZ" });
  assert.equal(out.status, 1);
  assert.equal(out.results.cli, "failed:signature");
  assert.equal(fs.existsSync(path.join(r.home, ".aside")), false);
  assert.equal(fs.existsSync(path.join(r.home, ".local", "bin", "aside")), false);
  assert.deepEqual(left(r.tmp), []);
});

test("a CLI folder that is already there but unlinked is checked and linked without a download", (t) => {
  const r = rig(t);
  makeCli(r.home, { link: false });
  const out = r.run(["--cli-only"]);
  assert.equal(out.results.cli, "installed");
  assert.doesNotMatch(out.log, /curl/);
  assert.ok(fs.lstatSync(path.join(r.home, ".local", "bin", "aside")).isSymbolicLink());
});

test("running with no flag does both parts and prints both RESULT lines", (t) => {
  const r = rig(t);
  const out = r.run([]);
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(out.results, { app: "installed", cli: "installed" });
});

test("an unknown flag is refused", (t) => {
  const r = rig(t);
  assert.equal(r.run(["--wat"]).status, 2);
});

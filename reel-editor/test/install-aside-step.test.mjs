import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";

const installer = fs.readFileSync(path.join(PKG_ROOT, "install.sh"), "utf8");
const start = installer.indexOf("# Aside: lets Claude open the key pages");
const end = installer.indexOf('if [ -n "$RELEASE" ] && [ "$STUDIO" = 1 ]; then\n  # One setup');
assert.ok(start > 0 && end > start, "the Aside block is in install.sh");
const block = installer.slice(start, end);

// Runs the block alone, with a fake node that records its arguments and exits with FAKE_NODE_EXIT.
function runBlock(t, vars = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "aside-step-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, "bin"); fs.mkdirSync(bin); fs.mkdirSync(path.join(home, ".reel"));
  const calls = path.join(home, "calls.txt");
  fs.writeFileSync(path.join(bin, "node"), '#!/bin/bash\necho "$*" >> "$FAKE_CALLS"\necho "stderr noise" >&2\nexit "${FAKE_NODE_EXIT:-0}"\n', { mode: 0o755 });
  const script = `set -euo pipefail
trap 'echo "TRAP FIRED"' ERR
ok() { echo "OK $*"; }
note() { echo "NOTE $*"; }
ask() { if [ "$YES" = 1 ] || [ "$HAVE_TTY" != 1 ]; then REPLY="$2"; return; fi; REPLY="\${ASK_REPLY:-$2}"; }
CONF="$HOME/.reel"; APP="/app/reel-editor"
YES="\${YES:-0}"; HAVE_TTY="\${HAVE_TTY:-1}"; LOOK="\${LOOK:-brand}"; ASIDE="\${ASIDE:-}"
${block}
echo "BLOCK DONE"`;
  const r = spawnSync("/bin/bash", ["-c", script], { encoding: "utf8", env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, FAKE_CALLS: calls, ...vars } });
  return { ...r, calls: fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : [], log: fs.existsSync(path.join(home, ".reel", "install.log")) ? fs.readFileSync(path.join(home, ".reel", "install.log"), "utf8") : "" };
}

test("a client kit asks, and Return runs the full reel aside", (t) => {
  const r = runBlock(t);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, ["/app/reel-editor/bin/reel.mjs aside"]);
  assert.match(r.stdout, /OK Claude's Aside rules are in place/);
  assert.match(r.stdout, /BLOCK DONE/);
});

test("answering n only writes the Claude files and opens nothing", (t) => {
  const r = runBlock(t, { ASK_REPLY: "n" });
  assert.deepEqual(r.calls, ["/app/reel-editor/bin/reel.mjs aside --rule-only --no-open"]);
});

test("--yes (the nightly pilot) never downloads: it passes --rule-only --no-open", (t) => {
  const r = runBlock(t, { YES: "1" });
  assert.deepEqual(r.calls, ["/app/reel-editor/bin/reel.mjs aside --rule-only --no-open"]);
});

test("no terminal behaves like --yes", (t) => {
  assert.deepEqual(runBlock(t, { HAVE_TTY: "0" }).calls, ["/app/reel-editor/bin/reel.mjs aside --rule-only --no-open"]);
});

test("--aside with --yes does the full install", (t) => {
  assert.deepEqual(runBlock(t, { YES: "1", ASIDE: "y" }).calls, ["/app/reel-editor/bin/reel.mjs aside"]);
});

test("--no-aside skips the step entirely", (t) => {
  const r = runBlock(t, { ASIDE: "n" });
  assert.deepEqual(r.calls, []);
  assert.match(r.stdout, /BLOCK DONE/);
});

test("the owner's own look never runs it", (t) => {
  for (const look of ["greg", "clean", "custom"]) assert.deepEqual(runBlock(t, { LOOK: look }).calls, [], look);
});

test("a failing reel aside never stops the install: exit 0, no ERR trap, the plain note and the log", (t) => {
  const r = runBlock(t, { FAKE_NODE_EXIT: "1" });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /TRAP FIRED/);
  assert.match(r.stdout, /NOTE Aside was not set up this time\. Your reels are not affected\. Later: type  reel aside  in Terminal\./);
  assert.match(r.stdout, /BLOCK DONE/);
  assert.match(r.log, /stderr noise/);
});

test("install.sh knows both options and mentions them in the header", () => {
  assert.match(installer, /--aside\) ASIDE=y/);
  assert.match(installer, /--no-aside\) ASIDE=n/);
  assert.match(installer, /^#   --aside /m);
  assert.match(installer, /^#   --no-aside /m);
  assert.match(installer, /Press Return to skip any key\. Later, Claude can open the key pages for you\./);
});

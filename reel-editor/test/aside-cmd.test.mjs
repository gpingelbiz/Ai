import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { asideCommand } from "../src/aside-cmd.mjs";
import { PKG_ROOT } from "../src/util.mjs";

const okRule = { rule: "written", hook: "written", settings: "written", skill: "written" };
const idle = { app: null, cli: null, rule: "missing", hook: "missing", skill: "missing", ready: false };
function rig(over = {}) {
  const out = [], calls = [];
  const deps = {
    home: "/nowhere", write: (l) => out.push(l),
    status: async () => idle,
    runScript: () => { calls.push("script"); return { status: 0, stdout: "RESULT app=installed\nRESULT cli=installed\n" }; },
    installRule: async () => { calls.push("rule"); return okRule; },
    openApp: () => calls.push("open"),
    ...over,
  };
  return { out, calls, deps, run: (args = []) => asideCommand(args, deps) };
}

test("a plain run installs, adds the Claude files, opens Aside once after a fresh install and exits 0", async () => {
  const r = rig();
  assert.equal(await r.run(), 0);
  assert.deepEqual(r.calls, ["script", "rule", "open"]);
  assert.match(r.out.join("\n"), /Aside browser: installed/);
  assert.match(r.out.join("\n"), /Make a free account and sign in/);
});

test("--no-open skips opening Aside, and an Aside that was already there is not opened", async () => {
  let r = rig();
  assert.equal(await r.run(["--no-open"]), 0);
  assert.deepEqual(r.calls, ["script", "rule"]);
  r = rig({ runScript: () => ({ status: 0, stdout: "RESULT app=present\nRESULT cli=present\n" }) });
  assert.equal(await r.run(), 0);
  assert.deepEqual(r.calls, ["rule"]);
});

test("--rule-only writes only the Claude files", async () => {
  const r = rig({ runScript: () => assert.fail("no download") });
  assert.equal(await r.run(["--rule-only", "--no-open"]), 0);
  assert.deepEqual(r.calls, ["rule"]);
});

test("a failed download still adds the Claude rule, says so in plain words and exits 1", async () => {
  const r = rig({ runScript: () => ({ status: 1, stdout: "RESULT app=failed:no-network\nRESULT cli=foreign\n" }) });
  assert.equal(await r.run(), 1);
  assert.deepEqual(r.calls, ["rule"]);
  const text = r.out.join("\n");
  assert.match(text, /not installed \(this Mac could not reach the download site\)/);
  assert.match(text, /left alone/);
  assert.match(text, /Your reels are not affected/);
});

test("an unreadable settings file or a foreign skill needs attention (exit 1); no launcher does not", async () => {
  assert.equal(await rig({ installRule: async () => ({ ...okRule, settings: "unreadable" }) }).run(["--rule-only"]), 1);
  assert.equal(await rig({ installRule: async () => ({ ...okRule, skill: "foreign" }) }).run(["--rule-only"]), 1);
  assert.equal(await rig({ installRule: async () => ({ ...okRule, rule: "damaged" }) }).run(["--rule-only"]), 1);
  assert.equal(await rig({ installRule: async () => ({ ...okRule, hook: "no-launcher" }) }).run(["--rule-only"]), 0);
});

test("a script that prints nothing is a failure, not a success", async () => {
  const r = rig({ runScript: () => ({ status: 1, stdout: "" }) });
  assert.equal(await r.run(["--no-open"]), 1);
});

test("status only reads and says what is missing", async () => {
  const r = rig({ runScript: () => assert.fail("read only"), installRule: () => assert.fail("read only") });
  assert.equal(await r.run(["status"]), 0);
  assert.match(r.out.join("\n"), /Aside app: not installed/);
  assert.match(r.out.join("\n"), /Type reel aside in Terminal/);
});

test("an unknown option shows usage and changes nothing", async () => {
  const r = rig({ runScript: () => assert.fail("no"), installRule: () => assert.fail("no") });
  assert.equal(await r.run(["--wat"]), 2);
});

test("the guard route prints the deny JSON for a blocked command and nothing for an allowed one", () => {
  const run = (command) => spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "aside", "guard"], { input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }), encoding: "utf8" });
  const denied = run('aside exec "x"');
  assert.equal(denied.status, 0);
  assert.match(denied.stdout, /"permissionDecision":"deny"/);
  const allowed = run('aside repl "1"');
  assert.equal(allowed.status, 0); assert.equal(allowed.stdout, "");
  const broken = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "aside", "guard"], { input: "not json", encoding: "utf8" });
  assert.equal(broken.status, 2); assert.equal(broken.stdout, "");
});

test("reel aside --rule-only in a temp home writes the Claude files and nothing else", (t) => {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "aside-cmd-"));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  const env = { ...process.env, HOME: h, REEL_CHECKIN: "0", REEL_SKIP_ENV_LOCAL: "1" };
  const r = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "aside", "--rule-only"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.existsSync(path.join(h, ".claude", "CLAUDE.md")));
  assert.equal(fs.existsSync(path.join(h, ".claude", "hooks")), false, "no launcher, no hook");
  assert.equal(fs.existsSync(path.join(h, ".local", "bin", "aside")), false);
});

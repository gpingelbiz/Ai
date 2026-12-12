import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeRule, asideStatus, RULE_START, RULE_END, HOOK_SCRIPT } from "../src/aside-claude.mjs";
import { LAUNCHER_SCRIPT } from "../src/launcher.mjs";

const kitDir = new URL("../kit", import.meta.url).pathname;
function home(t, { launcher = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aside-claude-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (launcher) {
    fs.mkdirSync(path.join(dir, ".local", "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".local", "bin", "reel"), LAUNCHER_SCRIPT, { mode: 0o755 });
  }
  return dir;
}
const settingsOf = (h) => JSON.parse(fs.readFileSync(path.join(h, ".claude", "settings.json"), "utf8"));
const count = (list, x) => list.filter((v) => v === x).length;
const backups = (h) => { try { return fs.readdirSync(path.join(h, ".reel", "backups", "claude")); } catch { return []; } };
const run = (h, now = 1_700_000_000_000) => installClaudeRule({ home: h, kitDir, now });

test("the merge keeps every other setting and adds each rule once across two runs", (t) => {
  const h = home(t);
  fs.mkdirSync(path.join(h, ".claude"));
  fs.writeFileSync(path.join(h, ".claude", "settings.json"), JSON.stringify({ model: "x", permissions: { deny: ["Bash(rm *)"], allow: ["Bash(ls)"], defaultMode: "plan" }, hooks: { PreToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "mine.sh" }] }], Stop: [{ hooks: [] }] }, env: { A: "1" } }));
  fs.writeFileSync(path.join(h, ".claude", "CLAUDE.md"), "# mine\n");
  const first = run(h), second = run(h, 1_700_000_100_000);
  assert.deepEqual(first, { rule: "written", hook: "written", settings: "written", skill: "written" });
  assert.deepEqual(second, { rule: "unchanged", hook: "unchanged", settings: "unchanged", skill: "unchanged" });
  const s = settingsOf(h);
  assert.equal(s.model, "x"); assert.equal(s.permissions.defaultMode, "plan"); assert.deepEqual(s.env, { A: "1" }); assert.deepEqual(s.hooks.Stop, [{ hooks: [] }]);
  for (const rule of ["Bash(rm *)", "Bash(aside exec *)", "Bash(aside session resume *)", "Bash(aside session steer *)", "Bash(aside session queue *)", "mcp__aside__exec"]) assert.equal(count(s.permissions.deny, rule), 1, rule);
  assert.deepEqual(s.permissions.allow, ["Bash(ls)", "Bash(aside repl *)"]);
  const ours = s.hooks.PreToolUse.filter((e) => e.hooks.some((x) => x.command.includes("reel-aside-guard")));
  assert.equal(ours.length, 1);
  assert.equal(s.hooks.PreToolUse.length, 2);
  assert.deepEqual(ours[0], { matcher: "Bash", hooks: [{ type: "command", command: `"${path.join(h, ".claude", "hooks", "reel-aside-guard.sh")}"`, timeout: 10 }] });
  const md = fs.readFileSync(path.join(h, ".claude", "CLAUDE.md"), "utf8");
  assert.ok(md.startsWith("# mine\n"));
  assert.equal(md.split(RULE_START).length - 1, 1); assert.equal(md.split(RULE_END).length - 1, 1);
  assert.equal(fs.readFileSync(path.join(h, ".claude", "hooks", "reel-aside-guard.sh"), "utf8"), HOOK_SCRIPT);
  assert.equal(fs.statSync(path.join(h, ".claude", "hooks", "reel-aside-guard.sh")).mode & 0o777, 0o755);
  assert.ok(fs.existsSync(path.join(h, ".claude", "skills", "api-keys", "SKILL.md")));
});

test("only the text between the markers is replaced on a later run", (t) => {
  const h = home(t);
  run(h);
  const file = path.join(h, ".claude", "CLAUDE.md");
  const text = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, `before\n${text.replace(/(<!-- >>> reel kit: aside browser >>> -->\n)[^]*(\n<!-- <<<)/, "$1old words$2")}after\n`);
  assert.equal(run(h, 1_700_000_200_000).rule, "written");
  const md = fs.readFileSync(file, "utf8");
  assert.ok(md.startsWith("before\n")); assert.ok(md.endsWith("after\n")); assert.doesNotMatch(md, /old words/);
  assert.match(md, /aside repl/);
});

test("a settings file that is not valid JSON is left byte for byte and reported unreadable", (t) => {
  const h = home(t);
  fs.mkdirSync(path.join(h, ".claude"));
  const bad = '{ "model": "x", // not json\n';
  fs.writeFileSync(path.join(h, ".claude", "settings.json"), bad);
  const out = run(h);
  assert.equal(out.settings, "unreadable");
  assert.equal(fs.readFileSync(path.join(h, ".claude", "settings.json"), "utf8"), bad);
  assert.equal(out.rule, "written");
  for (const value of ["[]", "7", "null", '"x"']) {
    fs.writeFileSync(path.join(h, ".claude", "settings.json"), value);
    assert.equal(run(h).settings, "unreadable", value);
    assert.equal(fs.readFileSync(path.join(h, ".claude", "settings.json"), "utf8"), value);
  }
  fs.writeFileSync(path.join(h, ".claude", "settings.json"), '{"permissions":{"deny":"nope"}}');
  assert.equal(run(h).settings, "unreadable");
});

test("a skill folder that is not the kit's, or is a link, is left untouched", (t) => {
  const h = home(t);
  const dir = path.join(h, ".claude", "skills", "api-keys");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), "mine");
  assert.equal(run(h).skill, "foreign");
  assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), "mine");
  assert.equal(fs.existsSync(path.join(dir, "reel-owner.json")), false);
  fs.rmSync(dir, { recursive: true });
  const elsewhere = path.join(h, "elsewhere"); fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, dir);
  assert.equal(run(h).skill, "foreign");
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("a changed kit skill file is refreshed in the kit's own folder, with a backup", (t) => {
  const h = home(t);
  run(h);
  const skill = path.join(h, ".claude", "skills", "api-keys", "SKILL.md");
  fs.writeFileSync(skill, "stale");
  assert.equal(run(h, 1_700_000_300_000).skill, "written");
  assert.match(fs.readFileSync(skill, "utf8"), /name: api-keys/);
  assert.ok(backups(h).some((n) => n.startsWith("api-keys-SKILL.md.")));
});

test("backups are made only for files that existed and changed", (t) => {
  const h = home(t);
  fs.mkdirSync(path.join(h, ".claude"));
  fs.writeFileSync(path.join(h, ".claude", "CLAUDE.md"), "# mine\n");
  run(h);
  assert.equal(backups(h).length, 1);
  assert.match(backups(h)[0], /^CLAUDE\.md\.\d{8}T\d{6}Z$/);
  assert.equal(fs.readFileSync(path.join(h, ".reel", "backups", "claude", backups(h)[0]), "utf8"), "# mine\n");
  run(h, 1_700_000_400_000);
  assert.equal(backups(h).length, 1, "no new backup when nothing changed");
});

test("without the kit launcher there is no hook script or hook entry, but the rest is installed", (t) => {
  const h = home(t, { launcher: false });
  const out = run(h);
  assert.equal(out.hook, "no-launcher");
  assert.equal(fs.existsSync(path.join(h, ".claude", "hooks", "reel-aside-guard.sh")), false);
  assert.equal(settingsOf(h).hooks, undefined);
  assert.ok(settingsOf(h).permissions.deny.includes("Bash(aside exec *)"));
  assert.equal(out.rule, "written");
  // A symlinked or foreign launcher is not the kit's launcher either.
  const h2 = home(t, { launcher: false });
  fs.mkdirSync(path.join(h2, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(h2, ".local", "bin", "reel"), "#!/bin/sh\n");
  assert.equal(run(h2).hook, "no-launcher");
});

test("a damaged rule block (start without end) is not touched", (t) => {
  const h = home(t);
  fs.mkdirSync(path.join(h, ".claude"));
  const text = `# mine\n${RULE_START}\nhalf a block\n`;
  fs.writeFileSync(path.join(h, ".claude", "CLAUDE.md"), text);
  assert.equal(run(h).rule, "damaged");
  assert.equal(fs.readFileSync(path.join(h, ".claude", "CLAUDE.md"), "utf8"), text);
});

test("a linked settings file is written through the link and the link stays", (t) => {
  const h = home(t);
  fs.mkdirSync(path.join(h, ".claude"));
  const real = path.join(h, "dotfiles-settings.json");
  fs.writeFileSync(real, '{"model":"x"}', { mode: 0o600 });
  fs.symlinkSync(real, path.join(h, ".claude", "settings.json"));
  run(h);
  assert.ok(fs.lstatSync(path.join(h, ".claude", "settings.json")).isSymbolicLink());
  assert.equal(JSON.parse(fs.readFileSync(real, "utf8")).model, "x");
  assert.ok(JSON.parse(fs.readFileSync(real, "utf8")).permissions.deny.includes("mcp__aside__exec"));
  assert.equal(fs.statSync(real).mode & 0o777, 0o600);
});

test("an old hook path in the settings is updated in place, not duplicated", (t) => {
  const h = home(t);
  fs.mkdirSync(path.join(h, ".claude"));
  fs.writeFileSync(path.join(h, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: '"/old/place/reel-aside-guard.sh"', timeout: 10 }] }] } }));
  run(h);
  const entries = settingsOf(h).hooks.PreToolUse;
  assert.equal(entries.length, 1);
  assert.equal(entries[0].hooks[0].command, `"${path.join(h, ".claude", "hooks", "reel-aside-guard.sh")}"`);
});

test("asideStatus only reads", (t) => {
  const h = home(t);
  const apps = path.join(h, "apps"); fs.mkdirSync(apps);
  const snapshot = () => JSON.stringify(fs.readdirSync(h, { recursive: true }).sort());
  let st = asideStatus({ home: h, appsDirs: [apps], kitDir });
  assert.deepEqual(st, { app: null, cli: null, rule: "missing", hook: "missing", skill: "missing", ready: false });
  run(h);
  fs.mkdirSync(path.join(apps, "Aside.app"));
  fs.symlinkSync("/bin/echo", path.join(h, ".local", "bin", "aside"));
  const before = snapshot();
  st = asideStatus({ home: h, appsDirs: [apps], kitDir });
  assert.equal(snapshot(), before);
  assert.equal(st.app, path.join(apps, "Aside.app"));
  assert.equal(st.cli, path.join(h, ".local", "bin", "aside"));
  assert.deepEqual([st.rule, st.hook, st.skill, st.ready], ["ok", "ok", "ok", true]);
});

test("the rule and skill text carry no dashes and no personal details", () => {
  for (const file of ["aside-rule.md", "api-keys/SKILL.md"]) {
    const text = fs.readFileSync(path.join(kitDir, file), "utf8");
    assert.doesNotMatch(text, /[–—]|\S - \S/, file);
    assert.doesNotMatch(text, /\/Users\/|@[a-z0-9-]+\.[a-z]{2,}/i, file);
  }
});

test("the hook script starts the guard for anything that could spell aside, and never for ordinary calls", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "aside-hook-"));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  fs.mkdirSync(path.join(h, ".local", "bin"), { recursive: true });
  const log = path.join(h, "calls.txt");
  fs.writeFileSync(path.join(h, ".local", "bin", "reel"), `#!/bin/sh\ncat >/dev/null\necho "$@" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  const script = path.join(h, "hook.sh");
  fs.writeFileSync(script, HOOK_SCRIPT, { mode: 0o755 });
  const calledFor = (command) => {
    fs.rmSync(log, { force: true });
    const r = spawnSync("/bin/sh", [script], { input: JSON.stringify({ tool_name: "Bash", cwd: "/work", tool_input: { command } }), env: { HOME: h, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return fs.existsSync(log);
  };
  for (const cmd of ["git status", "ls -la", "npm test", "node --test test/x.test.mjs", "cat README.md", "grep -rn foo src"]) assert.equal(calledFor(cmd), false, `node-free: ${cmd}`);
  for (const cmd of ['aside exec x', '"a"\'side\' exec x', 'a""side exec x', 'ASIDE exec x', 'asi?e exec x', 'a*e exec x', 'X=aside; $X exec', '$(printf aside) exec', 'echo "$(printf %s asi)de"', 'a[s]ide exec x', "printf '\\141side' | sh"]) assert.equal(calledFor(cmd), true, `guarded: ${cmd}`);
  // A broken launcher blocks a call the pre-filter lets through to the guard.
  fs.writeFileSync(path.join(h, ".local", "bin", "reel"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  const r = spawnSync("/bin/sh", [script], { input: JSON.stringify({ tool_input: { command: "aside repl 1" } }), env: { HOME: h, PATH: "/usr/bin:/bin" }, encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /reel aside in Terminal/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initStudio, loadStudio } from "../src/content-studio.mjs";
import { PKG_ROOT } from "../src/util.mjs";
import { writeRoutine, writeRoutineReceipt, verifyRoutines, refreshRoutines, allowHeartbeatCommands } from "../src/studio-routine.mjs";
import { ROUTINE_TASKS } from "../src/heartbeat.mjs";
import { launcherPath, LAUNCHER_SCRIPT } from "../src/launcher.mjs";
import { refreshAfterUpdate } from "../scripts/client-maintenance.mjs";

const now = new Date("2026-11-08T12:00:00Z");

/** A studio whose routines were written by an older release: commands carry that release's own paths. */
function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "refresh-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "Content Studio");
  initStudio(root, { brandFrom: path.join(PKG_ROOT, "examples/content-studio/brand"), config: { client: "Example", timezone: "UTC", metricool: { blogId: "42", connector: "Test" }, daily: { publisher: "claude" }, reels: { publisher: "claude" } } });
  const studio = { ...loadStudio(root), home };
  const share = path.join(home, ".local", "share", "reel-editor");
  const old = { node: path.join(share, "runtime", "rt1", "bin", "node"), bin: path.join(share, "releases", "R1", "bin", "reel.mjs") };
  const setup = writeRoutine(studio, { home, now, ...old });
  const tasks = ROUTINE_TASKS.map((task) => ({ ...task, folder: root, enabled: true }));
  writeRoutineReceipt(root, { nonce: setup.nonce, tasks, now });
  fs.mkdirSync(path.join(share, "current"), { recursive: true });
  const settings = path.join(home, ".claude", "settings.json");
  const rules = ["publish", "posts", "heartbeat"].map((kind) => `Bash(${old.node} ${old.bin} studio ${kind} *)`);
  fs.writeFileSync(settings, JSON.stringify({ model: "x", permissions: { allow: ["Read", ...rules, "Bash(/other/node /other/reel.mjs studio publish *)"], deny: ["Bash(rm *)"] } }, null, 2));
  return { ...studio, root, setup, old, settings, dir: (id) => path.join(home, ".claude", "scheduled-tasks", id) };
}
const read = (file) => fs.readFileSync(file, "utf8");
const snapshot = (s) => ({
  setup: read(path.join(s.paths.state, "routine-setup.json")),
  routines: read(path.join(s.root, "routines.json")),
  owners: ROUTINE_TASKS.map(({ id }) => read(path.join(s.dir(id), "reel-owner.json"))),
  verify: verifyRoutines(s.root),
});

test("refresh: old release paths are replaced by the launcher; the saved setup and its check are untouched", (t) => {
  const s = fixture(t);
  const before = snapshot(s);
  assert.match(read(path.join(s.dir("reel-publish"), "SKILL.md")), /releases\/R1\/bin\/reel\.mjs studio publish scan/);
  const result = refreshRoutines({ home: s.home, studioRoot: s.root, now });
  const launcher = path.join(s.home, ".local", "bin", "reel");
  assert.equal(result.launcher, launcher);
  assert.equal(read(launcher), LAUNCHER_SCRIPT);
  assert.deepEqual(result.tasks.map((x) => [x.id, x.status]), [["reel-publish", "updated"], ["daily-posts", "updated"]]);
  assert.deepEqual(result.rules, { added: 3, removed: 3 });
  for (const { id } of ROUTINE_TASKS) {
    const skill = read(path.join(s.dir(id), "SKILL.md"));
    assert.equal(skill, read(path.join(s.paths.state, `${id}-routine.md`)));
    assert.doesNotMatch(skill, /releases\/R1/);
    for (const line of skill.split("\n").filter((l) => / studio (publish|posts|heartbeat) /.test(l))) assert.ok(line.startsWith(`${launcher} studio `), line);
  }
  const settings = JSON.parse(read(s.settings));
  assert.equal(settings.model, "x");
  assert.deepEqual(settings.permissions.deny, ["Bash(rm *)"]);
  assert.deepEqual(settings.permissions.allow, ["Read", "Bash(/other/node /other/reel.mjs studio publish *)", `Bash(${launcher} studio publish *)`, `Bash(${launcher} studio posts *)`, `Bash(${launcher} studio heartbeat *)`]);
  assert.deepEqual(snapshot(s), before);
});

test("refresh: a task that is not this studio's is left byte for byte as it was", (t) => {
  const s = fixture(t);
  const publish = path.join(s.dir("reel-publish"), "SKILL.md"), daily = path.join(s.dir("daily-posts"), "SKILL.md");
  // No owner file and its commands name another folder; and a task owned by another folder.
  fs.rmSync(path.join(s.dir("reel-publish"), "reel-owner.json"));
  fs.writeFileSync(publish, `node reel studio publish scan --studio '${path.join(s.home, "Other Client")}'\n`);
  fs.writeFileSync(path.join(s.dir("daily-posts"), "reel-owner.json"), JSON.stringify({ folder: path.join(s.home, "Other Client") }));
  const copies = [publish, daily, path.join(s.paths.state, "reel-publish-routine.md"), path.join(s.paths.state, "daily-posts-routine.md"), s.settings].map((f) => [f, read(f)]);
  const result = refreshRoutines({ home: s.home, studioRoot: s.root });
  assert.deepEqual(result.tasks.map((x) => x.status), ["skipped", "skipped"]);
  assert.deepEqual(result.rules, { added: 0, removed: 0 });
  for (const [file, text] of copies) assert.equal(read(file), text, file);
  assert.equal(fs.existsSync(path.join(s.dir("reel-publish"), "reel-owner.json")), false);

  // A task folder that is a link is never followed.
  const outside = path.join(s.home, "elsewhere");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "reel-owner.json"), JSON.stringify({ folder: s.root }));
  fs.writeFileSync(path.join(outside, "SKILL.md"), "not ours");
  fs.rmSync(s.dir("reel-publish"), { recursive: true });
  fs.symlinkSync(outside, s.dir("reel-publish"));
  const linked = refreshRoutines({ home: s.home, studioRoot: s.root });
  assert.equal(linked.tasks[0].status, "skipped");
  assert.equal(read(path.join(outside, "SKILL.md")), "not ours");
});

test("refresh: an older task with no owner file is taken when every command ends with this studio's folder; its owner file is not created", (t) => {
  const s = fixture(t);
  fs.rmSync(path.join(s.dir("reel-publish"), "reel-owner.json"));
  const result = refreshRoutines({ home: s.home, studioRoot: s.root });
  assert.deepEqual(result.tasks.map((x) => x.status), ["updated", "updated"]);
  assert.equal(fs.existsSync(path.join(s.dir("reel-publish"), "reel-owner.json")), false);
  assert.doesNotMatch(read(path.join(s.dir("reel-publish"), "SKILL.md")), /releases\/R1/);
  assert.equal(refreshRoutines({ home: s.home, studioRoot: s.root }).tasks[0].status, "same");
});

test("refresh: an old allow rule stays while a skipped task still runs commands with that prefix", (t) => {
  const s = fixture(t);
  // The daily task now belongs to another folder but still runs the old release's commands.
  fs.writeFileSync(path.join(s.dir("daily-posts"), "reel-owner.json"), JSON.stringify({ folder: path.join(s.home, "Other Client") }));
  const result = refreshRoutines({ home: s.home, studioRoot: s.root });
  assert.deepEqual(result.tasks.map((x) => x.status), ["updated", "skipped"]);
  const allow = JSON.parse(read(s.settings)).permissions.allow;
  const launcher = path.join(s.home, ".local", "bin", "reel");
  assert.ok(allow.includes(`Bash(${s.old.node} ${s.old.bin} studio posts *)`));
  assert.ok(allow.includes(`Bash(${s.old.node} ${s.old.bin} studio publish *)`));
  assert.ok(allow.includes(`Bash(${launcher} studio publish *)`));
  assert.equal(result.rules.added, 3);
});

test("refresh: a second run changes nothing and says same", (t) => {
  const s = fixture(t);
  refreshRoutines({ home: s.home, studioRoot: s.root });
  const files = [path.join(s.dir("reel-publish"), "SKILL.md"), path.join(s.paths.state, "reel-publish-routine.md"), s.settings];
  const stamps = files.map((f) => fs.statSync(f).mtimeMs);
  const again = refreshRoutines({ home: s.home, studioRoot: s.root });
  assert.deepEqual(again.tasks.map((x) => x.status), ["same", "same"]);
  assert.deepEqual(again.rules, { added: 0, removed: 0 });
  assert.deepEqual(files.map((f) => fs.statSync(f).mtimeMs), stamps);
  assert.equal(launcherPath({ home: s.home }), path.join(s.home, ".local", "bin", "reel"));
});

test("refresh: needs a home folder; no launcher means no change", (t) => {
  const s = fixture(t);
  assert.throws(() => refreshRoutines({ studioRoot: s.root }), /home/);
  // A foreign file where the launcher goes: nothing is rewritten and the settings stay as they are.
  fs.mkdirSync(path.join(s.home, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(s.home, ".local", "bin", "reel"), "#!/bin/sh\necho npm\n");
  const settings = read(s.settings), skill = read(path.join(s.dir("reel-publish"), "SKILL.md"));
  const result = refreshRoutines({ home: s.home, studioRoot: s.root });
  assert.equal(result.launcher, null);
  assert.deepEqual(result.tasks.map((x) => x.status), ["skipped", "skipped"]);
  assert.equal(read(s.settings), settings);
  assert.equal(read(path.join(s.dir("reel-publish"), "SKILL.md")), skill);
  assert.equal(read(path.join(s.home, ".local", "bin", "reel")), "#!/bin/sh\necho npm\n");
});

test("refresh: an unreadable settings file leaves the routines as they are and flags the setup for a check", (t) => {
  const s = fixture(t);
  const copies = ROUTINE_TASKS.flatMap(({ id }) => [path.join(s.dir(id), "SKILL.md"), path.join(s.paths.state, `${id}-routine.md`)]).map((f) => [f, read(f)]);
  for (const broken of ["{broken", "[]", "null"]) {
    fs.writeFileSync(s.settings, broken);
    const result = refreshRoutines({ home: s.home, studioRoot: s.root });
    assert.equal(result.status, "skipped");
    assert.match(result.why, /settings/);
    assert.deepEqual(result.tasks.map((x) => x.status), ["skipped", "skipped"]);
    assert.deepEqual(result.rules, { added: 0, removed: 0 });
    assert.equal(read(s.settings), broken);
    for (const [file, text] of copies) assert.equal(read(file), text, file);
  }
  const posting = JSON.parse(read(path.join(s.home, ".reel", "maintenance", "status", "posting.json")));
  assert.equal(posting.routine.message, "Posting setup needs a check. Paste the posting setup again in Claude.");
  assert.notEqual(posting.routine.action, "All good");
  fs.writeFileSync(s.settings, "{broken");
  assert.equal(allowHeartbeatCommands({ home: s.home }), false);
});

test("refresh: after an update the launcher is run once, only for a good result, and a failure never throws", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "after-update-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const state = path.join(home, ".reel", "maintenance");
  const calls = [];
  const run = (cmd, args, options) => { calls.push({ cmd, args, options }); return { status: 0, stdout: '{"tasks":[]}', stderr: "" }; };
  // No launcher yet: nothing to run.
  assert.equal(refreshAfterUpdate({ home, state, run, result: { status: "updated" } }).status, "no-launcher");
  assert.equal(calls.length, 0);
  fs.mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  fs.writeFileSync(path.join(home, ".local", "bin", "reel"), LAUNCHER_SCRIPT, { mode: 0o755 });
  for (const status of ["failed", "busy", "locked", "failed-id", undefined]) assert.equal(refreshAfterUpdate({ home, state, run, result: status && { status } }).status, "skipped");
  assert.equal(calls.length, 0);
  for (const status of ["updated", "unchanged", "recovered"]) assert.equal(refreshAfterUpdate({ home, state, run, result: { status } }).status, "refreshed");
  assert.equal(calls.length, 3);
  assert.equal(calls[0].cmd, path.join(home, ".local", "bin", "reel"));
  assert.deepEqual(calls[0].args, ["studio", "refresh-routines"]);
  assert.equal(calls[0].options.timeout, 120000);
  assert.match(read(path.join(state, "updates.log")), /Routine refresh:/);
  const bad = refreshAfterUpdate({ home, state, run: () => ({ status: 1, stderr: "no studio here" }), result: { status: "updated" } });
  assert.equal(bad.status, "failed");
  const thrown = refreshAfterUpdate({ home, state, run: () => { throw new Error("spawn failed"); }, result: { status: "updated" } });
  assert.equal(thrown.status, "failed");
  assert.match(read(path.join(state, "updates.log")), /Routine refresh failed: spawn failed/);
});

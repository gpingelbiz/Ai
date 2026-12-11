// The installer app is sent to Apple without waiting, and a later run picks up the answer. Every tool is a fake on PATH
// and the cache is inside each test's own temp folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { put, run, kitAt, signingTools } from "./fixtures/installer-tools.mjs";

const SCRIPT = "scripts/make-installer-app.sh";
const ID = "11111111-2222-3333-4444-555555555555";
const WAITING = { FAKE_INFO: "In Progress" };

function setup(t, options, studio = false) {
  const tools = signingTools(t, options);
  const make = (label) => {
    const k = kitAt(path.join(tools.root, label), studio);
    put(path.join(k.kit, "install.sh"), "unused");
    return k;
  };
  const cache = path.join(tools.root, "installer-cache");
  const entries = () => fs.existsSync(cache) ? fs.readdirSync(cache) : [];
  const find = (suffix) => entries().find(f => f.endsWith(suffix));
  const send = (kit, extra = {}) => run("/bin/bash", [SCRIPT, kit], { ...tools.env, ...extra });
  const submits = () => tools.calls().filter(c => c.tool === "xcrun" && c.args[1] === "submit").length;
  const hasApp = (k) => fs.existsSync(path.join(k.kit, `${k.name}.app`));
  return { ...tools, make, cache, entries, find, send, submits, hasApp };
}

test("a first run sends without waiting, remembers it, adds no app and says it is waiting (exit 3)", (t) => {
  const s = setup(t), k = s.make("one");
  const result = s.send(k.kit, WAITING);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /Waiting for Apple to notarize the installer app \(submission 11111111-2222-3333-4444-555555555555/);
  assert.equal(s.submits(), 1);
  assert.ok(!s.hasApp(k));
  const pending = path.join(s.cache, s.find(".pending"));
  const note = JSON.parse(fs.readFileSync(path.join(pending, "pending.json"), "utf8"));
  assert.equal(note.id, ID);
  assert.ok(Math.abs(note.submitted - Date.now() / 1000) < 60);
  assert.ok(fs.existsSync(path.join(pending, `${k.name}.app`)));
  assert.ok(!s.find(".failed"), "waiting is not a failure");
  assert.doesNotMatch(result.stderr, /[–—]/);
});

test("a run while Apple is still working keeps the pending send and does not submit again", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  const before = s.calls().length;
  const result = s.send(second.kit, WAITING);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /Waiting for Apple/);
  assert.equal(s.submits(), 1, "no second submit");
  assert.ok(s.calls().slice(before).some(c => c.tool === "xcrun" && c.args[1] === "info"), "Apple was asked");
  assert.ok(s.find(".pending"), "the pending send is kept");
  assert.ok(!s.hasApp(second));
});

test("an Accepted answer staples, promotes to the cache and ships in the same run", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  const result = s.send(second.kit, { FAKE_INFO: "Accepted" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Apple approved the installer app \(submission 11111111-2222-3333-4444-555555555555\)/);
  assert.match(result.stdout, /reused the notarized copy/);
  assert.ok(s.hasApp(second));
  assert.equal(s.submits(), 1);
  assert.ok(s.calls().some(c => c.tool === "xcrun" && c.args[1] === "staple"));
  assert.ok(!s.find(".pending"), "the pending folder is gone");
  assert.ok(fs.existsSync(path.join(s.cache, s.entries().find(d => !d.includes(".")), `${second.name}.app`)));
});

test("an Invalid answer keeps Apple's log, marks the failure and drops the pending send", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  const result = s.send(second.kit, { FAKE_INFO: "Invalid" });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /Apple did not approve the installer app/);
  assert.ok(s.find(".failed.log.json"), "Apple's log is kept");
  assert.ok(s.entries().includes(s.find(".failed.log.json").replace(".log.json", "")), "the failed marker is written");
  assert.ok(!s.find(".pending"));
  assert.ok(!s.hasApp(second));
  assert.equal(s.submits(), 1);
});

test("a send older than 48 hours is dropped and sent again", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  const file = path.join(s.cache, s.find(".pending"), "pending.json");
  fs.writeFileSync(file, JSON.stringify({ id: ID, submitted: Math.floor(Date.now() / 1000) - 49 * 3600 }));
  const result = s.send(second.kit, WAITING);
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /Apple has not answered for 48 hours/);
  assert.equal(s.submits(), 2, "sent again");
  const note = JSON.parse(fs.readFileSync(path.join(s.cache, s.find(".pending"), "pending.json"), "utf8"));
  assert.ok(Date.now() / 1000 - note.submitted < 60, "the new send is remembered");
});

test("when Apple cannot be asked and stapling fails, the pending send stays and the run waits", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  const result = s.send(second.kit, { FAKE_INFO: "fail", FAKE_STAPLE: "fail" });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /Waiting for Apple/);
  assert.match(result.stderr, /could not reach Apple: locked Mac or network/);
  assert.ok(s.find(".pending"), "the pending send is kept");
  assert.ok(!s.find(".failed"));
  assert.ok(!s.hasApp(second));
  assert.equal(s.submits(), 1);
});

test("when Apple cannot be asked but stapling works, the app is promoted and shipped", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  const result = s.send(second.kit, { FAKE_INFO: "fail" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /reused the notarized copy/);
  assert.ok(s.hasApp(second));
  assert.ok(!s.find(".pending"));
  assert.equal(s.submits(), 1);
});

test("two runs in a row send to Apple once", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  assert.equal(s.send(second.kit, WAITING).status, 3);
  assert.equal(s.submits(), 1);
});

test("two runs at the same time send to Apple once", async (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  const start = (kit) => new Promise((resolve) => {
    const child = spawn("/bin/bash", [SCRIPT, kit], { cwd: path.resolve(import.meta.dirname, ".."), env: { ...s.env, ...WAITING, FAKE_SLOW: "osacompile" } });
    let stderr = "";
    child.stderr.on("data", d => { stderr += d; });
    child.on("close", status => resolve({ status, stderr }));
  });
  const [a, b] = await Promise.all([start(first.kit), start(second.kit)]);
  assert.deepEqual([a.status, b.status], [3, 3]);
  assert.equal(s.submits(), 1);
  assert.ok([a.stderr, b.stderr].some(e => /Another run is sending this installer app to Apple right now/.test(e)), "the loser says why");
  assert.ok(s.find(".pending"), "the winner's send is not removed by the loser");
  assert.ok(fs.existsSync(path.join(s.cache, s.find(".pending"), "pending.json")));
});

test("a fresh pending folder without pending.json blocks, and a 3 hour old one is cleared", (t) => {
  const s = setup(t), first = s.make("one"), second = s.make("two");
  assert.equal(s.send(first.kit, WAITING).status, 3);
  const pending = path.join(s.cache, s.find(".pending"));
  fs.rmSync(path.join(pending, "pending.json"));
  const blocked = s.send(second.kit, WAITING);
  assert.equal(blocked.status, 3, blocked.stderr);
  assert.match(blocked.stderr, /Another run is sending this installer app to Apple right now/);
  assert.equal(s.submits(), 1);
  assert.ok(fs.existsSync(pending), "a fresh folder is left alone");
  const old = new Date(Date.now() - 3 * 3600 * 1000);
  fs.utimesSync(pending, old, old);
  const third = s.make("three");
  const cleared = s.send(third.kit, WAITING);
  assert.equal(cleared.status, 3, cleared.stderr);
  assert.match(cleared.stderr, /Waiting for Apple/);
  assert.equal(s.submits(), 2, "the stale lock was cleared and Apple was sent a fresh copy");
});

test("a run that fails before the send leaves no pending folder behind", (t) => {
  const s = setup(t, { fail: "codesign" }), k = s.make("one");
  const result = s.send(k.kit);
  assert.equal(result.status, 3, result.stderr);
  assert.ok(!s.find(".pending"));
  assert.equal(s.submits(), 0);
});

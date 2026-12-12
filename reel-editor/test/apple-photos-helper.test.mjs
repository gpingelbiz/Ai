import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { helperSource, installHelper, requestJob, runJobs, allowStudio, helperPaths, openFullDiskSettings, openAutomationSettings, HELPER_VERSION } from "../src/apple-photos-helper.mjs";
import { readFileSync } from "node:fs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "apple-helper-"));

/** A pretend toolchain: osacompile makes the bundle folder, everything else just succeeds. */
function fakeExec(calls) {
  return (command, args) => {
    calls.push([command, ...args]);
    if (command === "osacompile") fs.mkdirSync(path.join(args[args.indexOf("-o") + 1], "Contents"), { recursive: true });
    return { status: 0 };
  };
}

test("the app source runs photos apple-job and holds no names or paths", () => {
  const src = helperSource();
  assert.match(src, /photos apple-job/);
  assert.doesNotMatch(src, /\/Users\/|\/home\/|Content Studio/);
  assert.match(src, /try[\s\S]*end try/);
  assert.match(src, /; true"/);
  assert.match(readFileSync(new URL("../src/apple-photos-helper.mjs", import.meta.url), "utf8"), /Privacy_AllFiles/);
});

test("a second installHelper with the current marker runs no osacompile or codesign", async () => {
  const home = tmp();
  const calls = [];
  const first = await installHelper({ home, exec: fakeExec(calls) });
  assert.equal(first.installed, true);
  assert.ok(calls.some((c) => c[0] === "osacompile") && calls.some((c) => c[0] === "codesign"));
  assert.ok(calls.some((c) => c[0] === "plutil" && c.includes("local.reels.photos")));
  assert.ok(calls.some((c) => c[0] === "plutil" && c.includes("LSUIElement")));
  const before = calls.length;
  const second = await installHelper({ home, exec: fakeExec(calls) });
  assert.equal(second.installed, false);
  assert.equal(calls.length, before);
  // A different marker version rebuilds.
  fs.writeFileSync(path.join(first.app, "Contents/Resources/reels-photos.marker"), `version ${HELPER_VERSION - 1}\n`);
  assert.equal((await installHelper({ home, exec: fakeExec(calls) })).installed, true);
  assert.deepEqual(fs.readdirSync(path.dirname(first.app)).filter((n) => n.startsWith(".")), []);
});

test("a job is a mode 600 file in a mode 700 folder, run through open -n -g -W, and the result is deleted after reading", async () => {
  const home = tmp();
  const studio = path.join(home, "Content Studio");
  fs.mkdirSync(helperPaths(home).app, { recursive: true });
  const seen = {};
  const exec = (command, args) => {
    seen.call = [command, ...args];
    const p = helperPaths(home);
    const [name] = fs.readdirSync(p.jobs).filter((n) => /^[0-9a-f-]{36}\.json$/.test(n));
    seen.jobMode = fs.statSync(path.join(p.jobs, name)).mode & 0o777;
    seen.dirMode = fs.statSync(p.jobs).mode & 0o777;
    seen.job = JSON.parse(fs.readFileSync(path.join(p.jobs, name), "utf8"));
    fs.writeFileSync(path.join(p.jobs, `${name.slice(0, -5)}.result.json`), JSON.stringify({ ok: true, db: "ok" }));
    return { status: 0 };
  };
  const result = await requestJob({ home, studio, action: "check", exec, env: {} });
  assert.deepEqual(result, { ok: true, db: "ok" });
  assert.deepEqual(seen.call.slice(0, 4), ["/usr/bin/open", "-n", "-g", "-W"]);
  assert.equal(seen.jobMode, 0o600);
  assert.equal(seen.dirMode, 0o700);
  assert.equal(seen.job.action, "check");
  assert.deepEqual(fs.readdirSync(helperPaths(home).jobs), [], "job and result are both gone");
});

test("a timeout gives a plain error", async () => {
  const home = tmp();
  fs.mkdirSync(helperPaths(home).app, { recursive: true });
  const r = await requestJob({ home, studio: home, action: "sync", exec: () => ({ status: 1, timedOut: true }), env: {}, timeoutMs: 5 });
  assert.equal(r.ok, false);
  assert.match(r.error, /did not finish in time/);
  assert.deepEqual(fs.readdirSync(helperPaths(home).jobs).map((n) => n.split(".").slice(1).join(".")), ["cancelled"], "only the cancel marker is left");
  const missing = await requestJob({ home: tmp(), studio: home, action: "sync", exec: () => ({ status: 0 }), env: {} });
  assert.match(missing.error, /not installed/);
});

test("a studio that is not on the allowlist gets an error result, and an allowed one is handled", async () => {
  const home = tmp();
  const ok = path.join(home, "Allowed"), no = path.join(home, "Other");
  fs.mkdirSync(ok); fs.mkdirSync(no);
  allowStudio({ home, studio: ok });
  const p = helperPaths(home);
  const handled = [];
  const handle = async (job) => { handled.push(job.studio); return { done: true }; };
  const exec = async () => { await runJobs({ home, handle }); return { status: 0 }; };
  fs.mkdirSync(p.app, { recursive: true });
  const refused = await requestJob({ home, studio: no, action: "check", exec, env: {} });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /not allowed/);
  const accepted = await requestJob({ home, studio: ok, action: "check", exec, env: {} });
  assert.deepEqual(accepted, { ok: true, done: true });
  assert.deepEqual(handled, [path.resolve(ok)]);
  assert.equal((fs.statSync(p.studios).mode & 0o777), 0o600);
});

test("runJobs never throws: a handler error and a junk job both get a result", async () => {
  const home = tmp();
  const studio = path.join(home, "S");
  fs.mkdirSync(studio);
  allowStudio({ home, studio });
  const p = helperPaths(home);
  fs.mkdirSync(p.jobs, { recursive: true });
  const a = "11111111-1111-1111-1111-111111111111", b = "22222222-2222-2222-2222-222222222222";
  fs.writeFileSync(path.join(p.jobs, `${a}.json`), JSON.stringify({ studio, action: "sync" }));
  fs.writeFileSync(path.join(p.jobs, `${b}.json`), "not json");
  const n = await runJobs({ home, handle: async () => { throw new Error("boom\nstack"); } });
  assert.equal(n, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(p.jobs, `${a}.result.json`), "utf8")), { ok: false, error: "boom" });
  assert.equal(JSON.parse(fs.readFileSync(path.join(p.jobs, `${b}.result.json`), "utf8")).ok, false);
});

test("direct mode runs the job in this process, and the settings shortcuts open the right panes", async () => {
  const r = await requestJob({ studio: "/x", action: "check", handle: async (job) => ({ saw: job.action }) });
  assert.deepEqual(r, { ok: true, saw: "check" });
  const calls = [];
  const exec = (c, a) => { calls.push([c, ...a]); return { status: 0 }; };
  await openFullDiskSettings({ home: "/h", exec });
  await openAutomationSettings({ exec });
  assert.match(calls[0][1], /Privacy_AllFiles/);
  assert.deepEqual(calls[1], ["/usr/bin/open", "-R", "/h/Applications/Reels Photos.app"]);
  assert.match(calls[2][1], /Privacy_Automation/);
});

test("a timed-out job leaves a cancel marker; the helper then writes no result and deletes the job", async () => {
  const home = tmp();
  const studio = path.join(home, "S");
  fs.mkdirSync(studio);
  allowStudio({ home, studio });
  fs.mkdirSync(helperPaths(home).app, { recursive: true });
  const p = helperPaths(home);
  const r = await requestJob({ home, studio, action: "check", exec: () => ({ status: 1, timedOut: true }), env: {}, timeoutMs: 5 });
  assert.match(r.error, /did not finish in time/);
  const left = fs.readdirSync(p.jobs);
  assert.equal(left.length, 1);
  assert.match(left[0], /\.cancelled$/);
  const id = left[0].slice(0, -10);
  // The helper was slow: its job file shows up late, and so would its answer.
  fs.writeFileSync(path.join(p.jobs, `${id}.json`), JSON.stringify({ studio, action: "check" }));
  let handled = 0;
  await runJobs({ home, handle: async () => { handled++; return { people: [{ name: "X" }] }; } });
  assert.equal(handled, 0, "a cancelled job is not even run");
  assert.deepEqual(fs.readdirSync(p.jobs), []);
  // Cancelled while it runs: the answer is dropped.
  const id2 = "33333333-3333-3333-3333-333333333333";
  fs.writeFileSync(path.join(p.jobs, `${id2}.json`), JSON.stringify({ studio, action: "check" }));
  await runJobs({ home, handle: async () => { fs.writeFileSync(path.join(p.jobs, `${id2}.cancelled`), "{}"); return { people: [{ name: "X" }] }; } });
  assert.deepEqual(fs.readdirSync(p.jobs), []);
});

test("jobs and results older than 10 minutes are swept at the start of requestJob and runJobs", async () => {
  const home = tmp();
  const p = helperPaths(home);
  fs.mkdirSync(p.jobs, { recursive: true });
  fs.mkdirSync(p.app, { recursive: true });
  const old = new Date(Date.now() - 11 * 60000);
  const stale = ["11111111-1111-1111-1111-111111111111.result.json", "22222222-2222-2222-2222-222222222222.json", "44444444-4444-4444-4444-444444444444.cancelled"].map((n) => path.join(p.jobs, n));
  const fresh = path.join(p.jobs, "55555555-5555-5555-5555-555555555555.result.json");
  for (const f of [...stale, fresh]) fs.writeFileSync(f, "{}");
  for (const f of stale) fs.utimesSync(f, old, old);
  await requestJob({ home, studio: home, action: "check", exec: () => ({ status: 1 }), env: {} });
  for (const f of stale) assert.equal(fs.existsSync(f), false);
  assert.equal(fs.existsSync(fresh), true);
  fs.writeFileSync(stale[0], "{}"); fs.utimesSync(stale[0], old, old);
  await runJobs({ home, handle: async () => ({}) });
  assert.equal(fs.existsSync(stale[0]), false);
  assert.equal(fs.existsSync(fresh), true);
});

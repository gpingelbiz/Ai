// A render that fails must not touch the last good MP4 (GitHub deep research 2026-12-11, item 12). render() and `reel review`
// write into a hidden folder beside the file and move the result in only when it is finished. A fake renderer
// (fixtures/fake-renderer.mjs) stands in for HyperFrames, so nothing here starts a browser or a real render.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { render } from "../src/render.mjs";
import { renderReview } from "../src/review-range.mjs";

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const bin = [process.execPath, fixture("fake-renderer.mjs")];
const ffmpeg = [process.execPath, fixture("fake-ffmpeg.mjs")];
const DAY = 24 * 3600 * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function tmp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reel-keep-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
/** A project folder holding only what the fake renderer reads: what to do, as { mode, text, ms }. */
function project(root, config, name = "project") {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "fake.json"), JSON.stringify(config));
  return dir;
}
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const names = (dir) => fs.readdirSync(dir).sort();
const calls = (dir) => fs.readFileSync(path.join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
const outputOf = (call) => call.args[call.args.indexOf("-o") + 1];
/** The last good file: bytes the fake renderer would never write. */
function lastGood(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, crypto.randomBytes(8192));
  return sha(file);
}

for (const [mode, fails] of [["partial-fail", /exited 1/], ["killed", /exited null/], ["empty", /produced no file/], ["nofile", /produced no file/]]) {
  test(`a render that ends as ${mode} leaves the last good MP4 byte for byte, with no temp folder behind`, async (t) => {
    const root = tmp(t), out = path.join(root, "renders", "reel.mp4");
    const before = lastGood(out);
    await assert.rejects(render(project(root, { mode }), out, { bin }), fails);
    assert.equal(sha(out), before);
    assert.deepEqual(names(path.dirname(out)), ["reel.mp4"]);
  });
}

test("a finished render replaces the last good MP4 and leaves nothing else in the folder", async (t) => {
  const root = tmp(t), out = path.join(root, "renders", "reel.mp4");
  const before = lastGood(out);
  const result = await render(project(root, { mode: "ok", text: "NEW RENDER" }), out, { bin });
  assert.equal(result, out);
  assert.equal(fs.readFileSync(out, "utf8"), "NEW RENDER");
  assert.notEqual(sha(out), before);
  assert.deepEqual(names(path.dirname(out)), ["reel.mp4"]);
});

test("a first render works when neither the file nor its folder exists yet", async (t) => {
  const root = tmp(t), out = path.join(root, "not", "there", "Hook 1 - the one with spaces.mp4");
  await render(project(root, { mode: "ok", text: "FIRST" }), out, { bin });
  assert.equal(fs.readFileSync(out, "utf8"), "FIRST");
  assert.deepEqual(names(path.dirname(out)), ["Hook 1 - the one with spaces.mp4"]);
});

test("the renderer is told to write into a hidden folder beside the file, under the same name, never the file itself", async (t) => {
  const root = tmp(t), out = path.join(root, "renders", "reel.mp4"), dir = project(root, { mode: "ok", text: "X" });
  await render(dir, out, { bin, quality: "draft", fps: 24 });
  const [call] = calls(dir), given = outputOf(call);
  assert.notEqual(given, out);
  assert.equal(path.basename(given), "reel.mp4", "the .mp4 name is kept");
  assert.equal(path.dirname(path.dirname(given)), path.dirname(out), "a sibling folder, on the same disk, so the move is one rename");
  assert.match(path.basename(path.dirname(given)), new RegExp(`^\\.render-tmp-${process.pid}-\\d+-`), "hidden, and named for this process and moment");
  assert.deepEqual(call.args.slice(0, 2), ["render", dir]);
  assert.deepEqual(call.args.slice(call.args.indexOf("-q"), call.args.indexOf("-q") + 4), ["-q", "draft", "-f", "24"]);
});

test("a hidden folder left by a crashed render does not stop a new one, and is cleaned up only when its process is gone", async (t) => {
  const root = tmp(t), out = path.join(root, "renders", "reel.mp4"), folder = path.dirname(out);
  const before = lastGood(out);
  const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  const leftover = (name) => { fs.mkdirSync(path.join(folder, name)); fs.writeFileSync(path.join(folder, name, "reel.mp4"), "PARTIAL FROM ELSEWHERE"); return name; };
  leftover(`.render-tmp-${deadPid}-${Date.now() - 5000}-AAAAAA`);
  leftover(`.render-tmp-${deadPid}-${Date.now() - 30 * DAY}-FFFFFF`);
  const otherLive = leftover(`.render-tmp-${process.ppid}-${Date.now()}-BBBBBB`);
  const oldButLive = leftover(`.render-tmp-${process.ppid}-${Date.now() - 2 * DAY}-CCCCCC`);
  const sameProcess = leftover(`.render-tmp-${process.pid}-${Date.now()}-DDDDDD`);
  await render(project(root, { mode: "ok", text: "AFTER THE CRASH" }), out, { bin });
  assert.equal(fs.readFileSync(out, "utf8"), "AFTER THE CRASH");
  assert.notEqual(sha(out), before);
  assert.deepEqual(names(folder), [otherLive, oldButLive, sameProcess, "reel.mp4"].sort(), "the dead process's folders (fresh or a month old) are gone; a live process's folders stay, whatever their age");
  for (const name of [otherLive, oldButLive, sameProcess]) assert.equal(fs.readFileSync(path.join(folder, name, "reel.mp4"), "utf8"), "PARTIAL FROM ELSEWHERE");
  // And a failing render with a stale folder around still keeps the file.
  const after = sha(out);
  leftover(`.render-tmp-${deadPid}-${Date.now() - 5000}-EEEEEE`);
  await assert.rejects(render(project(root, { mode: "partial-fail" }, "second"), out, { bin }), /exited 1/);
  assert.equal(sha(out), after);
});

test("two renders to one file each get their own folder, and the later finish wins whole", async (t) => {
  const root = tmp(t), out = path.join(root, "renders", "reel.mp4");
  const first = project(root, { mode: "ok", text: "RENDER A", ms: 0 }, "a"), second = project(root, { mode: "ok", text: "RENDER B", ms: 700 }, "b");
  await Promise.all([render(first, out, { bin }), render(second, out, { bin })]);
  const [a] = calls(first), [b] = calls(second);
  assert.notEqual(path.dirname(outputOf(a)), path.dirname(outputOf(b)), "separate folders");
  assert.equal(path.dirname(path.dirname(outputOf(a))), path.dirname(path.dirname(outputOf(b))));
  assert.equal(fs.readFileSync(out, "utf8"), "RENDER B", "A finished and cleaned up while B was still writing; B's folder was untouched");
  assert.deepEqual(names(path.dirname(out)), ["reel.mp4"]);
});

test("a render that fails while another to the same file is still running does not take the other's folder or file", async (t) => {
  const root = tmp(t), out = path.join(root, "renders", "reel.mp4");
  lastGood(out);
  const failing = project(root, { mode: "partial-fail", ms: 0 }, "a"), running = project(root, { mode: "ok", text: "RENDER B", ms: 700 }, "b");
  const [bad, good] = await Promise.allSettled([render(failing, out, { bin }), render(running, out, { bin })]);
  assert.equal(bad.status, "rejected");
  assert.equal(good.status, "fulfilled");
  assert.equal(fs.readFileSync(out, "utf8"), "RENDER B");
  assert.deepEqual(names(path.dirname(out)), ["reel.mp4"]);
});

test("an output that is a symlink is written through, as before: the link stays and the file it points to is replaced", async (t) => {
  const root = tmp(t), real = path.join(root, "store", "reel.mp4"), link = path.join(root, "renders", "reel.mp4");
  const before = lastGood(real);
  fs.mkdirSync(path.dirname(link));
  fs.symlinkSync(real, link);
  await assert.rejects(render(project(root, { mode: "partial-fail" }, "failing"), link, { bin }), /exited 1/);
  assert.equal(sha(real), before);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  const dir = project(root, { mode: "ok", text: "THROUGH THE LINK" }, "ok");
  await render(dir, link, { bin });
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true, "the link is still a link");
  assert.equal(fs.readFileSync(real, "utf8"), "THROUGH THE LINK");
  assert.equal(path.dirname(path.dirname(outputOf(calls(dir)[0]))), fs.realpathSync(path.dirname(real)), "rendered beside the real file, so the move stays on its disk");
  assert.deepEqual(names(path.dirname(real)), ["reel.mp4"]);
  assert.deepEqual(names(path.dirname(link)), ["reel.mp4"]);
});

// Ctrl-C and a stop reach the editor as SIGINT and SIGTERM, and no `finally` runs on a signal. The editor's render
// runs in a child process here so the signal can be sent for real.
async function stoppedBy(t, signal, jobs) {
  const child = spawn(process.execPath, [fixture("render-child.mjs"), fixture("fake-renderer.mjs"), ...jobs.flatMap((j) => [j.project, j.out])], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  child.stdout.on("data", (d) => (said += d));
  // "exit", not "close": the renderer the child started keeps the output pipe open until it is done with its sleep.
  const closed = new Promise((resolve) => child.on("exit", (code, by) => resolve({ code, by })));
  t.after(() => {
    child.kill("SIGKILL");
    for (const { project: dir } of jobs) { try { for (const c of calls(dir)) process.kill(c.pid, "SIGKILL"); } catch {} }
  });
  const started = () => jobs.every(({ project: dir }) => fs.existsSync(path.join(dir, "started")));
  for (let waited = 0; !started(); waited += 25) {
    if (waited > 15000) throw new Error("the render never got going");
    await sleep(25);
  }
  child.kill(signal);
  return { ...await closed, said };
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  test(`${signal} to the editor mid-render removes the temp folder, keeps the last good MP4, and still ends the process by that signal`, async (t) => {
    const root = tmp(t), out = path.join(root, "renders", "reel.mp4");
    const before = lastGood(out);
    const end = await stoppedBy(t, signal, [{ project: project(root, { mode: "ok", text: "NEVER FINISHES", partial: true, ms: 4000 }), out }]);
    assert.equal(end.by, signal, "not swallowed: the process ended by the signal");
    assert.doesNotMatch(end.said, /settled/);
    assert.equal(sha(out), before);
    assert.deepEqual(names(path.dirname(out)), ["reel.mp4"]);
  });
}

test("a SIGTERM with two renders running removes both temp folders", async (t) => {
  const root = tmp(t), one = path.join(root, "renders", "one.mp4"), two = path.join(root, "renders", "two.mp4");
  const keep = [lastGood(one), lastGood(two)];
  const config = { mode: "ok", text: "NEVER FINISHES", partial: true, ms: 4000 };
  const end = await stoppedBy(t, "SIGTERM", [{ project: project(root, config, "a"), out: one }, { project: project(root, config, "b"), out: two }]);
  assert.equal(end.by, "SIGTERM");
  assert.deepEqual([sha(one), sha(two)], keep);
  assert.deepEqual(names(path.dirname(one)), ["one.mp4", "two.mp4"]);
});

test("renders leave no signal listener behind however they end, and renders running together share one", async (t) => {
  const root = tmp(t), out = path.join(root, "renders", "reel.mp4");
  const count = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  const idle = count();
  for (let i = 0; i < 20; i++) await render(project(root, { mode: i % 2 ? "ok" : i % 4 ? "partial-fail" : "empty", text: "x" }, `p${i}`), out, { bin }).catch(() => {});
  assert.deepEqual(count(), idle, "after twenty renders, half of them failing");
  const a = project(root, { mode: "ok", text: "A", ms: 500 }, "a"), b = project(root, { mode: "ok", text: "B", ms: 500 }, "b");
  const both = Promise.all([render(a, out, { bin }), render(b, out, { bin })]);
  for (let waited = 0; !(fs.existsSync(path.join(a, "calls.jsonl")) && fs.existsSync(path.join(b, "calls.jsonl"))); waited += 10) {
    if (waited > 10000) throw new Error("the renders never started");
    await sleep(10);
  }
  assert.deepEqual(count(), idle.map((n) => n + 1), "one listener per signal while renders run");
  await both;
  assert.deepEqual(count(), idle, "and none once both are done");
});

// reel review: one stretch of a built edit. A review plan with a 30 s reel, asked for seconds 2 to 6.
function review(root, config) {
  const work = path.join(root, "work");
  const dir = project(work, config, "project");
  fs.writeFileSync(path.join(dir, "index.html"), "<html></html>");
  fs.writeFileSync(path.join(work, "plan.json"), JSON.stringify({ video: { duration: 30, fps: 30 } }));
  return { work, output: path.join(work, "review", "review-2-6.mp4") };
}
const ask = (work, extra = {}) => renderReview(work, { from: "2", to: "6", bin, ffmpeg, ...extra });

test("a review render that fails leaves the last good review clip, on the single-pass renderer", async (t) => {
  const root = tmp(t), { work, output } = review(root, { mode: "partial-fail" });
  const before = lastGood(output);
  await assert.rejects(ask(work, { version: "0.9.104" }), /exited 1/);
  assert.equal(sha(output), before);
  assert.deepEqual(names(path.dirname(output)), ["review-2-6.mp4"]);
});

test("a review render that leaves no bytes is refused and keeps the last good clip", async (t) => {
  const root = tmp(t), { work, output } = review(root, { mode: "empty" });
  const before = lastGood(output);
  await assert.rejects(ask(work, { version: "0.9.104" }), /review: the render produced no file/);
  assert.equal(sha(output), before);
  assert.deepEqual(names(path.dirname(output)), ["review-2-6.mp4"]);
});

test("a finished review render replaces the clip, on the single-pass renderer", async (t) => {
  const root = tmp(t), { work, output } = review(root, { mode: "ok", text: "REVIEW CLIP" });
  lastGood(output);
  const result = await ask(work, { version: "0.9.104" });
  assert.equal(result.output, output);
  assert.equal(result.single, true);
  assert.equal(fs.readFileSync(output, "utf8"), "REVIEW CLIP");
  assert.deepEqual(names(path.dirname(output)), ["review-2-6.mp4"]);
  const [call] = calls(path.join(work, "project"));
  assert.notEqual(outputOf(call), output);
  assert.match(path.basename(path.dirname(outputOf(call))), /^\.render-tmp-/);
});

test("on an older renderer the full draft and the cut both stay out of the way: a failed cut keeps the last good clip and leaves no draft behind", async (t) => {
  const root = tmp(t), { work, output } = review(root, { mode: "ok", text: "FULL DRAFT" });
  const before = lastGood(output);
  process.env.FAKE_FFMPEG = "fail";
  try { await assert.rejects(ask(work, { version: "0.9.86" }), /exited 1/); } finally { delete process.env.FAKE_FFMPEG; }
  assert.equal(sha(output), before);
  assert.deepEqual(names(path.dirname(output)), ["review-2-6.mp4"], "no .review-full.mp4 and no temp folder");
});

test("on an older renderer a finished cut replaces the clip and the full draft is gone", async (t) => {
  const root = tmp(t), { work, output } = review(root, { mode: "ok", text: "FULL DRAFT" });
  lastGood(output);
  const result = await ask(work, { version: "0.9.86" });
  assert.equal(result.single, false);
  assert.equal(fs.readFileSync(output, "utf8"), "FULL DRAFT");
  assert.deepEqual(names(path.dirname(output)), ["review-2-6.mp4"]);
});

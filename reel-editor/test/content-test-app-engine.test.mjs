import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { writeSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { createEngine } from "../src/content-test/app/engine.mjs";
import { appMain } from "../src/content-test/app/main.mjs";
import { createAppHandler } from "../src/content-test/app/server.mjs";

const fakeDate = new Date(2026, 11, 7, 12);
const IDLE = 20 * 60 * 1000;

async function fixture(t, deps = {}) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "content-test-engine-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const root = path.join(home, "Test Reels");
  const stateFile = path.join(home, ".reel", "content-test-app.json");
  const shared = { homedir: () => home, now: () => fakeDate, kill: () => true, nativeTool: () => null, ...deps };
  const engine = createEngine({ root, deps: shared });
  return { home, root, stateFile, engine, deps: shared };
}

function loopbackDouble() {
  let service, starts = 0;
  const calls = [];
  async function startAppServer({ engine, token, port }) {
    assert.equal(port, 0);
    const actualPort = 45000 + ++starts;
    const origin = `http://127.0.0.1:${actualPort}`;
    const server = new EventEmitter();
    server.listening = true;
    server.address = () => ({ address: "127.0.0.1", port: actualPort });
    server.close = () => {
      server.listening = false;
      server.emit("close");
    };
    server.on("request", createAppHandler(engine, { token, origin }));
    service = server;
    return { server, origin, url: `${origin}/?token=${token}` };
  }
  async function fetch(target, options = {}) {
    const url = new URL(target);
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(options.redirect, "error");
    if (!service?.listening || service.address().port !== Number(url.port)) throw new Error("The fake server is closed");
    const { method = "GET", headers = {}, body } = options;
    calls.push([method, url.pathname, body ? JSON.parse(body) : undefined]);
    const req = Readable.from(body ? [Buffer.from(body)] : []);
    Object.assign(req, { method, url: `${url.pathname}${url.search}`, headers: {
      host: url.host, ...Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])),
    } });
    const chunks = [];
    const res = new Writable({ write(data, _enc, done) { chunks.push(data); done(); } });
    res.setHeader = () => {};
    const finished = once(res, "finish");
    service.emit("request", req, res);
    await finished;
    return { ok: res.statusCode === 200, status: res.statusCode, json: async () => JSON.parse(Buffer.concat(chunks)) };
  }
  return { deps: { startAppServer, fetch }, calls, starts: () => starts };
}

function clockDouble() {
  let time = +fakeDate, next = 0;
  const timers = new Map();
  return { deps: { now: () => time, setTimeout: (fn, ms) => {
    const id = ++next;
    timers.set(id, { fn, at: time + ms });
    return id;
  }, clearTimeout: (id) => timers.delete(id) }, async advance(ms) {
    time += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= time && timers.delete(id)) await timer.fn();
  } };
}

const readJSON = async (file) => JSON.parse(await fs.readFile(file, "utf8"));
const writeJSON = (file, data) => fs.writeFile(file, JSON.stringify(data));
const dead = () => Object.assign(new Error("No such process"), { code: "ESRCH" });

function child(pid) {
  return Object.assign(new EventEmitter(), { pid, unref() { this.unreferenced = true; } });
}

test("a detached render keeps writing status after the app closes", async (t) => {
  const net = loopbackDouble();
  const calls = [];
  let finishJob;
  const worker = child(42001), awake = child(42002);
  const { root, stateFile, engine, deps } = await fixture(t, { ...net.deps, spawn(command, args, options) {
    calls.push({ command, args, options });
    if (command === "caffeinate") return awake;
    writeSync(options.stdio[1], "render started\n");
    finishJob = async () => {
      const work = path.join(args[3], "work", "01-focus");
      await fs.mkdir(work);
      await writeJSON(path.join(work, "status.json"), { state: "done", hash: "saved", startedAt: fakeDate.toISOString(),
        finishedAt: fakeDate.toISOString(), error: null });
      worker.emit("exit", 0);
    };
    return worker;
  } });
  const { id } = await engine.createRun(null);
  const dir = path.join(root, id);
  const app = await appMain(["--root", root, "--no-open"], deps);
  t.after(() => app.close());
  const { token } = await readJSON(stateFile);
  const origin = new URL(app.url).origin;
  const response = await deps.fetch(`${origin}/api/runs/${encodeURIComponent(id)}/render`, { method: "POST", redirect: "error",
    headers: { "X-Content-Test-Token": token, Origin: origin, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { started: true, pid: worker.pid });
  assert.equal(calls[0].command, process.execPath);
  assert.equal(path.basename(calls[0].args[0]), "reel.mjs");
  assert.deepEqual(calls[0].args.slice(1), ["content-test", "run", dir, "--from", "render"]);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio[0], "ignore");
  assert.equal(calls[0].options.stdio[1], calls[0].options.stdio[2]);
  assert.equal(calls[1].command, "caffeinate");
  assert.deepEqual(calls[1].args, ["-i", "-w", String(worker.pid)]);
  assert.deepEqual(calls[1].options, { detached: true, stdio: "ignore" });
  assert.equal(worker.unreferenced, true);
  assert.equal(awake.unreferenced, true);
  assert.match(await fs.readFile(path.join(dir, "job.log"), "utf8"), /render started/);

  const getRun = await deps.fetch(`${origin}/api/runs/${encodeURIComponent(id)}`, {
    headers: { "X-Content-Test-Token": token }, redirect: "error",
  });
  assert.equal((await getRun.json()).job.running, true);
  const duplicate = await deps.fetch(`${origin}/api/runs/${encodeURIComponent(id)}/render`, { method: "POST", redirect: "error",
    headers: { "X-Content-Test-Token": token, Origin: origin, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(duplicate.status, 409);
  await app.close();
  await assert.rejects(fs.stat(stateFile), { code: "ENOENT" });
  await finishJob();
  assert.equal((await readJSON(path.join(dir, "work", "01-focus", "status.json"))).state, "done");
});

test("a second launch reuses the live app URL and gives the state file private permissions", async (t) => {
  const net = loopbackDouble();
  const opened = [], printed = [];
  const { root, stateFile, deps } = await fixture(t, { ...net.deps, pid: 41001,
    kill: (pid, signal) => { assert.equal(pid, 41001); assert.equal(signal, 0); return true; },
    open: (url) => opened.push(url), log: (url) => printed.push(url),
  });
  const first = await appMain(["--root", root, "--no-open", "--print-url"], deps);
  t.after(() => first.close());
  const saved = await readJSON(stateFile);
  assert.deepEqual(saved, { port: first.server.address().port, token: saved.token, pid: 41001, url: first.url });
  assert.match(saved.token, /^[a-f0-9]{64}$/);
  assert.equal((await fs.stat(stateFile)).mode & 0o777, 0o600);
  assert.deepEqual(printed, [first.url]);
  const second = await appMain([], deps);
  assert.deepEqual(opened, [first.url]);
  assert.equal(second.reused, true);
  assert.equal(second.server, undefined);
  assert.deepEqual(net.calls, [["GET", "/api/state", undefined]]);
  assert.equal(net.starts(), 1);
});

test("concurrent opening starts only one server, and a dead session is replaced", async (t) => {
  const net = loopbackDouble();
  const { root, stateFile, deps } = await fixture(t, { ...net.deps, pid: 41001,
    kill(pid) { if (pid === 9) throw dead(); return true; },
  });
  await fs.mkdir(path.dirname(stateFile));
  await writeJSON(stateFile, { port: 56789, token: "stale", pid: 9, url: "http://127.0.0.1:56789/?token=stale" });
  await writeJSON(`${stateFile}.launch`, { pid: 9 });
  const args = ["--root", root, "--no-open"];
  const pair = await Promise.all([appMain(args, deps), appMain(args, deps)]);
  const first = pair.find((app) => app.server);
  t.after(() => first.close());
  assert.equal(pair[0].url, pair[1].url);
  assert.equal(net.starts(), 1);
  assert.notEqual((await readJSON(stateFile)).token, "stale");
});

test("idle time restarts on requests and a live job prevents shutdown", async (t) => {
  const net = loopbackDouble(), clock = clockDouble();
  let running = true;
  const { root, stateFile, engine, deps } = await fixture(t, { ...net.deps, ...clock.deps,
    kill(pid) { if (pid === 45011 && !running) throw dead(); return true; },
  });
  const { id } = await engine.createRun(null);
  const dir = path.join(root, id);
  const app = await appMain(["--root", root, "--no-open"], deps);
  t.after(() => app.close());
  const { token } = await readJSON(stateFile);
  await clock.advance(IDLE - 1);
  await deps.fetch(`${new URL(app.url).origin}/api/state`, { redirect: "error", headers: { "X-Content-Test-Token": token } });
  await clock.advance(1);
  assert.equal(app.server.listening, true);
  await writeJSON(path.join(dir, "run.lock"), { pid: 45011, args: { from: "render" }, startedAt: fakeDate.toISOString() });
  await clock.advance(IDLE);
  assert.equal(app.server.listening, true);
  running = false;
  await clock.advance(15_000);
  await app.closed;
  assert.equal(app.server.listening, false);
  await assert.rejects(fs.stat(stateFile), { code: "ENOENT" });
});

test("idle shutdown closes an unused server after twenty minutes", async (t) => {
  const net = loopbackDouble(), clock = clockDouble();
  const { root, stateFile, deps } = await fixture(t, { ...net.deps, ...clock.deps });
  const app = await appMain(["--root", root, "--no-open"], deps);
  t.after(() => app.close());
  await clock.advance(IDLE - 1);
  assert.equal(app.server.listening, true);
  await clock.advance(1);
  await app.closed;
  assert.equal(app.server.listening, false);
  await assert.rejects(fs.stat(stateFile), { code: "ENOENT" });
});

test("a reused app receives a dropped folder and starts runs from dropped files in its own root", async (t) => {
  const net = loopbackDouble();
  const commands = [];
  const { home, root, engine, deps } = await fixture(t, { ...net.deps, spawn(command, args) {
    commands.push([command, args]);
    return child(46000 + commands.length);
  } });
  const app = await appMain(["--root", root, "--no-open"], deps);
  t.after(() => app.close());
  const clips = path.join(home, "My clips");
  await fs.mkdir(clips);
  const first = path.join(clips, "A clip.mp4"), second = path.join(clips, "Another clip.mov");
  await Promise.all([fs.writeFile(first, "a"), fs.writeFile(second, "b")]);
  await appMain(["--add", clips, "--no-open"], deps);
  await appMain(["--no-open", "--add", first, second], deps);
  const runs = await engine.listRuns();
  assert.deepEqual(runs.map(({ id }) => id), ["2026-12-07 2", "2026-12-07 1"]);
  assert.equal(net.starts(), 1);
  assert.deepEqual(net.calls, [
    ["GET", "/api/state", undefined], ["POST", "/api/runs", { folder: clips }],
    ["GET", "/api/state", undefined],
  ]);
  for (const run of runs) {
    assert.equal(await fs.readFile(path.join(root, run.id, "sources.txt"), "utf8"), `A clip.mp4 ${first}\nAnother clip.mov ${second}\n`);
  }
  for (const [_command, args] of commands.filter(([command]) => command !== "caffeinate")) {
    assert.deepEqual(args.slice(1, 3), ["content-test", "run"]);
    assert.equal(args.length, 4);
  }
});

test("creating a mine run loads the installed name and lists only immediate video files", async (t) => {
  const { root, home, engine } = await fixture(t);
  const clips = path.join(home, "Folder of videos"), brand = path.join(home, ".reel");
  await Promise.all([fs.mkdir(path.join(clips, "folder.mp4"), { recursive: true }), fs.mkdir(brand)]);
  await writeJSON(path.join(brand, "brand.json"), { identity: { name: "Coach Example" } });
  await fs.writeFile(path.join(brand, "env.sh"), "");
  for (const file of ["A clip.MOV", "B clip.m4v", "C clip.mp4", "notes.txt", "folder.mp4/nested.mp4"]) {
    await fs.writeFile(path.join(clips, file), "test");
  }
  const run = await engine.createRun({ folder: clips });
  assert.equal(run.id, "2026-12-07 1");
  assert.equal(run.name, "Coach Example");
  assert.equal(run.created, fakeDate.toISOString());
  assert.equal(run.reelCount, 0);
  const dir = path.join(root, run.id);
  assert.equal(await fs.readFile(path.join(dir, "sources.txt"), "utf8"), ["A clip.MOV", "B clip.m4v", "C clip.mp4"]
    .map((file) => `${file} ${path.join(clips, file)}\n`).join(""));
  const progress = await readJSON(path.join(dir, "progress.json"));
  assert.equal(progress.mode, "mine");
  assert.equal(progress.envFile, path.join(brand, "env.sh"));
  assert.deepEqual(await engine.listRuns(), [run]);
  await assert.rejects(engine.createRun({ folder: path.join(home, "missing") }), { code: "NOT_FOUND" });
});

test("browser clips stream into the source folder without clobbering clips or leaving partial uploads", async (t) => {
  const { engine, root } = await fixture(t);
  const { id } = await engine.createRun(null);
  const dir = path.join(root, id), source = path.join(dir, "_source");
  assert.deepEqual(await engine.addClip(id, "My clip.mp4", Readable.from(["a", "b"])), { name: "My clip.mp4" });
  assert.deepEqual(await engine.addClip(id, "my clip.mov", Readable.from(["c"])), { name: "my clip 2.mov" });
  await assert.rejects(engine.addClip(id, "../outside.mp4", Readable.from(["bad"])), { code: "NOT_FOUND" });
  await assert.rejects(engine.addClip(id, "Partial.mp4", Readable.from((async function* () {
    yield "partial";
    throw new Error("Upload interrupted");
  })())), /Upload interrupted/);
  assert.equal(await fs.readFile(path.join(source, "My clip.mp4"), "utf8"), "ab");
  assert.equal(await fs.readFile(path.join(source, "my clip 2.mov"), "utf8"), "c");
  assert.deepEqual((await fs.readdir(source)).sort(), ["My clip.mp4", "my clip 2.mov"]);
  assert.equal(await fs.readFile(path.join(dir, "sources.txt"), "utf8"),
    `My clip.mp4 ${path.join(source, "My clip.mp4")}\nmy clip 2.mov ${path.join(source, "my clip 2.mov")}\n`);
});

test("readRun uses the last complete HyperFrames progress record and maps delivered media", async (t) => {
  const { root, engine } = await fixture(t);
  const { id } = await engine.createRun(null);
  const dir = path.join(root, id), work = path.join(dir, "work", "01-focus");
  await fs.mkdir(work);
  const picks = { picks: [{ n: 1, title: "Focus" }] }, captions = { captions: [{ n: 1, text: "Focus on this." }] };
  const status = { state: "rendering", hash: "key", startedAt: fakeDate.toISOString(), finishedAt: null, error: null };
  const gate = { verdict: "PASS", reasons: [] };
  await Promise.all([
    writeJSON(path.join(dir, "picks.json"), picks), writeJSON(path.join(dir, "captions.json"), captions),
    writeJSON(path.join(work, "status.json"), status), writeJSON(path.join(work, "gate.json"), gate),
    fs.writeFile(path.join(dir, "work", "01-focus.log"), '@hf-progress {"pct":3}\n' + "x".repeat(6000) +
      '\n@hf-progress {"phase":"render","pct":24}\n@hf-progress {"phase":"encode","pct":76}\nnoise\n@hf-progress {"pct":'),
    fs.writeFile(path.join(dir, "deliver", "01 Focus.mp4"), "preview"), fs.writeFile(path.join(work, "cover.png"), "cover"),
  ]);
  const reported = await engine.readRun(id);
  assert.deepEqual(reported.picks, picks);
  assert.deepEqual(reported.captions, captions);
  assert.deepEqual(reported.deliver, ["01 Focus.mp4"]);
  assert.equal(reported.reelCount, 1);
  assert.deepEqual(reported.reels, [{ n: 1, key: "01-focus", status, gate, percent: 76,
    videoFile: "deliver/01 Focus.mp4", coverFile: "work/01-focus/cover.png" }]);
  await fs.appendFile(path.join(dir, "work", "01-focus.log"), "x".repeat(4096));
  assert.equal((await engine.readRun(id)).reels[0].percent, null);
});

test("copyToDrive returns a plain error without Drive and copies the deliver files locally when present", async (t) => {
  const { home, root, engine } = await fixture(t);
  const { id } = await engine.createRun(null);
  const deliver = path.join(root, id, "deliver");
  await fs.writeFile(path.join(deliver, "01 Focus.mp4"), "preview");
  await fs.writeFile(path.join(deliver, "Captions.html"), "captions");
  await fs.writeFile(path.join(root, id, "not delivered.txt"), "keep local");
  assert.equal((await engine.state()).hasDrive, false);
  await assert.rejects(engine.copyToDrive(id), { message: "The Google Drive folder is not available on this Mac." });
  const drive = path.join(home, "Library", "CloudStorage", "GoogleDrive-coach", "My Drive");
  await fs.mkdir(drive, { recursive: true });
  assert.equal((await engine.state()).hasDrive, true);
  assert.deepEqual(await engine.copyToDrive(id), { files: ["01 Focus.mp4", "Captions.html"] });
  const dest = path.join(drive, "Content Tests", id);
  assert.deepEqual((await fs.readdir(dest)).sort(), ["01 Focus.mp4", "Captions.html"]);
  assert.equal(await fs.readFile(path.join(dest, "01 Focus.mp4"), "utf8"), "preview");
  assert.equal(await fs.readFile(path.join(dest, "Captions.html"), "utf8"), "captions");
});

test("mediaPath only resolves direct delivery files and work covers, never traversal or links", async (t) => {
  const { home, root, engine } = await fixture(t);
  const { id } = await engine.createRun(null);
  const dir = path.join(root, id), deliver = path.join(dir, "deliver"), work = path.join(dir, "work");
  const outside = path.join(home, "outside.mp4");
  await fs.mkdir(path.join(work, "01-focus"));
  await fs.mkdir(path.join(deliver, "private"));
  await Promise.all([
    fs.writeFile(outside, "private"), fs.writeFile(path.join(deliver, "01 Focus.mp4"), "preview"),
    fs.writeFile(path.join(work, "01-focus", "cover.png"), "cover"), fs.writeFile(path.join(work, "01-focus", "final.mp4"), "hidden"),
    fs.writeFile(path.join(deliver, "private", "hidden.mp4"), "hidden"),
  ]);
  await Promise.all([
    fs.symlink(outside, path.join(deliver, "outside.mp4")),
    fs.symlink(path.join(dir, "progress.json"), path.join(deliver, "inside.mp4")),
    fs.symlink(path.join(work, "01-focus"), path.join(work, "02-link")),
  ]);
  assert.equal(await engine.mediaPath(id, "deliver/01 Focus.mp4"), await fs.realpath(path.join(deliver, "01 Focus.mp4")));
  assert.equal(await engine.mediaPath(id, "01 Focus.mp4"), await fs.realpath(path.join(deliver, "01 Focus.mp4")));
  assert.equal(await engine.mediaPath(id, "work/01-focus/cover.png"), await fs.realpath(path.join(work, "01-focus", "cover.png")));
  for (const file of ["../outside.mp4", "deliver/../progress.json", "progress.json", "work/01-focus/final.mp4", "deliver/inside.mp4",
    "deliver/outside.mp4", "deliver/private/hidden.mp4", "/deliver/01 Focus.mp4", "work/02-link/cover.png"]) {
    assert.equal(await engine.mediaPath(id, file), null, file);
  }
  assert.equal(await engine.mediaPath("..", "deliver/01 Focus.mp4"), null);
});

test("folder chooser, Finder reveal, edit delegation and single reel jobs use the engine adapters", async (t) => {
  const calls = [];
  const { root, home, engine } = await fixture(t, { kill(pid) { if (pid === 99) throw dead(); return true; },
    exec(cmd, args) {
      calls.push([cmd, args]);
      return cmd === "osascript" ? { out: "" } : undefined;
    },
    spawn(cmd, args) { calls.push([cmd, args]); return child(12 + calls.length); },
    applyEdits(dir, body) { calls.push(["edits", dir, body]); return { picks: [], captions: [], problems: [] }; },
  });
  const { id } = await engine.createRun(null);
  const dir = path.join(root, id);
  await assert.rejects(engine.createRun({ choose: true }), { code: "NOT_FOUND", message: "No folder was chosen." });
  await engine.reveal(id);
  await fs.writeFile(path.join(dir, "deliver", "Captions.html"), "copy");
  await engine.reveal(id);
  await writeJSON(path.join(dir, "picks.json"), { picks: [{ n: 1, title: "Focus" }, { n: 2, title: "Listen" }] });
  const body = { order: [2, 1], picks: [] };
  await writeJSON(path.join(dir, "run.lock"), { pid: 98, args: { straight: false } });
  await assert.rejects(engine.applyEdits(id, body), { code: "BUSY" });
  await writeJSON(path.join(dir, "run.lock"), { pid: 99, args: { straight: false } });
  assert.deepEqual(await engine.applyEdits(id, body), { picks: [], captions: [], problems: [] });
  await assert.rejects(engine.renderOne(id, 3), { code: "NOT_FOUND" });
  await engine.renderOne(id, 2);
  assert.deepEqual(calls.slice(0, 4), [
    ["osascript", ["-e", 'POSIX path of (choose folder with prompt "Choose a folder of clips")']],
    ["open", ["-R", dir]], ["open", ["-R", path.join(dir, "deliver")]], ["edits", dir, body],
  ]);
  assert.deepEqual(calls[4][1].slice(1), ["content-test", "run", dir, "--from", "render", "--only", "2"]);
  const localBin = path.join(home, ".local", "bin");
  await fs.mkdir(localBin, { recursive: true });
  await fs.writeFile(path.join(localBin, "claude"), "", { mode: 0o700 });
  const checks = createEngine({ root, deps: { home, env: {}, nativeTool: (name) => { assert.equal(name, "ocr"); return "ocr"; } } });
  const { version, ...toolState } = await checks.state();
  assert.deepEqual(toolState, { hasClaude: true, hasOcr: true, hasDrive: false, root });
  assert.ok(version);
});

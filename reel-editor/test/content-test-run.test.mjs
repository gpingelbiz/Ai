import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { DEFAULT_CONFIG, loadConfig } from "../src/content-test/config.mjs";
import { contentTestMain, readJob, runSteps } from "../src/content-test/run.mjs";
import { startServer } from "../src/content-test/serve.mjs";
import { verifyUpload } from "../src/content-test/verify-upload.mjs";
import { PKG_ROOT } from "../src/util.mjs";

const order = ["fetch", "transcribe", "detect", "pick", "write", "review", "render", "package"];
const savedTime = "2026-01-01T10:00:00.000Z";
const putJSON = (file, json) => fs.writeFileSync(file, JSON.stringify(json));
const readJSON = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const missingPid = () => { throw Object.assign(new Error("No such process"), { code: "ESRCH" }); };

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "content-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, "run");
  const calls = [], logs = [];
  const deps = {
    home, env: {}, log: (message) => logs.push(message), now: () => new Date(savedTime),
    steps: Object.fromEntries(order.map((step) => [step, async ({ dir }) => {
      calls.push(step);
      if (step === "review") fs.writeFileSync(path.join(dir, "REVIEW.html"), "Review");
    }])),
  };
  const cli = (cmd, ...args) => contentTestMain([cmd, dir, ...args], deps);
  return { home, dir, calls, logs, deps, cli, progress: () => readJSON(path.join(dir, "progress.json")) };
}

test("finished steps are saved and skipped on rerun", async (t) => {
  const f = fixture(t);
  await f.cli("new", "--name", "Coach Example");
  await f.cli("run", "--straight");
  assert.deepEqual(f.calls, order);
  for (const step of order) assert.equal(f.progress().steps[step].finishedAt, savedTime);
  f.calls.length = 0;
  await f.cli("run");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await f.cli("status"), f.progress());
});

test("--from render reruns just render and package and keeps earlier timestamps", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  await f.cli("run", "--straight");
  f.calls.length = 0;
  f.deps.now = () => new Date("2026-01-02T10:00:00.000Z");
  await f.cli("run", "--from", "render");
  assert.deepEqual(f.calls, ["render", "package"]);
  assert.equal(f.progress().steps.review.finishedAt, savedTime);
  assert.equal(f.progress().steps.render.finishedAt, f.deps.now().toISOString());
  assert.equal(f.progress().steps.package.finishedAt, f.deps.now().toISOString());
});

test("--only 2 forces just the second reel to render, then packages both reels", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  delete f.deps.steps.render;
  delete f.deps.steps.package;
  putJSON(path.join(f.dir, "picks.json"), { picks: [
    { n: 1, file: "first.mp4", title: "First", hook: "Look again" },
    { n: 2, file: "second.mp4", title: "Second", hook: "Keep looking" },
  ] });
  for (const name of ["Captions.html", "How the content system works.html"]) {
    fs.writeFileSync(path.join(f.dir, "captions", name), "<p>Ready</p>");
  }
  const calls = [];
  f.deps.exec = async (cmd, args) => {
    assert.equal(cmd, process.execPath);
    assert.equal(args[1], "edit");
    calls.push(path.basename(args[2]));
    const renders = path.join(args[args.indexOf("--out") + 1], "renders");
    fs.mkdirSync(renders);
    fs.writeFileSync(path.join(renders, "result.mp4"), `Edit ${calls.length}`);
  };
  await f.cli("run", "--from", "render");
  assert.deepEqual(calls, ["first.mp4", "second.mp4"]);
  const updated = await f.cli("run", "--from", "render", "--only", "2");
  assert.deepEqual(calls, ["first.mp4", "second.mp4", "second.mp4"]);
  assert.deepEqual(Object.keys(updated.steps), ["render", "package"]);
  assert.equal(fs.readFileSync(path.join(f.dir, "deliver", "01 First.mp4"), "utf8"), "Edit 1");
  assert.equal(fs.readFileSync(path.join(f.dir, "deliver", "02 Second.mp4"), "utf8"), "Edit 3");
  assert.equal(updated.job, undefined);
});

test("--only requires --from render and a positive whole reel number", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  await assert.rejects(f.cli("run", "--only", "2"), /Use --only with --from render/);
  await assert.rejects(runSteps(f.dir, { from: "pick", only: 2 }, f.deps), /Use --only with --from render/);
  for (const value of ["0", "2.5", "1e2", "9007199254740992"]) {
    await assert.rejects(f.cli("run", "--from", "render", "--only", value), /positive whole reel number/);
  }
  assert.deepEqual(f.calls, []);
  assert.equal(readJob(f.dir), null);
});

test("a live lock refuses another run, reports its job and is cleared after success", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  const pid = 7123;
  f.deps.pid = pid;
  f.deps.kill = (candidate, signal) => {
    assert.equal(candidate, pid);
    assert.equal(signal, 0);
  };
  let enter, resume;
  const entered = new Promise((resolve) => { enter = resolve; });
  const paused = new Promise((resolve) => { resume = resolve; });
  f.deps.steps.render = async () => { enter(); await paused; };
  const lock = path.join(f.dir, "run.lock");
  const ongoing = runSteps(f.dir, { from: "render", only: 2 }, f.deps);
  try {
    await Promise.race([entered, ongoing]);
    const args = { from: "render", straight: false, only: 2 };
    const job = { pid, args, startedAt: savedTime };
    assert.deepEqual(readJSON(lock), job);
    assert.deepEqual(f.progress().job, job);
    assert.deepEqual(readJob(f.dir, f.deps), { running: true, pid, args });
    await assert.rejects(f.cli("run"), /A run is already working on this folder/);
    assert.deepEqual(readJSON(lock), job);
    assert.deepEqual(f.progress().job, job);
  } finally {
    resume();
    await ongoing;
  }
  assert.equal(f.progress().job, undefined);
  assert.equal(readJob(f.dir), null);
  assert.equal(fs.existsSync(lock), false);
});

test("a dead lock is taken over and the replacement job is cleared after failure", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  const stale = { pid: 7123, args: { straight: true }, startedAt: "2025-01-01T10:00:00.000Z" };
  const lock = path.join(f.dir, "run.lock");
  putJSON(lock, stale);
  putJSON(path.join(f.dir, "progress.json"), { ...f.progress(), job: stale });
  f.deps.pid = 8234;
  f.deps.kill = (pid, signal) => {
    assert.equal(pid, stale.pid);
    assert.equal(signal, 0);
    missingPid();
  };
  assert.deepEqual(readJob(f.dir, f.deps), { running: false, pid: stale.pid, args: stale.args });
  f.deps.steps.fetch = async () => {
    const fresh = { pid: f.deps.pid, args: { straight: false }, startedAt: savedTime };
    assert.deepEqual(readJSON(lock), fresh);
    assert.deepEqual(f.progress().job, fresh);
    throw new Error("No input clips");
  };
  await assert.rejects(f.cli("run"), /fetch failed: No input clips/);
  assert.equal(f.progress().job, undefined);
  assert.equal(f.progress().error.step, "fetch");
  assert.equal(fs.existsSync(lock), false);
});

test("job and lock are cleared even when run setup fails before any step", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  f.deps.env.REEL_CONTENT_TEST_CONFIG = path.join(f.home, "missing.json");
  await assert.rejects(f.cli("run"), /Cannot read content test settings/);
  assert.deepEqual(f.calls, []);
  assert.equal(f.progress().job, undefined);
  assert.equal(fs.existsSync(path.join(f.dir, "run.lock")), false);
});

test("content test help lists the desktop app commands", () => {
  const logs = [];
  contentTestMain(["--help"], { log: (message) => logs.push(message) });
  assert.match(logs[0], /^  reel content-test app$/m);
  assert.match(logs[0], /^  reel content-test install-app$/m);
});

test("review parks the run until explicit continuation, and --straight bypasses it", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  await f.cli("run");
  assert.deepEqual(f.calls, order.slice(0, 6));
  assert.equal(f.progress().stopped, "review");
  assert.equal(f.logs.at(-1), path.join(f.dir, "REVIEW.html"));
  await f.cli("run");
  assert.deepEqual(f.calls, order.slice(0, 6));
  await f.cli("run", "--from", "render");
  assert.deepEqual(f.calls, order);
  assert.equal(f.progress().stopped, undefined);
  f.calls.length = 0;
  await f.cli("run", "--from", "review", "--straight");
  assert.deepEqual(f.calls, order.slice(5));
  assert.equal(f.progress().stopped, undefined);
});

test("step failure persists its context and resumes at the failed step", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  const detect = f.deps.steps.detect;
  f.deps.steps.detect = async () => { throw new Error("No input report"); };
  await assert.rejects(f.cli("run"), /detect failed: No input report/);
  assert.equal(f.progress().error.step, "detect");
  assert.deepEqual(Object.keys(f.progress().steps), ["fetch", "transcribe"]);
  f.deps.steps.detect = detect;
  await f.cli("run");
  assert.deepEqual(f.calls, order.slice(0, 6));
  assert.equal(f.progress().error, undefined);
});

test("config uses neutral defaults, merges the home file or explicit override, and validates settings", async (t) => {
  const { home } = fixture(t);
  assert.deepEqual(await loadConfig({ home, env: {} }), DEFAULT_CONFIG);
  fs.mkdirSync(path.join(home, ".reel"));
  putJSON(path.join(home, ".reel", "content-test.json"), { byline: "A studio", browser: "local" });
  assert.deepEqual(await loadConfig({ home, env: {} }), { ...DEFAULT_CONFIG, byline: "A studio", browser: "local" });
  const override = path.join(home, "override.json");
  const env = { REEL_CONTENT_TEST_CONFIG: override };
  putJSON(override, { broll: true, count: 3, hookPosition: 0 });
  assert.deepEqual(await loadConfig({ home, env }), { ...DEFAULT_CONFIG, broll: true, count: 3, hookPosition: 0 });
  putJSON(override, { count: "3" });
  await assert.rejects(loadConfig({ home, env }), /count/);
});

test("new creates the run layout and carries brand and client environment into steps", async (t) => {
  const f = fixture(t);
  const brand = { name: "Coach Example", colors: { ink: "#121212" } };
  const brandFile = path.join(f.home, "sample.json"), clientFile = path.join(f.home, "client.env");
  putJSON(brandFile, brand);
  fs.writeFileSync(clientFile, "REEL_WATCH_CTA='Here'\\''s the guide'\nREEL_PRESET='client'\nOTHER='no'\n");
  f.deps.env = { REEL_PRESET: "unrelated", REEL_WATCH_CTA: "unrelated", REEL_RUNTIME: path.join(f.home, "runtime") };
  await f.cli("new", "--brand", brandFile, "--client-env", clientFile);
  for (const folder of ["_source", "transcripts", "work", "captions", "deliver"]) {
    assert.equal(fs.statSync(path.join(f.dir, folder)).isDirectory(), true);
  }
  assert.deepEqual(readJSON(path.join(f.dir, "brand.json")), brand);
  assert.equal(fs.readFileSync(path.join(f.dir, "sources.txt"), "utf8"), "");
  assert.equal(f.progress().mode, "prospect");
  assert.equal(f.progress().clientEnv, clientFile);
  f.deps.steps.fetch = async (run) => {
    assert.deepEqual(run.brand, brand);
    assert.equal(run.progress.name, brand.name);
    assert.equal(run.env.REEL_WATCH_CTA, "Here's the guide");
    assert.equal(run.env.REEL_PRESET, "client");
    assert.equal(run.env.REEL_RUNTIME, f.deps.env.REEL_RUNTIME);
    assert.equal(run.env.OTHER, undefined);
  };
  await f.cli("run");
  await assert.rejects(f.cli("new"), /already exists/);
});

test("mine records the installed environment and loads it through exec", async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.home, ".reel"));
  const envFile = path.join(f.home, ".reel", "env.sh");
  fs.writeFileSync(envFile, "export REEL_PRESET=mine");
  await f.cli("new", "--mine");
  assert.equal(f.progress().mode, "mine");
  assert.equal(f.progress().envFile, envFile);
  f.deps.exec = async (cmd, args) => {
    assert.equal(cmd, "/bin/bash");
    assert.ok(args.includes(envFile));
    return { out: JSON.stringify({ REEL_PRESET: "mine", OTHER: "ignored by steps" }) };
  };
  f.deps.steps.fetch = async ({ env }) => assert.deepEqual(env, { REEL_PRESET: "mine" });
  await f.cli("run");
});

test("fetch links local clips, probes downloads with the runtime and records manual downloads", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  const raw = path.join(f.home, "raw take.MOV");
  fs.writeFileSync(raw, "local bytes");
  fs.writeFileSync(path.join(f.dir, "sources.txt"), "Local Clip ../raw take.MOV\nDrive Clip <abcd_123>\nPrivate Clip <efgh-456>\nInvalid Clip <ijkl-789>\n");
  delete f.deps.steps.fetch;
  const runtime = path.join(f.home, "runtime");
  const probe = path.join(runtime, "bin", "ffprobe");
  fs.mkdirSync(path.dirname(probe), { recursive: true });
  fs.writeFileSync(probe, "", { mode: 0o755 });
  f.deps.env = { REEL_RUNTIME: runtime, PATH: "" };
  const downloads = [], probes = [];
  f.deps.fetch = async (url) => {
    downloads.push(url);
    if (url.includes("efgh")) return new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } });
    return new Response(url.includes("ijkl") ? "not a video" : "video bytes");
  };
  f.deps.exec = async (cmd, args) => {
    assert.equal(cmd, probe);
    assert.ok(args.at(-1).startsWith(path.join(f.dir, "_source")));
    const body = fs.readFileSync(args.at(-1), "utf8");
    probes.push(body);
    return { out: JSON.stringify({ streams: [{ codec_type: body === "video bytes" ? "video" : "audio" }] }) };
  };
  await f.cli("run");
  assert.equal(downloads[0], "https://drive.usercontent.google.com/download?id=abcd_123&export=download&confirm=t");
  assert.equal(downloads.length, 3);
  assert.deepEqual(probes, ["video bytes", "not a video"]);
  assert.equal(fs.readlinkSync(path.join(f.dir, "_source", "Local Clip.MOV")), raw);
  assert.equal(fs.readFileSync(path.join(f.dir, "_source", "Drive Clip.mp4"), "utf8"), "video bytes");
  assert.deepEqual(f.progress().sources.map((entry) => entry.status), ["ready", "ready", "needs browser download", "needs browser download"]);
  assert.deepEqual(fs.readdirSync(path.join(f.dir, "_source")).sort(), ["Drive Clip.mp4", "Local Clip.MOV"]);
});

test("fetch fails with no usable clips and can resume after a manual download", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  delete f.deps.steps.fetch;
  fs.writeFileSync(path.join(f.dir, "sources.txt"), "Private Clip <permission-needed>\n");
  let requests = 0;
  f.deps.fetch = async () => {
    requests++;
    return new Response("Sign in", { headers: { "Content-Type": "text/html" } });
  };
  await assert.rejects(f.cli("run"), /No usable clips.*Private Clip/);
  assert.equal(f.progress().sources[0].status, "needs browser download");
  fs.writeFileSync(path.join(f.dir, "_source", "Private Clip.mov"), "manual video");
  await f.cli("run");
  assert.equal(f.progress().sources[0].status, "ready");
  assert.equal(requests, 1);
});

test("transcribe calls the repo CLI for only missing transcripts", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  delete f.deps.steps.transcribe;
  const source = path.join(f.dir, "_source"), transcripts = path.join(f.dir, "transcripts");
  for (const file of ["fresh.mp4", "saved.mov", "note.txt"]) fs.writeFileSync(path.join(source, file), "fixture");
  putJSON(path.join(transcripts, "saved.json"), { words: [], cached: true });
  const calls = [];
  f.deps.exec = async (cmd, args, opts) => {
    calls.push({ cmd, args, cwd: opts.cwd });
    putJSON(args.at(-1), { words: [] });
  };
  await f.cli("run");
  assert.deepEqual(calls, [{
    cmd: process.execPath, args: [path.join(PKG_ROOT, "bin", "reel.mjs"), "transcribe", path.join(source, "fresh.mp4"), "-o", path.join(transcripts, "fresh.json")],
    cwd: f.dir,
  }]);
  assert.equal(readJSON(path.join(transcripts, "saved.json")).cached, true);
});

test("serve binds only to loopback, supports preflight and refuses raw, encoded and symlink traversal", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  const file = path.join(f.dir, "deliver", "A Reel.mp4");
  fs.writeFileSync(file, "reel bytes");
  fs.symlinkSync(path.join(f.dir, "progress.json"), path.join(f.dir, "deliver", "escape.json"));
  let handler, bound;
  const fake = new EventEmitter();
  fake.listen = (port, host) => { bound = { port, host }; return fake; };
  const server = startServer({ dir: f.dir, port: 0 }, { createServer: (cb) => { handler = cb; return fake; } });
  assert.equal(server, fake);
  assert.deepEqual(bound, { port: 0, host: "127.0.0.1" });
  const request = async (url, method = "GET") => {
    const headers = {};
    let status, body = "";
    const res = new Writable({ write(chunk, _, done) { body += chunk; done(); } });
    res.setHeader = (name, value) => { headers[name] = value; };
    res.writeHead = (code, extra) => { status = code; Object.assign(headers, extra); return res; };
    const finished = once(res, "finish");
    await handler({ url, method }, res);
    await finished;
    return { status, headers, body };
  };
  const reel = await request("/A%20Reel.mp4");
  assert.equal(reel.status, 200);
  assert.equal(reel.body, "reel bytes");
  const preflight = await request("/A%20Reel.mp4", "OPTIONS");
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["Access-Control-Allow-Origin"], "*");
  assert.equal(preflight.headers["Access-Control-Allow-Private-Network"], "true");
  for (const url of ["/../progress.json", "/%2e%2e%2fprogress.json", "/escape.json", "/progress.json"]) {
    const response = await request(url);
    assert.ok([403, 404].includes(response.status), url);
    assert.equal(response.body, "");
  }
});

test("verify upload accepts Drive sizes and converted docs, and the real CLI names all failures", async (t) => {
  const f = fixture(t);
  await f.cli("new");
  putJSON(path.join(f.dir, "upload-manifest.json"), {
    files: [
      { name: "reel.mp4", bytes: 4, md5: "unused", route: "drive" },
      { name: "cover.png", bytes: 12, md5: "unused", route: "drive" },
      { name: "Captions.html", bytes: 20, md5: "unused", route: "doc" },
    ],
  });
  const listing = path.join(f.home, "listing.json");
  putJSON(listing, { items: [{ title: "reel.mp4", fileSize: "4" }, { title: "cover.png", fileSize: "12" }, { title: "Captions" }] });
  assert.equal((await f.cli("verify-upload", "--listing", listing)).ok, true);
  putJSON(listing, [{ name: "cover.png", size: 10 }, { name: "Captions.html", size: 20 }]);
  assert.deepEqual((await verifyUpload(f.dir, listing)).issues, [
    "Missing file: reel.mp4", "Size mismatch for cover.png: expected 12 bytes, found 10",
  ]);
  const result = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "content-test", "verify-upload", f.dir, "--listing", listing], {
    encoding: "utf8", env: { ...process.env, REEL_SKIP_ENV_LOCAL: "1" }, timeout: 10000,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Missing file: reel\.mp4/);
  assert.match(result.stderr, /Size mismatch for cover\.png/);
});

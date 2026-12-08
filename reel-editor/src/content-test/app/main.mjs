import { randomBytes } from "node:crypto";
import { linkSync, lstatSync, readFileSync, unlinkSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { run as execute } from "../../util.mjs";
import { createEngine } from "./engine.mjs";
import { startAppServer } from "./server.mjs";

const IDLE_MS = 20 * 60 * 1000;
const JOB_POLL_MS = 15 * 1000;
const originFor = (port) => `http://127.0.0.1:${port}`;
const urlFor = (port, token) => `${originFor(port)}/?${new URLSearchParams({ token })}`;
const USAGE = `Usage
  reel content-test app [--add <paths...>] [--no-open] [--print-url] [--root <dir>]
  reel content-test app --help

Open Content Test. Drop videos or folders with --add.
Runs are saved in ~/Reels/content-tests unless you choose another folder.
`;

function options(args) {
  try {
    const { values, tokens } = parseArgs({ args, tokens: true, allowPositionals: true, options: {
      add: { type: "string", multiple: true }, "no-open": { type: "boolean" }, "print-url": { type: "boolean" },
      root: { type: "string" }, help: { type: "boolean", short: "h" },
    } });
    let collecting = false;
    const paths = [];
    for (const token of tokens) {
      if (token.kind === "option") {
        collecting = token.name === "add";
        if (collecting) paths.push(token.value);
      } else if (token.kind === "positional") {
        if (!collecting) throw new Error();
        paths.push(token.value);
      }
    }
    return { ...values, paths };
  } catch {
    throw new Error("Check the options. Use reel content-test app --help.");
  }
}

function pidAlive(pid, kill) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { return kill(pid, 0) !== false; }
  catch (error) { if (error.code === "ESRCH") return false; if (error.code === "EPERM") return true; throw error; }
}

function readRecord(file) {
  try { return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? JSON.parse(readFileSync(file, "utf8")) : null; }
  catch (error) { if (error.code === "ENOENT" || error instanceof SyntaxError) return null; throw error; }
}

function validSession(session) {
  return session && Number.isInteger(session.port) && session.port >= 1 && session.port <= 65535 &&
    typeof session.token === "string" && session.token && session.url === urlFor(session.port, session.token);
}

// Publish complete records atomically. Serialize competing launchers while they probe
// the old session and bind a new listener. A dead launcher's claim can be reclaimed.
async function withLaunchLock(file, { pid, kill, pause }, action) {
  const lock = `${file}.launch`;
  const temp = await fs.mkdtemp(path.join(path.dirname(file), ".content-test-app-"));
  const claim = path.join(temp, "claim");
  const same = (info, other) => other && info.dev === other.dev && info.ino === other.ino;
  const stat = (target) => lstatSync(target, { throwIfNoEntry: false });
  function take(target) {
    try { linkSync(claim, target); return true; }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    const info = stat(target);
    if (info?.isFile() && !pidAlive(readRecord(target)?.pid, kill) && same(info, stat(target))) {
      const recovery = `${target}.${info.ino}`;
      if (take(recovery)) {
        try { if (same(info, stat(target))) unlinkSync(target); }
        finally { unlinkSync(recovery); }
      }
    }
    return false;
  }
  try {
    await fs.writeFile(claim, JSON.stringify({ pid }), { mode: 0o600 });
    for (let retry = 0; !take(lock); retry++) {
      if (retry === 100) throw new Error("Content Test is still opening. Try again in a moment.");
      await pause(50);
    }
    try { return await action(temp); }
    finally { unlinkSync(lock); }
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
}

function localRequest(session, request, route, body, signal) {
  const origin = originFor(session.port);
  const headers = { "X-Content-Test-Token": session.token };
  return request(origin + route, {
    redirect: "error", headers,
    ...(body === undefined ? { signal } : {
      method: "POST", headers: { ...headers, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}

async function probe(session, kill, request, timeout) {
  if (!validSession(session) || !pidAlive(session.pid, kill)) return null;
  try {
    const response = await localRequest(session, request, "/api/state", undefined, timeout(2000));
    if (response.ok) return { state: await Promise.resolve().then(() => response.json()).catch(() => null) };
  } catch {}
  return null;
}

function manageIdle(server, engine, cleanup, deps) {
  const now = deps.now ?? Date.now;
  const set = deps.setTimeout ?? setTimeout, clear = deps.clearTimeout ?? clearTimeout;
  let last = +now(), timer, active = 0, closing = false;
  let stopped;
  const closed = new Promise((resolve) => { stopped = resolve; });
  function close() {
    if (!closing) { closing = true; clear(timer); server.close(); }
    return closed;
  }
  function schedule(ms = IDLE_MS) {
    clear(timer);
    if (!closing && !active) {
      timer = set(check, ms);
      timer?.unref?.();
    }
  }
  async function check() {
    if (closing || active) return;
    const elapsed = +now() - last;
    if (elapsed < IDLE_MS) return schedule(IDLE_MS - elapsed);
    try {
      const startedChecking = last;
      const running = (await engine.listRuns()).some((run) => run.job?.running);
      if (closing || active || last !== startedChecking) return;
      if (!running) return close();
    } catch {} // An unreadable run is not a reason to shut down while it could have a job.
    schedule(JOB_POLL_MS);
  }
  server.prependListener("request", (_req, res) => {
    active++;
    last = +now();
    clear(timer);
    let finished = false;
    function end() {
      if (finished) return;
      finished = true;
      active--;
      last = +now();
      schedule();
    }
    res.once("finish", end);
    res.once("close", end);
  });
  server.once("close", async () => {
    closing = true;
    clear(timer);
    try { await cleanup(); }
    finally { stopped(); }
  });
  schedule();
  return { close, closed };
}

async function addPaths(paths, { engine, session, client }, request) {
  if (!paths.length) return;
  const files = paths.map((file) => path.resolve(file));
  let folder;
  if (files.length === 1) {
    try { if ((await fs.stat(files[0])).isDirectory()) folder = files[0]; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  async function post(route, body) {
    const response = await localRequest(session, request, route, body);
    if (!response.ok) throw new Error("Could not add these clips to Content Test.");
    return response.json();
  }
  const run = folder && client ? await post("/api/runs", { folder })
    : await engine.createRun(folder ? { folder } : { files });
  // The home page opens the existing run when selected. Start preparation here
  // because icon drops do not go through the page's upload and start flow.
  await engine.startRun(run.id);
}

export async function appMain(argv, deps = {}) {
  const opts = options(argv);
  const log = deps.log ?? console.log;
  if (opts.help) return log(USAGE);
  const home = deps.home ?? (deps.homedir ?? os.homedir)();
  const root = path.resolve(opts.root === "~" ? home : opts.root?.startsWith("~/") ? path.join(home, opts.root.slice(2)) :
    opts.root ?? path.join(home, "Reels", "content-tests"));
  const file = path.join(home, ".reel", "content-test-app.json");
  const pid = deps.pid ?? process.pid, kill = deps.kill ?? process.kill;
  const lockDeps = { pid, kill, pause: deps.sleep ?? sleep };
  const request = deps.fetch ?? globalThis.fetch;
  const engineAt = (root) => createEngine({ root, deps: { ...deps, home } });
  const open = deps.open ?? ((url) => (deps.exec ?? execute)("open", [url], { quiet: true }));

  let active;
  try {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    active = await withLaunchLock(file, lockDeps, async (temp) => {
      const session = readRecord(file);
      const client = await probe(session, kill, request, deps.timeout ?? AbortSignal.timeout);
      if (client) {
        const existingRoot = client.state?.root;
        const dropRoot = typeof existingRoot === "string" && path.isAbsolute(existingRoot) ? existingRoot : root;
        return { session, client, engine: engineAt(dropRoot) };
      }
      const engine = engineAt(root);
      const token = (deps.randomBytes ?? randomBytes)(32).toString("hex");
      const { server, url } = await (deps.startAppServer ?? startAppServer)({ engine, token, port: 0 });
      try {
        const session = { port: server.address().port, token, pid, url };
        if (!validSession(session)) throw new Error("Content Test did not start on this Mac.");
        const staged = path.join(temp, "session");
        await fs.writeFile(staged, JSON.stringify(session) + "\n", { mode: 0o600 });
        await fs.rename(staged, file);
        const lifecycle = manageIdle(server, engine, () => withLaunchLock(file, lockDeps, () => {
          if (readRecord(file)?.token === token) unlinkSync(file);
        }).catch(() => {}), deps);
        return { session, server, engine, ...lifecycle };
      } catch (error) {
        server.close();
        throw error;
      }
    });
    await addPaths(opts.paths, active, request);
    const { session: { url }, server, close, closed } = active;
    if (opts["print-url"]) log(url);
    if (!opts["no-open"]) {
      const opened = await open(url);
      if (opened?.error || opened?.signal || (opened?.code ?? opened?.status ?? 0) !== 0) throw new Error("Could not open Content Test.");
    }
    return { url, server, close, closed, reused: Boolean(active.client) };
  } catch (cause) {
    await active?.close?.();
    if (cause.code === "NOT_FOUND") throw cause;
    if (["EPERM", "EACCES"].includes(cause.code) && cause.syscall === "listen") {
      throw new Error("This Mac did not allow Content Test to listen locally.", { cause });
    }
    throw new Error("Could not open Content Test. Try again in a moment.", { cause });
  }
}

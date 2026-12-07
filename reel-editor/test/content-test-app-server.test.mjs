import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { Script } from "node:vm";
import { createAppHandler, startAppServer } from "../src/content-test/app/server.mjs";

const token = "test-local-session";
const origin = "http://127.0.0.1:45678";
const tokenHeader = "x-content-test-token";
const pageRoute = "/?token=" + token;
const sample = "/api/runs/Clips%20.1";

function fixture(overrides = {}) {
  const calls = [];
  const engine = {
    state: () => ({ hasClaude: true, hasDrive: false }),
    listRuns: () => [{ id: "Clips .1" }],
    chooseFolder: () => "/tmp/local-clips",
    createRun: () => ({ id: "Clips .1" }),
    addClip: async (_id, _name, stream) => {
      assert.ok(stream instanceof Readable);
      const parts = [];
      for await (const bytes of stream) parts.push(bytes);
      return { bytes: Buffer.concat(parts).length };
    },
    startRun: () => ({ started: true }),
    readRun: (id) => ({ id, progress: { steps: {} } }),
    applyEdits: () => ({ picks: [], captions: [], problems: [] }),
    render: () => ({ started: true }),
    renderOne: () => ({ started: true }),
    reveal: () => undefined,
    copyToDrive: () => undefined,
    mediaPath: () => null,
    ...overrides,
  };
  for (const [name, fn] of Object.entries(engine)) {
    engine[name] = (...params) => { calls.push([name, ...params]); return fn(...params); };
  }
  return { calls, engine, handler: createAppHandler(engine, { token, origin }) };
}

async function request(handler, { method = "GET", url = "/api/state", headers = {}, body, chunks } = {}) {
  const req = Readable.from(chunks ?? (body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))]));
  Object.assign(req, { method, url, headers: {
    host: new URL(origin).host, [tokenHeader]: token,
    ...(["POST", "PUT"].includes(method) ? { origin } : {}),
    ...(method === "POST" ? { "content-type": "application/json" } : {}), ...headers,
  } });
  const data = [];
  const res = new Writable({ write(bytes, _encoding, cb) { data.push(Buffer.from(bytes)); cb(); } });
  res.statusCode = 200;
  res.headers = {};
  res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = value; };
  await handler(req, res);
  res.body = Buffer.concat(data).toString("utf8");
  res.json = () => JSON.parse(res.body);
  return res;
}

for (const [name, options] of [
  ["no token", { headers: { [tokenHeader]: undefined } }],
  ["wrong token", { headers: { [tokenHeader]: "a-wrong-token" } }],
  ["API token in the URL only", { url: "/api/state?token=" + token, headers: { [tokenHeader]: undefined } }],
  ["a page without a launch token", { url: "/" }],
  ["an invalid page launch token", { url: "/?token=no" }],
  ["a foreign host", { headers: { host: "another-machine:45678" } }],
  ["the wrong port", { headers: { host: "127.0.0.1:45679" } }],
  ["a foreign origin on POST", { method: "POST", url: "/api/runs", body: { choose: true }, headers: { origin: "null" } }],
  ["a different loopback origin on POST", { method: "POST", url: "/api/runs", body: { choose: true }, headers: { origin: "http://127.0.0.1:45679" } }],
  ["a missing origin on PUT", { method: "PUT", url: sample + "/clips/video.mp4", headers: { origin: undefined } }],
  ["a protocol relative target", { url: "//localhost:45678/api/state" }],
]) test("app rejects " + name, async () => {
  const { handler, calls } = fixture();
  const response = await request(handler, options);
  assert.equal(response.statusCode, 403);
  assert.equal(response.headers["access-control-allow-origin"], undefined);
  assert.deepEqual(calls, []);
});

test("app allows localhost and confines launch tokens and nonces to the page", async () => {
  const { handler } = fixture();
  const first = await request(handler, { url: pageRoute, headers: { host: "localhost:45678" } });
  const second = await request(handler, { url: pageRoute, headers: { [tokenHeader]: undefined } });
  const csp = "content-security-policy";
  const nonce = (res) => res.headers[csp].match(/'nonce-([^']+)'/)[1];
  for (const response of [first, second]) {
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(response.headers["referrer-policy"], "no-referrer");
    assert.equal(response.headers["x-content-type-options"], "nosniff");
    assert.equal(response.headers["cross-origin-resource-policy"], "same-origin");
    assert.equal(response.headers["access-control-allow-origin"], undefined);
    assert.equal(response.headers.location, undefined);
    assert.equal(response.headers[csp], [
      "default-src 'none'", "script-src 'nonce-" + nonce(response) + "'", "style-src 'nonce-" + nonce(response) + "'",
      "img-src 'self' blob:", "media-src 'self'", "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    ].join("; "));
    assert.ok(response.body.includes('<script nonce="' + nonce(response) + '">'));
    assert.ok(response.body.includes('<style nonce="' + nonce(response) + '">'));
    assert.ok(!response.body.includes(token));
    assert.ok(!response.headers["set-cookie"].includes(token));
    assert.doesNotMatch(response.body, /__NONCE__/);
  }
  assert.notEqual(nonce(first), nonce(second));
});

test("app accepts only bounded JSON objects for POST", async () => {
  const { handler, calls } = fixture();
  const options = { method: "POST", url: "/api/runs", body: { folder: "/tmp/clips" } };
  assert.equal((await request(handler, { ...options, headers: { "content-type": "text/plain" } })).statusCode, 415);
  assert.equal((await request(handler, { ...options, body: "not JSON" })).statusCode, 400);
  assert.equal((await request(handler, { ...options, body: "[]" })).statusCode, 400);
  assert.equal((await request(handler, { ...options, headers: { "content-length": 256 * 1024 + 1 } })).statusCode, 413);
  const chunked = await request(handler, { ...options, chunks: [Buffer.alloc(256 * 1024), Buffer.alloc(1)] });
  assert.equal(chunked.statusCode, 413);
  assert.deepEqual(calls, []);
  const exact = JSON.stringify({ folder: "/tmp/clips" }).padEnd(256 * 1024);
  assert.equal((await request(handler, { ...options, body: exact })).statusCode, 200);
  assert.deepEqual(calls, [["createRun", "/tmp/clips"]]);
});

test("app rejects decoded traversal paths before calling the engine", async () => {
  const { handler, calls } = fixture();
  for (const id of ["..%2F..", ".", "%2e%2e", "%", "ok%5Cbad", "ok%00", "ok%0A"]) {
    assert.equal((await request(handler, { url: "/api/runs/" + id })).statusCode, 400);
  }
  assert.equal((await request(handler, { url: sample + "/media/..%2Foutside.mp4" })).statusCode, 404);
  const missing = await request(handler, { url: sample + "/media/outside.mp4" });
  assert.equal(missing.statusCode, 404);
  assert.deepEqual(calls, [["mediaPath", "Clips .1", "outside.mp4"]]);
});

test("app routes reads, workspace creation, and edits to the engine", async () => {
  const { handler, calls } = fixture();
  const edits = { order: [1], picks: [{ n: 1, hook: "*Keep* this", title: "Keep this", caption: "Still here", burned: false, drop: false }] };
  for (const [method, url, body, expected] of [
    ["GET", "/api/state", undefined, { hasClaude: true, hasDrive: false }],
    ["GET", "/api/runs", undefined, [{ id: "Clips .1" }]],
    ["POST", "/api/runs", { choose: true }, { id: "Clips .1" }],
    ["POST", "/api/runs", { folder: null }, { id: "Clips .1" }],
    ["GET", sample, undefined, { id: "Clips .1", progress: { steps: {} } }],
    ["POST", sample + "/start", {}, { started: true }],
    ["POST", sample + "/edits", edits, { picks: [], captions: [], problems: [] }],
    ["POST", sample + "/render", {}, { started: true }],
    ["POST", sample + "/render/2", {}, { started: true }],
    ["POST", sample + "/reveal", {}, null],
    ["POST", sample + "/copy-to-drive", {}, null],
  ]) {
    const response = await request(handler, { method, url, body });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), expected);
  }
  assert.deepEqual(calls, [
    ["state"], ["listRuns"], ["chooseFolder"], ["createRun", "/tmp/local-clips"], ["createRun", null],
    ["readRun", "Clips .1"], ["startRun", "Clips .1"], ["applyEdits", "Clips .1", edits],
    ["render", "Clips .1"], ["renderOne", "Clips .1", 2], ["reveal", "Clips .1"], ["copyToDrive", "Clips .1"],
  ]);
  assert.equal((await request(handler, { method: "POST", url: sample + "/render/0", body: {} })).statusCode, 400);
  const cancelled = fixture({ chooseFolder: () => null });
  const response = await request(cancelled.handler, { method: "POST", url: "/api/runs", body: { choose: true } });
  assert.equal(response.json(), null);
  assert.deepEqual(cancelled.calls, [["chooseFolder"]]);
});

test("app streams permitted uploads and rejects unsafe names and oversized clips", async () => {
  const { handler, calls } = fixture();
  const base = sample + "/clips/";
  for (const name of ["nested%2Fclip.mov", "not-a-clip.txt", ".hidden.mp4", "clip%5Cbad.m4v"]) {
    assert.equal((await request(handler, { method: "PUT", url: base + name })).statusCode, 415);
  }
  const oversize = await request(handler, {
    method: "PUT", url: base + "clip.mp4", headers: { "content-length": 4 * 1024 ** 3 + 1 },
  });
  assert.equal(oversize.statusCode, 413);
  assert.deepEqual(calls, []);
  const ok = await request(handler, {
    method: "PUT", url: base + "Two%20words.MOV", chunks: [Buffer.from("video"), Buffer.from("data")],
  });
  assert.deepEqual(ok.json(), { bytes: 9 });
  assert.deepEqual(calls[0].slice(0, 3), ["addClip", "Clips .1", "Two words.MOV"]);
});

test("app reports BUSY and NOT_FOUND without exposing engine errors", async () => {
  for (const [code, status] of [["BUSY", 409], ["NOT_FOUND", 404], ["OTHER", 500]]) {
    const { handler } = fixture({ render: () => {
      throw Object.assign(new Error("private engine detail"), { code, status: 400 });
    } });
    const response = await request(handler, { method: "POST", url: sample + "/render", body: {} });
    assert.equal(response.statusCode, status);
    assert.doesNotMatch(response.body, /private engine detail/);
  }
});

test("app media is seekable and preview cookies cannot act as API tokens", async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "content-test-app-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const file = path.join(tmp, "reel.mp4");
  await writeFile(file, "0123456789");
  const { handler } = fixture({ mediaPath: (_id, name) => name === "work/one/reel.mp4" ? file : null });
  const url = sample + "/media/work%2Fone%2Freel.mp4";
  const page = await request(handler, { url: pageRoute });
  const cookie = page.headers["set-cookie"].split(";")[0];
  assert.match(page.headers["set-cookie"], /Path=\/api\/runs\/; HttpOnly; SameSite=Strict/);
  const browser = {
    [tokenHeader]: undefined, cookie, "sec-fetch-site": "same-origin", "sec-fetch-dest": "video",
  };
  for (const options of [
    { url: sample, headers: browser }, { url, headers: { ...browser, "sec-fetch-site": "same-site" } },
    { url, headers: { ...browser, "sec-fetch-dest": "empty" } },
    { url, headers: { ...browser, cookie: "content_test_preview=bad" } },
    { url, headers: { ...browser, [tokenHeader]: "bad" } },
  ]) assert.equal((await request(handler, options)).statusCode, 403);
  const full = await request(handler, { url });
  assert.equal(full.statusCode, 200);
  assert.equal(full.body, "0123456789");
  assert.equal(full.headers["content-type"], "video/mp4");
  const range = await request(handler, { url, headers: { ...browser, range: "bytes=2-5" } });
  assert.equal(range.statusCode, 206);
  assert.equal(range.body, "2345");
  assert.equal(range.headers["accept-ranges"], "bytes");
  assert.equal(range.headers["content-range"], "bytes 2-5/10");
  assert.equal(range.headers["content-length"], 4);
  assert.equal((await request(handler, { url, headers: { range: "bytes=-2" } })).body, "89");
  assert.equal((await request(handler, { url, headers: { range: "bytes=8-" } })).body, "89");
  const bad = await request(handler, { url, headers: { range: "bytes=10-" } });
  assert.equal(bad.statusCode, 416);
  assert.equal(bad.headers["content-range"], "bytes */10");
  assert.equal((await request(handler, { method: "HEAD", url })).body, "");
});

test("app page has a standalone script and no external URLs", async () => {
  const page = await readFile(new URL("../src/content-test/app/page.html", import.meta.url), "utf8");
  assert.doesNotMatch(page, /https?:\/\//i);
  assert.doesNotMatch(page, /<script[^>]+src=|\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/);
  assert.doesNotMatch(page, /\b(?:greg|pingel|gpingelbiz)\b|\/Users\//i);
  assert.doesNotThrow(() => new Script(page.match(/<script nonce="__NONCE__">([\s\S]*?)<\/script>/)[1]));
});

test("app page moves a run through review and rendering to local previews without a browser", async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.textContent = ""; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(event, fn) { this.events[event] = fn; }
    setAttribute(name, value) { this[name] = value; }
    get childElementCount() { return this.children.length; }
    get all() { return [this, ...this.children.flatMap((child) => child.all)]; }
    querySelector(selector) { return this.all.find((el) => el.id === selector.slice(1)); }
  }
  const nodes = new Map(["screen", "home", "error", "message"].map((id) => [id, new Element("div")]));
  const screen = nodes.get("screen");
  const byText = (text) => screen.all.find((el) => el.textContent === text);
  let snapshot = { progress: { stopped: "review" }, picks: [{ n: 1, title: "First clip", hook: "Keep this" }],
    problems: [{ n: 1, field: "hook", message: "accent count must be one", blocking: true }] };
  const { handler, calls } = fixture({
    state: () => ({ hasClaude: false, hasDrive: true }),
    readRun: () => snapshot,
    applyEdits: (_id, edits) => ({ ...snapshot, picks: edits.picks, problems: [] }),
    render: () => { snapshot = { state: "rendering", reels: [{ n: 1, state: "rendering", percent: 36 }] }; },
  });
  let nextPoll;
  const clock = { setTimeout(fn, delay) { assert.equal(delay, 2000); nextPoll = fn; }, clearTimeout() { nextPoll = undefined; } };
  const page = await request(handler, { url: pageRoute });
  const script = new Script(page.body.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)[1]);
  await script.runInNewContext({
    window: clock, location: { search: "?token=" + token }, URLSearchParams,
    document: { getElementById: (id) => nodes.get(id), createElement: (tag) => new Element(tag),
      querySelectorAll: () => [...screen.all, nodes.get("home")].filter((el) => el.tag === "button") },
    fetch: async (url, { method, headers, body }) => {
      const res = await request(handler, { url, method, body,
        headers: Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])) });
      return { ok: res.statusCode === 200, json: async () => res.json() };
    },
  });
  assert.ok(byText("Claude Code needs to be signed in on this Mac before the picks and captions can be written"));
  await byText("Clips .1").events.click();
  assert.ok(byText("Review the reels"));
  assert.ok(byText("Put stars around just one word."));
  assert.equal(byText("Render").disabled, true);
  const hook = screen.querySelector("#reel-1-hook");
  hook.value = "*Keep* this";
  hook.events.input();
  await byText("Save").events.click();
  assert.equal(calls.find(([name]) => name === "applyEdits")[2].picks[0].hook, "*Keep* this");
  assert.equal(byText("Render").disabled, false);
  await byText("Render").events.click();
  await nextPoll();
  assert.ok(byText("Making the video · 36%"));
  snapshot = { state: "results", reels: [{ n: 1, title: "First clip", state: "done", video: "First clip.mp4",
    cover: "First clip.png", gate: { verdict: "HELD", reasons: ["Check the sound"] } }] };
  await nextPoll();
  assert.ok(byText("Held by the final check: Check the sound"));
  assert.ok(byText("Copy to Google Drive folder"));
  assert.equal(screen.all.find((el) => el.tag === "video").src, sample + "/media/First%20clip.mp4");
  assert.equal(screen.all.find((el) => el.tag === "img").src, sample + "/media/First%20clip.png");
});

test("live app binds 127.0.0.1 and uses the same request rules", async (t) => {
  const { engine } = fixture();
  let app;
  try { app = await startAppServer({ engine, token }); }
  catch (error) {
    if (!["EPERM", "EACCES"].includes(error.code)) throw error;
    t.skip("loopback listening is blocked in this sandbox; request rules are tested without sockets");
    return;
  }
  t.after(() => { app.server.close(); app.server.closeAllConnections(); });
  const address = app.server.address();
  assert.equal(address.address, "127.0.0.1");
  assert.equal(new URL(app.url).origin, app.origin);
  assert.equal(new URL(app.url).port, String(address.port));
  assert.equal(new URL(app.url).searchParams.get("token"), token);
  const page = await fetch(app.url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("access-control-allow-origin"), null);
  await page.text();
  assert.equal((await fetch(app.origin + "/api/state")).status, 403);
  const state = await fetch(app.origin + "/api/state", { headers: { [tokenHeader]: token } });
  assert.deepEqual(await state.json(), { hasClaude: true, hasDrive: false });
});

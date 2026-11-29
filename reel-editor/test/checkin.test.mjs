// Kit check-in (2026-11-29): only client kits send, only the listed fields, with each health check (at most one every
// 3 hours) plus right after an update that installed or failed, never a file name or message text, never from a test
// run or a pilot home, and the client can turn it off.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { checkinConfig, checkinPayload, checkinCommand, recordUpdate, receiverURL, sendCheckin, validReceiver, MIN_GAP_HOURS } from "../src/checkin.mjs";
import { pilotEnv } from "../scripts/pilot.mjs";
import { checkinReport, reportLine } from "../scripts/checkin-report.mjs";
import { PKG_ROOT } from "../src/util.mjs";

const ALLOWED = ["v", "install", "kit", "kind", "release", "update", "parts", "sent", "lastFailedRelease"].sort();

function kitHome({ client = true, studio = false, status = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "checkin-"));
  const state = path.join(home, ".reel", "maintenance");
  fs.mkdirSync(state, { recursive: true });
  if (client) fs.writeFileSync(path.join(state, "client.json"), JSON.stringify({ app: "/x", dropFolders: [] }));
  fs.writeFileSync(path.join(home, ".reel", "brand.json"), JSON.stringify({ name: "Build The Woman", colors: { accent: "#9E3D3D" } }));
  if (studio) { fs.mkdirSync(path.join(home, "Content Studio"), { recursive: true }); fs.writeFileSync(path.join(home, "Content Studio", "studio.json"), "{}"); }
  if (status) {
    const dir = path.join(state, "status");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "editing.json"), JSON.stringify({ editing: { job: "editing", checked: "2026-11-29T16:00:00.000Z", message: "my-secret-video.mov has waited over a day", action: "Read the note beside the waiting clip or check the editing log." } }));
    fs.writeFileSync(path.join(dir, "storage.json"), JSON.stringify({ storage: { job: "storage", checked: "2026-11-29T16:00:00.000Z", message: "All good. Free space: 80.1 GB.", action: "All good" } }));
  }
  return { home, state };
}

function app(url = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkin-app-"));
  fs.mkdirSync(path.join(dir, "kit"));
  fs.writeFileSync(path.join(dir, "kit", "checkin.json"), JSON.stringify({ url, failSuffix: "/fail" }));
  return dir;
}

function fakeFetch(status = 200) {
  const calls = [];
  const fetcher = async (url, opts) => { calls.push({ url, opts, body: opts?.body ? JSON.parse(opts.body) : null }); return { ok: status < 300, status, text: async () => "OK" }; };
  return { calls, fetcher };
}

const URL_T = "https://hc-ping.com/pingkey123/{slug}?create=1";
const day1 = new Date(2026, 10, 30, 9, 23), day1soon = new Date(2026, 10, 30, 9, 53), day1late = new Date(2026, 10, 30, 18, 23), day2 = new Date(2026, 11, 1, 9, 23);

test("the shipped receiver is the Client kits ping address, and test runs never reach it", () => {
  const shipped = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "kit", "checkin.json"), "utf8"));
  assert.equal(shipped.failSuffix, "/fail");
  assert.match(shipped.url, /^https:\/\/hc-ping\.com\/[a-z0-9]{22}\/\{slug\}\?create=1$/);
  assert.ok(validReceiver(shipped.url));
  const { state } = kitHome();
  assert.equal(checkinConfig({ state, app: PKG_ROOT, env: {} }).on, true);
  assert.deepEqual(checkinConfig({ state, app: PKG_ROOT, env: { NODE_TEST_CONTEXT: "child-v8" } }), { on: false, why: "test run" });
  assert.equal(checkinConfig({ state, app: PKG_ROOT, env: { NODE_TEST_CONTEXT: "child-v8", REEL_CHECKIN_URL: "http://127.0.0.1:9/{slug}" } }).on, true);
  assert.equal(checkinConfig({ state, app: PKG_ROOT, env: { REEL_CHECKIN: "0" } }).on, false);
  assert.equal(pilotEnv("/tmp/pilot-home", "/tmp/pilot-root").REEL_CHECKIN, "0", "a pilot home never checks in");
  assert.match(JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")).scripts.test, /^REEL_CHECKIN=0 /);
});

test("Greg's own Macs never check in, even with a receiver set", async () => {
  const { home, state } = kitHome({ client: false });
  const f = fakeFetch();
  const r = await sendCheckin({ state, home, app: app(URL_T), env: {}, now: day1, fetcher: f.fetcher, release: "2026.11.29.2" });
  assert.equal(r.sent, false);
  assert.match(r.why, /not a client kit/);
  assert.equal(f.calls.length, 0);
});

test("no receiver, an http receiver or REEL_CHECKIN=0 sends nothing", async () => {
  const { home, state } = kitHome();
  for (const [a, env] of [[app(""), {}], [app("http://example.com/{slug}"), {}], [app(URL_T), { REEL_CHECKIN: "0" }]]) {
    const f = fakeFetch();
    const r = await sendCheckin({ state, home, app: a, env, now: day1, fetcher: f.fetcher, release: "2026.11.29.2" });
    assert.equal(r.sent, false, r.why);
    assert.equal(f.calls.length, 0);
  }
});

test("a check-in with each health check (not twice inside 3 hours) with only the listed fields; never a file name or message text", async () => {
  const { home, state } = kitHome();
  const a = app(URL_T), f = fakeFetch();
  const r1 = await sendCheckin({ state, home, app: a, env: {}, now: day1, fetcher: f.fetcher, release: "2026.11.29.2" });
  assert.equal(r1.sent, true, r1.why);
  assert.equal(f.calls.length, 1);
  const { url, opts, body } = f.calls[0];
  assert.equal(opts.method, "POST");
  assert.equal(opts.redirect, "error");
  assert.match(url, /^https:\/\/hc-ping\.com\/pingkey123\/build-the-woman-[0-9a-f]{8}\?create=1$/);
  assert.deepEqual(Object.keys(body).sort(), ALLOWED.filter((k) => k !== "lastFailedRelease"));
  assert.equal(body.kit, "build-the-woman");
  assert.equal(body.kind, "reel-editor");
  assert.equal(body.release, "2026.11.29.2");
  assert.deepEqual(body.update, { result: "not recorded yet" });
  assert.equal(body.parts.editing.state, "needs action");
  assert.equal(body.parts.storage.state, "ok");
  assert.equal(body.parts.posting.state, "not checked");
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /my-secret-video|waited over a day|Free space|#9E3D3D|Build The Woman/);
  assert.equal(MIN_GAP_HOURS, 3);
  const r2 = await sendCheckin({ state, home, app: a, env: {}, now: day1soon, fetcher: f.fetcher, release: "2026.11.29.2" });
  assert.equal(r2.sent, false);
  assert.match(r2.why, /checked in 30 min ago/);
  assert.equal(f.calls.length, 1, "the run 30 minutes later never called the receiver");
  for (const when of [new Date(2026, 10, 30, 13, 23), day1late, day2]) {
    const r = await sendCheckin({ state, home, app: a, env: {}, now: when, fetcher: f.fetcher, release: "2026.11.29.2" });
    assert.equal(r.sent, true, `the ${when.getHours()}:23 health check sends`);
  }
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every((c) => c.body.install === body.install), "the install id stays the same");
});

test("an update that fails goes out at once and marks the kit failing; locked or busy never hide it", async () => {
  const { home, state } = kitHome({ studio: true });
  const a = app(URL_T), f = fakeFetch();
  await sendCheckin({ state, home, app: a, env: {}, now: day1, fetcher: f.fetcher, release: "2026.11.27.1" });
  fs.writeFileSync(path.join(state, "failed-release.json"), JSON.stringify({ id: "2026.11.29.2", at: day1late.toISOString() }));
  const failed = { status: "failed", why: "This update could not be installed. Your previous editor is kept." };
  recordUpdate(state, failed, day1late);
  recordUpdate(state, { status: "locked" }, day1late);
  recordUpdate(state, { status: "busy" }, day1late);
  const r = await sendCheckin({ state, home, app: a, env: {}, now: day1late, trigger: "update", updateResult: failed, fetcher: f.fetcher, release: "2026.11.27.1" });
  assert.equal(r.sent, true, r.why);
  const last = f.calls.at(-1);
  assert.match(last.url, /\/build-the-woman-[0-9a-f]{8}\/fail\?create=1$/);
  assert.equal(last.body.update.result, "failed");
  assert.deepEqual(last.body.lastFailedRelease, { id: "2026.11.29.2", at: day1late.toISOString() });
  assert.equal(last.body.kind, "reels-and-posts");
  assert.doesNotMatch(JSON.stringify(last.body), /previous editor/, "the update's message text is not sent");
  // An unchanged weekly run waits for the daily send.
  const quiet = await sendCheckin({ state, home, app: a, env: {}, now: day1late, trigger: "update", updateResult: { status: "unchanged" }, fetcher: f.fetcher });
  assert.equal(quiet.sent, false);
  recordUpdate(state, { status: "updated", before: "2026.11.27.1", after: "2026.11.29.2" }, day2);
  const ok = await sendCheckin({ state, home, app: a, env: {}, now: day2, trigger: "update", updateResult: { status: "updated" }, fetcher: f.fetcher, release: "2026.11.29.2" });
  assert.equal(ok.sent, true);
  assert.doesNotMatch(f.calls.at(-1).url, /\/fail/);
  assert.deepEqual(f.calls.at(-1).body.update, { result: "updated", at: day2.toISOString(), from: "2026.11.27.1", to: "2026.11.29.2" });
});

test("reel checkin off stops it, reel checkin shows exactly what it sends, on turns it back on", async () => {
  const { home, state } = kitHome();
  const a = app(URL_T), f = fakeFetch(), lines = [];
  assert.equal(checkinCommand(["off"], { state, home, env: {}, out: (l) => lines.push(l) }), 0);
  const off = await sendCheckin({ state, home, app: a, env: {}, now: day1, fetcher: f.fetcher, release: "2026.11.29.2" });
  assert.equal(off.sent, false);
  assert.match(off.why, /turned off on this Mac/);
  assert.equal(f.calls.length, 0);
  checkinCommand(["show"], { state, home, env: { REEL_CHECKIN_URL: URL_T }, out: (l) => lines.push(l) });
  assert.ok(lines.some((l) => /^Check-in: off/.test(l)));
  assert.ok(lines.some((l) => /"kit": "build-the-woman"/.test(l)), "show prints the payload");
  checkinCommand(["on"], { state, home, env: {}, out: (l) => lines.push(l) });
  const on = await sendCheckin({ state, home, app: a, env: {}, now: day1, fetcher: f.fetcher, release: "2026.11.29.2" });
  assert.equal(on.sent, true);
});

test("a receiver that is down or unreachable never breaks the job and leaves a log line", async () => {
  const { home, state } = kitHome();
  const a = app(URL_T);
  const down = await sendCheckin({ state, home, app: a, env: {}, now: day1, fetcher: fakeFetch(503).fetcher, release: "x" });
  assert.equal(down.sent, false);
  const offline = await sendCheckin({ state, home, app: a, env: {}, now: day1, fetcher: async () => { throw new Error("getaddrinfo ENOTFOUND"); }, release: "x" });
  assert.equal(offline.sent, false);
  assert.match(fs.readFileSync(path.join(state, "checkin.log"), "utf8"), /not accepted \(503\)[\s\S]*ENOTFOUND/);
  const retry = await sendCheckin({ state, home, app: a, env: {}, now: day1, fetcher: fakeFetch().fetcher, release: "x" });
  assert.equal(retry.sent, true, "a failed send does not count as today's check-in");
});

test("receiver URL: slug filled, /fail before the query only for failed updates", () => {
  const p = { kit: "mike-hamdan", install: "0123abcd-0000-4000-8000-000000000000", update: { result: "recovered" } };
  assert.equal(receiverURL({ url: URL_T, failSuffix: "/fail" }, p), "https://hc-ping.com/pingkey123/mike-hamdan-0123abcd/fail?create=1");
  assert.equal(receiverURL({ url: URL_T, failSuffix: "/fail" }, { ...p, update: { result: "unchanged" } }), "https://hc-ping.com/pingkey123/mike-hamdan-0123abcd?create=1");
  assert.equal(validReceiver("https://user:pw@hc-ping.com/x"), false);
  assert.equal(validReceiver("http://127.0.0.1:9/x"), true);
});

test("the real maintenance script sends one check-in from a fresh kit home to a stand-in receiver", async () => {
  const { home, state } = kitHome();
  const got = [];
  const server = http.createServer((req, res) => {
    let data = ""; req.on("data", (c) => { data += c; });
    req.on("end", () => { got.push({ url: req.url, method: req.method, body: JSON.parse(data || "null") }); res.end("OK"); });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}/ping/{slug}?create=1`;
  try {
    for (let i = 0; i < 2; i++) {
      const child = spawn(process.execPath, [path.join(PKG_ROOT, "scripts", "client-maintenance.mjs"), "checkin", "--state", state],
        { env: { PATH: process.env.PATH, HOME: home, REEL_CHECKIN_URL: url }, stdio: ["ignore", "pipe", "pipe"] });
      let out = ""; child.stdout.on("data", (c) => { out += c; }); child.stderr.on("data", (c) => { out += c; });
      const [code] = await once(child, "close");
      assert.equal(code, 0, out);
      assert.match(out, i === 0 ? /check-in sent/ : /no check-in: checked in 0 min ago/);
    }
  } finally { server.close(); }
  assert.equal(got.length, 1);
  assert.equal(got[0].method, "POST");
  assert.match(got[0].url, /^\/ping\/build-the-woman-[0-9a-f]{8}\?create=1$/);
  assert.deepEqual(Object.keys(got[0].body).sort(), ALLOWED.filter((k) => k !== "lastFailedRelease"));
});

test("Greg's report lists each kit with release, update result and parts needing attention", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkin-report-"));
  const config = path.join(dir, "checkin-report.json");
  const lines = [];
  assert.equal(await checkinReport({ config, out: (l) => lines.push(l) }), 2, "no key yet: says how to add one");
  fs.writeFileSync(config, JSON.stringify({ apiKey: "k", api: "https://healthchecks.example/api/v3" }));
  const now = new Date("2026-12-01T17:00:00Z");
  const body = { v: 1, kit: "straughn", release: "2026.11.27.1", update: { result: "failed" }, lastFailedRelease: { id: "2026.11.29.2" }, parts: { editing: { state: "needs action" }, storage: { state: "ok" } } };
  const fetcher = async (url, opts) => {
    assert.equal(opts.headers["X-Api-Key"], "k");
    if (url.endsWith("/checks/")) return { ok: true, json: async () => ({ checks: [
      { slug: "straughn-0123abcd", status: "down", last_ping: "2026-11-30T16:00:00Z", uuid: "u1" },
      { slug: "mike-hamdan-89abcdef", status: "up", last_ping: "2026-12-01T16:23:00Z" },
    ] }) };
    if (url.endsWith("/checks/u1/pings/")) return { ok: true, json: async () => ({ pings: [{ n: 4, body_url: "https://healthchecks.example/api/v3/checks/u1/pings/4/body" }] }) };
    if (url.endsWith("/pings/4/body")) return { ok: true, text: async () => JSON.stringify(body) };
    throw new Error(`unexpected ${url}`);
  };
  lines.length = 0;
  assert.equal(await checkinReport({ config, fetcher, now, out: (l) => lines.push(l) }), 1, "a kit that stopped checking in fails the report");
  assert.match(lines[0], /2 kits \(1 up, 1 down\)/);
  assert.match(lines[1], /^mike-hamdan-89abcdef\s+up\s+last 37 min ago\s+release \?/);
  assert.match(lines[2], /^straughn-0123abcd\s+down\s+last 25 h ago\s+release 2026\.11\.27\.1\s+update failed\s+failed before: 2026\.11\.29\.2\s+needs: editing$/);
  assert.match(reportLine({ slug: "x", status: "new" }, null, now), /^x\s+new\s+last never\s+release \?$/);
});

test("checkinPayload names the kit from the installed brand file only", () => {
  const { home, state } = kitHome({ status: false });
  const p = checkinPayload({ state, home, env: {}, release: "r" });
  assert.equal(p.kit, "build-the-woman");
  assert.deepEqual(Object.values(p.parts).map((x) => x.state), ["not checked", "not checked", "not checked", "not checked"]);
});

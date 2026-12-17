import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { scanInstagram } from "../src/ig-scan.mjs";

const fixture = (name) => JSON.parse(fs.readFileSync(new URL(`fixtures/ig/${name}.json`, import.meta.url), "utf8"));
const profile = fixture("own");
const peer = fixture("peer");
const stdout = (json) => ({ stdout: `Aside output\nRESULT ${JSON.stringify(json)}\n[ok | 5ms]\n` });
const now = new Date("2026-12-16T12:00:00Z");

function studioFor(t, accounts) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "reel-ig-"));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  return {
    paths: { state },
    tokens: { identity: { handle: "@example.coach" } },
    config: accounts ? { trends: { accounts } } : {},
  };
}

test("summarizes account lift and saves short openers in lift order", async (t) => {
  const studio = studioFor(t, ["@example.peer"]);
  const result = await scanInstagram(studio, {
    now,
    sleep: async () => {},
    run: async (_command, [verb, script]) => {
      assert.equal(verb, "repl");
      return stdout(script.includes("/example.coach/") ? profile : peer);
    },
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(studio.paths.state, "trends", "instagram.json"), "utf8")), result);
  assert.equal(result.pulled, "2026-12-16");
  assert.equal(result.status, "ok");
  assert.equal(result.niche.accounts, 1);
  assert.equal(result.niche.posts, 3);
  assert.deepEqual(result.niche.byType, {
    carousel: { posts: 1, lift: 2.5 },
    static: { posts: 1, lift: 0.5 },
    reel: { posts: 1, lift: 1 },
  });
  assert.deepEqual(result.niche.byLook, { photo: { posts: 2, lift: 0.75 }, text: { posts: 1, lift: 2.5 } });
  assert.equal(result.own.handle, "example.coach");
  assert.deepEqual(result.own.best.map(({ type, lift }) => [type, lift]), [["carousel", 2], ["reel", 1], ["static", 0.5]]);
  assert.equal(result.own.best[0].opener, "Here is one small way to make a new habit feel easier to start today");
  assert.equal(result.niche.openers[0].text, "Try this when you want to practice but only have a few spare minutes today");
  assert.doesNotMatch(JSON.stringify(result), /fictional\.writer/);
});

test("scans at most eight distinct accounts and waits between calls", async (t) => {
  const studio = studioFor(t, ["EXAMPLE.COACH", ...Array.from({ length: 9 }, (_, i) => `example.peer${i}`)]);
  const calls = [], waits = [];
  const result = await scanInstagram(studio, {
    now,
    sleep: async (delay) => waits.push(delay),
    run: async (_command, args, { timeout }) => {
      assert.ok(timeout < 45_000);
      calls.push(args);
      return stdout(peer);
    },
  });
  assert.equal(result.status, "ok");
  assert.equal(calls.length, 8);
  assert.equal(result.niche.accounts, 7);
  assert.equal(waits.length, 7);
  assert.ok(waits.every((delay) => delay >= 30_000 && delay <= 60_000));
});

// Runs the real Aside script against a stub page: profile data in a JSON script tag, one post page per post.
async function runScript(script, { nodes = [], links = false, fetched = [], opened = [] } = {}) {
  const lines = [];
  const location = new URL("about:blank");
  const data = JSON.stringify({ items: nodes });
  await runInNewContext(`(async () => {${script}})()`, {
    URL, AbortSignal, location,
    document: {
      documentElement: { className: "" },
      querySelectorAll: () => (nodes.length ? [{ textContent: data }] : []),
      querySelector: (selector) => (links && selector.includes("/p/") ? {} : null),
    },
    console: { log: (line) => lines.push(line) },
    listBrowserTabs: async () => assert.fail("the scan must not look at the client's tabs"),
    attachBrowserTab: async () => assert.fail("the scan must not attach to the client's tabs"),
    openTab: async (url) => { opened.push(url); location.href = url; return { waitForTimeout: async () => {}, evaluate: async (fn) => fn() }; },
    fetch: async (url, options) => {
      fetched.push([url, options.method, options.credentials]);
      return { ok: true, text: async () => '<meta name="description" content="1,200 likes, 30 comments - example.coach on December 14, 2026: &quot;Hi">' };
    },
  });
  return { stdout: lines.join("\n") };
}

test("own scan reads the profile page and each post in a tab of its own", async (t) => {
  const studio = studioFor(t, ["example.peer"]);
  const opened = [], fetched = [];
  let calls = 0;
  const nodes = [
    { code: "AAA", media_type: 8, product_type: "carousel_container", accessibility_caption: "May be an image of text", caption: { text: "Start small today" } },
    { code: "BBB", media_type: 2, product_type: "clips", accessibility_caption: "", caption: { text: "Take a breath" } },
  ];
  const result = await scanInstagram(studio, {
    own: true,
    now,
    run: async (_command, [, script]) => { calls++; return runScript(script, { nodes, fetched, opened }); },
  });
  assert.equal(result.status, "ok");
  assert.equal(result.niche.accounts, 0);
  assert.equal(calls, 1);
  assert.deepEqual(opened, ["https://www.instagram.com/example.coach/"]);
  assert.deepEqual(fetched, [["/p/AAA/", "GET", "include"], ["/p/BBB/", "GET", "include"]]);
  assert.deepEqual(result.own.best.map(({ type }) => type).sort(), ["carousel", "reel"]);
});

test("a profile with post links but no post data reads as signed out", async (t) => {
  const studio = studioFor(t);
  const fetched = [];
  const result = await scanInstagram(studio, {
    own: true,
    now,
    run: async (_command, [, script]) => runScript(script, { links: true, fetched }),
  });
  assert.equal(result.status, "signed-out");
  assert.match(result.note, /sign in to Instagram/);
  assert.deepEqual(fetched, []);
});

test("reports a missing Aside command", async (t) => {
  const studio = studioFor(t);
  const result = await scanInstagram(studio, {
    now,
    run: async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); },
  });
  assert.equal(result.status, "no-aside");
});

test("reports a login wall and stops scanning", async (t) => {
  const studio = studioFor(t, ["example.peer"]);
  let calls = 0;
  const result = await scanInstagram(studio, {
    now,
    sleep: async () => {},
    run: async () => { calls++; return stdout({ status: "signed-out" }); },
  });
  assert.equal(result.status, "signed-out");
  assert.match(result.note, /sign in to Instagram/);
  assert.equal(calls, 1);
});

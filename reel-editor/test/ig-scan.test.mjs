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

test("own scan makes one read only request and restores the attached tab", async (t) => {
  const studio = studioFor(t, ["example.peer"]);
  const original = "https://example.org/";
  const visited = [], attached = [], fetched = [];
  const location = new URL(original);
  let calls = 0;
  const result = await scanInstagram(studio, {
    own: true,
    now,
    run: async (_command, [, script]) => {
      calls++;
      const lines = [];
      await runInNewContext(`(async () => {${script}})()`, {
        URL, AbortSignal, location,
        console: { log: (line) => lines.push(line) },
        listBrowserTabs: async () => [{ url: original, targetId: "tab" }],
        attachBrowserTab: async (id) => attached.push(id),
        page: {
          goto: async (url) => { visited.push(url); location.href = url; },
          evaluate: async (fn) => fn(),
        },
        fetch: async (url, options) => {
          fetched.push([url, options.method, options.credentials]);
          return { ok: true, url: new URL(url, location).href, json: async () => profile };
        },
      });
      return { stdout: lines.join("\n") };
    },
  });
  assert.equal(result.status, "ok");
  assert.equal(result.niche.accounts, 0);
  assert.equal(calls, 1);
  assert.deepEqual(attached, ["tab"]);
  assert.deepEqual(visited, ["https://www.instagram.com/example.coach/", original]);
  assert.deepEqual(fetched, [["/api/v1/users/web_profile_info/?username=example.coach", "GET", "include"]]);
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

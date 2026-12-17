import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { studioPaths } from "../src/content-studio.mjs";
import { pullSandcastles, readTrends, reduceSandcastles, refreshTrends, trendBrief } from "../src/trends.mjs";
import { readJSON, writeJSON } from "../src/util.mjs";

const now = new Date("2026-12-16T12:00:00Z");
const connected = () => ({ sandcastles: { name: "Sandcastles", connected: true } });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".test-trends-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = studioPaths(root);
  return {
    studio: { paths, config: { trends: { instagram: false } } },
    file: (source) => path.join(paths.state, "trends", `${source}.json`),
  };
}

test("Sandcastles reduction keeps only ranked patterns", () => {
  const data = reduceSandcastles([
    { channel: "@example.coach", title: "Example title", sandcastles_url: "https://example.com/reel", views: 123456,
      spoken_hook_madlib: "Try [habit] first", spoken_hook_category: "Advice", format_type: "reel",
      format_category: "Demo", topic: "Strength", outlier_score: 2 },
    { spoken_hook_madlib: "Swap [habit] for [habit]", spoken_hook_category: "Swap", format_type: "carousel",
      format_category: "List", topic: "Recovery", outlier_score: 4 },
  ]);
  assert.deepEqual(data, {
    hooks: [{ pattern: "Swap [habit] for [habit]", category: "Swap", score: 4 }, { pattern: "Try [habit] first", category: "Advice", score: 2 }],
    formats: [{ type: "carousel", category: "List", score: 4 }, { type: "reel", category: "Demo", score: 2 }],
    topics: [{ topic: "Recovery", score: 4 }, { topic: "Strength", score: 2 }],
  });
});

test("trend files are fresh for eight calendar days", (t) => {
  const { studio, file } = fixture(t);
  writeJSON(file("sandcastles"), { status: "ok", pulled: "2026-12-08" });
  writeJSON(file("instagram"), { status: "ok", pulled: "2026-12-07" });
  const trends = readTrends(studio.paths, { now });
  assert.equal(trends.sandcastles.fresh, true);
  assert.equal(trends.instagram.fresh, false);
});

test("refresh skips a recent file and throttles a failed attempt", async (t) => {
  const { studio, file } = fixture(t);
  let detects = 0, calls = 0;
  const deps = {
    detectConnectors: () => { detects++; return connected(); },
    sandcastlesCall: () => { calls++; throw new Error("Connector stopped"); },
  };
  writeJSON(file("sandcastles"), { status: "ok", pulled: "2026-12-13" });
  await refreshTrends(studio, { now, deps });
  assert.equal(detects, 0);
  assert.equal(calls, 0);
  fs.unlinkSync(file("sandcastles"));
  await refreshTrends(studio, { now, deps });
  assert.equal(readJSON(file("sandcastles")).status, "failed");
  assert.match(fs.readFileSync(path.join(studio.paths.root, "STATUS.txt"), "utf8"), /trends: Sandcastles: could not be reached\./);
  assert.equal(detects, 1);
  assert.equal(calls, 3);
  await refreshTrends(studio, { now: new Date("2026-12-17T07:00:00Z"), deps, pull: true });
  assert.equal(detects, 1);
  assert.equal(calls, 3);
  await refreshTrends(studio, { now, deps, pull: true, force: true });
  assert.equal(detects, 2);
  assert.equal(calls, 6);
});

test("an unavailable Instagram scanner is recorded without throwing", async (t) => {
  const { studio, file } = fixture(t);
  studio.config.trends.instagram = true;
  writeJSON(file("sandcastles"), { status: "ok", pulled: "2026-12-13" });
  let imports = 0;
  const deps = {
    detectConnectors: () => { assert.fail("Sandcastles is current"); },
    loadModule: (name) => { imports++; assert.equal(name, "./ig-scan.mjs"); throw new Error("Module missing"); },
  };
  await refreshTrends(studio, { now, deps });
  assert.equal(imports, 1);
  assert.equal(readJSON(file("instagram")).status, "unavailable");
});

test("an empty watchlist falls back to the brand niche and records tier limits", async () => {
  const input = { scope: "watchlist", limit: 50, lookback_days: 30 };
  const all = { ...input, scope: "all", query: "strength coaching" };
  const calls = [];
  const result = await pullSandcastles({ brand: { niche: "strength coaching" }, config: {} }, {
    detectConnectors: connected,
    sandcastlesCall: (name, tool, args) => {
      assert.equal(name, "Sandcastles");
      calls.push([tool, args]);
      if (tool === "top_topics") return { error: "Upgrade your plan to see topics" };
      return args.scope === "all" && tool === "top_hooks" ? [{ spoken_hook_madlib: "Try [habit] first" }] : [];
    },
  });
  assert.deepEqual(calls, [["top_hooks", input], ["top_formats", input], ["top_hooks", all], ["top_formats", all], ["top_topics", { limit: 50 }]]);
  assert.equal(result.status, "tier-blocked");
  assert.equal(result.hooks[0].pattern, "Try [habit] first");
});

test("trend brief includes fresh patterns and Instagram lift within its length limit", () => {
  const examples = Array.from({ length: 20 }, (_, i) => `Pattern ${i} ${"example ".repeat(40)}`);
  const sandcastles = {
    fresh: false,
    hooks: examples.map((pattern) => ({ pattern })),
    formats: examples.map((category) => ({ type: "carousel", category })),
    topics: examples.map((topic) => ({ topic })),
  };
  const instagram = { fresh: false, niche: { byType: { carousel: { lift: 2 } }, byLook: { photo: { lift: 3 } } } };
  assert.equal(trendBrief({ sandcastles, instagram }), "");

  const brief = trendBrief({ sandcastles: { ...sandcastles, fresh: true }, instagram: { ...instagram, fresh: true } }, { format: "carousel" });
  assert.match(brief, /Hook patterns.*Pattern 0/);
  assert.match(brief, /Winning formats.*carousel/);
  assert.match(brief, /Topics/);
  assert.match(brief, /Instagram types with lift: carousel \(2 lift\)/);
  assert.match(brief, /Instagram looks with lift: photo \(3 lift\)/);
  assert.ok(brief.length < 1600);
  assert.ok(brief.endsWith("\nModel the shape, never copy anyone's words."));
});

test("Sandcastles replies wrapped in a videos list are read", async () => {
  const result = await pullSandcastles({ brand: {}, config: {} }, {
    detectConnectors: connected,
    sandcastlesCall: (_name, tool) => (tool === "top_topics"
      ? { topics: [{ topic: "Recovery", outlier_score: 3 }] }
      : { videos: [{ spoken_hook_madlib: "Try [habit] first", spoken_hook_category: "Advice", format_type: "reel", format_category: "Demo", outlier_score: 2 }] }),
  });
  assert.equal(result.status, "ok");
  assert.equal(result.hooks[0].pattern, "Try [habit] first");
  assert.equal(result.formats[0].category, "Demo");
  assert.equal(result.topics[0].topic, "Recovery");
});

test("Sandcastles reduction keeps each pattern once at its best score", () => {
  const video = { spoken_hook_madlib: "Try [habit] first", format_category: "Demo", topic: "Strength" };
  const data = reduceSandcastles([{ ...video, outlier_score: 2 }, { ...video, outlier_score: 5 }, { ...video, outlier_score: 5 }]);
  assert.deepEqual(data, {
    hooks: [{ pattern: "Try [habit] first", category: "", score: 5 }],
    formats: [{ type: "", category: "Demo", score: 5 }],
    topics: [{ topic: "Strength", score: 5 }],
  });
});

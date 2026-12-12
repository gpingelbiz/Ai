import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runDaily } from "../src/daily.mjs";
import { parseCopy, photoPickPrompt } from "../src/studio-copy.mjs";
import { studioPaths } from "../src/content-studio.mjs";
import { studioHealth } from "../src/studio-health.mjs";
import { PKG_ROOT } from "../src/util.mjs";

const NOW = new Date("2026-11-01T15:00:00Z");

function studioDir(over = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "daily-apple-")), "Content Studio");
  fs.cpSync(path.join(PKG_ROOT, "examples", "content-studio"), dir, { recursive: true });
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, "studio.json"), "utf8"));
  Object.assign(cfg, { timezone: "America/Phoenix", slots: [{ time: "18:00", format: "static" }], daysAhead: 0, publish: { mode: "schedule" }, ai: { label: "auto", broll: false }, metricool: { brand: "T", blogId: "1", networks: ["instagram"], connector: "Metricool" } }, over);
  fs.writeFileSync(path.join(dir, "studio.json"), JSON.stringify(cfg));
  fs.mkdirSync(path.join(dir, "Filming packs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Filming packs", "2026-11-02 filming pack.md"), "fixture\n");
  return dir;
}
function stubs(events, extra = {}) {
  return {
    writeFilmingPack: async () => JSON.stringify({ prompts: [], broll: [] }),
    scheduledPosts: async () => [],
    writeCopy: async () => { events.push("copy"); return parseCopy(JSON.stringify({ hook: "One useful check", slides: [{ role: "static", headline: "One *useful* check", body: "Use the words supplied." }], caption: "One useful check.", hashtags: [] }), { format: "static" }); },
    choosePhotos: async (s, copy) => { events.push("photos"); return { bySlide: copy.slides.map(() => null), vetoed: [], pool: { usable: [], skipped: [] } }; },
    renderSlides: async (spec, { outDir }) => { fs.mkdirSync(outDir, { recursive: true }); const f = path.join(outDir, "1.png"); fs.writeFileSync(f, "png"); return [f]; },
    preflightSlides: async ({ files }) => ({ verdict: "schedule", slides: [{ index: 1, file: files[0], problems: [] }], photoHashes: [] }),
    gridCheck: async () => ({ verdict: "schedule", checks: [] }),
    hostFiles: async () => ({ urls: ["https://host/1"], close: async () => {} }),
    createPost: async () => ({ plannerUrl: "https://app.metricool.com/planner/1", id: 1 }),
    ...extra,
  };
}
const apple = { applePhotos: { enabled: true, person: "B0000001-0000-4000-8000-000000000001", personName: "Sam Example", buffer: 30 } };

test("the sync is called once before the first post when Apple is on and there are open slots", async () => {
  const dir = studioDir(apple);
  const events = [];
  const deps = stubs(events, { syncApplePhotos: async (studio) => { events.push("sync"); assert.ok(studio.paths.root); return { ok: true, ready: 5 }; } });
  const r = await runDaily(dir, { now: NOW, deps });
  assert.equal(r.made[0].status, "scheduled");
  assert.deepEqual(events, ["sync", "copy", "photos"]);
});

test("the sync is not called when Apple is off, when there are no open slots, or in a dry run", async () => {
  for (const [config, options] of [[{}, {}], [{ ...apple, slots: [] }, {}], [apple, { dryRun: true }]]) {
    const dir = studioDir(config);
    let calls = 0;
    await runDaily(dir, { now: NOW, ...options, deps: stubs([], { syncApplePhotos: async () => { calls++; return { ok: true }; } }) });
    assert.equal(calls, 0);
  }
});

test("a sync failure is logged and posts are still made from the folder", async () => {
  for (const sync of [async () => { throw new Error("Reels Photos is not installed on this Mac yet."); }, async () => ({ ok: false, why: "Reels Photos cannot read your Photos library." })]) {
    const dir = studioDir(apple);
    const events = [];
    const r = await runDaily(dir, { now: NOW, deps: stubs(events, { syncApplePhotos: sync }) });
    assert.equal(r.made[0].status, "scheduled");
    assert.ok(events.includes("copy") && events.includes("photos"));
    const log = fs.readFileSync(studioPaths(dir).log, "utf8");
    assert.match(log, /Apple Photos: .*; using the photos already in the folder/);
  }
});

test("the photo prompt bans progress shots and documents unless progress photos are allowed", () => {
  const copy = { slides: [{ role: "point", headline: "H", body: "" }] };
  const args = { sheet: "/s.jpg", count: 3, copy, plan: [0], guide: "" };
  const banned = photoPickPrompt(args);
  assert.match(banned, /shirtless, swimwear or before and after progress shot of anyone/);
  assert.match(banned, /ID card, passport, license or any document/);
  const allowed = photoPickPrompt({ ...args, allowProgress: true });
  assert.doesNotMatch(allowed, /shirtless/);
  assert.match(allowed, /ID card, passport, license or any document/);
  assert.match(allowed, /child in swimwear/);
});

test("health reports the permission issue from a sync summary that says denied, and a failed sync", async () => {
  const dir = studioDir({ ...apple, publish: { mode: "off" }, daily: { publisher: "legacy" } });
  const paths = studioPaths(dir);
  fs.mkdirSync(paths.state, { recursive: true });
  const deps = { claudeConnected: () => true, notify: () => {} };
  fs.writeFileSync(paths.appleSync, JSON.stringify({ ok: false, db: "denied", photos: "unknown", why: "x" }));
  let r = await studioHealth(dir, { env: {}, now: NOW, home: path.dirname(dir), deps });
  assert.ok(r.issues.includes("Reels Photos lost permission to read Apple Photos. Run reel setup and open Your photos."));
  fs.writeFileSync(paths.appleSync, JSON.stringify({ ok: false, db: "ok", photos: "denied", why: "x" }));
  r = await studioHealth(dir, { env: {}, now: NOW, home: path.dirname(dir), deps });
  assert.ok(r.issues.some((i) => /lost permission/.test(i)));
  fs.writeFileSync(paths.appleSync, JSON.stringify({ ok: false, db: "ok", photos: "ok", why: "no good photos of you were found yet" }));
  r = await studioHealth(dir, { env: {}, now: NOW, home: path.dirname(dir), deps });
  assert.ok(r.issues.includes("Apple Photos sync needs attention: no good photos of you were found yet"));
  fs.writeFileSync(paths.appleSync, JSON.stringify({ ok: true, db: "ok", photos: "ok", ready: 12 }));
  r = await studioHealth(dir, { env: {}, now: NOW, home: path.dirname(dir), deps });
  assert.ok(!r.issues.some((i) => /Apple Photos|Reels Photos/.test(i)));
});

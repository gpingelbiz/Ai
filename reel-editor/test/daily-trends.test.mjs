import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initStudio, loadStudio, readPosts } from "../src/content-studio.mjs";
import { runDaily, writeCopy } from "../src/daily.mjs";
import { PKG_ROOT } from "../src/util.mjs";

const now = new Date("2026-11-08T06:00:00Z");
const slot = { day: "2026-11-08", time: "18:00", format: "static" };
const reply = JSON.stringify({ slides: [{ role: "photo-caption", lines: ["Start with one useful check"] }], caption: "Start with one useful check." });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "daily-trends-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  initStudio(root, { brandFrom: path.join(PKG_ROOT, "examples/content-studio/brand"), config: {
    client: "Example", timezone: "UTC", slots: [{ time: slot.time, format: slot.format }], daysAhead: 0,
    publish: { mode: "off" }, sandcastles: true, ai: { broll: false }, filming: { enabled: false }, stories: { enabled: false },
  } });
  return loadStudio(root);
}

function saveTrends(studio, source, record) {
  const dir = path.join(studio.paths.state, "trends");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${source}.json`), JSON.stringify(record));
}

test("the writer uses fresh weekly trends without tools, including on retry", async (t) => {
  const studio = fixture(t);
  for (const pulled of [null, "2026-10-30", "2026-11-07"]) {
    if (pulled) saveTrends(studio, "sandcastles", { pulled, hooks: [{ pattern: "One change before a common task" }] });
    const prompts = [];
    await writeCopy(studio, slot, "Teach", { now, sandcastles: "Sandcastles", write: async (prompt, options) => {
      assert.deepEqual(options, { sandcastles: "" });
      prompts.push(prompt);
      return prompts.length === 1 ? "Try again" : reply;
    } });
    assert.equal(prompts.length, 2);
    for (const prompt of prompts) {
      if (pulled === "2026-11-07") assert.match(prompt, /Hook patterns: One change before a common task/);
      else assert.doesNotMatch(prompt, /Hook patterns:/);
    }
  }
});

test("carousel prompts use fresh Instagram lift and the number of distinct photos", async (t) => {
  const studio = fixture(t);
  const carousel = { ...slot, format: "carousel" };
  const photos = Array.from({ length: 4 }, (_, i) => ({ key: `photo-${i}`, moment: `moment-${i}` }));
  const repeatedMoment = [...photos.slice(0, 3), { ...photos[3], moment: photos[0].moment }];
  for (const [pulled, usable, role] of [["2026-11-07", photos, "dump"], ["2026-10-30", photos, "boxes"], ["2026-11-07", repeatedMoment, "article"]]) {
    saveTrends(studio, "instagram", { pulled, niche: { byLook: { photo: { lift: 2 }, text: { lift: 1 } }, byType: { "photo-dump": { lift: 3 } } } });
    const slides = role === "article"
      ? Array.from({ length: 5 }, () => ({ role, headline: "One useful check", body: "Read the note and compare it with the plan for the week. ".repeat(4) }))
      : Array.from({ length: 4 }, () => role === "dump" ? { role, caption: "One useful check" } : { role, lines: ["One useful check"] });
    await writeCopy(studio, carousel, "Teach", { now, pool: { usable }, write: async (prompt) => {
      assert.ok(prompt.includes(`Use role "${role}" on every slide`));
      return JSON.stringify({ slides, caption: "One useful check." });
    } });
  }
});

test("daily skips refresh in a dry run and makes posts after a refresh failure", async (t) => {
  const studio = fixture(t);
  const events = [];
  const pool = { usable: [], skipped: [] };
  let refreshArgs;
  const deps = {
    refreshTrends: async (loaded, options) => {
      events.push("refresh");
      refreshArgs = [loaded.paths.root, options.now];
      throw new Error("Trends unavailable");
    },
    photoPool: async () => { events.push("pool"); return pool; },
    writeCopy: (loaded, nextSlot, job, options) => {
      events.push("copy");
      assert.equal(options.pool, pool);
      return writeCopy(loaded, nextSlot, job, { ...options, write: async () => reply });
    },
    choosePhotos: async (_studio, _copy, options) => {
      events.push("choose");
      assert.equal(options.pool, pool);
      return { bySlide: [null], vetoed: [], pool };
    },
    renderSlides: async () => {
      const file = path.join(studio.paths.state, "slide.png");
      fs.writeFileSync(file, "image");
      return [file];
    },
    preflightSlides: async () => ({ verdict: "schedule", slides: [], photoHashes: [] }),
    gridCheck: async () => ({ verdict: "schedule", checks: [] }),
  };
  await runDaily(studio.paths.root, { now, noPublish: true, dryRun: true, deps });
  assert.deepEqual(events, []);
  const result = await runDaily(studio.paths.root, { now, noPublish: true, deps });
  assert.deepEqual(events, ["refresh", "pool", "copy", "choose"]);
  assert.deepEqual(refreshArgs, [studio.paths.root, now]);
  assert.deepEqual(result.made.map(({ status }) => status), ["made"]);
  assert.equal(readPosts(studio.paths).length, 1);
});

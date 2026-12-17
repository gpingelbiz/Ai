import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { studioPaths, withDefaults } from "../src/content-studio.mjs";
import { listPhotos, photoKey, readLedger } from "../src/photos.mjs";
import { normalizeSlideSpec } from "../src/slides.mjs";
import { runStories, storyPrompt, storySpec } from "../src/studio-extras.mjs";
import { writeJSON } from "../src/util.mjs";

const game = { type: "ab", question: "Which first?", left: "Read the note", right: "Open the door", action: "Reply with your pick" };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".test-story-frames-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = studioPaths(root);
  const config = withDefaults({ client: "Example", timezone: "UTC", stories: { enabled: true, slots: ["08:00"] } });
  return { paths, config, photos: paths.photos, guide: "Read the note. Open the door.", voice: "" };
}

test("stories use and mark an unused pool photo on alternate days", async (t) => {
  const studio = fixture(t);
  fs.mkdirSync(studio.photos);
  const file = path.join(studio.photos, "desk.jpg");
  fs.writeFileSync(file, "example photo");
  const [{ size, mtimeMs }] = listPhotos(studio.photos);
  const key = photoKey(file);
  writeJSON(studio.paths.checks, { [file]: { size, mtimeMs, key, report: { width: 1080, height: 1920, light: 0.5, sharp: 0.01 } } });
  let spec;
  const deps = {
    writeStory: async () => JSON.stringify(game),
    exportPhoto: async (source) => source,
    renderSlides: async (story, { outDir }) => {
      spec = normalizeSlideSpec(story);
      const frame = path.join(outDir, "frame.png");
      fs.writeFileSync(frame, "example frame");
      return [frame];
    },
    preflightSlides: async () => ({ verdict: "schedule", slides: [], photoHashes: [] }),
  };
  const run = async (day) => {
    const [result] = await runStories(studio, { now: new Date(`${day}T06:00:00Z`), noPublish: true, deps });
    assert.equal(result.status, "made", result.why);
    return result;
  };

  await run("2026-12-16");
  assert.equal(spec.slides[0].kind, "compare");
  assert.deepEqual(readLedger(studio.paths.used), {});

  const result = await run("2026-12-17");
  assert.equal(spec.width, 1080);
  assert.equal(spec.height, 1920);
  const [slide] = spec.slides;
  assert.equal(slide.kind, "boxes");
  assert.equal(slide.photo, file);
  assert.deepEqual(slide.lines, [game.question, `A ${game.left}`, `B ${game.right}`, game.action]);
  assert.deepEqual(readLedger(studio.paths.used)[key], { file, post: result.id, date: result.day, moment: `file:${key}` });

  await run("2026-12-19");
  assert.equal(spec.slides[0].kind, "compare");
});

test("storySpec keeps the compare and body layouts without a photo", () => {
  assert.equal(storySpec(game).slides[0].kind, "compare");
  assert.equal(storySpec({ ...game, type: "spot", excerpt: game.left }).slides[0].kind, "body");
});

test("storyPrompt lists topics only from fresh trends", (t) => {
  const studio = fixture(t);
  const slot = { day: "2026-12-17", time: "08:00" };
  const now = new Date("2026-12-17T06:00:00Z");
  const prompt = () => storyPrompt(studio, slot, [], { now });
  const file = path.join(studio.paths.state, "trends", "sandcastles.json");
  const trends = { status: "ok", topics: [{ topic: "Desk routines" }, { topic: "Paper notes" }] };
  assert.doesNotMatch(prompt(), /This week's topics/);
  writeJSON(file, { ...trends, pulled: "2026-12-16" });
  assert.match(prompt(), /^This week's topics: Desk routines; Paper notes$/m);
  writeJSON(file, { ...trends, pulled: "2026-12-08" });
  assert.doesNotMatch(prompt(), /This week's topics|Desk routines|Paper notes/);
});

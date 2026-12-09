import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { postInput, tiktokTitle, needsJpeg } from "../src/studio-metricool.mjs";
import { jpegCopies } from "../src/studio-host.mjs";

const base = { blogId: "1", day: "2026-12-10", time: "09:00", tz: "UTC", text: "Line one - with a dash\nSecond line", media: ["https://h/1.jpg"] };
const info = (o) => JSON.parse(postInput({ ...base, ...o }).info);
// A 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("image posts with tiktok carry title, privacyOption, photoCoverIndex and autoAddMusic", () => {
  for (const kind of ["carousel", "static"]) {
    const t = info({ kind, networks: ["instagram", "tiktok"] }).tiktokData;
    assert.equal(t.title, "Line one with a dash");
    assert.equal(t.privacyOption, "PUBLIC_TO_EVERYONE");
    assert.equal(t.photoCoverIndex, 0);
    assert.equal(t.autoAddMusic, true);
  }
});

test("tiktok title is the first line, no dashes, 90 characters or fewer", () => {
  assert.equal(tiktokTitle("x".repeat(200)).length, 90);
  assert.equal(tiktokTitle("\n\nA — B – C-D\nnext"), "A B C D");
  assert.equal(tiktokTitle("", "Hook - fallback"), "Hook fallback");
});

test("needsJpeg is true only for image posts that include tiktok", () => {
  assert.equal(needsJpeg({ kind: "carousel", networks: ["instagram", "tiktok"] }), true);
  assert.equal(needsJpeg({ kind: "static", networks: ["tiktok"] }), true);
  assert.equal(needsJpeg({ kind: "carousel", networks: ["instagram", "facebook"] }), false);
  assert.equal(needsJpeg({ kind: "reel", networks: ["tiktok"] }), false);
  assert.equal(needsJpeg({ kind: "story", networks: ["tiktok"] }), false);
});

test("postInput for reels, stories and IG-only posts is unchanged", () => {
  assert.deepEqual(info({ kind: "reel", networks: ["instagram", "tiktok"], ai: true }).tiktokData, { isAigc: true });
  const story = info({ kind: "story", networks: ["instagram", "tiktok"] });
  assert.equal(story.tiktokData, undefined);
  assert.deepEqual(story.providers, [{ network: "instagram" }]);
  const ig = info({ kind: "carousel", networks: ["instagram"] });
  assert.equal(ig.tiktokData, undefined);
  assert.deepEqual(Object.keys(ig).sort(), ["autoPublish", "descendants", "draft", "firstCommentText", "hasNotReadNotes", "instagramData", "media", "mediaAltText", "providers", "publicationDate", "shortener", "smartLinkData", "text"]);
});

test("jpegCopies turns PNGs into .jpg files and leaves other files alone", { skip: process.platform !== "darwin" && spawnSync("ffmpeg", ["-version"]).status !== 0 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jpeg-test-"));
  const png = path.join(dir, "slide.png"), mp4 = path.join(dir, "v.mp4");
  fs.writeFileSync(png, PNG); fs.writeFileSync(mp4, "x");
  const { files, cleanup } = jpegCopies([png, mp4]);
  try {
    assert.match(files[0], /\.jpg$/);
    assert.equal(files[1], mp4);
    assert.deepEqual([...fs.readFileSync(files[0]).subarray(0, 3)], [0xff, 0xd8, 0xff]);
  } finally { cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
  assert.equal(fs.existsSync(files[0]), false, "cleanup removes the copies");
});

test("jpegCopies falls back to ffmpeg when sips fails", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jpeg-test-"));
  const png = path.join(dir, "slide.png"); fs.writeFileSync(png, PNG);
  const calls = [];
  const run = (cmd, args) => { calls.push(cmd); if (cmd === "sips") return { status: 1 }; fs.writeFileSync(args[args.length - 1], "jpg"); return { status: 0 }; };
  const { files, cleanup } = jpegCopies([png], { run });
  try { assert.match(files[0], /\.jpg$/); assert.equal(calls.at(-1), "ffmpeg"); }
  finally { cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("jpegCopies throws a clear error when no tool can convert", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jpeg-test-"));
  const png = path.join(dir, "slide.png"); fs.writeFileSync(png, PNG);
  assert.throws(() => jpegCopies([png], { run: () => ({ status: 1 }) }), /could not make a JPEG copy/);
  fs.rmSync(dir, { recursive: true, force: true });
});

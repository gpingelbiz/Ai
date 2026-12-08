import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { burnedVerdict, captionBandTexts, detect } from "../src/content-test/burned.mjs";

const frames = [3, 6, 9, 12, 15, 18].map((t) => ({ t, texts: ["Wait, CAFÉ!", "we"] }));
const matchingWords = [
  { word: "cafe\u0301", start: 1, end: 1.5 },
  { word: "café", start: 7.5, end: 8 },
  { word: "Café?", start: 8.5, end: 9.5 },
];

test("burned captions need three distinct matching frames out of six", () => {
  assert.deepEqual(burnedVerdict(frames, matchingWords), { burned: true, matches: 3 });
  assert.deepEqual(burnedVerdict(frames, matchingWords.slice(1)), { burned: false, matches: 2 });
  assert.deepEqual(burnedVerdict(frames, [
    { word: "cafés", start: 3, end: 3.5 },
    { word: "café", start: 20, end: 21 },
    { word: "we", start: 9, end: 9.5 },
  ]), { burned: false, matches: 0 });
});

test("Vision text is kept by box center, including both caption band boundaries", () => {
  const lines = [
    { text: "too high", box: { y: 0.2, h: 0.08 } },
    { text: "top edge", box: { y: 0.2, h: 0.1 } },
    { text: "middle", box: { y: 0.4, h: 0.1 } },
    { text: "bottom edge", box: { y: 0.75, h: 0.2 } },
    { text: "too low", box: { y: 0.84, h: 0.04 } },
    { text: "no box" },
  ];
  assert.deepEqual(captionBandTexts(lines), ["top edge", "middle", "bottom edge"]);
});

test("detect seeks six frames with runtime tools and reads the native Vision response", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "content-test-burned-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "_source"));
  fs.mkdirSync(path.join(dir, "transcripts"));
  const file = path.join(dir, "_source", "coach.MOV");
  const runtime = path.join(dir, "runtime");
  const binary = path.join(dir, "native", "ocr");
  fs.writeFileSync(file, "fake video");
  fs.writeFileSync(path.join(dir, "_source", "notes.txt"), "not a video");
  fs.writeFileSync(path.join(dir, "transcripts", "coach.json"), JSON.stringify({ words: [15, 29, 43, 57, 71, 85]
    .map((start) => ({ text: "grounded", start, end: start + 0.3 })) }));
  const seeks = [];
  let toolLoads = 0, scans = 0;
  await detect({ dir, env: { REEL_RUNTIME: runtime } }, {
    nativeTool: async (name) => { assert.equal(name, "ocr"); toolLoads++; return binary; },
    run: async (command, args, options) => {
      assert.equal(options.cwd, dir);
      if (command === path.join(runtime, "bin", "ffprobe")) {
        assert.equal(args.at(-1), file);
        return { out: '{"format":{"duration":"100"}}' };
      }
      if (command === path.join(runtime, "bin", "ffmpeg")) {
        assert.equal(args[args.indexOf("-i") + 1], file);
        seeks.push(Number(args[args.indexOf("-ss") + 1]));
        fs.writeFileSync(args.at(-1), "frame");
        return {};
      }
      assert.equal(command, binary);
      assert.equal(fs.readFileSync(args[0], "utf8"), "frame");
      const y = scans++ < 3 ? 0.58 : 0.07;
      return { out: JSON.stringify({ width: 1080, height: 1920, lines: [
        { text: "GROUNDED!", box: { x: 0.1, y, w: 0.6, h: 0.04 } },
      ], faces: [] }) };
    },
  });
  assert.equal(toolLoads, 1);
  assert.deepEqual(seeks, [15, 29, 43, 57, 71, 85]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "detect.json"), "utf8")), { clips: { coach: {
    burned: true, matches: 3, frames: seeks.map((t, i) => ({ t, texts: i < 3 ? ["GROUNDED!"] : [] })),
  } } });
  assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith(".burned-")));
});

test("OCR failure leaves caption detection unknown and does not stop the next clip", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "content-test-burned-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "_source"));
  fs.mkdirSync(path.join(dir, "transcripts"));
  for (const name of ["first", "second"]) {
    fs.writeFileSync(path.join(dir, "_source", `${name}.mp4`), "fake video");
    fs.writeFileSync(path.join(dir, "transcripts", `${name}.json`), '{"words":[]}');
  }
  const reason = "The picture text reader is missing";
  const logs = [];
  let scans = 0;
  const result = await detect({ dir, env: {}, log: (message) => logs.push(message) }, {
    probe: async () => ({ duration: 20 }),
    run: async (cmd, args) => {
      assert.equal(path.basename(cmd), "ffmpeg");
      fs.writeFileSync(args.at(-1), path.basename(args[args.indexOf("-i") + 1]));
      return { code: 0 };
    },
    ocr: async (image) => {
      scans++;
      if (fs.readFileSync(image, "utf8") === "first.mp4") throw new Error(reason);
      return { lines: [] };
    },
  });
  assert.equal(scans, 7);
  assert.deepEqual(result.clips.first, { burned: null, reason });
  assert.equal(result.clips.second.burned, false);
  assert.equal(result.clips.second.frames.length, 6);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "detect.json"), "utf8")), result);
  assert.match(logs[0], /could not check for existing captions/);
  assert.ok(!fs.readdirSync(dir).some((name) => name.startsWith(".burned-")));
});

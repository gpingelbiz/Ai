import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { speakerFollowStep, quietZoomsDuring } from "../src/edit/speaker-follow.mjs";
import { speakingFaces, trackFaces } from "../src/speakers.mjs";

// Two faces on a wide shot, 60 s at 0.25 s. The left one talks first 0-30 s, the right one 30-60 s: lip motion is
// a fast wobble while that person talks and a flat line otherwise.
const talk = (t, from, to) => (t >= from && t < to ? 0.2 + 0.15 * Math.sin(t * 40) : 0.2);
const scan = (second = "talks") => ({
  width: 1920, height: 1080,
  frames: Array.from({ length: 240 }, (_, i) => {
    const t = i * 0.25;
    return { t, faces: [
      { x: 0.15, y: 0.3, w: 0.1, h: 0.2, mouth: talk(t, 0, second === "talks" ? 30 : 60) },
      { x: 0.7, y: 0.3, w: 0.1, h: 0.2, mouth: second === "talks" ? talk(t, 30, 60) : 0.2 },
    ] };
  }),
});
const words = Array.from({ length: 120 }, (_, i) => ({ text: `w${i}`, start: i * 0.5, end: i * 0.5 + 0.4 }));
const wide = { width: 1920, height: 1080, duration: 60 };
const portraitMeta = { width: 1080, height: 1920, duration: 60 };

function setup(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speaker-follow-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const videoSrc = path.join(dir, "clean.mp4");
  fs.writeFileSync(videoSrc, "x");
  const calls = { scan: 0, reframe: 0 };
  const plan = { segments: [{ start: 0, end: 30, mode: "single", a: 0 }, { start: 30, end: 40, mode: "split", a: 0, b: 1 }, { start: 40, end: 60, mode: "single", a: 1 }], tracks: 2 };
  const svc = {
    scanFaces: async () => { calls.scan++; return over.scan || scan(); },
    reframeClip: async (src, out) => { calls.reframe++; if (over.throws) throw new Error("ffmpeg exploded\nmore"); fs.writeFileSync(out, "p"); return { out, plan }; },
    probe: async () => portraitMeta,
  };
  const input = path.join(dir, "take.mp4");
  fs.writeFileSync(input, "the original recording");
  const args = { input, cuts: { segments: [{ start: 0, end: 60 }] }, cleanMeta: over.meta || wide, cleanWords: words, duration: 60, opts: over.opts || {}, preset: { canvas: "auto", render: { fps: 30 }, ...(over.preset || {}) }, svc, videoSrc, workDir: dir };
  return { args, calls, videoSrc, dir };
}

const capture = async (fn) => {
  const lines = [], orig = [console.log, console.warn];
  console.log = (...a) => lines.push(a.join(" ")); console.warn = (...a) => lines.push(a.join(" "));
  try { return { r: await fn(), lines }; } finally { [console.log, console.warn] = orig; }
};

test("wide shot, two people who both talk: reframed, portrait becomes the source, splits reported, line logged", async (t) => {
  const { args, calls, dir } = setup(t);
  const { r, lines } = await capture(() => speakerFollowStep(args));
  assert.equal(calls.reframe, 1);
  assert.equal(r.speakerFollowed, true);
  assert.equal(r.videoSrc, path.join(dir, "speaker-follow", "source-portrait.mp4"));
  assert.equal(r.cleanMeta.height, 1920);
  assert.deepEqual(r.speakerSplits, [[30, 40]]);
  assert.ok(lines.some((l) => /speaker framing: 2 faces, 3 segments, 0 speaker cuts, 1 split/.test(l)), lines.join("|"));
});

test("a second run reuses the cache; --force rebuilds", async (t) => {
  const { args, calls } = setup(t);
  await capture(() => speakerFollowStep(args));
  const { r, lines } = await capture(() => speakerFollowStep(args));
  assert.equal(calls.scan, 1); assert.equal(calls.reframe, 1);
  assert.equal(r.speakerFollowed, true);
  assert.ok(lines.some((l) => /\(cached\)/.test(l)));
  await capture(() => speakerFollowStep({ ...args, opts: { force: true } }));
  assert.equal(calls.reframe, 2);
});

test("cache keys on content: clean.mp4 rewritten between runs still hits; a changed word or cut rebuilds", async (t) => {
  const { args, calls, videoSrc } = setup(t);
  await capture(() => speakerFollowStep(args));
  fs.writeFileSync(videoSrc, "clean.mp4 written again with a new mtime");
  fs.utimesSync(videoSrc, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  await capture(() => speakerFollowStep(args));
  assert.equal(calls.scan, 1); assert.equal(calls.reframe, 1);
  const edited = words.map((w, i) => (i === 7 ? { ...w, text: "changed" } : w));
  await capture(() => speakerFollowStep({ ...args, cleanWords: edited }));
  assert.equal(calls.reframe, 2, "a changed word rebuilds");
  const retimed = words.map((w, i) => (i === 7 ? { ...w, start: w.start + 0.1 } : w));
  await capture(() => speakerFollowStep({ ...args, cleanWords: retimed }));
  assert.equal(calls.reframe, 3, "a changed word time rebuilds");
  await capture(() => speakerFollowStep({ ...args, cuts: { segments: [{ start: 0, end: 30 }, { start: 31, end: 60 }] } }));
  assert.equal(calls.reframe, 4, "a changed cut rebuilds");
  await capture(() => speakerFollowStep({ ...args, preset: { ...args.preset, render: { fps: 24 } } }));
  assert.equal(calls.reframe, 5, "a changed layout setting rebuilds");
  fs.appendFileSync(args.input, " edited");
  await capture(() => speakerFollowStep(args));
  assert.equal(calls.reframe, 6, "a changed source rebuilds");
});

test("skips worth knowing about say so; portrait sources and landscape canvases stay silent", async (t) => {
  const one = setup(t, { scan: scan("silent") });
  const a = await capture(() => speakerFollowStep(one.args));
  assert.ok(a.lines.some((l) => /speaker framing: off \(one speaker/.test(l)), a.lines.join("|"));
  const again = await capture(() => speakerFollowStep(one.args));
  assert.ok(again.lines.some((l) => /speaker framing: off \(one speaker.*cached/.test(l)));
  const none = setup(t, { scan: { frames: [] } });
  assert.ok((await capture(() => speakerFollowStep(none.args))).lines.some((l) => /speaker framing: off \(no faces\)/.test(l)));
  for (const over of [{ meta: portraitMeta }, { preset: { canvas: "landscape" } }, { opts: { noLayout: true } }]) {
    const s = setup(t, over);
    assert.deepEqual((await capture(() => speakerFollowStep(s.args))).lines, [], JSON.stringify(over));
  }
});

test("the B-roll and Runway B-roll watcher routes go through runEdit with a canvas the step accepts", async () => {
  const sh = fs.readFileSync(new URL("../scripts/watch-reel.sh", import.meta.url), "utf8");
  assert.match(sh, /EDIT_CMD=edit\n/);
  assert.match(sh, /reel "\$EDIT_CMD" "\$FILE"/);
  assert.match(sh, /EDIT_CMD=stitch/);
  assert.match(sh, /\n  broll\) flags\+=\(--broll-engine/);
  assert.match(sh, /--preset pingel-runway/);
  const { loadPreset } = await import("../src/presets.mjs");
  for (const name of ["pingel-brand", "pingel-runway"]) assert.equal(loadPreset(name).canvas, "auto", name);
  // The edit command hands the options straight to runEdit, where the step runs for every preset that is not landscape.
  const cli = fs.readFileSync(new URL("../src/cli.mjs", import.meta.url), "utf8");
  assert.match(cli, /\(deps\.runEdit \|\| runEdit\)\(positionals\[0\], editOpts\)/);
});

test("one talker and a second face that never speaks: not used (and the verdict is cached)", async (t) => {
  const { args, calls } = setup(t, { scan: scan("silent") });
  const { r } = await capture(() => speakerFollowStep(args));
  assert.equal(r.speakerFollowed, false);
  assert.equal(r.videoSrc, args.videoSrc);
  assert.equal(calls.reframe, 0);
  await capture(() => speakerFollowStep(args));
  assert.equal(calls.scan, 1, "the no verdict is remembered");
});

test("speakingFaces needs two faces with real turns", () => {
  const tracks = trackFaces(scan().frames);
  assert.equal(speakingFaces(tracks, words, { duration: 60 }).speakers.length, 2);
  assert.equal(speakingFaces(trackFaces(scan("silent").frames), words, { duration: 60 }).speakers.length, 1);
  assert.equal(speakingFaces(tracks.slice(0, 1), words, { duration: 60 }).speakers.length, 0);
});

test("portrait source, landscape preset, --no-layout, stitched scenes, no faces: footage untouched, no scan", async (t) => {
  for (const over of [{ meta: portraitMeta }, { preset: { canvas: "landscape" } }, { opts: { noLayout: true } }, { opts: { layout: false } }, { opts: { scenes: "x.json" } }]) {
    const { args, calls } = setup(t, over);
    const { r } = await capture(() => speakerFollowStep(args));
    assert.equal(r.speakerFollowed, false, JSON.stringify(over));
    assert.equal(r.videoSrc, args.videoSrc);
    assert.equal(calls.scan, 0);
  }
  const { args, calls } = setup(t, { scan: { frames: [] } });
  const { r } = await capture(() => speakerFollowStep(args));
  assert.equal(r.speakerFollowed, false);
  assert.equal(calls.reframe, 0);
});

test("reframe throws: warns and falls back to the footage as shot", async (t) => {
  const { args } = setup(t, { throws: true });
  const { r, lines } = await capture(() => speakerFollowStep(args));
  assert.equal(r.speakerFollowed, false);
  assert.equal(r.videoSrc, args.videoSrc);
  assert.ok(lines.some((l) => /speaker framing failed \(ffmpeg exploded\)/.test(l)));
});

test("split spans: punch-ins and jump cuts inside go, a held zoom is released at the split, others stay", () => {
  const zooms = [
    { t: 5, scale: 1.14, snap: 0.12 }, { t: 9, scale: 1, snap: 0.3 },
    { t: 25, scale: 1.2, snap: 0.12 }, { t: 33, scale: 1, snap: 0.3 }, // held into the split at 30-40
    { t: 34, scale: 1.1, cut: true, snap: 0 }, { t: 38, scale: 1, cut: true, snap: 0 },
    { t: 45, scale: 1.14, snap: 0.12 }, { t: 49, scale: 1, snap: 0.3 },
  ];
  const out = quietZoomsDuring(zooms, [[30, 40]]);
  assert.ok(!out.some((z) => z.t > 29.7 && z.t <= 40 && z.scale > 1), "no punch-in inside the split");
  assert.ok(!out.some((z) => z.cut && z.t >= 30 && z.t <= 40));
  assert.deepEqual(out.filter((z) => z.t > 29 && z.t < 31).map((z) => [z.t, z.scale]), [[29.7, 1]]);
  assert.ok(out.some((z) => z.t === 5) && out.some((z) => z.t === 45), "zooms outside the split are kept");
  assert.deepEqual(quietZoomsDuring(zooms, []), zooms);
});

// The whole edit: the step sits between clean footage and captions, and the rest of the edit works on the portrait.
import { runEdit } from "../src/pipeline.mjs";
const SPOKEN = "Most coaches set their win bar way too high. So they never feel the win. Pick one number you can hit this week and hit it.";
const spoken = SPOKEN.split(" ").map((text, i) => ({ text, start: 0.5 + i * 3 * 0.32, end: 0.5 + i * 3 * 0.32 + 0.26, prob: 0.99 }));
const edit = (t, over = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sfe-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, "take.mp4");
  fs.writeFileSync(input, "not a video");
  const seen = { detect: [] };
  const twoFaces = (times) => ({ frames: times.map((t) => ({ t, faces: [{ x: 0.1, y: 0.4, w: 0.2, h: 0.12 }, { x: 0.7, y: 0.4, w: 0.2, h: 0.12 }] })) });
  const deps = {
    probe: async (f) => (f.includes("/speaker-follow/") ? { duration: 20, width: 1080, height: 1920, fps: 30, hasAudio: true, rotation: 0, hdr: false } : { duration: 20, width: 1920, height: 1080, fps: 30, hasAudio: true, rotation: 0, hdr: false }),
    transcribe: async (i, { out }) => { fs.writeFileSync(out, JSON.stringify({ engine: "elevenlabs", words: spoken })); return spoken; },
    audioEnvelope: async () => ({ step: 0.02, db: [] }), fixWords: async ({ words: w }) => ({ words: w, edits: [] }), hasAlignment: () => false,
    toneMapToSdr: async () => false, studioVoice: async () => null, applyCuts: async (i, segs, out) => { fs.writeFileSync(out, "c"); }, detectMirrored: async () => false,
    detectFaces: async (v, times) => { seen.detect.push(v); return twoFaces(times); }, makeCutout: async () => null, makeCutoutBroll: async ({ broll }) => ({ broll, events: [] }),
    makePopoutSlams: async ({ slams }) => ({ slams, events: [] }), makePremise: async () => null, makeTimeLabels: async () => [], makeStructure: async () => null,
    makeProGraphics: async () => [], makeGraphics: async () => [], makeEvidence: async () => [], makeBroll: async () => [],
    askHook: async () => ({ hook: "Your win bar is set too high" }), restyleBold: async (plan) => ({ plan }), composeProject: (plan, d) => fs.mkdirSync(d, { recursive: true }),
    chooseMoods: async () => ({ moods: [], none: true }), measureProLoudness: async () => ({ input_i: "-16" }), measureSfxFile: () => ({ peak: 0 }), run: async () => ({ out: "", err: "" }),
    hearWindows: async () => ({ words: [], packed: [], duration: 0, engine: "faster-whisper", seconds: 0 }),
    speakerTimeline: async () => null,
    scanFaces: async () => ({ width: 1920, height: 1080, frames: Array.from({ length: 80 }, (_, i) => ({ t: i * 0.25, faces: [{ x: 0.15, y: 0.3, w: 0.1, h: 0.2, mouth: talk(i * 0.25, 0, 10) }, { x: 0.7, y: 0.3, w: 0.1, h: 0.2, mouth: talk(i * 0.25, 10, 20) }] })) }),
    reframeClip: async (src, out) => { if (over.throws) throw new Error("no encoder"); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, "p"); return { out, plan: { tracks: 2, segments: [{ start: 0, end: 10, mode: "single", a: 0 }, { start: 10, end: 20, mode: "single", a: 1 }] } }; },
  };
  return { dir, input, seen, run: (opts = {}) => capture(() => runEdit(input, { preset: "pingel-brand", out: path.join(dir, "work"), noRender: true, noVerify: true, ...opts }, deps)) };
};

test("whole edit: wide two-person shot runs the rest of the edit on the portrait source, no group framing", async (t) => {
  const e = edit(t);
  const { r, lines } = await e.run();
  assert.ok(lines.some((l) => /speaker framing: 2 faces/.test(l)), lines.join("\n"));
  assert.ok(e.seen.detect.length && e.seen.detect.every((v) => v.includes("/speaker-follow/")), "face detection ran on the portrait: " + e.seen.detect);
  assert.ok(!lines.some((l) => /framing: 2 people/.test(l)), "no group framing on the portrait source");
  assert.ok(r.plan.captions.length);
});

test("whole edit: the reframe fails, the edit still completes on the original footage", async (t) => {
  const e = edit(t, { throws: true });
  const { r, lines } = await e.run();
  assert.ok(lines.some((l) => /speaker framing failed \(no encoder\)/.test(l)));
  assert.ok(e.seen.detect.every((v) => !v.includes("/speaker-follow/")));
  assert.ok(r.plan.captions.length);
});

test("whole edit: --no-layout leaves the wide shot alone", async (t) => {
  const e = edit(t);
  const { lines } = await e.run({ noLayout: true });
  assert.ok(!lines.some((l) => /speaker framing/.test(l)));
  assert.ok(e.seen.detect.every((v) => !v.includes("/speaker-follow/")));
});

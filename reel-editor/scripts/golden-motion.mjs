#!/usr/bin/env node
// Moving-footage release test (GitHub scan 2026-11-28, pick 3). The six golden frames (golden.mjs) are software
// snapshots on still footage with sounds off; a real reel is moving footage rendered to MP4 with the GPU path, a card
// that animates in and a sound on its entrance. This renders the golden composition that way, over footage that
// changes every frame and with a card sound, and checks what a renderer bump can break without a still showing it:
//   - the file: 10 s, 300 frames at 30 fps, with audio;
//   - the footage moves (a frozen or dropped video track shows up as two equal frames);
//   - the card animates in (its entrance frame differs from the settled one);
//   - the cue lands on its frame (the sound's onset within 2 frames of the card's entrance);
//   - four frames match stored ones within a video-encode tolerance.
//   node scripts/golden-motion.mjs            compare against test/golden-motion/*.png (exit 1 on a failure)
//   node scripts/golden-motion.mjs --update   write new frames after an intended look change
//   node scripts/golden-motion.mjs --capture fast|screenshot|software --time   the capture-mode side test
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { composeProject } from "../src/compose.mjs";
import { run, PKG_ROOT, isMain } from "../src/util.mjs";
import { hyperframesBin, renderEnv } from "../src/render.mjs";
import { fixturePlan } from "./golden.mjs";

export const MOTION_FRAMES = [
  { at: 1.5, what: "hook and the first caption over moving footage" },
  { at: 4.95, what: "headline card entering" },
  { at: 5.6, what: "headline card settled" },
  { at: 8.75, what: "slam word and the jump cut" },
];
export const CUE = { at: 4.9, src: "assets/sfx/card.wav" };
export const MOTION_RULES = Object.freeze({ fps: 30, duration: 10, threshold: 0.15, maxDiff: 0.02, moving: 0.01, movingLevels: 2, cueFrames: 2 });
const DIR = path.join(PKG_ROOT, "test", "golden-motion");
const SIZE = { w: 540, h: 960 };
const CAPTURE = {
  fast: { flags: [], env: {} },
  screenshot: { flags: ["--no-experimental-fast-capture"], env: {} },
  software: { flags: ["--no-browser-gpu"], env: { PRODUCER_BROWSER_GPU_MODE: "software" } },
};

/** The golden fixture with a card sound on the headline card's entrance (the composer copies assets/sfx). */
export function motionPlan(footage) {
  const plan = fixturePlan(footage);
  plan.audio = { tracks: [{ id: "sfx-cue", eventId: "golden-cue", src: CUE.src, start: CUE.at, duration: 0.2946, volume: 0.9, track: 9 }] };
  plan.video.hasAudio = false;
  return plan;
}

/** Footage that changes every frame from a fixed formula: the same pixels on every run, never two frames alike. */
export function movingFootageArgs(out, { duration = MOTION_RULES.duration, fps = MOTION_RULES.fps } = {}) {
  return ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=0x2b3440:s=1080x1920:d=${duration}:r=${fps},format=rgb24,geq=r='40+X/14+40*sin(T*1.7)':g='48+Y/34+30*sin(T*1.1)':b='60+X/30+Y/90+T*6'`, "-c:v", "libx264", "-pix_fmt", "yuv420p", out];
}

export function renderArgs(projectDir, output, { capture = "fast", platform = process.platform } = {}) {
  return ["render", projectDir, "-o", output, "-q", "looks", "-f", String(MOTION_RULES.fps), "--format", "mp4", ...(platform === "darwin" ? ["--gpu"] : []), ...(CAPTURE[capture]?.flags || [])];
}

/** The first audio onset after `from` s: 8 kHz mono samples, the first 5 ms window louder than -30 dBFS. */
export function onsetAt(samples, rate, { from = 0, floorDb = -30 } = {}) {
  const win = Math.round(rate * 0.005), floor = 32768 * 10 ** (floorDb / 20);
  for (let i = Math.floor(from * rate); i + win <= samples.length; i += win) {
    let peak = 0;
    for (let j = i; j < i + win; j++) peak = Math.max(peak, Math.abs(samples[j]));
    if (peak >= floor) return i / rate;
  }
  return null;
}

/** Mean absolute difference per channel (0-255) between two PNG files: motion too smooth for a perceptual diff. */
export function meanDiff(a, b) {
  const pa = PNG.sync.read(fs.readFileSync(a)), pb = PNG.sync.read(fs.readFileSync(b));
  if (pa.width !== pb.width || pa.height !== pb.height) return 255;
  let sum = 0, n = 0;
  for (let i = 0; i < pa.data.length; i += 4) { sum += Math.abs(pa.data[i] - pb.data[i]) + Math.abs(pa.data[i + 1] - pb.data[i + 1]) + Math.abs(pa.data[i + 2] - pb.data[i + 2]); n += 3; }
  return sum / n;
}

/** Share of differing pixels between two PNG files (pixelmatch, ISC). */
export function diffShare(a, b, threshold = MOTION_RULES.threshold) {
  const pa = PNG.sync.read(fs.readFileSync(a)), pb = PNG.sync.read(fs.readFileSync(b));
  if (pa.width !== pb.width || pa.height !== pb.height) return 1;
  return pixelmatch(pa.data, pb.data, null, pa.width, pa.height, { threshold }) / (pa.width * pa.height);
}

async function frameAt(video, at, out) {
  await run("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(at), "-i", video, "-frames:v", "1", "-vf", `scale=${SIZE.w}:${SIZE.h}:flags=area`, out]);
  return out;
}

export async function goldenMotion({ update = false, capture = "fast", keep = null } = {}) {
  const tmp = keep ? (fs.mkdirSync(keep, { recursive: true }), keep) : fs.mkdtempSync(path.join(os.tmpdir(), "reel-golden-motion-"));
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const footage = path.join(tmp, "footage.mp4");
    await run("ffmpeg", movingFootageArgs(footage));
    const projectDir = path.join(tmp, "project");
    composeProject(motionPlan(footage), projectDir);
    const video = path.join(tmp, "motion.mp4");
    const bin = hyperframesBin();
    const t0 = Date.now();
    await run(bin[0], [...bin.slice(1), ...renderArgs(projectDir, video, { capture })], { capture: true, env: { ...renderEnv(), ...(CAPTURE[capture]?.env || {}) } });
    const seconds = (Date.now() - t0) / 1000;
    // The file.
    const { out: probe } = await run("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=codec_type,nb_read_frames,r_frame_rate:format=duration", "-of", "json", video], { capture: true });
    const p = JSON.parse(probe), v = p.streams.find((s) => s.codec_type === "video"), duration = Number(p.format.duration);
    check("length", Math.abs(duration - MOTION_RULES.duration) <= 1 / MOTION_RULES.fps + 0.03, `${duration.toFixed(3)} s`);
    check("frames", Number(v?.nb_read_frames) === MOTION_RULES.duration * MOTION_RULES.fps, `${v?.nb_read_frames} frames at ${v?.r_frame_rate}`);
    check("audio", p.streams.some((s) => s.codec_type === "audio"), "an audio track");
    // Motion: footage between two caption-free moments, the card between entering and settled.
    const f = (at, name) => frameAt(video, at, path.join(tmp, `${name}.png`));
    const moving = meanDiff(await f(2.05, "move-a"), await f(2.25, "move-b"));
    check("footage moves", moving >= MOTION_RULES.movingLevels, `pixels change by ${moving.toFixed(1)} levels on average in 0.2 s`);
    const card = diffShare(await f(4.95, "card-in"), await f(5.6, "card-set"), 0.05);
    check("card animates", card >= MOTION_RULES.moving, `${(card * 100).toFixed(2)}% of pixels change from entering to settled`);
    // The cue: 8 kHz mono PCM, first onset after 4.5 s.
    const pcm = path.join(tmp, "audio.raw");
    await run("ffmpeg", ["-y", "-loglevel", "error", "-i", video, "-ac", "1", "-ar", "8000", "-f", "s16le", pcm]);
    const buf = fs.readFileSync(pcm), samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
    const onset = onsetAt(samples, 8000, { from: CUE.at - 0.4 });
    check("cue on its frame", onset != null && Math.abs(onset - CUE.at) <= MOTION_RULES.cueFrames / MOTION_RULES.fps, onset == null ? "no sound found" : `onset at ${onset.toFixed(3)} s for ${CUE.at} s`);
    // Stored frames.
    fs.mkdirSync(DIR, { recursive: true });
    for (const [i, m] of MOTION_FRAMES.entries()) {
      const name = `motion-${String(i + 1).padStart(2, "0")}.png`, got = await f(m.at, `got-${i}`), want = path.join(DIR, name);
      if (update) { fs.copyFileSync(got, want); check(`frame ${name}`, true, `written (${m.what})`); continue; }
      if (!fs.existsSync(want)) { check(`frame ${name}`, false, "no stored frame; run with --update after reviewing the look"); continue; }
      const share = diffShare(want, got);
      if (share > MOTION_RULES.maxDiff) { fs.mkdirSync(path.join(DIR, "diff"), { recursive: true }); fs.copyFileSync(got, path.join(DIR, "diff", name.replace(".png", "-now.png"))); }
      check(`frame ${name}`, share <= MOTION_RULES.maxDiff, `${(share * 100).toFixed(2)}% of pixels differ (${m.what})`);
    }
    return { ok: checks.every((c) => c.ok), checks, seconds, capture };
  } finally {
    if (!keep) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
  const capture = arg("--capture") || "fast";
  if (!CAPTURE[capture]) { console.error(`--capture is one of ${Object.keys(CAPTURE).join(", ")}`); process.exit(2); }
  const res = await goldenMotion({ update: process.argv.includes("--update"), capture, keep: arg("--keep") });
  for (const c of res.checks) console.log(`${c.ok ? "ok      " : "FAILED  "} ${c.name}: ${c.detail}`);
  if (process.argv.includes("--time")) console.log(`render: ${res.seconds.toFixed(1)} s with ${capture} capture`);
  console.log(res.ok ? "motion: same" : "motion: FAILED");
  if (!res.ok) process.exit(1);
}

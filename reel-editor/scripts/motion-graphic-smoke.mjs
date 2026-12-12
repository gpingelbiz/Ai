#!/usr/bin/env node
// Renders the known good sample motion graphic twice at 2.0 s and prints the numbers a graphic is held to.
//   node scripts/motion-graphic-smoke.mjs <outDir>
// Prints one line: RESULT {"width":..,"height":..,"fps":..,"duration":..,"mean":..,"movingShare":..,"sameFrame":true|false}
import fs from "node:fs";
import path from "node:path";
import { renderMotionGraphic, graphicMotion, SAMPLE_MOTION_REPLY } from "../src/broll-motion.mjs";
import { run, ensureDir, r3 } from "../src/util.mjs";

if (!process.argv[2]) { console.error("usage: node scripts/motion-graphic-smoke.mjs <outDir>"); process.exit(1); }
const out = path.resolve(process.argv[2]);
const DURATION = 2.0;

const files = [];
for (const name of ["first", "second"]) {
  const dir = ensureDir(path.join(out, name));
  files.push(await renderMotionGraphic({ reply: SAMPLE_MOTION_REPLY, dir, duration: DURATION }));
}

const probe = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate:format=duration", "-of", "json", files[0]], { capture: true });
const info = JSON.parse(probe.out);
const [num, den] = String(info.streams[0].r_frame_rate).split("/").map(Number);
const motion = await graphicMotion(files[0], DURATION, { dir: out });

// The same instant from both renders must decode to the same picture.
const frameAt = async (file, name) => {
  const raw = path.join(out, `${name}.gray`);
  await run("ffmpeg", ["-y", "-loglevel", "error", "-ss", "1.0", "-i", file, "-frames:v", "1", "-vf", "scale=270:480,format=gray", "-f", "rawvideo", raw], { quiet: true });
  return fs.readFileSync(raw);
};
const [a, b] = [await frameAt(files[0], "first-1s"), await frameAt(files[1], "second-1s")];
let diff = 0;
for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);

console.log(`RESULT ${JSON.stringify({
  width: Number(info.streams[0].width), height: Number(info.streams[0].height), fps: r3(num / den), duration: r3(Number(info.format.duration)),
  mean: r3(motion.mean), movingShare: r3(motion.movingShare), sameFrame: a.length === b.length && a.length > 0 && diff / a.length < 1,
})}`);

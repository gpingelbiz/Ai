import fs from "node:fs";
import path from "node:path";
import { hyperframesBin, renderEnv, keepLastGood } from "./render.mjs";
import { readJSON, run, log, PKG_ROOT } from "./util.mjs";

/**
 * Review one stretch of a finished edit: `reel review <workdir> --from 12 --to 20` (GitHub scan 2026-11-28, pick 1).
 * HyperFrames 0.9.86 had `--start` / `--end` for MP4 at 24, 25, 30 or 60 fps, but that path still extracted every
 * frame of the film first: timed on this MacBook, 8 s of a 42 s reel took 20.9 s against 13.3 s for the whole draft,
 * and 10 s of the 8.5 min VSL failed (PLAN_TOO_LARGE, 4.4 GB of frames). Single-pass range rendering came in 0.9.94.
 * So on an older renderer the review renders the whole draft and cuts the stretch out (14.9 s for that 42 s reel);
 * from 0.9.94 it renders just the range. On the 0.9.104 pin (2026-11-28) the same 8 s takes 5.6 s and 10 s of the
 * VSL takes 37.6 s. Either way the clip starts at 0 and carries that span's audio.
 */
export const SINGLE_PASS_RANGE = "0.9.94";
export const newerOrSame = (v, min) => {
  const a = String(v).split(/[.-]/).map(Number), b = String(min).split(".").map(Number);
  for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); }
  return true;
};
export const RANGE_FPS = Object.freeze([24, 25, 30, 60]);

/** "12", "12.5", "0:12", "1:05.5" -> seconds; null when it is not a time. */
export function parseTime(value) {
  const s = String(value ?? "").trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const m = s.match(/^(\d+):([0-5]?\d(?:\.\d+)?)$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** The checked range: start and end inside the film, end after start, at a frame rate the range render accepts. */
export function reviewRange({ from, to, duration, fps = 30 }) {
  const a = parseTime(from ?? 0), b = to == null ? duration : parseTime(to);
  if (a == null || b == null) throw new Error(`review: --from and --to are seconds or m:ss (got ${from ?? ""} / ${to ?? ""})`);
  const end = Math.min(b, duration), start = Math.max(0, a);
  if (!(end > start)) throw new Error(`review: the range ${start}-${end} s is empty (the reel runs ${duration} s)`);
  if (!RANGE_FPS.includes(Number(fps))) throw new Error(`review: a range render needs 24, 25, 30 or 60 fps (this reel is ${fps})`);
  return { start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, fps: Number(fps) };
}

/** The HyperFrames arguments for one range: MP4, draft quality unless asked, GPU encode on a Mac. */
export function rangeArgs(projectDir, output, { start, end, fps, quality = "draft", platform = process.platform, swEncode = process.env.REEL_SW_ENCODE === "1" }) {
  const args = ["render", projectDir, "-o", output, "-q", quality, "-f", String(fps), "--format", "mp4", "--start", String(start), "--end", String(end)];
  if (platform === "darwin" && !swEncode) args.push("--gpu");
  return args;
}

function renderer() {
  try { return JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "node_modules", "hyperframes", "package.json"), "utf8")).version; } catch { return "0.0.0"; }
}

/** `bin` and `ffmpeg` are commands as hyperframesBin() gives them (a command and any leading arguments); a test hands in fakes. */
export async function renderReview(workDir, { from, to, quality = "draft", version = renderer(), bin, ffmpeg = ["ffmpeg"] } = {}) {
  const projectDir = path.join(workDir, "project");
  if (!fs.existsSync(path.join(projectDir, "index.html"))) throw new Error(`review: no HyperFrames project in ${workDir} (run reel build ${workDir} --no-render first)`);
  const plan = readJSON(path.join(workDir, "plan.json"));
  const duration = Number(plan.video?.duration) || 0;
  const range = reviewRange({ from, to, duration, fps: plan.render?.fps || plan.video?.fps || 30 });
  const tag = (s) => String(s).replace(".", "_");
  const output = path.join(workDir, "review", `review-${tag(range.start)}-${tag(range.end)}.mp4`);
  const cmd = bin ? [].concat(bin) : hyperframesBin(), ff = [].concat(ffmpeg);
  const t0 = Date.now();
  const single = newerOrSame(version, SINGLE_PASS_RANGE);
  // Rendered beside the review file and moved in only when finished: a failed or killed review leaves the last good one.
  await keepLastGood(output, async (tmp) => {
    if (single) await run(cmd[0], [...cmd.slice(1), ...rangeArgs(projectDir, tmp, { ...range, quality })], { env: renderEnv() });
    else {
      // The whole draft (in the same hidden folder, so it goes with it), then the stretch cut out frame-exact (re-encoded so it starts on its first frame).
      const full = path.join(path.dirname(tmp), ".review-full.mp4");
      const args = rangeArgs(projectDir, full, { ...range, quality }).filter((a, i, all) => !(["--start", "--end"].includes(a) || ["--start", "--end"].includes(all[i - 1])));
      await run(cmd[0], [...cmd.slice(1), ...args], { env: renderEnv() });
      await run(ff[0], [...ff.slice(1), "-y", "-loglevel", "error", "-ss", String(range.start), "-to", String(range.end), "-i", full, "-c:v", process.platform === "darwin" ? "h264_videotoolbox" : "libx264", ...(process.platform === "darwin" ? ["-q:v", "70"] : ["-preset", "veryfast", "-crf", "20"]), "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", tmp]);
    }
  }, { label: "review: the render" });
  const seconds = Math.round((Date.now() - t0) / 100) / 10;
  log(`review: ${range.start}-${range.end} s of ${duration} s ${single ? "rendered on its own" : "cut from a full draft"} in ${seconds} s → ${output}`);
  return { output, ...range, seconds, single };
}

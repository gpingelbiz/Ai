import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * Cut a story clip from a finished reel (Greg 2026-11-23: "make clips from the reels to do stories", never the full
 * reel). A Node port of the Mini's story_clip.py: the clip keeps the reel's opening (hook card and first lines) and
 * ends where a caption line ends, as close to the target (12 s) as possible inside 8 to 15 s, so it never stops
 * mid-sentence. Without a plan it ends on a silence in that window, else at the target.
 */

const tool = (name) => process.env[`REEL_${name.toUpperCase()}`] || ["/opt/homebrew/bin", "/usr/local/bin"].map((d) => path.join(d, name)).find((f) => fs.existsSync(f)) || name;

export const STORY_DEFAULTS = { target: 12, min: 8, max: 15 };

const closest = (list, target, at) => list.reduce((best, x) => (best == null || Math.abs(at(x) - target) < Math.abs(at(best) - target) ? x : best), null);

/**
 * Where the clip ends. `plan` is the edit plan ({lines|captions: [{start, end, words: [{text}]}]}) or null;
 * `silences` are silence start times in seconds. Returns {end, how}.
 */
export function pickStoryEnd({ plan = null, silences = [], duration, target = STORY_DEFAULTS.target, min = STORY_DEFAULTS.min, max = STORY_DEFAULTS.max } = {}) {
  let end = null, how = "";
  const lines = ((plan && (plan.lines || plan.captions)) || []).filter((l) => l && l.end);
  const ends = [];
  lines.forEach((l, k) => {
    const e = l.end;
    const text = (l.words || []).map((w) => w.text || "").join(" ");
    const next = k + 1 < lines.length ? lines[k + 1].start : null;
    // A line end is a clean stop when it ends a sentence or a real pause follows it. Captions often drop the
    // punctuation, and a quote has none.
    const paused = next == null || next - e >= 0.35;
    if (e && min <= e && e <= max) ends.push({ e, text, paused });
  });
  const strong = ends.filter((x) => /[.?!]$/.test(x.text.trim()) || x.paused);
  const pool = strong.length ? strong : ends;
  if (pool.length) { end = closest(pool, target, (x) => x.e).e + 0.25; how = `caption line end${strong.length ? " (sentence)" : ""}`; }
  if (end == null) {
    const sil = silences.filter((s) => min <= s && s <= max);
    if (sil.length) { end = closest(sil, target, (s) => s) + 0.15; how = "silence"; }
  }
  if (end == null) { end = Math.min(target, duration); how = "target"; }
  return { end: Math.min(end, duration), how };
}

/** Length of a video in seconds (ffprobe). */
export function videoSeconds(video) {
  const r = spawnSync(tool("ffprobe"), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video], { encoding: "utf8" });
  const d = parseFloat(String(r.stdout).trim());
  if (r.status !== 0 || !(d > 0)) throw new Error(`Could not read the length of ${path.basename(video)}.`);
  return d;
}

/** Silence start times in seconds (ffmpeg silencedetect, -35 dB, 0.25 s). */
export function silenceStarts(video) {
  const r = spawnSync(tool("ffmpeg"), ["-nostdin", "-i", video, "-af", "silencedetect=noise=-35dB:d=0.25", "-f", "null", "-"], { encoding: "utf8" });
  return [...String(r.stderr).matchAll(/silence_start: ([0-9.]+)/g)].map((m) => parseFloat(m[1]));
}

/** The ffmpeg arguments for the cut: fade the sound out over 0.3 s and the picture over 0.2 s at the end. */
export function cutArgs(video, out, end) {
  const fo = Math.max(0, end - 0.3);
  return ["-nostdin", "-loglevel", "error", "-y", "-i", video, "-t", end.toFixed(3),
    "-af", `afade=t=out:st=${fo.toFixed(3)}:d=0.3`, "-vf", `fade=t=out:st=${Math.max(0, end - 0.2).toFixed(3)}:d=0.2`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out];
}

export function storyStampFile(clip) {
  return path.join(path.dirname(clip), "." + path.basename(clip) + ".source.json");
}

export function writeStoryStamp(clip, video) {
  const { size, mtimeMs } = fs.statSync(video);
  fs.writeFileSync(storyStampFile(clip), JSON.stringify({ source: path.basename(video), size, mtimeMs: Math.round(mtimeMs) }));
}

export function storyClipMatches(clip, video) {
  if (!fs.existsSync(clip)) return false;
  try {
    const stamp = JSON.parse(fs.readFileSync(storyStampFile(clip), "utf8"));
    const { size, mtimeMs } = fs.statSync(video);
    return stamp.size === size && stamp.mtimeMs === Math.round(mtimeMs);
  } catch { return false; }
}

/**
 * Cut the story clip. `plan` is a plan object or the path of a plan json. Returns the same fields as story_clip.py:
 * {out, seconds, cut_at, reel_seconds}. A kept clip is reused only when `reuse` is true and its stamp matches the reel.
 */
export function cutStoryClip(video, { plan = null, out, target, min, max, reuse = false } = {}) {
  const dest = out || path.join(path.dirname(path.resolve(video)), "story-clip.mp4");
  const dur = videoSeconds(video);
  if (reuse && fs.existsSync(dest) && storyClipMatches(dest, video)) return { out: dest, seconds: Math.round(videoSeconds(dest) * 100) / 100, cut_at: "existing", reel_seconds: Math.round(dur * 100) / 100 };
  let p = plan;
  if (typeof p === "string") { try { p = JSON.parse(fs.readFileSync(p, "utf8")); } catch { p = null; } }
  const opts = { target: target ?? STORY_DEFAULTS.target, min: min ?? STORY_DEFAULTS.min, max: max ?? STORY_DEFAULTS.max };
  let pick = pickStoryEnd({ plan: p, duration: dur, ...opts });
  if (pick.how === "target") pick = pickStoryEnd({ plan: p, silences: silenceStarts(video), duration: dur, ...opts });
  const r = spawnSync(tool("ffmpeg"), cutArgs(video, dest, pick.end), { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`The story clip could not be cut: ${String(r.stderr).trim().split("\n").slice(-1)[0] || "ffmpeg failed"}`);
  writeStoryStamp(dest, video);
  return { out: dest, seconds: Math.round(pick.end * 100) / 100, cut_at: pick.how, reel_seconds: Math.round(dur * 100) / 100 };
}

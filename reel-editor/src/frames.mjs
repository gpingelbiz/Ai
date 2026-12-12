import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * `reel frames <video> [--at 1,4,9]`: a few small still frames from a video, written to a new temporary folder, so
 * Claude can look at a finished reel. Read only: it never writes beside the video and never uploads anything.
 */
const run = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 60000 }); return { status: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" }; };

export function frameTimes(duration, at) {
  if (at) return String(at).split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 0);
  const d = Math.max(1, Number(duration) || 1);
  return [0.05, 0.25, 0.5, 0.75, 0.95].map((f) => Math.round(f * d * 100) / 100);
}

export async function framesCommand(args = [], { print = console.log, exec = run, tmp = os.tmpdir() } = {}) {
  const at = args.indexOf("--at") >= 0 ? args[args.indexOf("--at") + 1] : "";
  const file = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--at");
  if (!file || args.some((a) => a.startsWith("--") && a !== "--at")) throw new Error("Use reel frames <video> [--at 1,4,9].");
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`No video at ${file}.`);
  const probe = exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const duration = Number(String(probe.stdout).trim());
  const out = fs.mkdtempSync(path.join(tmp, "reel-frames-"));
  const made = [];
  for (const [i, t] of frameTimes(duration, at).entries()) {
    const png = path.join(out, `frame-${i + 1}-at-${t}s.png`);
    const r = exec("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "scale=540:-2", png]);
    if (r.status === 0 && fs.existsSync(png)) made.push(png);
  }
  if (!made.length) throw new Error("No frames could be read from that video.");
  made.forEach((f) => print(f));
  return 0;
}

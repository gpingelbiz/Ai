import fs from "node:fs";
import path from "node:path";
import { log, r3, readJSON, sha1, warn, writeJSON } from "../util.mjs";
import { trackFaces, speakingFaces, describeLayout } from "../speakers.mjs";

/**
 * Speaker follow: a wide podcast or interview shot (two or more people in one frame, each of them talking) becomes
 * a portrait source that follows whoever is talking, hard-cuts on a speaker change and splits the screen when two
 * people trade lines, the same Apple Vision treatment the long-video clip path gives its clips. Everything after
 * this step (captions, cards, zooms, placement) runs on the portrait source.
 *
 * Unchanged footage, no work done: a portrait source, a preset that keeps a landscape / square / source canvas (the
 * full YouTube edit), a shot with one speaker (a second face that never talks is an audience, not a guest), a
 * recording with no faces, `--no-layout`, stitched scenes. Any error warns and the edit carries on with the footage
 * it had. The verdict and the portrait are cached in the work dir; `--force` rebuilds them.
 */
export async function speakerFollowStep({ cleanMeta, cleanWords, cuts, duration, input, opts, preset, svc, videoSrc, workDir }) {
  const same = { cleanMeta, speakerFollowed: false, speakerSplits: [], videoSrc };
  if (opts.layout === false || opts.noLayout || opts.scenes) return same;
  if (!(cleanMeta.width > cleanMeta.height * 1.05)) return same;
  if (["landscape", "square", "source"].includes(opts.canvas || preset.canvas)) return same;
  if (!cleanWords?.length || !(duration > 3)) return same;
  const dir = path.join(workDir, "speaker-follow");
  const portrait = path.join(dir, "source-portrait.mp4");
  const verdictPath = path.join(dir, "verdict.json");
  // The cache keys on content, not on clean.mp4 (which is rewritten on every run): the original recording, the cut
  // list, every word's text and time, and the layout settings.
  let stat;
  try { stat = fs.statSync(input || videoSrc); } catch { return same; }
  const key = {
    v: 1, source: path.resolve(input || videoSrc), size: stat.size, mtime: Math.round(stat.mtimeMs), duration: r3(duration),
    cuts: sha1(JSON.stringify(cuts?.segments || [])), words: sha1(JSON.stringify(cleanWords.map((w) => [w.text, r3(w.start), r3(w.end)]))),
    layout: sha1(JSON.stringify({ fps: preset.render?.fps || 30, canvas: opts.canvas || preset.canvas })),
  };
  try {
    let verdict;
    try { verdict = readJSON(verdictPath); } catch {}
    const cached = !opts.force && verdict && JSON.stringify(verdict.key) === JSON.stringify(key);
    if (cached && !verdict.used) { log(`speaker framing: off (${verdict.why || "one speaker"}, cached)`); return same; }
    if (cached && fs.existsSync(portrait)) {
      log(`speaker framing: ${verdict.describe} (cached)`);
      return { cleanMeta: await svc.probe(portrait), speakerFollowed: true, speakerSplits: verdict.splits || [], videoSrc: portrait };
    }
    fs.mkdirSync(dir, { recursive: true });
    const skip = (why) => { log(`speaker framing: off (${why})`); writeJSON(verdictPath, { key, used: false, why }); return same; };
    const scan = await svc.scanFaces(videoSrc, { from: 0, to: duration, step: 0.25 });
    if (!scan?.frames?.length) return skip("no faces");
    const tracks = trackFaces(scan.frames);
    if (!tracks.length) return skip("no faces");
    const { speakers } = speakingFaces(tracks, cleanWords, { duration });
    if (speakers.length < 2) return skip(tracks.length < 2 ? "one speaker" : "one speaker, the other face never talks");
    const r = await svc.reframeClip(videoSrc, portrait, { words: cleanWords, meta: cleanMeta, fps: preset.render?.fps || 30, scan });
    if (!r) return skip("no faces");
    const splits = r.plan.segments.filter((s) => s.mode === "split").map((s) => [s.start, s.end]);
    const describe = describeLayout(r.plan);
    log(`speaker framing: ${describe}`);
    writeJSON(verdictPath, { key, used: true, describe, splits });
    return { cleanMeta: await svc.probe(r.out), speakerFollowed: true, speakerSplits: splits, videoSrc: r.out };
  } catch (e) {
    warn(`speaker framing failed (${String(e.message).split("\n")[0]}); using the footage as shot`);
    return same;
  }
}

/**
 * Zoom keys with nothing moving over a split screen: a punch-in aimed at one face would slide across the seam
 * between the two panels. Keys inside a split span (and a beat before it) go; a zoom still held when the split
 * starts is released to 1 right there.
 */
export function quietZoomsDuring(zooms, spans, { lead = 0.3 } = {}) {
  const inside = (t) => spans.some(([a, b]) => t >= a - lead && t <= b);
  const out = zooms.filter((z) => !inside(z.t));
  for (const [a] of spans) {
    const prev = [...out].filter((z) => z.t < a - lead).sort((x, y) => y.t - x.t)[0];
    if (prev && prev.scale > 1) out.push({ t: r3(Math.max(0, a - lead)), scale: 1, snap: 0.2, xPercent: 0 });
  }
  return out.sort((x, y) => x.t - y.t);
}

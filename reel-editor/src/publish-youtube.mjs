import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * YouTube through the Publish folder (Greg 2026-11-29: "I want to do the posting through Metricool, so it
 * automatically does all that for me"). Two kinds, both posted by the Mini's hourly reel-publish task:
 *
 *  - A long video: the folder `reel youtube` delivers ("<date> YouTube <n>/": the video, description.txt,
 *    packaging.txt with the Pair N jpgs, pinned_comment.txt, captions.srt, endscreen.json ...), dropped in Publish,
 *    posts as a YouTube video. Title and thumbnail come from the first READY pair (pair 1 when it is ready), the
 *    description is description.txt (chapters inside) with the scorecard link added when it is missing, and the pinned
 *    comment goes up as the first comment. Metricool can't run the A/B test, upload captions.srt, set the end screen or
 *    pin the comment, so the receipt lists those as optional Studio steps.
 *  - A Short: every regular reel also goes to YouTube as a Short (vertical, under 3 minutes) on the same Metricool
 *    post as Instagram, TikTok and Facebook (Brand Guide v11: "TikTok and YouTube Shorts. Every reel").
 *
 * Metricool takes YouTube videos up to 500 MB, MP4 H.264, no HEVC or HDR (help.metricool.com, read 2026-11-29). A
 * bigger or HEVC master gets a fitted copy, `.metricool.mp4`, next to it before it posts (`publish-folder.mjs fit`);
 * the master stays as it is for Studio and the archive.
 */

export const YT_MAX_BYTES = Number(process.env.REEL_YOUTUBE_MAX_BYTES) || 480 * 1024 * 1024; // under Metricool's 500 MB
export const YT_FIT = ".metricool.mp4";
export const YT_THUMB = ".metricool-thumb.jpg";
export const YT_THUMB_MAX = 2 * 1024 * 1024; // YouTube's API thumbnail limit; Studio allows more, the API path does not say
export const YT_SHORT_MAX_S = 175; // Shorts run to 3 min; Metricool warns one near 2:59 can turn into a regular video
export const YT_LONG_MIN_S = 61; // Metricool: regular videos are longer than 60 s and horizontal
export const YT_MIN_VIDEO_KBPS = 2500; // below this a fitted 1080p copy looks soft: upload that one in Studio instead
export const YT_MAX_VIDEO_KBPS = 8000; // YouTube's 1080p recommendation; a fit never goes above it
export const YT_CATEGORY = "EDUCATION";
export const SCORECARD_URL = "https://pingelconsulting.com/scorecard/?utm_source=youtube&utm_medium=video";
export const SCORECARD_LINE = `Free sales scorecard: ${SCORECARD_URL}`;
const FIXED_SCORECARD = new RegExp(SCORECARD_URL.replace(/[.?]/g, "\\$&") + "(?=$|[\\s)\\]}\"']|[.,!?;:](?=\\s|$))", "g");

const VIDEO = /\.(mp4|mov|m4v)$/i;

// The Mini's posting task runs with a short PATH: without ffprobe every reel would quietly lose its Short.
const tool = (name) => process.env[`REEL_${name.toUpperCase()}`] || ["/opt/homebrew/bin", "/usr/local/bin"].map((d) => path.join(d, name)).find((f) => fs.existsSync(f)) || name;

/** A folder `reel youtube` delivered: description.txt plus its packaging, titles or summary file. */
export function isYouTubeFolder(files = []) {
  const names = new Set(files.map((f) => String(f).toLowerCase()));
  return names.has("description.txt") && (names.has("packaging.txt") || names.has("titles.txt") || names.has("youtube.txt"));
}

/** The pairs in packaging.txt: "Pair 1 · <job> · READY", then "  Title: ... (49 characters)", "  Thumbnail: Pair 1 now.jpg · ...". */
export function parsePackaging(raw = "") {
  const pairs = [];
  let cur = null;
  for (const line of String(raw).replace(/\r/g, "").split("\n")) {
    const head = line.match(/^Pair\s+(\d+)\s*·\s*(.*?)\s*·\s*(READY|CHECK|FIX)\s*$/i);
    if (head) { cur = { n: Number(head[1]), job: head[2].trim(), status: head[3].toLowerCase(), title: "", thumb: "", checks: [] }; pairs.push(cur); continue; }
    if (!cur) continue;
    const title = line.match(/^\s+Title:\s*(.+?)(?:\s+\(\d+ characters\))?\s*$/);
    if (title && !cur.title) { cur.title = title[1].trim(); continue; }
    const thumb = line.match(/^\s+Thumbnail:\s*(.+?\.(?:jpe?g|png))\b/i);
    if (thumb && !cur.thumb) { cur.thumb = thumb[1].trim(); continue; }
    const check = line.match(/^\s+(CHECK|FIX):\s*(.+)$/);
    if (check) cur.checks.push(`${check[1]}: ${check[2].trim()}`);
  }
  return pairs;
}

/** titles.txt: "1. Title" per line. */
export const parseTitles = (raw = "") => String(raw).split(/\r?\n/).map((l) => l.match(/^\s*\d+\.\s+(.+?)\s*$/)?.[1]).filter(Boolean);

/** YouTube refuses < and > in titles and descriptions; titles stop at 100 characters (cut on a word). */
export function youtubeTitle(s = "", max = 100) {
  const t = String(s).replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return (at > max * 0.6 ? cut.slice(0, at) : t.slice(0, max)).trim();
}

export function lessonSlug(name = "") {
  const file = path.basename(name || "");
  return path.basename(file, path.extname(file)).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 34).replace(/-$/, "");
}

/** The description that posts, with a lesson-tagged scorecard link when applicable. */
export function youtubeText(raw = "", { scorecard = SCORECARD_LINE, lesson = "", max = 5000 } = {}) {
  let text = String(raw).replace(/\r/g, "").replace(/[<>]/g, "").trim();
  if (lesson) {
    const tagged = `${SCORECARD_URL}&utm_content=${lesson}`;
    text = text.replace(FIXED_SCORECARD, () => tagged);
    if (scorecard) scorecard = scorecard.replace(FIXED_SCORECARD, () => tagged);
  }
  if (scorecard && !/pingelconsulting\.com\/score/i.test(text)) {
    const at = text.indexOf("\n\n");
    text = at < 0 ? (text ? `${text}\n\n${scorecard}` : scorecard) : `${text.slice(0, at)}\n\n${scorecard}${text.slice(at)}`;
  }
  return text.length > max ? text.slice(0, max).trim() : text;
}

/** A Short's title from the reel's file name ("Clip 5 - Two years later.mp4" -> "Two years later"), else the caption's first line. */
export function shortTitle(videoName = "", caption = "") {
  const fromName = path.basename(String(videoName)).replace(VIDEO, "")
    .replace(/^CHECK FAILED - /i, "").replace(/^Clip \d+ - /i, "").replace(/\s*@\d{4}-\d{2}-\d{2}T?\d*\s*/g, " ")
    .replace(/#[\w-]+/g, " ").replace(/\s+/g, " ").trim();
  const firstLine = String(caption).split(/\n/).map((l) => l.trim()).find(Boolean) || "";
  return youtubeTitle(fromName && !/^(?:reel|video|untitled|clip)\s*\d*$/i.test(fromName) ? fromName : firstLine);
}

/** Metricool's youtubeData for one post. */
export function youtubeData({ type = "video", title = "", isAiGenerated = false } = {}) {
  return { title: youtubeTitle(title), type, privacy: "public", tags: [], category: YT_CATEGORY, madeForKids: false, isAiGeneratedContent: !!isAiGenerated };
}

/** ffprobe: duration, size of the picture, codec, pixel format and colour transfer. null when it can't read the file. */
export function probe(file) {
  try {
    const r = spawnSync(tool("ffprobe"), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { encoding: "utf8", timeout: 30000 });
    if (r.status !== 0) return null;
    const j = JSON.parse(r.stdout);
    const v = (j.streams || []).find((s) => s.codec_type === "video");
    if (!v) return null;
    const rot = Math.abs(Number(v.tags?.rotate || v.side_data_list?.find((d) => d.rotation != null)?.rotation || 0)) % 180 === 90;
    const duration = Number(j.format?.duration) || Number(v.duration) || 0;
    return { duration, width: rot ? v.height : v.width, height: rot ? v.width : v.height, codec: String(v.codec_name || "").toLowerCase(), pixFmt: String(v.pix_fmt || ""), transfer: String(v.color_transfer || ""), bytes: Number(j.format?.size) || 0 };
  } catch { return null; }
}

/** A reel that can also be a YouTube Short: vertical and under the Short limit. */
export const shortEligible = (info) => !!info && info.height > info.width && info.duration > 0 && info.duration <= YT_SHORT_MAX_S;

/** Why a long video needs a fitted copy before Metricool takes it ("" when it doesn't). */
export function fitReason(info, bytes, { maxBytes = YT_MAX_BYTES } = {}) {
  if (bytes > maxBytes) return `${Math.round(bytes / 1048576)} MB, over the ${Math.round(maxBytes / 1048576)} MB Metricool limit`;
  if (!info) return "";
  if (/hevc|h265/.test(info.codec)) return "HEVC, which Metricool can't post";
  if (/10le|10be|p010|12le/.test(info.pixFmt) || /smpte2084|arib-std-b67/.test(info.transfer)) return "10-bit or HDR, which Metricool can't post";
  return "";
}

/** The bitrate a fitted copy gets so the whole file stays under maxBytes. Throws when that would look too soft. */
export function fitPlan({ duration, maxBytes = YT_MAX_BYTES, audioKbps = 128, sourceKbps = Infinity } = {}) {
  if (!(duration > 0)) throw new Error("can't read the video's length");
  const totalKbps = (maxBytes * 8) / 1000 / duration * 0.94; // 6% for the container and the encoder overshooting
  const limitKbps = Math.floor(totalKbps - audioKbps);
  // The floor is about what the size limit forces; a source already under it (a static screen) keeps its own rate.
  if (limitKbps < YT_MIN_VIDEO_KBPS && !(sourceKbps < limitKbps)) {
    throw new Error(`too long for Metricool's 500 MB limit (${Math.round(duration / 60)} min would need ${Math.max(0, limitKbps)} kbps, below the ${YT_MIN_VIDEO_KBPS} kbps floor): upload this one in YouTube Studio`);
  }
  const videoKbps = Math.floor(Math.min(limitKbps, YT_MAX_VIDEO_KBPS, Math.max(sourceKbps, 1000)));
  return { videoKbps, audioKbps };
}

/** Make `.metricool.mp4`: H.264 High, 8-bit, AAC 48 kHz, fast start, sized under maxBytes. Retries once smaller. */
export function fitVideo(src, out, { duration, maxBytes = YT_MAX_BYTES, info = null, ffmpeg = tool("ffmpeg") } = {}) {
  const sourceKbps = info?.bytes && duration ? Math.floor((info.bytes * 8) / 1000 / duration) : Infinity;
  let { videoKbps, audioKbps } = fitPlan({ duration, maxBytes, sourceKbps: /hevc|h265|10le|p010/.test(`${info?.codec} ${info?.pixFmt}`) ? Infinity : sourceKbps });
  const tmp = `${out}.part.mp4`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = spawnSync(ffmpeg, ["-y", "-v", "error", "-i", src, "-map", "0:v:0", "-map", "0:a:0?",
      "-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-pix_fmt", "yuv420p",
      "-b:v", `${videoKbps}k`, "-maxrate", `${Math.round(videoKbps * 1.5)}k`, "-bufsize", `${videoKbps * 2}k`,
      "-vf", "scale='min(1920,iw)':-2", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
      "-c:a", "aac", "-b:a", `${audioKbps}k`, "-ar", "48000", "-movflags", "+faststart", tmp], { encoding: "utf8", timeout: 3 * 3600000 });
    if (r.status !== 0) { fs.rmSync(tmp, { force: true }); throw new Error(`ffmpeg could not make the Metricool copy: ${(r.stderr || "").trim().split("\n").pop()}`); }
    const size = fs.statSync(tmp).size;
    if (size <= maxBytes) { fs.renameSync(tmp, out); return { out, bytes: size, videoKbps }; }
    videoKbps = Math.floor(videoKbps * (maxBytes / size) * 0.9);
    if (videoKbps < YT_MIN_VIDEO_KBPS) break;
  }
  fs.rmSync(tmp, { force: true });
  throw new Error("the Metricool copy came out over the size limit twice: upload this one in YouTube Studio");
}

/** A thumbnail Metricool's YouTube upload takes: JPG, 1280 x 720, under 2 MB. */
export function fitThumb(src, out, { ffmpeg = tool("ffmpeg") } = {}) {
  const r = spawnSync(ffmpeg, ["-y", "-v", "error", "-i", src, "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2", "-q:v", "3", "-frames:v", "1", out], { encoding: "utf8", timeout: 60000 });
  if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`could not make the thumbnail copy: ${(r.stderr || "").trim().split("\n").pop()}`);
  return out;
}

const freshCopy = (copy, of) => { try { return fs.statSync(copy).mtimeMs >= fs.statSync(of).mtimeMs ? copy : null; } catch { return null; } };
const thumbNeedsFit = (file) => { try { return fs.statSync(file).size > YT_THUMB_MAX || !/\.(jpe?g|png)$/i.test(file); } catch { return false; } };
const readText = (dir, name) => { try { return fs.readFileSync(path.join(dir, name), "utf8"); } catch { return ""; } };

/**
 * The YouTube part of a dropped YouTube folder: what posts (video or its fitted copy, title, thumbnail, description,
 * first comment), why it would be a draft, and what still needs Studio. `files` = the folder's names.
 */
export function readYouTube(dir, files, { maxBytes = YT_MAX_BYTES, probeFile = probe } = {}) {
  const videos = files.filter((f) => VIDEO.test(f) && !f.startsWith(".")).sort().map((f) => path.join(dir, f));
  const video = videos[0] || null;
  if (!video) return { video: null, problem: "no video in it" };
  const bytes = fs.statSync(video).size;
  const info = probeFile(video);
  const fitted = freshCopy(path.join(dir, YT_FIT), video);
  const fittedOk = fitted && fs.statSync(fitted).size <= maxBytes;
  const fitWhy = fittedOk ? "" : fitReason(info, bytes, { maxBytes });
  let problem = "";
  if (fitWhy && info?.duration) {
    const sourceKbps = /hevc|h265|10le|p010/.test(`${info.codec} ${info.pixFmt}`) ? Infinity : (bytes * 8) / 1000 / info.duration;
    try { fitPlan({ duration: info.duration, maxBytes, sourceKbps }); } catch (e) { problem = e.message; }
  }
  // Title + thumbnail: the first READY pair (pair 1 when it is ready); no READY pair makes a draft.
  const pairs = parsePackaging(readText(dir, "packaging.txt"));
  const have = new Set(files);
  const ready = pairs.find((p) => p.status === "ready" && p.title && p.thumb && have.has(p.thumb));
  let draftWhy = "";
  let title = ready?.title || "", thumbnail = ready ? path.join(dir, ready.thumb) : null;
  if (!ready) {
    title = pairs[0]?.title || parseTitles(readText(dir, "titles.txt"))[0] || "";
    const t = (pairs[0]?.thumb && have.has(pairs[0].thumb) && pairs[0].thumb) || files.filter((f) => /^Thumbnail.*\.(png|jpe?g)$/i.test(f)).sort()[0];
    thumbnail = t ? path.join(dir, t) : null;
    draftWhy = pairs.length
      ? `no title + thumbnail pair is READY (${pairs.map((p) => `${p.n} ${p.status.toUpperCase()}`).join(", ")}): ${pairs.flatMap((p) => p.checks)[0] || "see packaging.txt"}`
      : "no title + thumbnail pairs (packaging needs Claude): pick a title and thumbnail in Metricool";
  }
  if (!title) draftWhy ||= "no title";
  if (info && info.duration && info.duration < YT_LONG_MIN_S) draftWhy ||= `only ${Math.round(info.duration)} s: YouTube may post it as a Short`;
  if (info && info.height > info.width) draftWhy ||= "a vertical video: post it as a reel (it goes to Shorts) instead";
  const thumbFitted = thumbnail ? freshCopy(path.join(dir, YT_THUMB), thumbnail) : null;
  const uploadThumb = thumbnail && thumbNeedsFit(thumbnail) ? thumbFitted : thumbnail;
  const needsFit = !problem && (!!fitWhy || (!!thumbnail && !uploadThumb));
  const endscreen = (() => { try { return JSON.parse(readText(dir, "endscreen.json")); } catch { return null; } })();
  const studio = [
    pairs.length > 1 ? `A/B test: open the video > A/B testing > Title and thumbnail, and add the other pairs from packaging.txt (${pairs.filter((p) => p !== ready).map((p) => `pair ${p.n}`).join(", ")}).` : null,
    have.has("captions.srt") ? "Subtitles: upload captions.srt (YouTube's own auto captions show until you do)." : null,
    endscreen?.start != null ? `End screen: set it from ${Math.floor(endscreen.start / 60)}:${String(Math.floor(endscreen.start % 60)).padStart(2, "0")}${endscreen.next ? ` pointing to ${endscreen.next.url || endscreen.next.title}` : ""}.` : null,
    have.has("pinned_comment.txt") ? "Pin the first comment (Metricool posts it, YouTube only pins by hand)." : null,
  ].filter(Boolean);
  return {
    kind: "youtube", video, upload: fittedOk ? fitted : video, uploadThumb, thumbnail, needsFit, fitWhy, problem,
    title: youtubeTitle(title), pair: ready ? { n: ready.n, job: ready.job } : null, pairs,
    text: youtubeText(readText(dir, "description.txt"), { lesson: lessonSlug(path.basename(video)) }), firstComment: readText(dir, "pinned_comment.txt").trim(),
    durationS: info?.duration ? Math.round(info.duration) : null, bytes, draftWhy, studio,
  };
}

/** Make whatever copies a read YouTube item still needs (the video under 500 MB, the thumbnail under 2 MB). */
export function fitItem(item, { maxBytes = YT_MAX_BYTES } = {}) {
  if (item?.kind !== "youtube" || !item.video) throw new Error("not a YouTube folder");
  if (item.problem) throw new Error(item.problem);
  const done = {};
  if (item.fitWhy) {
    const info = probe(item.video);
    done.video = fitVideo(item.video, path.join(item.dir, YT_FIT), { duration: info?.duration, info, maxBytes });
  }
  if (item.thumbnail && !item.uploadThumb) done.thumb = fitThumb(item.thumbnail, path.join(item.dir, YT_THUMB));
  return done;
}

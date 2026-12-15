import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { creditText } from "./ai-label.mjs";
import { policyProblems } from "./policy.mjs";
import { isYouTubeFolder, readYouTube, probe, shortEligible, shortTitle, youtubeData } from "./publish-youtube.mjs";

/**
 * The Publish folder (Desktop/Reels/Publish -> ~/Reels/publish): a reel dropped there posts to Instagram by itself.
 * Drop a finished reel folder (its video plus caption.txt, as the drop folders deliver it) or a loose video with a
 * caption file of the same name. The caption that posts is the one in the file, so edit it before dropping.
 *
 * The hourly Claude task (scheduled task "reel-publish") does the Metricool part with its connector: `scan` names the
 * next reel and what to post, `serve` gives that one video a temporary public link (a Cloudflare quick tunnel, closed
 * again by `stop`), and `done` / `fail` file the item under Scheduled/ or Not posted/ with a receipt.
 */

export const ROOT = process.env.REEL_PUBLISH_DIR || path.join(os.homedir(), "Reels", "publish");
export const SCHEDULED = "Scheduled";
export const FAILED = "Not posted";
/** A note in a delivered folder that says it must never post (a client's reel Greg is still working on). */
export const CLIENT_REEL_NOTE = "CLIENT REEL - DO NOT POST.txt";
/** Left by Auto post (src/studio-autopost.mjs) in the Publish folder it made; read for client studios only. */
export const AUTO_POST_MARKER = ".auto-post.json";
const VIDEO = /\.(mp4|mov|m4v)$/i;
// story-clip.mp4 is the short story cut the publish run makes inside a reel's folder: the reel's own file, never a
// reel. Counted as a video, it left the folder behind when the reel was filed (as "a Clips folder with more videos
// left"), and the next scan offered the story clip as a reel to post with the reel's caption (found Nov 30).
const SKIP_VIDEO = /^(b-roll \d+|clip \d+ - cover|story-clip\.)/i;
const STATE = process.env.REEL_PUBLISH_STATE || path.join(process.env.REEL_CACHE || path.join(os.homedir(), ".cache", "reel-editor"), "publish-serve.json");

/** Caption text from a caption.txt the editor wrote (CAPTION / HASHTAGS sections) or a plain caption file. */
export function parseCaption(raw) {
  const s = String(raw || "").replace(/\r/g, "");
  const section = (name) => {
    const m = s.match(new RegExp(`^${name}\\s*\\n([\\s\\S]*?)(?=\\n\\s*\\n[A-Z][A-Z' ]{3,}[^a-z\\n]*(?:\\n|$)|\\s*(?![\\s\\S]))`, "m"));
    return m ? m[1].trim() : "";
  };
  const caption = section("CAPTION");
  if (caption) {
    const tags = section("HASHTAGS");
    return { caption, hashtags: tags.split(/\s+/).filter((t) => t.startsWith("#")).slice(0, 5), source: "sections" };
  }
  // A plain file: the whole text is the caption; hashtags stay where Greg put them.
  const text = s.trim();
  return { caption: text, hashtags: [], source: text ? "plain" : "none" };
}

const MISSING_CREDIT = "a B-roll clip needs a credit that is not on record (see broll credits.txt in the reel's work folder)";

export const postText = (c) => [c.caption, c.hashtags.length ? "" : null, c.hashtags.join(" ") || null].filter((x) => x != null).join("\n").trim();

/** The watcher carries the Vision-scored frame time; old hand-made folders keep the historical 50 ms fallback. */
export function coverMilliseconds(meta = {}, fallback = 50) {
  return Number.isFinite(meta.coverMs) ? Math.max(0, Math.round(meta.coverMs)) : fallback;
}

/**
 * Caption words Greg has ruled out of every post, from his rule book (policy/content-policy.json: the Ghost P&L, his
 * wife, retired framework names and keywords, the hiring portal, income claims, dashes). On his own brand a hit still
 * posts on schedule, with the reason carried as a warning into Scheduled.txt and the notification (Greg 2026-12-08:
 * "dont hold posts anymore for approval even with income claims"); a client brand is unaffected, since this only
 * feeds `warning`, never `draft`, for Greg's own reels. Returns the first rule it breaks, or "".
 */
export function bannedInCaption(text) {
  return policyProblems(text)[0]?.reason || "";
}

/** A reel marked to skip its trial copy: `trial: false` in its metadata or caption file, or #public / #notrial in a name. */
export function publicReel({ entry = "", dir = null, video = "", captionRaw = "", meta = {} } = {}) {
  if (meta?.trial === false) return true;
  if (/(?:^|[\s,{])["']?trial["']?\s*:\s*false\b/im.test(String(captionRaw || ""))) return true;
  return [entry, dir && path.basename(dir), video && path.basename(video)].filter(Boolean).some((name) => /#(public|notrial)\b/i.test(String(name)));
}

/**
 * Every reel also goes out a second time as a separate Trial Reel (Greg 2026-10-31: "every reel that we post, we also
 * post it separately as a trial reel"). The regular reel reaches his followers (and TikTok); the trial copy, Instagram
 * only, is shown to non-followers first. A draft gets no copy, a reel marked #trial is already a trial, and #public /
 * #notrial / trial:false skip the copy.
 */
export function wantsTrialCopy({ draft = false, trial = false, skip = false } = {}) {
  return !draft && !trial && !skip;
}

/**
 * Networks a reel also goes to besides Instagram (Greg 2026-10-31: every reel to TikTok; 2026-11-29: YouTube as a Short,
 * "I want to do the posting through Metricool"; 2026-12-08: LinkedIn as native video, "Yes, add LinkedIn").
 * REEL_PUBLISH_CROSSPOST="" turns them all off, "tiktok" keeps TikTok only. Client reels and trial copies never get these.
 */
export const CROSS_POST = String(process.env.REEL_PUBLISH_CROSSPOST ?? "tiktok,youtube,linkedin").split(",").map((n) => n.trim().toLowerCase()).filter((n) => n === "tiktok" || n === "youtube" || n === "linkedin");

/** The LinkedIn settings for a reel: a native video post (never a PDF), same as the feed carousels. */
export function linkedinData() {
  return { previewIncluded: true, type: "POST" };
}

/** The TikTok settings for a reel: public, comments and duets on, and the AI label whenever the reel carries AI b-roll. */
export function tiktokData(item = {}) {
  return { privacyOption: "PUBLIC_TO_EVERYONE", disableComment: false, disableDuet: false, disableStitch: false, commercialContentThirdParty: false, commercialContentOwnBrand: false, autoAddMusic: false, isAigc: !!item.isAiGenerated };
}

/**
 * Instagram plus the cross-post networks, unless the reel is marked #igonly or its caption is past TikTok's 2,200
 * characters. YouTube only when the reel can be a Short (`short`: vertical, under 3 minutes) and isn't marked #noyoutube.
 */
export function reelProviders({ text = "", names = [], crossPost = CROSS_POST, short = false } = {}) {
  const named = (re) => names.filter(Boolean).some((n) => re.test(String(n)));
  if (named(/#igonly\b/i)) return ["instagram"];
  return ["instagram", ...crossPost.filter((n) => (n !== "tiktok" || String(text).length <= 2200) && (n !== "youtube" || (short && !named(/#no-?(?:youtube|yt)\b/i))))];
}

/** Trial Reel markers are metadata, an explicit #trial name, or placement under Publish/Trial/. */
export function trialReel({ entry = "", dir = null, video = "", captionRaw = "", meta = {}, root = ROOT } = {}) {
  if (meta?.trial === true) return true;
  if (/(?:^|[\s,{])["']?trial["']?\s*:\s*true\b/im.test(String(captionRaw || ""))) return true;
  const names = [entry, dir && path.basename(dir), video && path.basename(video)].filter(Boolean);
  if (names.some((name) => /#trial\b/i.test(String(name)))) return true;
  const relative = path.relative(path.resolve(root), path.resolve(dir || video || path.join(root, entry)));
  return relative.split(path.sep).some((part) => /^trial$/i.test(part));
}

/** Caption safety gate shared with client studio scheduling. */
export function reelDraftWhy({ text, textcheck, preflight }) {
  const hold = (typeof textcheck === "string" ? textcheck : textcheck?.verdict) === "hold";
  return !text ? "there is no caption" : hold ? `its text check is on hold: ${textcheck?.notes?.[0] || "text check reported a hold"}` : preflight === "fail" ? "its check failed" : "";
}

const clipPrefix = (name) => path.basename(name).match(/^(?:CHECK FAILED - )?(Clip \d+) - /i)?.[1];
const firstFile = (dir, filenames) => filenames.filter(Boolean).map((name) => path.join(dir, name)).find((file) => fs.existsSync(file)) || null;

function masterSidecars(video) {
  const dir = path.dirname(video);
  const clip = clipPrefix(video);
  const stem = path.basename(video).replace(VIDEO, "");
  return {
    master: firstFile(dir, [clip && `${clip} - master-check.json`, `${stem} - master-check.json`, "master-check.json"]),
    note: firstFile(dir, [clip && `${clip} - Check notes.txt`, `${stem} - Check notes.txt`, "Check notes.txt"]),
    legacy: firstFile(dir, [clip && `${clip} - check this reel.txt`, "check this reel.txt"]),
  };
}

export function publishMasterCheck(video, source = {}) {
  const local = masterSidecars(video);
  const files = [...new Set([local.master, source?.master].filter(Boolean))];
  const notes = [...new Set([local.note, source?.note, local.legacy, source?.check].filter(Boolean))];
  const noteFailure = notes.find((file) => {
    try { return /^(?:(?:master check(?: status)?|preflight|status)[ :]+)?fail(?:ed)?\b/im.test(fs.readFileSync(file, "utf8")); }
    catch { return false; }
  });
  let reason = noteFailure ? `${path.basename(noteFailure)} records a failed check` : "";
  for (const file of files) {
    try {
      const check = JSON.parse(fs.readFileSync(file, "utf8"));
      if (check.status !== "fail") continue;
      const failures = (check.rules || []).filter((r) => !r.ok && r.severity === "block").map((r) => r.id).join(", ");
      return { reason: `master check failed${failures ? ` (${failures})` : ""}`, masterFile: file, checkFile: noteFailure || notes[0] || null };
    } catch { reason ||= `${path.basename(file)} could not be read`; }
  }
  if (!reason && /^CHECK FAILED - /i.test(path.basename(video))) reason = "the filename records a failed master check";
  return { reason, masterFile: files[0] || null, checkFile: noteFailure || notes[0] || null };
}

function readAutoPost(dir) {
  try { const marker = JSON.parse(fs.readFileSync(path.join(dir, AUTO_POST_MARKER), "utf8")); return marker && typeof marker === "object" ? marker : null; } catch { return null; }
}

/** One dropped item: a folder or a loose video. Returns null when it holds no usable video yet. */
export function readItem(entry, { root = ROOT, now = Date.now(), settle = 60000, sourceRoots = SOURCE_ROOTS, client = false } = {}) {
  const full = path.join(root, entry);
  let st;
  try { st = fs.statSync(full); } catch { return null; }
  let video = null, captionFile = null, dir = null, metaFrom = null, textcheckFrom = null, source, noted = false;
  let metaPath = null;
  if (st.isDirectory()) {
    if (entry === SCHEDULED || entry === FAILED || entry.startsWith(".")) return null;
    dir = full;
    const files = fs.readdirSync(full).filter((f) => !f.startsWith("."));
    // A folder `reel youtube` delivered posts as a YouTube video (Greg 2026-11-29), never as an Instagram reel.
    noted = files.some((f) => f.toLowerCase() === CLIENT_REEL_NOTE.toLowerCase());
    // The note wins over every kind of folder, a YouTube one included.
    if (noted) return { entry, dir, video: null, problem: `${CLIENT_REEL_NOTE}: this reel is not to be posted` };
    if (!client && isYouTubeFolder(files)) return readYouTubeItem(entry, full, files, { root, now, settle });
    const videos = files.filter((f) => VIDEO.test(f) && !SKIP_VIDEO.test(f)).sort().map((f) => path.join(full, f));
    // Failed clips stay in a shared Clips folder without holding up its other videos.
    video = videos.find((file) => !publishMasterCheck(file).reason) || videos[0] || null;
    // A Clips folder pairs "Clip 2 - caption.txt" with "Clip 2 - <hook>.mp4"; a reel folder has caption.txt.
    const prefix = video && clipPrefix(video);
    const cap = files.find((f) => prefix && f === `${prefix} - caption.txt`) || files.find((f) => /^caption\.txt$/i.test(f)) || files.find((f) => /caption.*\.txt$/i.test(f));
    captionFile = cap ? path.join(full, cap) : null;
  } else if (VIDEO.test(entry)) {
    video = full;
    const sidecarRoot = path.dirname(full);
    const stem = entry.replace(VIDEO, "");
    const clip = clipPrefix(full);
    const localStem = path.basename(stem);
    for (const c of [`${localStem}.txt`, `${localStem} - caption.txt`, `${localStem} caption.txt`, clip ? `${clip} - caption.txt` : null].filter(Boolean)) if (!captionFile && fs.existsSync(path.join(sidecarRoot, c))) captionFile = path.join(sidecarRoot, c);
    // A video dragged in on its own: find the delivered folder it came from (same name and size) and take that
    // folder's caption and check results, so a clip dropped without its caption file still posts with its caption.
    source = findSource(path.basename(entry), st.size, { roots: sourceRoots });
    if (source && !captionFile) {
      captionFile = source.captionFile;
      metaFrom = source.meta;
      textcheckFrom = source.textcheck;
    }
    noted = !!source && fs.existsSync(path.join(source.dir, CLIENT_REEL_NOTE));
  } else return null;
  if (noted) return { entry, dir, video, problem: `${CLIENT_REEL_NOTE}: this reel is not to be posted` };
  if (!video) return { entry, dir, video: null, problem: "no video in it" };
  // Still copying in: wait until the file has not changed for a minute.
  const vst = fs.statSync(video);
  if (now - vst.mtimeMs < settle) return { entry, dir, video, waiting: true };
  const captionRaw = captionFile ? fs.readFileSync(captionFile, "utf8") : "";
  const caption = parseCaption(captionRaw);
  let meta = {};
  // The watcher leaves .reel.json in a reel folder and ".Clip 2.reel.json" per clip in a Clips folder.
  const prefix = clipPrefix(video);
  for (const f of [prefix ? `.${prefix}.reel.json` : null, ".reel.json"].filter(Boolean)) {
    try { meta = JSON.parse(fs.readFileSync(path.join(dir || path.dirname(video), f), "utf8")); metaPath = path.join(dir || path.dirname(video), f); break; } catch {}
  }
  if (metaFrom) { try { meta = JSON.parse(fs.readFileSync(metaFrom, "utf8")); metaPath = metaFrom; } catch {} }
  const files = dir ? fs.readdirSync(dir) : [];
  const ai = meta.isAiGenerated ?? files.some((f) => /^b-roll \d+/i.test(f) || /runway usage/i.test(f));
  const warnings = [];
  const master = publishMasterCheck(video, source);
  let draft = !!master.reason, why = master.reason;
  if (meta.preflight === "fail") { draft = true; why = "its preflight failed"; }
  const textcheckFile = (dir && fs.existsSync(path.join(dir, "textcheck.json")) ? path.join(dir, "textcheck.json") : null) || textcheckFrom;
  let textcheck = meta.textcheck || null;
  if (textcheckFile) {
    try { textcheck = JSON.parse(fs.readFileSync(textcheckFile, "utf8")); }
    catch { textcheck = { verdict: "hold", notes: ["textcheck-unavailable: textcheck.json could not be read"] }; }
  }
  const textVerdict = typeof textcheck === "string" ? textcheck : textcheck?.verdict;
  if (textVerdict === "hold") {
    const reason = (typeof textcheck === "object" && textcheck?.notes?.[0]) || "text check reported a hold";
    draft = true;
    why = `its text check is on hold: ${reason}`;
  }
  // The render reviewer's notes do not hold a reel back (Greg 2026-10-22: dropping it is the approval, and the
  // reviewer flags intended effects too); they go into the receipt to look at.
  const notes = meta.obvious ? [meta.obvious] : [];
  if (!caption.caption) { draft = true; why = "there is no caption"; }
  if (client) { why = reelDraftWhy({ text: postText(caption), textcheck, preflight: meta.preflight }); draft = !!why; }
  // A reel Auto post moved in: in Drafts mode it only ever drafts; without its check file it drafts either way.
  const auto = client && dir ? readAutoPost(dir) : null;
  if (!client) warnings.push(...policyProblems(postText(caption)).map((p) => p.reason));
  if (master.reason) { draft = true; why = master.reason; }
  if (auto && !draft && !metaPath) { draft = true; why = "auto post: the reel's check file is missing"; }
  if (auto && !draft && auto.mode === "draft") { draft = true; why = "auto post is set to Drafts, so it waits for you in Metricool"; }
  if (!draft && Number(meta.creditsMissing) > 0) { draft = true; why = MISSING_CREDIT; }
  const trial = trialReel({ entry, dir, video, captionRaw, meta, root });
  const trialCopy = !client && wantsTrialCopy({ draft, trial, skip: !trial && publicReel({ entry, dir, video, captionRaw, meta }) });
  const text = creditText(postText(caption), meta.credits || []);
  // A Short needs a vertical video under 3 minutes: read the file only when YouTube is one of the cross-post networks.
  const short = !client && CROSS_POST.includes("youtube") && shortEligible(probe(video));
  const providers = client ? [] : reelProviders({ text, names: [entry, dir && path.basename(dir), video && path.basename(video)], short });
  const youtube = providers.includes("youtube") ? youtubeData({ type: "short", title: shortTitle(path.basename(video), caption.caption), isAiGenerated: !!ai }) : null;
  return { root, entry, dir, video, captionFile, caption, notes, text, isAiGenerated: !!ai, coverMs: coverMilliseconds(meta), draft, why, warning: client ? "" : [...new Set(warnings)].join("; "), trial, trialCopy, instagramType: trial ? "TRIAL_REEL" : "REEL", providers, tiktok: providers.includes("tiktok") ? tiktokData({ isAiGenerated: !!ai }) : null, youtube, linkedin: providers.includes("linkedin") ? linkedinData() : null, metaFile: metaPath, checkFile: master.checkFile, masterFile: master.masterFile, masterFailure: master.reason, textcheckFile: textcheckFile || null, droppedAt: Math.round(st.mtimeMs) };
}

/**
 * A dropped YouTube folder: one long video for YouTube only, never Instagram (no trial copy, no story clip). Drafts on a
 * failed master check or no READY title + thumbnail pair. A broken caption rule in the title or description no longer
 * drafts it; it posts on schedule with the reason carried as a warning (Greg 2026-12-08).
 */
function readYouTubeItem(entry, dir, files, { root, now, settle }) {
  const yt = readYouTube(dir, files);
  if (!yt.video) return { entry, dir, video: null, kind: "youtube", problem: yt.problem };
  const vst = fs.statSync(yt.video);
  if (now - vst.mtimeMs < settle) return { entry, dir, video: yt.video, kind: "youtube", waiting: true };
  let meta = {}, metaFile = null;
  try { metaFile = path.join(dir, ".reel.json"); meta = JSON.parse(fs.readFileSync(metaFile, "utf8")); } catch { metaFile = null; }
  const ai = meta.isAiGenerated ?? files.some((f) => /^b-roll \d+/i.test(f) || /runway usage/i.test(f));
  const master = publishMasterCheck(yt.video);
  const banned = bannedInCaption(`${yt.title}\n${yt.text}`);
  const text = creditText(yt.text, meta.credits || []);
  const why = text.length > 5000 ? "the description has no room for the B-roll credit"
    : master.reason || yt.draftWhy || (Number(meta.creditsMissing) > 0 ? MISSING_CREDIT : "");
  return {
    kind: "youtube", root, entry, dir, video: yt.video, upload: yt.upload, thumbnail: yt.thumbnail, uploadThumb: yt.uploadThumb,
    needsFit: yt.needsFit, fitWhy: yt.fitWhy, problem: yt.problem || undefined, title: yt.title, pair: yt.pair,
    text, firstComment: yt.firstComment, isAiGenerated: !!ai, draft: !!why, why,
    warning: banned ? `${banned} (title or description)` : "",
    providers: ["youtube"], youtube: youtubeData({ type: "video", title: yt.title, isAiGenerated: !!ai }),
    durationS: yt.durationS, bytes: yt.bytes, studio: yt.studio, notes: meta.obvious ? [meta.obvious] : [],
    caption: { caption: text, hashtags: [], source: "youtube" }, captionFile: path.join(dir, "description.txt"),
    trial: false, trialCopy: false, instagramType: null, tiktok: null, linkedin: null, coverMs: null,
    metaFile, checkFile: master.checkFile, masterFile: master.masterFile, masterFailure: master.reason, textcheckFile: null,
    droppedAt: Math.round(fs.statSync(dir).mtimeMs),
  };
}

// Where delivered reels live: the Desktop Reels folder (where the drop folders deliver).
export const SOURCE_ROOTS = [process.env.REEL_WATCH_DONE || path.join(os.homedir(), "Desktop", "Reels")];

/** The delivered folder a loose video came from: same file name and size. Returns its caption, meta and note. */
export function findSource(name, size, { roots = SOURCE_ROOTS } = {}) {
  for (const r of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(r, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith("Raw - ") && d.name !== "Publish" && d.name !== "Music").map((d) => path.join(r, d.name)); } catch { continue; }
    for (const d of dirs) {
      const f = path.join(d, name);
      try { if (fs.statSync(f).size !== size) continue; } catch { continue; }
      const clip = clipPrefix(name);
      const pick = (...c) => c.map((x) => x && path.join(d, x)).find((x) => x && fs.existsSync(x)) || null;
      const { master, note, legacy: check } = masterSidecars(f);
      return { dir: d, captionFile: pick(clip ? `${clip} - caption.txt` : null, "caption.txt"), meta: pick(clip ? `.${clip}.reel.json` : null, ".reel.json"), check, note, master, textcheck: pick("textcheck.json") };
    }
  }
  return null;
}

/** Everything waiting in the folder, oldest drop first. */
export function scan({ root = ROOT, now = Date.now() } = {}) {
  if (!fs.existsSync(root)) return [];
  const entries = fs.readdirSync(root).flatMap((entry) => {
    if (!/^trial$/i.test(entry)) return [entry];
    const folder = path.join(root, entry);
    try { return fs.statSync(folder).isDirectory() ? fs.readdirSync(folder).map((child) => path.join(entry, child)) : [entry]; }
    catch { return [entry]; }
  });
  return entries.map((e) => readItem(e, { root, now })).filter(Boolean)
    // Oldest drop first; things dropped in the same few minutes go in name order (Clip 1 before Clip 2).
    .sort((a, b) => Math.floor((a.droppedAt || 0) / 300000) - Math.floor((b.droppedAt || 0) / 300000) || a.entry.localeCompare(b.entry, undefined, { numeric: true }));
}

/** File an item under Scheduled/ or Not posted/ with a receipt next to it. */
export function fileItem(item, { status, receipt, root = item.root || ROOT, destination = null, name = null }) {
  const destDir = destination || path.join(root, status === "failed" ? FAILED : SCHEDULED);
  fs.mkdirSync(destDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
  if (item.dir) {
    // A Clips folder with more videos left: move only the posted clip (and its own files) out.
    const rest = fs.readdirSync(item.dir).filter((f) => VIDEO.test(f) && !SKIP_VIDEO.test(f) && path.join(item.dir, f) !== item.video);
    if (rest.length) {
      const sub = destination ? uniquePath(path.join(destDir, name || path.basename(item.dir))) : path.join(destDir, `${path.basename(item.dir)} - ${path.basename(item.video).replace(VIDEO, "")}`);
      fs.mkdirSync(sub, { recursive: true });
      const prefix = clipPrefix(item.video);
      for (const f of fs.readdirSync(item.dir)) if (f === path.basename(item.video) || (prefix && f.startsWith(prefix + " "))) fs.renameSync(path.join(item.dir, f), path.join(sub, f));
      fs.writeFileSync(path.join(sub, status === "failed" ? "Why it did not post.txt" : "Scheduled.txt"), receipt);
      return sub;
    }
    const dest = uniquePath(path.join(destDir, name || path.basename(item.dir)));
    fs.renameSync(item.dir, dest);
    fs.writeFileSync(path.join(dest, status === "failed" ? "Why it did not post.txt" : "Scheduled.txt"), receipt);
    return dest;
  }
  const sub = uniquePath(path.join(destDir, name || `${path.basename(item.video).replace(VIDEO, "")} (${stamp})`));
  fs.mkdirSync(sub, { recursive: true });
  fs.renameSync(item.video, path.join(sub, path.basename(item.video)));
  if (item.captionFile && fs.existsSync(item.captionFile)) fs.renameSync(item.captionFile, path.join(sub, path.basename(item.captionFile)));
  fs.writeFileSync(path.join(sub, status === "failed" ? "Why it did not post.txt" : "Scheduled.txt"), receipt);
  return sub;
}

function uniquePath(p) {
  if (!fs.existsSync(p)) return p;
  for (let i = 2; ; i++) if (!fs.existsSync(`${p} (${i})`)) return `${p} (${i})`;
}

/**
 * The posting day: the first day from today with no Instagram reel scheduled yet (`taken` = ["YYYY-MM-DD"]), and
 * today only when its best hour is still 2 h out. `bestByDay` = {day: [hours, best first]} from Metricool.
 * `busy` = {day: [hours]} of every other post that day (carousels, statics, drafts): a reel never goes within
 * `minGap` hours of one (Greg 2026-10-22: "dont post them at the same time as other posts"). `notBefore` (a day) places
 * a reel's trial copy on its regular reel's day or later.
 */
export function pickSlot({ now, taken = [], bestByDay = {}, busy = {}, tz = "America/Phoenix", minLead = 2, minGap = 2, fallbackHour = 18, dayHours = [8, 21], notBefore = null }) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
  const parts = (d) => Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  const p = parts(now);
  const today = `${p.year}-${p.month}-${p.day}`, hourNow = Number(p.hour);
  for (let k = 0; k < 14; k++) {
    const d = new Date(now.getTime() + k * 86400000);
    const q = parts(d);
    const day = `${q.year}-${q.month}-${q.day}`;
    if (taken.includes(day) || (notBefore && day < notBefore)) continue;
    const clear = (h) => (busy[day] || []).every((b) => Math.abs(b - h) >= minGap) && (day !== today || h >= hourNow + minLead);
    // The best hours first; when every best hour is next to another post, any clear daytime hour nearest the best one.
    const best = bestByDay[day] || [fallbackHour];
    let hour = best.find(clear);
    if (hour == null) {
      const all = []; for (let h = dayHours[0]; h <= dayHours[1]; h++) all.push(h);
      hour = all.filter(clear).sort((a, b) => Math.abs(a - best[0]) - Math.abs(b - best[0]))[0];
    }
    if (hour == null) continue;
    return { day, hour };
  }
  return null;
}

/* ---------- the temporary public link ---------- */

export function cloudflaredBin(env = process.env) {
  for (const c of [env.REEL_CLOUDFLARED, path.join(env.REEL_CACHE || path.join(os.homedir(), ".cache", "reel-editor"), "bin", "cloudflared")].filter(Boolean)) {
    try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {}
  }
  return null;
}

const TYPES = { ".mov": "video/quicktime", ".m4v": "video/x-m4v", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png" };

/**
 * Child process body: serve one file (or a video and its thumbnail, for YouTube) at random paths through one quick
 * tunnel. The state file holds `url` (the first file) and `urls` (all of them, in order).
 */
export async function serveChild(fileOrFiles, { maxMinutes = 30 } = {}) {
  const list = (Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles]).filter(Boolean);
  const names = list.map((f) => `${crypto.randomBytes(12).toString("hex")}${path.extname(f).toLowerCase() || ".mp4"}`);
  const server = http.createServer((req, res) => {
    const i = names.findIndex((n) => req.url === `/${n}`);
    if (i < 0) { res.writeHead(404); return res.end(); }
    const file = list[i];
    const size = fs.statSync(file).size;
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    const type = TYPES[path.extname(file).toLowerCase()] || "video/mp4";
    if (range) {
      const a = range[1] ? Number(range[1]) : 0, b = range[2] ? Number(range[2]) : size - 1;
      res.writeHead(206, { "Content-Type": type, "Content-Length": b - a + 1, "Content-Range": `bytes ${a}-${b}/${size}`, "Accept-Ranges": "bytes" });
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(file, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const cf = spawn(cloudflaredBin(), ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "pipe", "pipe"] });
  let url = null;
  const onData = (d) => {
    const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && !url) {
      const urls = names.map((n) => `${m[0]}/${n}`);
      url = urls[0];
      fs.writeFileSync(STATE, JSON.stringify({ url, urls, pid: process.pid, cf: cf.pid, file: list[0], files: list, started: Date.now() }));
    }
  };
  cf.stdout.on("data", onData);
  cf.stderr.on("data", onData);
  const quit = () => { try { cf.kill("SIGTERM"); } catch {} server.close(); try { fs.rmSync(STATE, { force: true }); } catch {} process.exit(0); };
  cf.on("exit", () => { if (!url) quit(); }); // cloudflared gave up (a 429 from Cloudflare): don't sit here for half an hour
  process.on("SIGTERM", quit);
  process.on("SIGINT", quit);
  setTimeout(quit, maxMinutes * 60000);
}

/** Start serving `file` in the background and wait until its public link answers. Returns the link. */
export async function serve(file, opts = {}) {
  return (await serveFiles([file], opts))[0];
}

/** A video and its thumbnail through one tunnel (Metricool needs both links in the same post). Returns { video, thumbnail }. */
export async function servePair(video, thumbnail, opts = {}) {
  const [v, t] = await serveFiles([video, thumbnail], opts);
  return { video: v, thumbnail: t };
}

/**
 * How fast a link hands out its first bytes, in bytes a second (a 16 MB range read). Free quick tunnels differ a lot
 * from one to the next: 2026-11-29 one gave 2 MB/s and Metricool gave up on a 140 MB YouTube video ("the origin server
 * took too long to respond"); the next three gave 19 to 28 MB/s.
 */
export async function linkSpeed(url, { bytes = 16 * 1048576, fetchImpl = fetch } = {}) {
  const t0 = Date.now();
  const res = await fetchImpl(url, { headers: { Range: `bytes=0-${bytes - 1}` } });
  let got = 0;
  for await (const chunk of res.body) got += chunk.length;
  return got / Math.max(0.001, (Date.now() - t0) / 1000);
}

/**
 * Serve several files through one quick tunnel and wait until every link answers. Returns the links in order. A big
 * file (a long YouTube video) needs a tunnel fast enough for Metricool to fetch the whole file in about 40 s: a slower
 * one is closed and a new one opened, up to `tries` times.
 */
export async function serveFiles(files, opts = {}) {
  const sizes = files.map((f) => { try { return fs.statSync(f).size; } catch { return 0; } });
  const biggest = Math.max(0, ...sizes);
  const need = opts.minSpeed ?? (biggest > 64 * 1048576 ? biggest / 40 : 0);
  const tries = need ? opts.tries ?? 3 : 1;
  let lastSpeed = 0;
  for (let t = 1; t <= tries; t++) {
    const urls = await serveFilesOnce(files, opts);
    if (!need) return urls;
    try { lastSpeed = await linkSpeed(urls[sizes.indexOf(biggest)]); } catch { lastSpeed = 0; }
    if (lastSpeed >= need) return urls;
    console.error(`[reel] temporary link ${t} of ${tries} gives ${(lastSpeed / 1048576).toFixed(1)} MB/s, under the ${(need / 1048576).toFixed(1)} MB/s this ${Math.round(biggest / 1048576)} MB file needs: opening a new one`);
    await stop({ state: opts.state || STATE });
    if (t < tries) await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 20000)); // Cloudflare answers 429 to quick tunnels opened back to back
  }
  await stop({ state: opts.state || STATE });
  throw new Error(`no temporary link was fast enough for a ${Math.round(biggest / 1048576)} MB file (best ${(lastSpeed / 1048576).toFixed(1)} MB/s, needs ${(need / 1048576).toFixed(1)}): try again in an hour`);
}

async function serveFilesOnce(files, { timeoutMs = 120000, script, state = STATE } = {}) {
  if (!cloudflaredBin()) throw new Error("cloudflared is not installed (scripts/install-cloudflared.sh)");
  await stop({ state });
  const child = spawn(process.execPath, [script, "serve-child", ...files], { detached: true, stdio: "ignore", env: { ...process.env, REEL_PUBLISH_STATE: state } });
  child.unref();
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    await new Promise((r) => setTimeout(r, 1000));
    let st = null;
    try { st = JSON.parse(fs.readFileSync(state, "utf8")); } catch {}
    if (!st?.url) continue;
    // A brand-new trycloudflare name needs a few seconds in DNS; asking too early makes the Mac cache the miss.
    if (!st.ready) { await new Promise((r) => setTimeout(r, 10000)); st.ready = true; fs.writeFileSync(state, JSON.stringify(st)); }
    try {
      const urls = st.urls || [st.url];
      const ok = await Promise.all(urls.map((u) => fetch(u, { method: "HEAD" }).then((r) => r.ok, () => false)));
      if (ok.every(Boolean)) return urls;
    } catch {}
  }
  await stop({ state });
  // No link ever came up (2026-11-29: Cloudflare answered 429 after several quick tunnels in a few minutes), so the state
  // file never named the server: close it by its own pid.
  try { process.kill(child.pid, "SIGTERM"); } catch {}
  throw new Error("the temporary link did not come up within two minutes");
}

/** Close the temporary link. */
export async function stop({ state = STATE } = {}) {
  let st = null;
  try { st = JSON.parse(fs.readFileSync(state, "utf8")); } catch { return false; }
  for (const pid of [st.cf, st.pid]) { try { process.kill(pid, "SIGTERM"); } catch {} }
  try { fs.rmSync(state, { force: true }); } catch {}
  return true;
}

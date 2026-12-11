import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { studioPaths, studioDir, withDefaults, studioLog } from "./content-studio.mjs";
import { AUTO_POST_MARKER, CLIENT_REEL_NOTE, readItem } from "./publish-folder.mjs";
import { publishClaims } from "./studio-publish.mjs";
import { clientStatus, clientNotify } from "./client-status.mjs";
import { ensureDir, readJSON as readStrict, writeJSON } from "./util.mjs";

const readJSON = (file, fallback) => { try { return readStrict(file); } catch (e) { if (fallback !== undefined) return fallback; throw e; } };

/**
 * Auto post for client kits: a finished reel moves from the delivery folder into the studio's Publish folder by
 * itself, so the posting routine picks it up (as a Metricool draft or posted, by the autoPost setting). Called by
 * scripts/watch-reel.sh at the end of a client job; Greg's own Macs never reach it (no REEL_CLIENT_MODE).
 *
 * Every move happens at most once: a ledger file (.studio/autopost/<key>.json) is written with flag "wx" before the
 * move, keyed by the raw clip's content (its size and first 4 MB), so a renamed copy of the same clip is not moved
 * twice. A failed move leaves the reel where it is and asks the client to drag it.
 */

export const AUTO_POST_JOBS = ["reel", "broll", "runway", "stitch", "long"];
export const REMINDER_DAYS = 14;
const STUCK_MINUTES = 10;

// What the client reads when a reel stayed where it was. Plain words; each says what to do.
const TEXT = {
  metricool: "Auto post is waiting for Metricool setup. Open the setup page to finish it.",
  already: "This reel was already sent once, so it stayed on your Desktop. Drag it into Publish if you want it posted again.",
  duplicate: "This video is already in Publish or Made, so it stayed on your Desktop. Drag it into Publish if you want it posted again.",
  claim: "This reel is being posted right now, so it stayed on your Desktop. Drag it into Publish later if you want it posted again.",
  stuck: "Auto post stopped part way through this reel, so it stayed on your Desktop. Drag it into Publish yourself.",
  failedBefore: "Auto post could not move this reel last time, so it stayed on your Desktop. Drag it into Publish yourself.",
};
const VIDEO = /\.(mp4|mov|m4v)$/i;
const SKIP_VIDEO = /^(b-roll \d+|clip \d+ - cover|story-clip\.)/i;
const clipNumber = (name) => name.match(/^(?:CHECK FAILED - )?Clip (\d+) - /i)?.[1] || null;

const autopostDir = (paths) => path.join(paths.state, "autopost");
const stagingDir = (paths) => path.join(paths.publish, ".autopost-staging");

/** sha256 of a file's size and its first 4 MB: the same footage gives the same key under any name. */
function fingerprint(file) {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size, buffer = Buffer.alloc(Math.min(size, 4 * 1024 * 1024));
    fs.readSync(fd, buffer, 0, buffer.length, 0);
    hash.update(String(size)).update(buffer);
  } finally { fs.closeSync(fd); }
  return hash.digest("hex");
}

/** The key of a raw clip (a stitch job's raw is a folder of clips: the keys of its videos, in order). */
export function rawKey(raw) {
  if (!fs.statSync(raw).isDirectory()) return fingerprint(raw);
  const keys = fs.readdirSync(raw).filter((f) => VIDEO.test(f) && !f.startsWith(".")).map((f) => fingerprint(path.join(raw, f))).sort();
  return createHash("sha256").update(keys.join(",")).digest("hex");
}

const insideDir = (parent, child) => { const rel = path.relative(parent, child); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); };

function videosIn(dir) {
  try { return fs.readdirSync(dir).filter((f) => VIDEO.test(f) && !SKIP_VIDEO.test(f) && !f.startsWith(".")).sort(); } catch { return []; }
}

/** name|size of every video already in Publish (any depth up to 3, so Scheduled and Not posted too) and in Made. */
function knownVideos(paths) {
  const seen = new Set();
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || e.name === "ledger") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth > 0) walk(full, depth - 1); }
      else if (VIDEO.test(e.name)) { try { seen.add(`${e.name}|${fs.statSync(full).size}`); } catch {} }
    }
  };
  walk(paths.publish, 3);
  walk(paths.made, 3);
  return seen;
}

function uniqueName(dir, name) {
  let candidate = name;
  for (let n = 2; fs.existsSync(path.join(dir, candidate)); n++) candidate = `${name} (${n})`;
  return candidate;
}

function moveFile(from, to, rename) {
  try { rename(from, to); return false; }
  catch (e) { if (e.code !== "EXDEV") throw e; fs.copyFileSync(from, to); return true; }
}

/** A whole delivered folder into Publish: one rename, or (another disk) a copy into a hidden staging folder first. */
function moveFolder(source, dest, paths, rename) {
  try { rename(source, dest); return; } catch (e) { if (e.code !== "EXDEV") throw e; }
  ensureDir(stagingDir(paths));
  const stage = path.join(stagingDir(paths), randomUUID());
  try { fs.cpSync(source, stage, { recursive: true }); rename(stage, dest); }
  catch (e) { fs.rmSync(stage, { recursive: true, force: true }); throw e; }
  fs.rmSync(source, { recursive: true, force: true });
}

/** One clip of a Clips folder (its video and its sidecars) into its own Publish folder, through a staging folder. */
function moveClip(sourceDir, files, dest, marker, paths, rename) {
  ensureDir(stagingDir(paths));
  const stage = path.join(stagingDir(paths), randomUUID());
  fs.mkdirSync(stage);
  const placed = [], copied = [];
  try {
    for (const f of files) {
      if (moveFile(path.join(sourceDir, f), path.join(stage, f), rename)) copied.push(f);
      placed.push(f);
    }
    writeJSON(path.join(stage, AUTO_POST_MARKER), marker);
    rename(stage, dest);
  } catch (e) {
    for (const f of placed) { if (!copied.includes(f)) { try { fs.renameSync(path.join(stage, f), path.join(sourceDir, f)); } catch {} } }
    fs.rmSync(stage, { recursive: true, force: true });
    throw e;
  }
  for (const f of copied) fs.rmSync(path.join(sourceDir, f), { force: true });
}

const clipFiles = (dir, k) => fs.readdirSync(dir).filter((f) => f.startsWith(`Clip ${k} - `) || f.startsWith(`CHECK FAILED - Clip ${k} - `) || f.startsWith(`.Clip ${k}.`));

/**
 * Move one finished delivery into Publish when it is allowed. Returns {moved, skipped[], failed[]}; never throws for
 * a reel that simply cannot move. `rename` and `notify` are there for tests.
 */
export function autoPostFolder({ folder, raw, mode, studio, env = process.env, now = new Date(), rename = fs.renameSync, notify = clientNotify } = {}) {
  const out = { moved: [], skipped: [], failed: [] };
  const notices = [];
  const skip = (reason, name, text) => { out.skipped.push({ name: name || null, reason }); if (text && !notices.includes(text)) notices.push(text); return out; };
  // One STATUS line and one notification for everything a run left on the Desktop.
  const tell = (paths, text, action) => {
    clientStatus(paths, "autopost-skipped", text, now, { action });
    notify("Reel stayed on your Desktop", text);
  };
  if (env.REEL_CLIENT_MODE !== "1") return skip("not a client kit");
  if (!AUTO_POST_JOBS.includes(mode)) return skip(`${mode} does not move`);
  const paths = studioPaths(studio || studioDir(null, env));
  if (!fs.existsSync(paths.config)) return skip("no studio.json");
  let config;
  try { config = withDefaults(readJSON(paths.config)); } catch { return skip("studio.json cannot be read"); }
  if (!["draft", "on"].includes(config.autoPost)) return skip("auto post is off");
  if (config.publish?.mode === "off") return skip("posting is off");
  if (!String(config.metricool?.blogId || "").trim()) {
    skip("Metricool is not set up");
    tell(paths, TEXT.metricool, "Open the setup page and choose your Metricool brand.");
    return out;
  }
  folder = path.resolve(folder);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return skip("no delivery folder");
  if (insideDir(paths.root, folder)) return skip("the folder is already in the studio");
  const rawName = raw ? path.basename(raw) : "";
  if (/#hold\b/i.test(rawName)) return skip("the clip is marked #hold");
  if (fs.readdirSync(folder).some((f) => f.toLowerCase() === CLIENT_REEL_NOTE.toLowerCase())) return skip("the folder says not to post it");

  let rawId;
  try { rawId = rawKey(raw); } catch { return skip("the raw clip is not readable"); }
  const known = knownVideos(paths);
  const claims = (() => { try { return publishClaims({ paths }); } catch { return []; } })();
  const label = path.basename(folder);
  const units = mode === "long"
    ? videosIn(folder).map((video) => ({ video, clip: clipNumber(video) })).filter((u) => u.clip).map((u) => ({ ...u, key: `${rawId}-clip${u.clip}`, name: `${label} - Clip ${u.clip}` }))
    : [{ video: null, clip: null, key: rawId, name: label }];
  if (!units.length) return skip("no clips to move");

  ensureDir(autopostDir(paths));
  for (const unit of units) {
    const ledger = path.join(autopostDir(paths), `${unit.key}.json`);
    if (fs.existsSync(ledger)) {
      const saved = readJSON(ledger, {});
      const age = now.getTime() - (fs.statSync(ledger).mtimeMs || 0);
      if (saved.state === "moving" && age > STUCK_MINUTES * 60000) skip("a move was left unfinished", unit.name, TEXT.stuck);
      else if (saved.state === "failed") skip("already moved once", unit.name, TEXT.failedBefore);
      else skip("already moved once", unit.name, TEXT.already);
      continue;
    }
    const videos = unit.clip ? [unit.video] : videosIn(folder);
    if (!videos.length) { skip("no video in the folder", unit.name); continue; }
    if (videos.some((v) => known.has(`${v}|${fs.statSync(path.join(folder, v)).size}`))) { skip("the same video is already in Publish or Made", unit.name, TEXT.duplicate); continue; }
    if (claims.some((c) => videos.includes(c.video) || c.entry === unit.name)) { skip("a posting claim names it", unit.name, TEXT.claim); continue; }

    const dest = path.join(paths.publish, uniqueName(paths.publish, unit.name));
    const marker = { mode: config.autoPost, key: unit.key, movedAt: now.toISOString(), from: folder, raw: rawName };
    try { fs.writeFileSync(ledger, JSON.stringify({ ...marker, state: "moving", dest }, null, 2) + "\n", { flag: "wx" }); }
    catch (e) { if (e.code === "EEXIST") { skip("already moved once", unit.name, TEXT.already); continue; } throw e; }

    const markerFile = path.join(folder, AUTO_POST_MARKER);
    try {
      ensureDir(paths.publish);
      if (unit.clip) moveClip(folder, clipFiles(folder, unit.clip), dest, marker, paths, rename);
      else { writeJSON(markerFile, marker); moveFolder(folder, dest, paths, rename); }
      writeJSON(ledger, { ...marker, state: "moved", dest });
      // What will Publish do with it? A held or failed reel, or a text check hold, is saved as a draft whatever the setting.
      let draft = true;
      try { const item = readItem(path.basename(dest), { root: paths.publish, client: true, settle: 0 }); draft = !!(item && (item.draft || item.problem || item.waiting)); } catch {}
      out.moved.push({ name: path.basename(dest), dest, draft });
      for (const v of videos) known.add(`${v}|${fs.statSync(path.join(dest, v)).size}`);
    } catch (e) {
      if (!unit.clip) fs.rmSync(markerFile, { force: true });
      try { writeJSON(ledger, { ...marker, state: "failed", dest, error: String(e.message || e) }); } catch {}
      out.failed.push({ name: unit.name, error: String(e.message || e) });
    }
  }

  for (const m of out.moved) studioLog(paths, `autopost: moved ${m.name} (${config.autoPost})`);
  for (const f of out.failed) studioLog(paths, `autopost: could not move ${f.name}: ${f.error}`);
  if (out.moved.length) {
    // The words "draft" and "check" would count as needs-action in the status; this line is good news, so say it plainly.
    const names = out.moved.map((m) => m.name).join(", ");
    const drafts = out.moved.filter((m) => m.draft).map((m) => m.name).join(", ");
    const live = out.moved.filter((m) => !m.draft).map((m) => m.name).join(", ");
    const draftWords = (who) => `${who} will be saved as a draft for you to look at.`;
    clientStatus(paths, "autopost", `Queued for Metricool: ${names}.${drafts ? ` ${draftWords(drafts)}` : ""}`, now, { action: "All good" });
    notify("Reel on its way", [live && `${live} goes out on its own.`, drafts && draftWords(drafts)].filter(Boolean).join(" "));
    if (config.autoPost === "draft") {
      try { fs.writeFileSync(path.join(autopostDir(paths), "started.json"), JSON.stringify({ at: now.toISOString() }) + "\n", { flag: "wx" }); } catch {}
    }
  }
  if (out.failed.length) {
    clientStatus(paths, "autopost", `Auto post could not move ${out.failed.map((f) => f.name).join(", ")}. Drag its folder into Publish yourself.`, now, { action: "Drag the reel folder into Publish." });
    notify("Reel not moved", `Drag ${out.failed[0].name} into Publish yourself.`);
  }
  if (notices.length) tell(paths, notices.join(" "), "Drag the reel folder into Publish if you want it posted.");
  autoPostReminder(paths, config, now);
  return out;
}

/** After 14 days of Drafts, a STATUS line suggests switching to On (once a day). Never switches by itself. */
export function autoPostReminder(paths, config, now = new Date()) {
  if (config.autoPost !== "draft") return false;
  const started = readJSON(path.join(autopostDir(paths), "started.json"), null);
  const since = started?.at ? Date.parse(started.at) : NaN;
  if (!Number.isFinite(since) || now.getTime() - since < REMINDER_DAYS * 86400000) return false;
  const file = path.join(autopostDir(paths), "reminder.json");
  const last = Date.parse(readJSON(file, {})?.at || "");
  if (Number.isFinite(last) && now.getTime() - last < 86400000) return false;
  clientStatus(paths, "autopost-reminder", `Auto post has sent Drafts for ${REMINDER_DAYS} days. When you like what you see, choose On in your setup so reels post on their own.`, now, { action: "Choose On for Auto post when you are ready." });
  writeJSON(file, { at: now.toISOString() });
  return true;
}

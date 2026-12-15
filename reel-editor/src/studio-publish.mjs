import { spawn } from "node:child_process";
import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadStudio, readPosts, logPost, studioLog, parseTime } from "./content-studio.mjs";
import { readItem, fileItem, stop, tiktokData, publicReel, FAILED, SCHEDULED, SOURCE_ROOTS } from "./publish-folder.mjs";
import { reelDetails, reelMadeName, recordReelSuccess } from "./studio-reels.mjs";
import { zonedNow, addDays } from "./daily.mjs";
import { clientStatus, clientNotify } from "./client-status.mjs";
import { recordPublish, publishNotice } from "./progress.mjs";
import { hostFiles } from "./studio-host.mjs";
import { PKG_ROOT, ensureDir } from "./util.mjs";
import { probe, shortEligible } from "./publish-youtube.mjs";
import { cutStoryClip, storyClipMatches, storyStampFile } from "./story-clip.mjs";
import { postPlan, postInfo, dropNetwork, instagramOnly, reelGridSlot, trialGridSlot, youtubeSlot, checkPoster, wallTime } from "./poster.mjs";
import { kitTarget, loadTarget } from "./poster-target.mjs";

/**
 * Every exported function takes a studio (as before) or a poster target (src/poster-target.mjs): asTarget turns a
 * studio into the kit target, so existing callers keep working. A target carries the paths, the config and the
 * poster settings for either a client's studio or Greg's Publish folder.
 */
export const asTarget = (s) => (s && typeof s.profile === "string" && s.paths && s.poster ? s : kitTarget(s));

const GREG_ENTRY = /^trial\/[^/]+$/i;
const itemAt = (s, entry, options = {}) => {
  const t = asTarget(s);
  const nested = t.profile === "greg" && GREG_ENTRY.test(entry || "") && !entry.split("/").some((p) => p === "." || p === "..");
  if (!entry || (!nested && path.basename(entry) !== entry) || entry === "." || entry === "..") throw new Error("Use an entry from scan");
  const item = itemAtOrNull(t, entry, options);
  if (!item?.video) throw new Error("Reel is no longer in Publish");
  return item;
};

export const INTERRUPTED_PUBLISH = "Posting was interrupted. This reel may already be scheduled. Open Metricool and check before trying again.";

export const publishLedger = (s) => asTarget(s).paths.ledger;
const ledgerFile = (t, id, kind) => {
  if (!/^[a-f0-9]{32}$/.test(id || "")) throw new Error("Use a reel id from scan");
  return path.join(t.paths.ledger, `${id}.${kind}.json`);
};
const readLedger = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const exists = (file) => fs.existsSync(file);

// Publish a complete record in one step. A competing claim must never replace it.
function saveLedger(file, record, exclusive = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temp, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(record, null, 2) + "\n"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    if (exclusive) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
    const dir = fs.openSync(path.dirname(file), "r");
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  } finally { fs.rmSync(temp, { force: true }); }
}

const reelId = (t, item) => {
  const st = fs.statSync(item.video);
  return createHash("sha256").update(JSON.stringify([path.relative(t.paths.publish, item.video), st.dev, st.ino, st.birthtimeMs])).digest("hex").slice(0, 32);
};
// A kit lists its Publish folder. Greg's folder also holds Scheduled/ (filed items) and Trial/ (reels posted as trials
// only, listed one level down as Trial/<name>).
function entries(t) {
  let names;
  try { names = fs.readdirSync(t.paths.publish).filter(n => !n.startsWith(".") && n !== FAILED && n !== "ledger"); }
  catch (e) { if (e.code === "ENOENT" && t.profile === "greg") return []; throw e; }
  if (t.profile !== "greg") return names;
  return names.filter(n => n !== SCHEDULED).flatMap(n => {
    if (!/^trial$/i.test(n)) return [n];
    try { return fs.statSync(path.join(t.paths.publish, n)).isDirectory() ? fs.readdirSync(path.join(t.paths.publish, n)).filter(c => !c.startsWith(".")).map(c => `${n}/${c}`) : [n]; }
    catch { return [n]; }
  });
}
function publishItem(t, ref, options = {}) {
  for (const entry of entries(t)) {
    const item = itemAtOrNull(t, entry, options);
    if (item?.video && [entry, reelId(t, item), item.video].includes(ref)) return item;
  }
  throw new Error("Use a reel id from scan");
}
function itemAtOrNull(s, entry, options) {
  const t = asTarget(s);
  return readItem(entry, { root: t.paths.publish, sourceRoots: SOURCE_ROOTS, client: t.client, ...options });
}
export function publishClaims(s) {
  const t = asTarget(s);
  let files;
  try { files = fs.readdirSync(t.paths.ledger); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
  return files.filter(n => /^[a-f0-9]{32}\.claim\.json$/.test(n)).map(n => {
    try {
      const claim = readLedger(path.join(t.paths.ledger, n));
      if (claim?.id !== n.slice(0, 32) || !claim.owner || !claim.entry || claim.state !== "awaiting-receipt") throw new Error("Invalid saved claim");
      return claim;
    }
    catch { return { id: n.slice(0, 32), state: "awaiting-receipt", damaged: true }; }
  });
}
const holdNote = item => path.join(path.dirname(item.video), item.dir ? "Posting check.txt" : `Posting check ${createHash("sha256").update(path.basename(item.video)).digest("hex").slice(0, 12)}.txt`);
export function publishHolds(s) {
  const t = asTarget(s);
  const claims = publishClaims(t);
  for (const claim of claims) {
    if (!claim.entry) continue;
    const item = itemAtOrNull(t, claim.entry, { settle: 0 });
    if (item?.video) fs.writeFileSync(holdNote(item), INTERRUPTED_PUBLISH + "\n");
  }
  if (t.client) {
    let previousHold = false;
    try { previousHold = !!readLedger(path.join(t.paths.state, "status.json"))["posting"]; } catch {}
    if (claims.length || previousHold) clientStatus(t.paths, "posting", claims.length ? INTERRUPTED_PUBLISH : "No reels need a posting check.");
  }
  return claims.map(({ id, entry, slot, at }) => ({ id, entry, slot, at, message: INTERRUPTED_PUBLISH }));
}
function ownedClaim(t, ref, owner) {
  const claim = publishClaims(t).find(c => c.id === ref || c.entry === ref);
  if (!claim || !owner || claim.owner !== owner) throw new Error("Use the owner returned by claim. This reel is held until its posting is checked.");
  return claim;
}

/* ---------- what the poster says about one reel ---------- */

const readText = (file) => { try { return file ? fs.readFileSync(file, "utf8") : ""; } catch { return ""; } };
const readMeta = (file) => { try { return JSON.parse(readText(file)) || {}; } catch { return {}; } };
const NAMES = { instagram: "Instagram", tiktok: "TikTok", facebook: "Facebook", linkedin: "LinkedIn", youtube: "YouTube", threads: "Threads" };
const niceList = (list) => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
const listOf = (v) => (Array.isArray(v) ? v : String(v ?? "").split(",")).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

// A Short needs a vertical video under the Short limit: a kit only looks (ffprobe) when its poster block turns Shorts on.
// Greg's reels were already looked at when the item was read.
const shortFor = (t, item) => (t.profile === "greg"
  ? !!item.youtube || (t.poster.youtubeShorts && shortEligible(probe(item.video)))
  : !!t.poster.youtubeShorts && shortEligible(probe(item.video)));

/** The reel's details, its poster plan (networks, data blocks, trial, story) and what it asks for. */
function planFor(s, item) {
  const t = asTarget(s);
  const d = reelDetails(t, item);
  const noTrial = publicReel({ entry: item.entry, dir: item.dir, video: item.video, captionRaw: readText(item.captionFile), meta: readMeta(item.metaFile) });
  const short = shortFor(t, item);
  const plan = postPlan({ ...item, text: d.text, draft: d.draft, isAiGenerated: d.ai, coverMs: d.coverMs, short, noTrial,
    tiktok: item.tiktok || tiktokData({ isAiGenerated: d.ai }) }, t.poster);
  // A reel the studio posts as a Trial Reel only (reels.trial true, or marked #trial) says so on its one post.
  if (d.trial) plan.regular.instagramData = { ...plan.regular.instagramData, type: "TRIAL_REEL" };
  return { d, plan, noTrial, short, trialWanted: !!(d.trialCopy && !noTrial && !d.draft && t.poster.trialCopy) };
}

const shaOf = (owner) => createHash("sha256").update(owner).digest("hex");
const markerFile = (t, claim, kind) => path.join(t.paths.ledger, `${claim.id}.${shaOf(claim.owner)}.${kind}.json`);
const readMarker = (t, claim, kind) => { try { return readLedger(markerFile(t, claim, kind)); } catch { return null; } };
/** Trial and story markers of reels still claimed (or receipted): their posts may be in Metricool before the log knows. */
function openMarkers(t) {
  let files;
  try { files = fs.readdirSync(t.paths.ledger); } catch { return []; }
  const out = [];
  const claimed = new Set(publishClaims(t).map((c) => c.id));
  for (const n of files) {
    const m = n.match(/^([a-f0-9]{32})\.[a-f0-9]{64}\.(trial|story)\.json$/);
    if (!m || !(claimed.has(m[1]) || exists(path.join(t.paths.ledger, `${m[1]}.receipt.json`)))) continue;
    try { out.push({ kind: m[2], ...readLedger(path.join(t.paths.ledger, n)) }); } catch {}
  }
  return out;
}
const slotRow = (date, type, draft = false) => {
  const m = String(date || "").match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/);
  return m ? { day: m[1], hour: Number(m[2]), minute: Number(m[3]), type, draft } : null;
};

export function claimPublish(s, ref, { date, slot = date, owner = randomUUID(), now = new Date() } = {}) {
  const t = asTarget(s);
  const item = publishItem(t, ref, { settle: 60000 });
  if (item.waiting || item.problem || item.kind === "youtube" || (t.profile === "greg" && item.masterFailure) || t.config.publish.mode === "off" || t.config.reels.enabled === false) throw new Error("This reel is not ready to post");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(slot || "")) throw new Error("claim needs the chosen date and time");
  const id = reelId(t, item);
  if (typeof owner !== "string" || !owner) throw new Error("The posting run needs a name");
  if (exists(ledgerFile(t, id, "receipt")) || publishClaims(t).some(c => c.entry === item.entry)) throw new Error(INTERRUPTED_PUBLISH);
  const details = reelDetails(t, item);
  const claim = { id, slot, owner, at: now.toISOString(), state: "awaiting-receipt", entry: item.entry, video: path.basename(item.video), trial: details.trial, draft: details.draft };
  try { saveLedger(ledgerFile(t, id, "claim"), claim, true); }
  catch (e) { if (e.code === "EEXIST") throw new Error(INTERRUPTED_PUBLISH); throw e; }
  publishHolds(t);
  return claim;
}

/** Consuming the saved claim is one way only, even when hosting stops before a create. */
export function beginPublish(s, ref, owner) {
  const t = asTarget(s);
  const claim = ownedClaim(t, ref, owner);
  if (claim.failure) throw new Error(INTERRUPTED_PUBLISH);
  if (exists(ledgerFile(t, claim.id, "receipt"))) throw new Error("The posting receipt is already saved");
  const item = itemAt(t, claim.entry, { settle: 0 });
  if (reelId(t, item) !== claim.id || path.basename(item.video) !== claim.video) throw new Error("The claimed reel changed. Check its posting before trying again.");
  const dispatch = `${claim.id}.${createHash("sha256").update(claim.owner).digest("hex")}.serve`;
  try { saveLedger(path.join(t.paths.ledger, dispatch + ".json"), { id: claim.id, at: new Date().toISOString() }, true); }
  catch (e) { if (e.code === "EEXIST") throw new Error(INTERRUPTED_PUBLISH); throw e; }
  return { claim, item };
}

/** A story clip this code cut (in the hidden clips folder) is deleted once its reel is done or released; a kept story-clip.mp4 never is. */
function removeCut(t, marker) {
  const clip = marker?.clip;
  if (clip && path.dirname(path.resolve(clip)) === path.resolve(t.paths.clips)) {
    fs.rmSync(clip, { force: true });
    fs.rmSync(storyStampFile(clip), { force: true });
  }
}
/** Trial and story markers of a reel nobody posted (a person checked): they must not hold slots any more. */
function dropMarkers(t, claim) {
  let files = [];
  try { files = fs.readdirSync(t.paths.ledger); } catch { return; }
  for (const n of files) {
    const m = n.match(/^([a-f0-9]{32})\.[a-f0-9]{64}\.(trial|story)\.json$/);
    if (!m || m[1] !== claim.id) continue;
    const file = path.join(t.paths.ledger, n);
    try { if (m[2] === "story") removeCut(t, readLedger(file)); } catch {}
    fs.rmSync(file, { force: true });
  }
}

/** The one-shot marker for a reel's trial copy: written before its create, so a second attempt can never happen. */
export function beginTrial(s, ref, owner, { date } = {}) {
  const t = asTarget(s);
  const claim = ownedClaim(t, ref, owner);
  if (claim.failure) throw new Error(INTERRUPTED_PUBLISH);
  if (exists(ledgerFile(t, claim.id, "receipt"))) throw new Error("The posting receipt is already saved");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(date || "")) throw new Error("trial needs the chosen date and time");
  const item = itemAt(t, claim.entry, { settle: 0 });
  if (reelId(t, item) !== claim.id) throw new Error("The claimed reel changed. Check its posting before trying again.");
  if (!planFor(t, item).plan.trial) throw new Error("This reel has no trial copy");
  try { saveLedger(markerFile(t, claim, "trial"), { id: claim.id, date, at: new Date().toISOString() }, true); }
  catch (e) { if (e.code === "EEXIST") throw new Error(INTERRUPTED_PUBLISH); throw e; }
  return { entry: claim.entry, slot: date };
}

const STORY_SKIP = /^(b-roll \d+|clip \d+ - cover|story-clip\.)/i;
const VIDEO_FILE = /\.(mp4|mov|m4v)$/i;
/** The story clip's time: the reel's slot plus the poster's minutes (a reel at :30 lands on the next hour). */
function storyTime(t, slot, minutes) {
  const day = slot.slice(0, 10), total = Number(slot.slice(11, 13)) * 60 + Number(slot.slice(14, 16)) + Number(minutes);
  const shift = Math.floor(total / 1440), rest = total - shift * 1440;
  return wallTime(t.config.timezone, addDays(day, shift), Math.floor(rest / 60), rest % 60);
}

/**
 * The one-shot marker for a reel's story clip, then the clip itself. The marker comes first: once it exists a story
 * may be in Metricool, so done must record its result. A story-clip.mp4 already beside the reel is reused only in a
 * folder with a single video and a matching stamp; anything else is cut into the ledger.
 */
export function beginStory(s, ref, owner, { cut = cutStoryClip } = {}) {
  const t = asTarget(s);
  const claim = ownedClaim(t, ref, owner);
  if (claim.failure) throw new Error(INTERRUPTED_PUBLISH);
  if (exists(ledgerFile(t, claim.id, "receipt"))) throw new Error("The posting receipt is already saved");
  const item = itemAt(t, claim.entry, { settle: 0 });
  if (reelId(t, item) !== claim.id) throw new Error("The claimed reel changed. Check its posting before trying again.");
  const { plan } = planFor(t, item);
  if (!plan.story) throw new Error("This reel has no story clip");
  const when = storyTime(t, claim.slot, plan.story.minutesAfter);
  const marker = markerFile(t, claim, "story");
  const record = { id: claim.id, date: when.date, dateTime: when.dateTime, clip: null, seconds: null, at: new Date().toISOString() };
  try { saveLedger(marker, record, true); }
  catch (e) { if (e.code === "EEXIST") throw new Error(INTERRUPTED_PUBLISH); throw e; }
  const kept = item.dir ? path.join(item.dir, "story-clip.mp4") : null;
  const single = !!item.dir && fs.readdirSync(item.dir).filter((f) => VIDEO_FILE.test(f) && !STORY_SKIP.test(f)).length === 1;
  const reuse = single && exists(kept) && storyClipMatches(kept, item.video);
  const out = reuse ? kept : path.join(ensureDir(t.paths.clips), `${claim.id}.mp4`);
  const cutInfo = cut(item.video, { out, reuse });
  saveLedger(marker, { ...record, clip: cutInfo.out || out, seconds: cutInfo.seconds ?? null });
  return { clip: cutInfo.out || out, seconds: cutInfo.seconds ?? null, date: when.date, dateTime: when.dateTime };
}

export function scanPublish(s, { now = Date.now(), settle = 60000 } = {}) {
  const t = asTarget(s);
  const c = t.config;
  const held = publishHolds(t);
  if (c.publish.mode === "off" || c.reels.enabled === false) return { ready: [], waiting: [], problems: [], held };
  const head = { folder: t.paths.publish, blogId: c.metricool.blogId, timezone: c.timezone, profile: t.profile,
    poster: Object.fromEntries(["reelHours", "reelsPerDay", "trialHours", "storyClip", "youtubeShorts", "daysAhead"].map((k) => [k, t.poster[k]])) };
  const settings = checkPoster(c);
  if (t.client) {
    const flag = path.join(t.paths.state, "poster-problem.flag");
    if (settings.length) { ensureDir(t.paths.state); fs.writeFileSync(flag, "1\n"); clientStatus(t.paths, "poster", `Posting is paused. Fix the posting settings in studio.json: ${settings.join("; ")}`); }
    else if (exists(flag)) { fs.rmSync(flag, { force: true }); clientStatus(t.paths, "poster", "Posting settings are fine."); }
  }
  if (settings.length) return { ...head, ready: [], waiting: [], problems: [{ entry: "studio.json", problem: `Posting is paused. Fix the posting settings in studio.json: ${settings.join("; ")}` }], held, youtube: [] };
  const ready = [], waiting = [], problems = [], youtube = [];
  for (const entry of entries(t)) {
    if (held.some(h => h.entry === entry)) continue;
    const item = itemAtOrNull(t, entry, { now, settle });
    if (!item) continue;
    if (item.problem) { problems.push({ entry, problem: item.problem }); continue; }
    if (item.waiting) { waiting.push(entry); continue; }
    // A reel with a failed master check does not post from Greg's folder (the Mini's rule); a kit makes it a draft.
    if (t.profile === "greg" && item.masterFailure) { problems.push({ entry, problem: item.masterFailure }); continue; }
    if (t.profile === "greg" && item.kind === "youtube") { youtube.push({ entry, title: item.title, draft: !!item.draft, why: item.why || "", needsFit: !!item.needsFit }); continue; }
    const id = reelId(t, item);
    if (held.some(h => h.id === id) || exists(ledgerFile(t, id, "receipt"))) continue;
    const { d, plan, noTrial, short } = planFor(t, item);
    const wantsTrial = d.trialCopy && !noTrial && t.poster.trialCopy;
    ready.push({ id, entry, video: item.video, ...d, why: d.draftWhy, isAiGenerated: d.ai,
      blogId: c.metricool.blogId, timezone: c.timezone, providers: t.profile === "greg" ? plan.regular.networks : c.metricool.networks,
      instagramType: d.trial ? "TRIAL_REEL" : "REEL", tiktok: { ...tiktokData({ isAiGenerated: d.ai }), title: plan.title }, droppedAt: item.droppedAt,
      trialCopy: wantsTrial, short, noTrial, warning: item.warning || "",
      post: { title: plan.title, igOnly: plan.igOnly, notes: plan.notes, dropOrder: plan.dropOrder, regular: plan.regular, trial: plan.trial, story: plan.story } });
  }
  if (t.profile === "greg") ready.sort((a, b) => Math.floor(a.droppedAt / 300000) - Math.floor(b.droppedAt / 300000) || a.entry.localeCompare(b.entry, undefined, { numeric: true }));
  else ready.sort((a, b) => a.droppedAt - b.droppedAt || a.entry.localeCompare(b.entry));
  return { ...head, ready, waiting, problems, held, youtube };
}

// Posts the poster counts from its own log: a post filed in Made is in Metricool, but the connector's list may lag.
const LOG_TYPE = { reel: "REEL", trial: "TRIAL_REEL", story: "STORY" };
// A skipped trial or story whose create a person has to check may still be in Metricool: it keeps its slot.
const UNSURE = /^Check the (trial copy|story clip)/i;
const LOG_GONE = /^(failed|not-posted|trial-skipped|story-skipped)$/;
function logRows(t, today) {
  const rows = [];
  for (const p of readPosts(t.paths)) {
    const type = LOG_TYPE[p.format];
    const unsure = /^(trial|story)-skipped$/.test(String(p.status || "")) && UNSURE.test(String(p.why || ""));
    if (!type || (LOG_GONE.test(String(p.status || "")) && !unsure) || !p.day || p.day < today || !/^\d{2}:\d{2}/.test(String(p.time || ""))) continue;
    rows.push({ day: p.day, hour: Number(p.time.slice(0, 2)), minute: Number(p.time.slice(3, 5)), type, draft: p.status === "draft" });
  }
  return rows;
}
// The same post can come from Metricool and also from a claim, a marker or the log: those extra rows are dropped when a
// Metricool row already has the same type, day and time. Rows from one source are never merged: two real posts at one
// minute are two posts, and a taken day stays taken.
const rowKey = (r) => `${r.type}|${r.day}|${r.hour}|${r.minute || 0}`;
function addExtras(base, extras) {
  const seen = new Map();
  for (const r of base) (seen.get(rowKey(r)) || seen.set(rowKey(r), []).get(rowKey(r))).push(r);
  const kept = [];
  for (const r of extras) {
    const same = seen.get(rowKey(r)) || [];
    if (same.some((x) => r.draft || !x.draft)) continue;
    kept.push(r);
    (seen.get(rowKey(r)) || seen.set(rowKey(r), []).get(rowKey(r))).push(r);
  }
  return [...base, ...kept];
}

/** Connector snapshots are passed in by Claude; these commands never call a connector. */
export function publishSlot(s, input = {}, { now = new Date() } = {}) {
  const t = asTarget(s);
  const c = t.config, p = t.poster;
  const today = zonedNow(c.timezone, now).day;
  const reelGrid = p.reelHours.length > 0, trialGrid = p.trialHours.length > 0, grid = reelGrid || trialGrid;
  let scheduled = [...(input.scheduled || [])];
  for (const [day, hours] of Object.entries(input.busy || {})) for (const hour of hours) scheduled.push({ day, hour, minute: 0, type: "POST" });
  // A day named taken already has its regular reels: one in a studio with no grid, a full day on a grid.
  for (const day of input.taken || []) for (let k = 0; k < (reelGrid ? p.reelsPerDay : 1); k++) scheduled.push({ day, hour: 0, minute: 0, type: "REEL" });
  for (let k = 0; k <= 14; k++) for (const slot of c.slots) {
    const time = parseTime(slot.time);
    scheduled.push({ day: addDays(today, k), hour: time.h, minute: time.m, type: "POST" });
  }
  const extras = [];
  for (const claim of publishClaims(t)) {
    const row = slotRow(claim.slot, grid ? (claim.trial && !claim.draft ? "TRIAL_REEL" : "REEL") : claim.draft ? "POST" : claim.trial ? "TRIAL_REEL" : "REEL", grid && !claim.trial ? true : false);
    if (row) extras.push(row);
  }
  for (const m of openMarkers(t)) {
    const row = slotRow(m.date, m.kind === "trial" ? "TRIAL_REEL" : "STORY");
    if (row) extras.push(row);
  }
  const posts = readPosts(t.paths);
  if (grid) extras.push(...logRows(t, today));
  scheduled = grid ? addExtras(scheduled, extras) : [...scheduled, ...extras];
  const common = { now, tz: c.timezone, scheduled, posts, cfg: p };
  let slot;
  if (input.youtube) slot = youtubeSlot(common);
  else if (input.trialCopy) slot = trialGridSlot({ ...common, reels: c.reels, from: input.notBefore });
  else slot = reelGridSlot({ ...common, best: input.bestByDay || {}, reels: c.reels });
  if (!slot) return null;
  const { utc, ...rest } = slot;
  return rest;
}

/**
 * The createScheduledPost info for one part of a reel (regular, trial or story). `error` is Metricool's rejection of
 * the last try: the network it names goes, once; any other error goes to Instagram only; with only Instagram left
 * there is nothing more to try (retry false). `dropped` is what was already left out, so the answer is the same on
 * every call.
 */
export function postInfoFor(s, ref, { part = "regular", media, date, error, dropped = [] } = {}) {
  const t = asTarget(s);
  if (!["regular", "trial", "story"].includes(part)) throw new Error("part is regular, trial or story");
  const claim = publishClaims(t).find(c => c.id === ref || c.entry === ref);
  if (!claim || claim.damaged) throw new Error("Claim the reel first");
  const item = itemAt(t, claim.entry, { settle: 0 });
  if (reelId(t, item) !== claim.id) throw new Error("The claimed reel changed. Check its posting before trying again.");
  const { plan } = planFor(t, item);
  let base = plan[part];
  if (!base) throw new Error(`This reel has no ${part} post`);
  const marker = part === "regular" ? null : readMarker(t, claim, part);
  if (part !== "regular" && !marker) throw new Error(`Run ${part} first`);
  const given = marker ? marker.date : date || claim.slot;
  const at = String(given || "").match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/);
  if (!at) throw new Error("info needs the chosen date and time");
  if (!media) throw new Error("info needs --media, the link the video is at");
  if (part === "trial" && !String(media).startsWith("https://static.metricool.com/")) throw new Error("The trial copy needs the Metricool media link from the first post");
  const when = wallTime(t.config.timezone, at[1], Number(at[2]), Number(at[3]));
  let current = base;
  const gone = [];
  for (const name of listOf(dropped)) {
    if (name === "instagram") continue;
    const r = dropNetwork(current, name, []);
    if (r) { current = r.part; gone.push(r.dropped); }
  }
  let retry = false;
  const failed = error != null && String(error).trim() !== "";
  if (failed) {
    const r = dropNetwork(current, error, gone);
    if (r) { current = r.part; gone.push(r.dropped); retry = true; }
    else if (current.networks.some((n) => n !== "instagram")) {
      for (const n of current.networks) if (n !== "instagram") gone.push(n);
      current = instagramOnly(current);
      retry = true;
    }
  }
  const info = failed && !retry ? null : postInfo(current, { media, when, tz: t.config.timezone, draft: part === "regular" ? plan.regular.draft : false });
  return { entry: claim.entry, part, retry, date: when.date, info, networks: current.networks, dropped: gone, notes: plan.notes };
}

const doneDate = (value) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value || "");
const appendNote = (dir, lines) => { if (lines.length) fs.appendFileSync(path.join(dir, "Scheduled.txt"), lines.join("\n") + "\n"); };

export function finishPublish(s, entry, receipt = {}) {
  const t = asTarget(s);
  const claim = ownedClaim(t, entry, receipt.owner);
  const saved = ledgerFile(t, claim.id, "receipt");
  if (exists(saved)) throw new Error("The posting receipt is already saved. Check the reel in Made.");
  const item = itemAt(t, claim.entry, { settle: 0 });
  if (reelId(t, item) !== claim.id) throw new Error("The claimed reel changed. Check its posting before trying again.");
  const { d, plan, trialWanted } = planFor(t, item);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(receipt.date || "")) throw new Error("done needs --date in the studio time zone");
  if (receipt.date.slice(0, 16) !== claim.slot.slice(0, 16)) throw new Error("The receipt date must match the claimed time");
  if (!receipt.id && !receipt.confirmedByPerson) throw new Error("done needs the Metricool post id");
  if (receipt.trialCopy && receipt.trialCopyFailed) throw new Error("Record one trial copy result");
  if (receipt.trialCopy && !receipt.trialId) throw new Error("done needs the trial copy post id");
  if (trialWanted && !receipt.trialCopy && !receipt.trialCopyFailed && !receipt.confirmedByPerson) throw new Error("Record the trial copy result before done");
  // The networks the regular post went to: every planned one left out needs its own reason.
  const posted = receipt.networks == null || receipt.networks === "" ? null : listOf(receipt.networks);
  const failedWhy = { tiktok: receipt.tiktokFailed, facebook: receipt.facebookFailed, youtube: receipt.youtubeFailed, linkedin: receipt.linkedinFailed };
  if (posted) {
    if (!posted.includes("instagram")) throw new Error("done --networks must include instagram");
    for (const n of posted) if (!plan.regular.networks.includes(n)) throw new Error(`${NAMES[n] || n} was not planned for this reel`);
    for (const n of plan.regular.networks) {
      if (n === "instagram" || n === "threads") continue;
      if (!posted.includes(n) && !failedWhy[n]) throw new Error(`done needs --${n}-failed: ${NAMES[n]} was left out`);
      if (posted.includes(n) && failedWhy[n]) throw new Error(`Record one ${NAMES[n]} result`);
    }
  }
  // A trial or story marker means a create may have happened: its result must be recorded. A story result needs its marker.
  const trialMarker = readMarker(t, claim, "trial"), storyMarker = readMarker(t, claim, "story");
  if (trialMarker && !receipt.trialCopy && !receipt.trialCopyFailed && !receipt.confirmedByPerson) throw new Error("Record the trial copy result before done");
  const storyOther = receipt.storyClip || receipt.storyId || receipt.storyPlanner || receipt.storyFacebookFailed;
  // A routine that sends --networks follows the new steps: a story clip it never started is recorded as not made.
  const storyNotMade = !!(posted && plan.story && !storyMarker && receipt.storyClipFailed);
  if ((storyOther || receipt.storyClipFailed) && !storyMarker && !storyNotMade) throw new Error("Run story before recording a story result");
  if (posted && plan.story && !storyMarker && !receipt.storyClipFailed && !receipt.confirmedByPerson) throw new Error("Record the story clip result before done. If no story clip was made, use --story-clip-failed with the reason");
  if (storyMarker) {
    if (receipt.storyClip && receipt.storyClipFailed) throw new Error("Record one story clip result");
    if (receipt.storyClip && !receipt.storyId) throw new Error("done needs the story clip post id");
    if (receipt.storyFacebookFailed && !receipt.storyClip) throw new Error("A story Facebook note goes with a posted story clip");
    if (!receipt.storyClip && !receipt.storyClipFailed && !receipt.confirmedByPerson) throw new Error("Record the story clip result before done");
  }
  const trialDate = receipt.trialDate || trialMarker?.date || "";
  const primary = { id: receipt.id || "", date: receipt.date, planner: receipt.planner || "", confirmedByPerson: !!receipt.confirmedByPerson };
  const copies = { normal: d.trial ? null : primary, trial: d.trial ? primary : receipt.trialCopy ? { id: receipt.trialId, date: receipt.trialCopy, planner: receipt.trialPlanner || "" } : receipt.trialCopyFailed ? { id: "", date: trialDate, uncertain: true, why: receipt.trialCopyFailed } : null };
  const story = !storyMarker ? (storyNotMade ? { id: "", date: storyTime(t, claim.slot, plan.story.minutesAfter).date, uncertain: false, why: receipt.storyClipFailed } : null) : receipt.storyClip ? { id: receipt.storyId, date: receipt.storyClip, planner: receipt.storyPlanner || "" }
    : { id: "", date: storyMarker.date || "", uncertain: true, why: receipt.storyClipFailed || "Check the story clip in Metricool before scheduling anything else." };
  const failed = Object.fromEntries(Object.entries(failedWhy).filter(([, why]) => why));
  // Save evidence before moving anything. An interrupted filing must still block another create.
  saveLedger(saved, { ...claim, state: "receipted", ...copies, story, networks: posted, failed }, true);
  const day = receipt.date.slice(0, 10), time = receipt.date.slice(11, 16);
  const hook = path.basename(item.video).replace(/\.(mov|mp4|m4v)$/i, "");
  const made = t.profile === "greg"
    ? fileItem(item, { status: "scheduled", receipt: "Recording the Metricool receipt.\n" })
    : fileItem(item, { status: "scheduled", receipt: "Recording the Metricool receipt.\n", destination: t.paths.made,
      name: reelMadeName({ day, hour: Number(time.slice(0, 2)) }, hook) });
  const record = { id: `${day}-${time.replace(":", "")}-reel`, day, time, format: "reel", hook, made,
    files: [path.join(made, path.basename(item.video))], ...d, status: d.draft || receipt.draft ? "draft" : "scheduled",
    plannerUrl: receipt.planner || "", metricoolId: receipt.id || "", why: d.draftWhy || receipt.why || "", draftWhy: d.draftWhy || (receipt.draft ? receipt.why || "flagged" : "") };
  fs.rmSync(path.join(made, "Not posted.txt"), { force: true });
  fs.rmSync(path.join(made, path.basename(holdNote(item))), { force: true });
  fs.rmSync(holdNote(item), { force: true });
  logPost(t.paths, { ...record, status: "made" });
  const completed = recordReelSuccess(t, record, { id: receipt.id || "", plannerUrl: receipt.planner || "" }, { notify: () => {} });
  if (receipt.trialCopy || receipt.trialCopyFailed) {
    const date = receipt.trialCopy || trialDate || receipt.date;
    const copy = { ...completed, id: `${record.id}-trial`, day: date.slice(0, 10), time: date.slice(11, 16), format: "trial", trial: true,
      status: receipt.trialCopyFailed ? "trial-skipped" : completed.status, why: receipt.trialCopyFailed || completed.why,
      plannerUrl: receipt.trialPlanner || "", metricoolId: receipt.trialId || "" };
    if (receipt.trialCopyFailed) logPost(t.paths, copy);
    else recordReelSuccess(t, copy, { id: receipt.trialId || "", plannerUrl: receipt.trialPlanner || "" }, { notify: () => {} });
    if (receipt.trialCopyFailed) fs.writeFileSync(path.join(made, "Trial Not posted.txt"), `Not in Metricool yet: ${copy.why}\n`);
  }
  if (story) {
    const date = story.date || receipt.date;
    logPost(t.paths, { id: `${record.id}-story`, day: date.slice(0, 10), time: date.slice(11, 16), format: "story", hook, made, files: [], text: "", draft: false,
      status: story.id ? "scheduled" : "story-skipped", why: story.id ? "" : story.why, plannerUrl: story.planner || "", metricoolId: story.id || "" });
  }
  // Plain lines for the person who opens the folder.
  const lines = [];
  if (posted) {
    const also = posted.filter((n) => n !== "instagram").map((n) => NAMES[n] || n);
    if (also.length) lines.push(`Also posted to ${niceList(also)}.`);
    for (const n of plan.regular.networks) if (n !== "instagram" && !posted.includes(n)) lines.push(failedWhy[n] ? `${NAMES[n]} did not take it: ${failedWhy[n]}` : `${NAMES[n]} was left out.`);
  } else for (const [n, why] of Object.entries(failedWhy)) if (why) lines.push(`${NAMES[n]} did not take it: ${why}`);
  if (story) {
    if (!story.id) lines.push(`Story clip not posted: ${story.why}`);
    else lines.push(`Story clip at ${story.date.slice(0, 10)} ${story.date.slice(11, 16)}.`);
    if (receipt.storyFacebookFailed) lines.push(`Story clip did not go to Facebook: ${receipt.storyFacebookFailed}`);
  }
  // Greg's folder keeps the Mini's notes: the caption warning, the render reviewer's notes and the text that posted.
  if (t.profile === "greg") {
    if (item.warning) lines.push(`Posted with a warning: ${item.warning}`);
    if (item.notes?.length) lines.push("The render reviewer noted (check it on the reel; it can be wrong):", ...item.notes.map((n) => `- ${n}`));
    lines.push("", "Posted text:", d.text);
  }
  appendNote(made, lines);
  saveLedger(saved, { ...readLedger(saved), made, completed });
  removeCut(t, storyMarker);
  fs.unlinkSync(ledgerFile(t, claim.id, "claim"));
  publishHolds(t);
  if (t.client) clientStatus(t.paths, "publish", `${hook}: ${record.status} ${day} ${time}`);
  // recordReelSuccess keeps the progress record; its own notice is silenced above, so the client gets one here.
  if (t.client) { try { clientNotify(...publishNotice(t.config.client, hook, record.status === "draft", day, time)); } catch { /* an extra */ } }
  return completed;
}

/** A failed answer cannot prove that nothing was scheduled. Keep a claimed reel held. */
export function failPublish(s, entry, why, { owner } = {}) {
  const t = asTarget(s);
  const pending = publishClaims(t).find(c => c.id === entry || c.entry === entry);
  if (pending) {
    const claim = ownedClaim(t, entry, owner);
    saveLedger(ledgerFile(t, claim.id, "claim"), { ...claim, failure: why });
    publishHolds(t);
    return { id: claim.id, status: "held", why, message: INTERRUPTED_PUBLISH };
  }
  const item = publishItem(t, entry, { settle: 0 });
  fileItem(item, { status: "failed", receipt: `Not posted: ${why}\nCheck Metricool before trying again.\n` });
  if (t.client) clientNotify(`${t.config.client}: reel not posted`, `${entry}: ${why}`);
  recordPublish({ video: item.video, result: "failed", detail: why, name: entry });
  studioLog(t.paths, `REEL NOT POSTED ${entry}: ${why}`);
  if (t.client) clientStatus(t.paths, "publish", `Reel needs attention: ${entry}: ${why}`);
  return { entry, status: "not-posted", why };
}

/** This command records a person's check. Routines must never call it. */
export function releasePublish(s, ref, { posted = false, notPosted = false } = {}) {
  const t = asTarget(s);
  if (posted === notPosted) throw new Error("Choose either posted or not posted after checking Metricool");
  const claim = publishClaims(t).find(c => c.id === ref || c.entry === ref);
  if (!claim || claim.damaged) throw new Error("The saved posting claim needs to be checked by hand");
  if (exists(ledgerFile(t, claim.id, "receipt"))) throw new Error("A posting receipt is already saved. Check the reel in Made before changing anything.");
  if (posted) {
    const { trialWanted } = planFor(t, itemAt(t, claim.entry, { settle: 0 }));
    return finishPublish(t, claim.id, { owner: claim.owner, date: claim.slot, confirmedByPerson: true,
      ...(trialWanted ? { trialCopyFailed: "Check the trial copy in Metricool before scheduling anything else." } : {}),
      ...(readMarker(t, claim, "story") ? { storyClipFailed: "Check the story clip in Metricool before scheduling anything else." } : {}) });
  }
  saveLedger(path.join(t.paths.ledger, `${claim.id}.${randomUUID()}.release.json`), { ...claim, state: "not-posted", checkedByPersonAt: new Date().toISOString() }, true);
  const item = itemAtOrNull(t, claim.entry, { settle: 0 });
  if (item?.video) fs.rmSync(holdNote(item), { force: true });
  fs.unlinkSync(ledgerFile(t, claim.id, "claim"));
  dropMarkers(t, claim);
  publishHolds(t);
  return { id: claim.id, status: "released" };
}

const targetArgs = (t) => (t.profile === "greg" ? ["--profile", "greg", "--folder", t.paths.publish] : ["--studio", t.paths.root]);

export async function publishCommand(args) {
  const { values: v, positionals: [cmd, arg] } = parseArgs({ args, allowPositionals: true, options: Object.fromEntries([
    ...["studio", "profile", "folder", "date", "planner", "id", "why", "networks", "trial-copy", "trial-date", "trial-planner", "trial-id", "trial-copy-failed", "owner", "slot",
      "part", "media", "error", "dropped", "tiktok-failed", "facebook-failed", "youtube-failed", "linkedin-failed",
      "story-clip", "story-id", "story-planner", "story-clip-failed", "story-facebook-failed"].map((k) => [k, { type: "string" }]),
    ...["draft", "trial", "posted", "not-posted"].map((k) => [k, { type: "boolean" }]),
  ]) });
  const t = loadTarget({ studio: v.studio, profile: v.profile, folder: v.folder });
  const state = path.join(t.paths.state, "publish-serve.json");
  let result;
  if (cmd === "scan") result = scanPublish(t);
  else if (cmd === "claim") result = claimPublish(t, arg, v);
  else if (cmd === "release") result = releasePublish(t, arg, { posted: !!v.posted, notPosted: !!v["not-posted"] });
  else if (cmd === "slot") result = publishSlot(t, JSON.parse(arg || "{}"));
  else if (cmd === "info") result = postInfoFor(t, arg, { part: v.part || "regular", media: v.media, date: v.date, error: v.error, dropped: v.dropped });
  else if (cmd === "trial") result = beginTrial(t, arg, v.owner, { date: v.date });
  else if (cmd === "stop") result = await stop({ state });
  else if (cmd === "serve-child") {
    const claim = ownedClaim(t, arg, v.owner);
    const item = itemAt(t, claim.entry, { settle: 0 });
    return hostChild([item.video], { state, hosting: { route: "tunnel" }, postId: item.entry });
  }
  else if (cmd === "serve-child-story") {
    const claim = ownedClaim(t, arg, v.owner);
    const marker = readMarker(t, claim, "story");
    if (!marker?.clip || !exists(marker.clip)) throw new Error("Run story first");
    return hostChild([marker.clip], { state, hosting: { route: "tunnel" }, postId: `${claim.entry} story` });
  }
  else if (cmd === "serve") {
    beginPublish(t, arg, v.owner);
    ensureDir(t.paths.state);
    result = (await detachedHost({ state, args: [path.join(PKG_ROOT, "bin", "reel.mjs"), "studio", "publish", "serve-child", arg, "--owner", v.owner, ...targetArgs(t)], timeoutMs: 120000 })).urls[0];
  } else if (cmd === "story") {
    const story = beginStory(t, arg, v.owner);
    ensureDir(t.paths.state);
    const host = await detachedHost({ state, args: [path.join(PKG_ROOT, "bin", "reel.mjs"), "studio", "publish", "serve-child-story", arg, "--owner", v.owner, ...targetArgs(t)], timeoutMs: 120000 });
    result = { url: host.urls[0], date: story.date, dateTime: story.dateTime, seconds: story.seconds };
  } else if (cmd === "done") result = finishPublish(t, arg, { ...v, trialCopy: v["trial-copy"], trialDate: v["trial-date"], trialPlanner: v["trial-planner"], trialId: v["trial-id"], trialCopyFailed: v["trial-copy-failed"],
    tiktokFailed: v["tiktok-failed"], facebookFailed: v["facebook-failed"], youtubeFailed: v["youtube-failed"], linkedinFailed: v["linkedin-failed"],
    storyClip: v["story-clip"], storyId: v["story-id"], storyPlanner: v["story-planner"], storyClipFailed: v["story-clip-failed"], storyFacebookFailed: v["story-facebook-failed"] });
  else if (cmd === "fail") result = failPublish(t, arg, v.why || "unknown error", v);
  else throw new Error("publish scan|slot|claim|serve|info|trial|story|stop|done|fail|release --studio <dir> (or --profile greg --folder <dir>)");
  console.log(JSON.stringify(result, null, 2));
}

/** The routine runs inside a Claude session; a child that calls `claude -p` must not look nested in it. */
export function outsideClaude(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => k === "CLAUDE_CODE_OAUTH_TOKEN" || !/^(CLAUDECODE$|CLAUDE_CODE_)/.test(k)));
}

/** Shared detached hosting lifecycle for app publishing commands. */
export async function detachedHost({ state, args, timeoutMs = 660000 }) {
  await stop({ state });
  const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env: outsideClaude() });
  child.unref();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await new Promise(r => setTimeout(r, 1000));
    try { const result = JSON.parse(fs.readFileSync(state, "utf8")); if (result.urls?.every(u => u.startsWith("https://"))) return result; } catch {}
    try { process.kill(child.pid, 0); } catch { throw new Error("The file host stopped before returning links"); }
  }
  try { process.kill(child.pid, "SIGTERM"); } catch {}
  throw new Error("The file host timed out");
}

export async function hostChild(files, { state, ...options }) {
  const host = await hostFiles(files, options);
  fs.writeFileSync(state, JSON.stringify({ pid: process.pid, urls: host.urls }));
  const quit = async () => { await host.close(); fs.rmSync(state, { force: true }); process.exit(0); };
  process.on("SIGTERM", quit);
  process.on("SIGINT", quit);
  setTimeout(quit, 20 * 60000);
}

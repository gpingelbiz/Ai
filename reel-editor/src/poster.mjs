import path from "node:path";
import { parseTime } from "./content-studio.mjs";
import { zonedNow, addDays } from "./daily.mjs";
import { reelSlot, trialSlotFor } from "./studio-reels.mjs";
import { youtubeData as makeYoutubeData } from "./publish-youtube.mjs";

/**
 * The poster's rules, as pure functions: which Metricool networks a reel goes to, what each one needs, and which day
 * and hour each post takes. No network calls and no Metricool tools here; the callers (the kit publish commands and
 * Greg's Mini routine) read Metricool and hand the already-scheduled posts in as `scheduled`.
 *
 * A kit's defaults (no grid) fall back to the studio's own reelSlot / trialSlotFor, so nothing changes for a client
 * until a poster block is set. Greg's profile is the fixed grid from the Mini's reel-publish rules: where those rules
 * disagree with themselves the grid wins (four a day at 13, 15, 11, 9, no gap check against other posts, no best-time
 * call).
 */

export const POSTER_DEFAULTS = {
  reelsPerDay: 1,
  reelHours: [],
  neverHours: [],
  trialHours: [],
  trialsPerDay: null,
  trialNextDay: false,
  storyClip: false,
  storyMinutesAfter: 30,
  youtubeShorts: false,
  youtubeHour: null,
  daysAhead: 14,
};

/** Greg's Mini (Metricool brand officialgregpingel). Phoenix is UTC-07:00 all year. */
export const PROFILES = {
  greg: {
    blogId: "7372287",
    timezone: "America/Phoenix",
    networks: ["instagram", "tiktok", "facebook", "linkedin"],
    reelsPerDay: 4,
    reelHours: ["13:00", "15:00", "11:00", "09:00"],
    neverHours: [10],
    trialHours: ["07:00", "08:30", "11:45", "16:30", "21:00"],
    trialsPerDay: 5,
    trialNextDay: true,
    trialCopy: true,
    storyClip: true,
    storyMinutesAfter: 30,
    youtubeShorts: true,
    youtubeHour: "14:00",
    daysAhead: 21,
  },
};

const NETWORKS = ["instagram", "tiktok", "facebook", "linkedin", "youtube", "threads"]; // threads is allowed in a studio.json; it rides along on the regular post with no data block
const MIN_LEAD_MS = 2 * 3600000;
const TIKTOK_MAX_CAPTION = 2200;
const TITLE_MAX = 90;
const cut = (s, n = TITLE_MAX) => [...String(s)].slice(0, n).join("");

const merge = (base, over) => {
  if (Array.isArray(base) || Array.isArray(over)) return over ?? base;
  if (!base || typeof base !== "object" || !over || typeof over !== "object") return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) if (!k.startsWith("_")) out[k] = k in base ? merge(base[k], v) : v;
  return out;
};

/**
 * The poster settings for a studio.json: the top-level "poster" block over POSTER_DEFAULTS, plus the studio's own
 * time zone, Metricool brand and networks. {"poster":{"profile":"greg"}} starts from Greg's profile.
 */
export function posterConfig(config = {}) {
  const given = (config && typeof config.poster === "object" && config.poster) || {};
  const profile = given.profile ? PROFILES[given.profile] : null;
  const base = merge(structuredClone(POSTER_DEFAULTS), structuredClone(profile || {}));
  const c = merge(base, given);
  delete c.profile;
  const m = config?.metricool || {};
  const out = { ...c };
  if (!profile) {
    out.blogId = m.blogId ?? "";
    out.networks = Array.isArray(m.networks) && m.networks.length ? m.networks : ["instagram"];
    out.trialCopy = config?.reels?.trial === "both";
  }
  out.timezone = given.timezone || (profile ? profile.timezone : config?.timezone) || "";
  if (given.networks) out.networks = given.networks;
  if (typeof given.trialCopy === "boolean") out.trialCopy = given.trialCopy;
  out.networks = [...new Set(["instagram", ...(out.networks || []).map((n) => String(n).toLowerCase())])];
  out.trialCopy = !!out.trialCopy;
  return out;
}

const validZone = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };
const hoursList = (v) => (Array.isArray(v) ? v : []).map((x) => parseTime(x));

/** Problems with the poster block, in words; empty when the poster can use it. */
export function checkPoster(config) {
  const c = posterConfig(config);
  const given = (config && typeof config.poster === "object" && config.poster) || {};
  const out = [];
  if (given.profile && !PROFILES[given.profile]) out.push(`poster.profile "${given.profile}" is not a known profile`);
  if (c.timezone && !validZone(c.timezone)) out.push(`poster time zone "${c.timezone}" is not a time zone (like America/Chicago)`);
  for (const key of ["reelHours", "trialHours"]) {
    if (!Array.isArray(c[key])) out.push(`poster.${key} is a list of times like ["13:00","15:00"]`);
    else c[key].forEach((t, i) => { if (!parseTime(t)) out.push(`poster.${key}[${i}] "${t}" is not a time of day (like 13:00)`); });
  }
  if (!Array.isArray(c.neverHours) || c.neverHours.some((h) => !Number.isInteger(h) || h < 0 || h > 23)) out.push("poster.neverHours is a list of hours from 0 to 23, like [10]");
  if (!Number.isInteger(c.reelsPerDay) || c.reelsPerDay < 1) out.push("poster.reelsPerDay is a whole number, 1 or more");
  else if (Array.isArray(c.reelHours) && c.reelHours.length && c.reelsPerDay > c.reelHours.length) out.push(`poster.reelsPerDay is ${c.reelsPerDay} but only ${c.reelHours.length} reel hours are listed`);
  if (c.trialsPerDay != null && (!Number.isInteger(c.trialsPerDay) || c.trialsPerDay < 1)) out.push("poster.trialsPerDay is a whole number, 1 or more (or null for no limit)");
  if (typeof c.trialNextDay !== "boolean") out.push("poster.trialNextDay is true or false");
  if (typeof c.storyClip !== "boolean") out.push("poster.storyClip is true or false");
  if (typeof c.youtubeShorts !== "boolean") out.push("poster.youtubeShorts is true or false");
  if (!(Number(c.storyMinutesAfter) >= 0 && Number(c.storyMinutesAfter) <= 180)) out.push("poster.storyMinutesAfter is a number of minutes, 0 to 180");
  if (!(Number.isInteger(c.daysAhead) && c.daysAhead >= 1 && c.daysAhead <= 60)) out.push("poster.daysAhead is a number of days, 1 to 60");
  if (c.youtubeHour != null && !parseTime(c.youtubeHour)) out.push(`poster.youtubeHour "${c.youtubeHour}" is not a time of day (like 14:00)`);
  const never = new Set((c.neverHours || []).filter(Number.isInteger));
  for (const t of hoursList(c.reelHours)) if (t && never.has(t.h)) out.push(`poster.reelHours has ${String(t.h).padStart(2, "0")}:00, which is also in neverHours`);
  if ((c.networks || []).some((n) => !NETWORKS.includes(n))) out.push(`the poster's networks are ${NETWORKS.join(", ")}`);
  return out;
}

/* ---------- clock: wall time in a zone, with its true offset on that date ---------- */

function zoneOffsetMinutes(tz, utcMs) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((wall - Math.floor(utcMs / 1000) * 1000) / 60000);
}

const fmtOffset = (min) => `${min < 0 ? "-" : "+"}${String(Math.floor(Math.abs(min) / 60)).padStart(2, "0")}:${String(Math.abs(min) % 60).padStart(2, "0")}`;

/** A wall-clock day and time in a zone: its UTC instant and its offset on that date (daylight saving included). */
export function wallTime(tz, day, hour, minute = 0) {
  const [y, mo, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, hour, minute);
  let off = zoneOffsetMinutes(tz, guess);
  let utc = guess - off * 60000;
  const again = zoneOffsetMinutes(tz, utc);
  if (again !== off) { off = again; utc = guess - off * 60000; }
  if (zoneOffsetMinutes(tz, utc) !== off) {
    // The clocks skip this time (spring forward): use the first valid time after the gap.
    let t = guess - zoneOffsetMinutes(tz, guess - 86400000) * 60000;
    off = zoneOffsetMinutes(tz, t);
    while (zoneOffsetMinutes(tz, t - 60000) === off) t -= 60000;
    utc = t;
    const g = new Date(utc + off * 60000);
    day = g.toISOString().slice(0, 10); hour = g.getUTCHours(); minute = g.getUTCMinutes();
  }
  const hh = String(hour).padStart(2, "0"), mm = String(minute).padStart(2, "0");
  const dateTime = `${day}T${hh}:${mm}:00`;
  const offset = fmtOffset(off);
  return { day, hour, minute, utc, offset, dateTime, date: `${dateTime}${offset}` };
}

const withStory = (tz, slot, minutesAfter) => {
  const total = slot.hour * 60 + slot.minute + Number(minutesAfter);
  const dayShift = Math.floor(total / 1440), rest = total - dayShift * 1440;
  const s = wallTime(tz, addDays(slot.day, dayShift), Math.floor(rest / 60), rest % 60);
  return { ...slot, storyAt: { day: s.day, hour: s.hour, minute: s.minute, date: s.date, dateTime: s.dateTime, offset: s.offset } };
};

const settings = (cfg) => ({ ...POSTER_DEFAULTS, ...(cfg || {}) });
const zoneOf = (cfg, tz) => tz || cfg.timezone || "America/Phoenix";
const minutesOf = (t) => t.h * 60 + t.m;
const onDay = (scheduled, day) => scheduled.filter((p) => p.day === day);
const slotAt = (p) => Number(p.hour) * 60 + Number(p.minute || 0);

/* ---------- slots ---------- */

/**
 * The next reel slot. `scheduled` is [{day, hour, minute, type: REEL|TRIAL_REEL|STORY|YOUTUBE|POST, draft}].
 * With a reel grid (reelHours): the grid fills in the listed order, a day is taken at reelsPerDay non-draft REELs, a
 * draft REEL holds its hour, trial copies, stories and feed posts never do, a neverHours hour is never used, and the
 * slot is at least 2 hours from now. Without a grid it is today's reelSlot.
 * Returns {day, hour, minute, date, dateTime, offset, storyAt} or null.
 */
export function reelGridSlot({ now = new Date(), tz, scheduled = [], posts = [], best = {}, reels = {}, cfg } = {}) {
  const c = settings(cfg);
  const zone = zoneOf(c, tz);
  const grid = hoursList(c.reelHours).filter(Boolean);
  const never = new Set(c.neverHours || []);
  const finish = (day, h, m) => {
    const s = wallTime(zone, day, h, m);
    return c.storyClip ? withStory(zone, s, c.storyMinutesAfter) : { ...s, storyAt: null };
  };
  if (!grid.length) {
    const s = reelSlot({ now, tz: zone, scheduled, posts, best, reels });
    return s ? finish(s.day, s.hour, 0) : null;
  }
  const { day: today } = zonedNow(zone, now);
  for (let k = 0; k < c.daysAhead; k++) {
    const day = addDays(today, k);
    const rows = onDay(scheduled, day).filter((p) => p.type === "REEL");
    if (rows.filter((p) => !p.draft).length >= c.reelsPerDay) continue;
    const held = new Set(rows.map(slotAt));
    for (const t of grid) {
      if (never.has(t.h) || held.has(minutesOf(t))) continue;
      const s = wallTime(zone, day, t.h, t.m);
      if (s.utc < now.getTime() + MIN_LEAD_MS) continue;
      return finish(day, t.h, t.m);
    }
  }
  return null;
}

/**
 * The slot for a trial copy. `from` is the reel's day. With trialHours: the first day (the day after `from` when
 * trialNextDay) with fewer than trialsPerDay non-draft TRIAL_REELs, at the first listed hour no TRIAL_REEL holds.
 * When the whole window is full the day after it is used and the slot says full: true. Without trialHours it is
 * today's trialSlotFor. Returns {day, hour, minute, date, dateTime, offset, storyAt: null} or null.
 */
export function trialGridSlot({ now = new Date(), tz, scheduled = [], posts = [], reels = {}, from, cfg } = {}) {
  const c = settings(cfg);
  const zone = zoneOf(c, tz);
  const grid = hoursList(c.trialHours).filter(Boolean);
  const never = new Set(c.neverHours || []);
  const done = (day, h, m, extra = {}) => ({ ...wallTime(zone, day, h, m), storyAt: null, ...extra });
  if (!grid.length) {
    const s = trialSlotFor({ now, tz: zone, scheduled, posts, reels, from });
    return s ? done(s.day, s.hour, 0) : null;
  }
  const { day: today } = zonedNow(zone, now);
  const first = c.trialNextDay ? addDays(from || today, 1) : (from || today);
  const cap = c.trialsPerDay == null ? grid.length : Math.min(c.trialsPerDay, grid.length);
  const usable = grid.filter((t) => !never.has(t.h));
  for (let k = 0; k < c.daysAhead; k++) {
    const day = addDays(first, k);
    const rows = onDay(scheduled, day).filter((p) => p.type === "TRIAL_REEL");
    if (rows.filter((p) => !p.draft).length >= cap) continue;
    const held = new Set(rows.map(slotAt));
    for (const t of usable) {
      if (held.has(minutesOf(t))) continue;
      if (wallTime(zone, day, t.h, t.m).utc < now.getTime() + MIN_LEAD_MS) continue;
      return done(day, t.h, t.m);
    }
  }
  return usable.length ? done(addDays(first, c.daysAhead), usable[0].h, usable[0].m, { full: true }) : null;
}

/** The long YouTube slot: youtubeHour (Greg: 14:00), one non-draft long video a day. null when long YouTube is off. */
export function youtubeSlot({ now = new Date(), tz, scheduled = [], cfg } = {}) {
  const c = settings(cfg);
  const zone = zoneOf(c, tz);
  const t = c.youtubeHour == null ? null : parseTime(c.youtubeHour);
  if (!t) return null;
  const { day: today } = zonedNow(zone, now);
  for (let k = 0; k < c.daysAhead; k++) {
    const day = addDays(today, k);
    if (onDay(scheduled, day).some((p) => p.type === "YOUTUBE" && !p.draft)) continue;
    const s = wallTime(zone, day, t.h, t.m);
    if (s.utc < now.getTime() + MIN_LEAD_MS) continue;
    return { ...s, storyAt: null };
  }
  return null;
}

/* ---------- the post: networks and their data blocks ---------- */

const nameList = (item) => [item.entry, item.dir && path.basename(item.dir), item.video && path.basename(item.video)].filter(Boolean).map(String);
const named = (item, re) => nameList(item).some((n) => re.test(n));

/** The TikTok title: the video's file name without its extension, 90 characters at most. */
export function tiktokTitle(video = "") {
  return cut(path.basename(String(video)).replace(/\.(mp4|mov|m4v)$/i, "").trim());
}

/**
 * What one reel becomes: the regular post, and (for a non-draft) its trial copy and story clip.
 * item: a publish item ({video, text, draft, coverMs, isAiGenerated, tiktok, youtube, linkedin, short, entry, dir}).
 * cfg: posterConfig(). Each part has `providers`, its data blocks and `networks`; `dropOrder` lists the networks that
 * can be dropped one at a time when Metricool rejects one by name (see dropNetwork).
 */
export function postPlan(item, cfg) {
  const c = { ...settings(cfg), networks: cfg?.networks || ["instagram"] };
  const nets = new Set(c.networks);
  const text = String(item.text ?? "");
  const igOnly = named(item, /#igonly\b/i);
  const ai = !!item.isAiGenerated;
  const title = tiktokTitle(item.video || item.entry || "");
  const notes = [];

  const regular = {
    kind: "REEL",
    draft: !!item.draft,
    text,
    coverMs: item.coverMs ?? null,
    instagramData: { type: "REEL", showReelOnFeed: true, isAiGenerated: ai },
    networks: ["instagram"],
  };
  if (igOnly) notes.push("Instagram only (#igonly)");
  else {
    // Facebook carries the same title as TikTok (a title the reel already has for TikTok wins over the file name).
    const socialTitle = cut((item.tiktok && typeof item.tiktok === "object" && item.tiktok.title) || title);
    if (nets.has("tiktok")) {
      if (text.length <= TIKTOK_MAX_CAPTION) {
        const given = item.tiktok && typeof item.tiktok === "object" ? item.tiktok : { privacyOption: "PUBLIC_TO_EVERYONE", isAigc: ai };
        regular.tiktokData = { ...given, title: socialTitle };
        regular.networks.push("tiktok");
      } else notes.push("no TikTok: the caption is over 2,200 characters");
    }
    if (nets.has("facebook")) { regular.facebookData = { type: "REEL", title: socialTitle }; regular.networks.push("facebook"); }
    if (c.youtubeShorts) {
      const eligible = !!item.youtube || item.short === true;
      if (eligible && !named(item, /#no-?(?:youtube|yt)\b/i)) {
        regular.youtubeData = item.youtube || makeYoutubeData({ type: "short", title, isAiGenerated: ai });
        regular.networks.push("youtube");
      } else if (!eligible) notes.push("no YouTube Short: the reel is not eligible");
    }
    if (nets.has("linkedin")) { regular.linkedinData = item.linkedin || { previewIncluded: true, type: "POST" }; regular.networks.push("linkedin"); }
    // Threads goes along with no data block of its own (as kit reels send it today).
    if (nets.has("threads")) regular.networks.push("threads");
  }
  regular.providers = regular.networks.map((network) => ({ network }));

  let trial = null, story = null;
  if (!item.draft) {
    // #trial still gets a regular reel plus the copy; #public / #notrial / trial:false skip the copy.
    if (c.trialCopy && !named(item, /#(public|notrial)\b/i) && item.noTrial !== true) {
      trial = {
        kind: "TRIAL_REEL",
        text,
        coverMs: item.coverMs ?? null,
        instagramData: { type: "TRIAL_REEL", showReelOnFeed: true, isAiGenerated: ai },
        networks: ["instagram"],
        providers: [{ network: "instagram" }],
        mediaFrom: "static.metricool.com",
      };
    }
    if (c.storyClip) {
      const fb = nets.has("facebook") && !igOnly;
      story = {
        kind: "STORY",
        draft: false,
        minutesAfter: Number(c.storyMinutesAfter),
        instagramData: { type: "STORY", showReelOnFeed: true, isAiGenerated: ai },
        networks: fb ? ["instagram", "facebook"] : ["instagram"],
        providers: (fb ? ["instagram", "facebook"] : ["instagram"]).map((network) => ({ network })),
        ...(fb ? { facebookData: { type: "STORY" } } : {}),
      };
    }
  }
  const dropOrder = ["youtube", "tiktok", "facebook", "linkedin", "threads"].filter((n) => regular.networks.includes(n));
  return { title, igOnly, regular, trial, story, dropOrder, notes };
}

const ERROR_NAMES = { youtube: /youtube|\byt\b/i, tiktok: /tik\s?tok/i, facebook: /facebook/i, linkedin: /linked\s?in/i, threads: /\bthreads\b/i };
const DATA_KEY = { youtube: "youtubeData", tiktok: "tiktokData", facebook: "facebookData", linkedin: "linkedinData", threads: "threadsData" };

/**
 * Metricool rejected the post. Drop only the network the error names, once: returns {part, dropped} with that
 * network gone, or null when the error names none of them or it was already dropped (the caller then tries
 * Instagram only with instagramOnly()). When the error names more than one, the one named first goes.
 * `already` lists networks dropped earlier for this post.
 */
export function dropNetwork(part, error, already = []) {
  const message = String(error?.message ?? error ?? "");
  const named = Object.keys(ERROR_NAMES)
    .map((net) => ({ net, at: message.search(ERROR_NAMES[net]) }))
    .filter((x) => x.at >= 0 && part.networks.includes(x.net) && !already.includes(x.net))
    .sort((a, b) => a.at - b.at);
  if (!named.length) return null;
  const net = named[0].net;
  const next = { ...part, networks: part.networks.filter((n) => n !== net) };
  delete next[DATA_KEY[net]];
  next.providers = next.networks.map((network) => ({ network }));
  return { part: next, dropped: net };
}

/** The last resort: the same post on Instagram only. */
export function instagramOnly(part) {
  const next = { ...part, networks: ["instagram"], providers: [{ network: "instagram" }] };
  for (const key of Object.values(DATA_KEY)) delete next[key];
  return next;
}

/** Metricool's createScheduledPost `info` for one part, at one slot (`when`: a wallTime or slot object). */
export function postInfo(part, { media, when, tz, draft = part.draft } = {}) {
  const info = {
    autoPublish: true,
    draft: !!draft,
    descendants: [],
    firstCommentText: "",
    hasNotReadNotes: false,
    media: [].concat(media ?? []),
    mediaAltText: [],
    providers: part.providers,
    publicationDate: { dateTime: when.dateTime, timezone: tz },
    shortener: false,
    smartLinkData: { ids: [] },
    instagramData: part.instagramData,
  };
  if (part.kind !== "STORY") { info.text = part.text; info.videoCoverMilliseconds = part.coverMs; }
  for (const key of Object.values(DATA_KEY)) if (part[key]) info[key] = part[key];
  return info;
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveBrandTokens, upgradeBrandV1, derivedColors, contrast } from "./brandtokens.mjs";
import { ensureDir, readJSON, writeJSON, PKG_ROOT } from "./util.mjs";
import { guideReady } from "./client-status.mjs";

/**
 * Content Studio: a client's one folder that makes and schedules their posts by itself. Never Greg's own setup (his
 * content engine and reel folders stay as they are); every path, brand file, voice, photo, log and account here is
 * the client's.
 *
 *   Content Studio/
 *     Photos/       (or any folder named in studio.json) the photos posts are made from; each is used once
 *     Raw Reels/    drop a clip: the finished reel schedules itself
 *     Made/         a copy of every post made, for reference
 *     brand/        brand.json, voice.md, brand-guide.md, fonts/ (the client's), my-brand.json + dictionary.json (reels)
 *     studio.json   photo folder, posting slots, Metricool brand, image route, AI label rules
 *     .studio/      the kit's own state: post log, photo ledger, photo checks, work files, logs
 *
 * The real folder sits in the home folder (~/Content Studio) with a shortcut on the Desktop: macOS stops background
 * jobs from reading the Desktop, Documents and Downloads folders.
 */

export const DEFAULT_STUDIO_DIR = path.join(os.homedir(), "Content Studio");
export const studioDir = (dir, env = process.env) => path.resolve(dir || env.REEL_STUDIO || DEFAULT_STUDIO_DIR);

export function studioPaths(dir) {
  const root = studioDir(dir);
  const state = path.join(root, ".studio");
  const brand = path.join(root, "brand");
  return {
    root,
    config: path.join(root, "studio.json"),
    photos: path.join(root, "Photos"),
    rawReels: path.join(root, "Raw Reels"),
    publish: path.join(root, "Publish"),
    made: path.join(root, "Made"),
    brand,
    brandJson: path.join(brand, "brand.json"),
    voice: path.join(brand, "voice.md"),
    guide: path.join(brand, "brand-guide.md"),
    reelPreset: path.join(brand, "my-brand.json"),
    dictionary: path.join(brand, "dictionary.json"),
    fonts: path.join(brand, "fonts"),
    state,
    posts: path.join(state, "posts.jsonl"),
    used: path.join(state, "used-photos.json"),
    checks: path.join(state, "photo-checks.json"),
    applePhotos: path.join(state, "apple-photos.json"),
    appleSync: path.join(state, "apple-sync.json"),
    appleDir: path.join(root, "Photos", "Apple Photos"),
    work: path.join(state, "work"),
    reels: path.join(state, "reels"),
    log: path.join(state, "studio.log"),
    lock: path.join(state, "run.lock"),
  };
}

/** Everything studio.json can hold, with the hands-off defaults. */
export const STUDIO_DEFAULTS = {
  client: "",
  timezone: "",
  photos: "Photos",
  // Photos of the client from the Apple Photos app (read on the client's own Mac by the Reels Photos helper).
  // person and album are Photos UUIDs, never row numbers: Photos renumbers those.
  applePhotos: { enabled: false, person: "", personName: "", album: "", albumName: "", since: "", library: "", buffer: 30 },
  // Photos that must never go on a post. Progress shots (shirtless, swimwear, before and after) are banned unless allowed here.
  photoRules: { allowProgress: false },
  slots: [
    { time: "10:00", format: "carousel" },
    { time: "18:00", format: "static" },
  ],
  // Slots a new kit starts with once its brand guide is filled in (see NEW_KIT_SLOTS). Empty: nothing is added.
  slotsWhenGuideReady: [],
  daysAhead: 3,
  maxPerRun: 4,
  carouselSlides: [5, 8],
  daily: { publisher: "legacy" },
  reels: { rawIntake: true, publisher: "legacy", enabled: true, earliest: 8, latest: 20, fallbackHour: 12, gapHours: 2, look: "auto", trial: false },
  stories: { enabled: false, slots: ["08:00", "11:00", "17:00"] },
  trends: { enabled: true, instagram: true, accounts: [] },
  filming: { enabled: false },
  health: { pingUrl: "" },
  metricool: { brand: "", blogId: "", networks: ["instagram"], connector: "" },
  publish: { mode: "schedule" },
  autoPost: "off",
  hosting: { route: "tunnel", folder: "" },
  ai: { label: "auto", broll: "auto" },
  sandcastles: false,
  mix: [],
  neverSay: [],
  cta: "",
  slideColors: {},
};

/** What a new kit posts each day once its brand guide is filled in, until the client picks other times or clears them. */
export const NEW_KIT_SLOTS = [{ time: "10:00", format: "carousel" }, { time: "16:00", format: "static" }];

export const FORMATS = ["carousel", "static"];
export const HOSTING_ROUTES = ["tunnel", "drive", "dropbox"];
export const PUBLISH_MODES = ["schedule", "draft", "off"];
export const AUTO_POST_MODES = ["off", "draft", "on"];
/** What each Auto post choice says on the setup page, word for word. */
export const AUTO_POST_LABELS = {
  off: "Off. You drag each finished reel into Publish.",
  draft: "Drafts. Each finished reel goes to Metricool as a draft for you to look at.",
  on: "On. Each finished reel posts on its own.",
};
export const NETWORKS = ["instagram", "facebook", "linkedin", "threads", "tiktok"];

const merge = (base, over) => {
  if (Array.isArray(base) || Array.isArray(over)) return over ?? base;
  if (!base || typeof base !== "object" || !over || typeof over !== "object") return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) if (!k.startsWith("_")) out[k] = k in base ? merge(base[k], v) : v;
  return out;
};

export const withDefaults = (config = {}) => merge(structuredClone(STUDIO_DEFAULTS), config || {});

/** "10:00" / "6:30 PM" / 18 -> {h, m}; null when it is not a time of day. */
export function parseTime(value) {
  if (Number.isInteger(value) && value >= 0 && value < 24) return { h: value, m: 0 };
  const m = String(value ?? "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0);
  }
  return h < 24 && min < 60 ? { h, m: min } : null;
}

export const hhmm = ({ h, m }) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;

const validZone = (tz) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

/** Problems with a studio.json, in words; empty when the daily run can use it. */
export function checkStudio(config, { publishing = true } = {}) {
  const c = withDefaults(config);
  const out = [];
  if (!String(c.client || "").trim()) out.push("client is missing (the client's name)");
  if (c.timezone && !validZone(c.timezone)) out.push(`timezone "${c.timezone}" is not a time zone (like America/Chicago)`);
  for (const key of ["slots", "slotsWhenGuideReady"]) {
    if (!Array.isArray(c[key])) { out.push(`${key} must be a list like [{"time":"10:00","format":"carousel"}]`); continue; }
    c[key].forEach((s, i) => {
      if (!parseTime(s?.time)) out.push(`${key}[${i}].time "${s?.time}" is not a time of day (like 10:00 or 6:00 PM)`);
      if (!FORMATS.includes(s?.format)) out.push(`${key}[${i}].format is "carousel" or "static"`);
    });
    const times = c[key].map((s) => parseTime(s?.time)).filter(Boolean).map((t) => t.h * 60 + t.m).sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] < 120) out.push(`two ${key === "slots" ? "posting" : "new kit posting"} slots are less than 2 hours apart`);
  }
  const ap = c.applePhotos;
  if (!ap || typeof ap !== "object" || Array.isArray(ap)) out.push("applePhotos is settings like {\"enabled\": false}");
  else {
    if (typeof ap.enabled !== "boolean") out.push("applePhotos.enabled is true or false");
    if (ap.enabled === true && !String(ap.person || "").trim()) out.push("applePhotos.person is missing (run reel setup and open Your photos to choose who you are)");
    if (ap.since && !/^\d{4}-\d{2}-\d{2}$/.test(String(ap.since))) out.push("applePhotos.since is empty or a date like 2024-01-31");
    if (!(Number(ap.buffer) >= 5 && Number(ap.buffer) <= 100)) out.push("applePhotos.buffer is how many ready photos to keep, 5 to 100");
  }
  if (typeof c.photoRules?.allowProgress !== "boolean") out.push("photoRules.allowProgress is true or false (false never posts shirtless, swimwear or before and after photos)");
  if (!(Number(c.daysAhead) >= 0 && Number(c.daysAhead) <= 14)) out.push("daysAhead is a number of days, 0 (today only) to 14");
  const [lo, hi] = c.carouselSlides || [];
  if (!(lo >= 3 && hi <= 10 && lo <= hi)) out.push("carouselSlides is [least, most] between 3 and 10, like [5, 8]");
  if (!HOSTING_ROUTES.includes(c.hosting?.route)) out.push(`hosting.route is ${HOSTING_ROUTES.join(", ")}`);
  if (c.hosting?.route !== "tunnel" && !String(c.hosting?.folder || "").trim()) out.push(`hosting.folder: the ${c.hosting.route === "drive" ? "Google Drive" : "Dropbox"} folder the images go to`);
  if (!PUBLISH_MODES.includes(c.publish?.mode)) out.push(`publish.mode is ${PUBLISH_MODES.join(", ")}`);
  if (!AUTO_POST_MODES.includes(c.autoPost)) out.push(`autoPost is ${AUTO_POST_MODES.join(", ")} (off: you drag each reel into Publish; draft: each finished reel goes to Metricool as a draft; on: each finished reel posts on its own)`);
  if (publishing && c.publish?.mode !== "off" && !String(c.metricool?.blogId || "").trim()) out.push("metricool.blogId is missing (run the installer again to pick the Metricool brand)");
  const nets = c.metricool?.networks || [];
  if (!nets.length || nets.some((n) => !NETWORKS.includes(n))) out.push(`metricool.networks lists where posts go: ${NETWORKS.join(", ")}`);
  if (!["auto", "always"].includes(c.ai?.label)) out.push('ai.label is "auto" (labelled when a picture is AI-made) or "always"; AI pictures are always labelled');
  if (![true, false, "auto"].includes(c.ai?.broll)) out.push('ai.broll is true, false or "auto" (AI pictures only when Codex is set up)');
  for (const kind of ["daily", "reels"]) if (!["legacy", "claude"].includes(c[kind]?.publisher)) out.push(`${kind}.publisher is legacy or claude`);
  if (![true, false, "both"].includes(c.reels?.trial)) out.push('reels.trial is true (Trial Reel only), false (normal reel), or "both" (normal plus a separate Trial Reel)');
  if (typeof c.stories?.enabled !== "boolean" || !Array.isArray(c.stories?.slots) || c.stories.slots.some((s) => !parseTime(s))) out.push("stories needs enabled (true or false) and slots like [\"08:00\",\"11:00\",\"17:00\"]");
  const { trends = STUDIO_DEFAULTS.trends } = config || {};
  if (!trends || typeof trends !== "object" || Array.isArray(trends)) out.push("trends is settings like {\"enabled\": true}");
  else {
    const { enabled, instagram, accounts } = { ...STUDIO_DEFAULTS.trends, ...trends };
    if (typeof enabled !== "boolean") out.push("trends.enabled is true or false");
    if (typeof instagram !== "boolean") out.push("trends.instagram is true or false");
    if (!Array.isArray(accounts) || accounts.length > 8 || accounts.some((handle) => typeof handle !== "string" || !/^@?[A-Za-z0-9._]{1,30}$/.test(handle))) {
      out.push("trends.accounts must be a list of up to 8 handles like @example.coach. Use 1 to 30 letters, numbers, periods or underscores after the optional @.");
    }
  }
  if (typeof c.filming?.enabled !== "boolean") out.push("filming.enabled is true (a Sunday filming pack) or false");
  if (c.health?.pingUrl) {
    try { const u = new URL(c.health.pingUrl); if (u.protocol !== "https:" || u.username || u.password || u.hash) throw new Error(); }
    catch { out.push("health.pingUrl must be an https URL without a login or fragment"); }
  }
  const sc = c.slideColors;
  if (!sc || typeof sc !== "object" || Array.isArray(sc)) out.push('slideColors is like {"bg": "#FFF3EE", "text": "#111111", "accent": "#FFB27D"}');
  else {
    for (const [k, v] of Object.entries(sc)) {
      if (k.startsWith("_")) continue;
      if (!SLIDE_COLOR_KEYS.includes(k)) out.push(`slideColors.${k}: use ${SLIDE_COLOR_KEYS.join(", ")}`);
      else if (!/^#[0-9a-fA-F]{6}$/.test(String(v))) out.push(`slideColors.${k} "${v}" is not a six-digit color like #FFF3EE`);
    }
    if (/^#[0-9a-fA-F]{6}$/.test(String(sc.bg)) && /^#[0-9a-fA-F]{6}$/.test(String(sc.text)) && contrast(sc.bg, sc.text) < 4.5) out.push("slideColors.text does not read on slideColors.bg (needs 4.5:1)");
  }
  return out;
}

export const SLIDE_COLOR_KEYS = ["bg", "text", "accent", "lines", "cards"];

/**
 * studio.json slideColors over the brand's own colors, for a client whose carousels are lighter (or darker) than
 * their reels. Unset keys keep the brand's; lines left unset keep the brand's stroke when it shows on the new bg;
 * cards (checklist rows, compare panels) default to a shade of the bg.
 */
export function withSlideColors(tokens, given = {}) {
  const pick = (k) => (/^#[0-9a-fA-F]{6}$/.test(String(given?.[k])) ? given[k] : null);
  if (!SLIDE_COLOR_KEYS.some(pick)) return tokens;
  const c = tokens.colors;
  const surface = pick("bg") || c.surface;
  const ink = pick("text") || c.ink;
  const stroke = pick("lines") || (contrast(c.stroke, surface) >= 3 ? c.stroke : ink);
  return { ...tokens, colors: derivedColors({ ink, surface, accent: pick("accent") || c.accent, stroke, surface2: pick("cards") || undefined }) };
}

/** The Mac's own time zone, for a studio.json that names none. */
export const macZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";

/** The photo folder studio.json names: relative to the studio, or an absolute path, "~" for home. */
export function photosDir(config, paths) {
  const p = String(config.photos || "Photos").replace(/^~(?=\/|$)/, os.homedir());
  return path.isAbsolute(p) ? p : path.join(paths.root, p);
}

/**
 * Every folder the photo pool reads: the photo folder, plus the folder Apple Photos exports into when it is on.
 * The Apple folder is dropped when it already sits inside the photo folder (the default), so no photo is listed twice.
 */
export function photoDirs(config, paths) {
  const main = photosDir(config, paths);
  const out = [main];
  if (config.applePhotos?.enabled === true) {
    const rel = path.relative(main, paths.appleDir);
    if (rel.startsWith("..") || path.isAbsolute(rel)) out.push(paths.appleDir);
  }
  return out;
}

/** The posting slots in force: studio.json's own, or a new kit's starting slots once its brand guide is filled in. */
export function effectiveSlots(config, guide) {
  if (Array.isArray(config.slots) && config.slots.length) return config.slots;
  return guideReady(guide) && Array.isArray(config.slotsWhenGuideReady) ? config.slotsWhenGuideReady : [];
}

/** Open-licensed fonts the editor ships (assets/fonts), used when a brand names one of them and brings no file. */
export const BUNDLED_FONTS = Object.fromEntries([
  ["anton", "Anton-Regular.ttf"], ["inter", "Inter.ttf"], ["dm serif display", "DMSerifDisplay-Regular.ttf"],
  ["courier prime", "CourierPrime-Regular.ttf"], ["permanent marker", "PermanentMarker-Regular.ttf"],
].map(([family, file]) => [family, path.join(PKG_ROOT, "assets", "fonts", file)]));

/**
 * The client's brand for slides: brand/brand.json (the kit template's shape or schema v2), with font files from
 * brand/fonts (Display.ttf / Body.ttf, as the brand kit fetches them) when the file names a family only.
 */
export function studioBrand(paths, slideColors = {}) {
  const raw = readJSON(paths.brandJson);
  const tokens = withSlideColors(resolveBrandTokens({ brand: raw.schemaVersion === 2 ? raw : upgradeBrandV1(raw) }), slideColors);
  for (const [role, file] of [["display", "Display"], ["body", "Body"]]) {
    const spec = tokens.type?.[role];
    if (!spec) continue;
    const given = spec.file && (path.isAbsolute(spec.file) ? spec.file : path.join(paths.brand, spec.file));
    if (given && fs.existsSync(given)) { spec.file = given; continue; }
    const found = ["ttf", "otf"].map((ext) => path.join(paths.fonts, `${file}.${ext}`)).find((f) => fs.existsSync(f)) || BUNDLED_FONTS[String(spec.family || "").toLowerCase()];
    if (found) spec.file = found;
    else if (spec.file && !path.isAbsolute(spec.file)) spec.file = null;
  }
  const logo = tokens.identity?.logo;
  if (typeof logo === "string" && logo && !path.isAbsolute(logo)) tokens.identity.logo = fs.existsSync(path.join(paths.brand, logo)) ? path.join(paths.brand, logo) : null;
  return { raw, tokens };
}

const readText = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } };

/** studio.json, the brand, the voice and the brand guide, ready for a run. Throws with every problem in words. */
export function loadStudio(dir, { publishing = true } = {}) {
  const paths = studioPaths(dir);
  if (!fs.existsSync(paths.config)) throw new Error(`no studio.json in ${paths.root} (run the Reels installer)`);
  const saved = readJSON(paths.config);
  const config = withDefaults(saved);
  if (!config.timezone) config.timezone = macZone();
  const problems = checkStudio(saved, { publishing });
  if (!fs.existsSync(paths.brandJson)) problems.push(`brand/brand.json is missing in ${paths.root}`);
  if (problems.length) throw new Error(`studio.json needs fixing:\n- ${problems.join("\n- ")}`);
  const brand = studioBrand(paths, config.slideColors);
  for (const d of [paths.state, paths.made, paths.publish, ...(config.reels.rawIntake === false ? [] : [paths.rawReels])]) ensureDir(d);
  const guide = readText(paths.guide);
  // studio.json keeps slots: []; a new kit's starting slots apply only while the guide is ready and the client has not chosen times.
  config.slots = effectiveSlots(config, guide);
  return { paths, config, brand: brand.raw, tokens: brand.tokens, voice: readText(paths.voice), guide, photos: photosDir(config, paths), photoDirs: photoDirs(config, paths) };
}

/* ---------- the post log: .studio/posts.jsonl, append-only, the latest line per id wins ---------- */

export function readPosts(paths) {
  const text = readText(paths.posts);
  const byId = new Map();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const p = JSON.parse(line); if (p.id) byId.set(p.id, { ...(byId.get(p.id) || {}), ...p }); } catch {}
  }
  return [...byId.values()];
}

export function logPost(paths, record) {
  ensureDir(path.dirname(paths.posts));
  fs.appendFileSync(paths.posts, JSON.stringify({ ...record, logged: new Date().toISOString() }) + "\n");
  return record;
}

/** One line in .studio/studio.log, with the time. */
export function studioLog(paths, line) {
  try { ensureDir(paths.state); fs.appendFileSync(paths.log, `${new Date().toISOString().slice(0, 19).replace("T", " ")} ${line}\n`); } catch {}
}

/**
 * A run lock: the daily job and the Raw Reels watcher share one Claude login and one image link, so they never run
 * at the same time. A lock older than 3 hours is a crashed run and is taken over. Returns a release function, or
 * null when another run holds it.
 */
export function takeLock(paths, name = "run") {
  ensureDir(paths.state);
  const lock = paths.lock;
  try {
    fs.mkdirSync(lock);
  } catch {
    let age = 0;
    try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch {}
    let dead = false;
    try { const pid = Number(fs.readFileSync(path.join(lock, "who"), "utf8").trim().split(" ").at(-1)); if (pid > 0) { try { process.kill(pid, 0); } catch (e) { dead = e.code === "ESRCH"; } } } catch {}
    if (!dead && age < 3 * 3600000) return null;
    fs.rmSync(lock, { recursive: true, force: true });
    try { fs.mkdirSync(lock); } catch { return null; }
  }
  fs.writeFileSync(path.join(lock, "who"), `${name} ${process.pid}\n`);
  // A weekly update is switching the editor: step aside (after taking our lock, so the updater's wait sees us).
  if (fs.existsSync(path.join(os.homedir(), ".reel", "maintenance", "update.lock"))) { fs.rmSync(lock, { recursive: true, force: true }); return null; }
  return () => fs.rmSync(lock, { recursive: true, force: true });
}

/** A new studio folder: the subfolders, studio.json (kept when present) and the brand files copied from `brandFrom`. */
export function initStudio(dir, { config = {}, brandFrom = null, newKitSlots = NEW_KIT_SLOTS } = {}) {
  const paths = studioPaths(dir);
  for (const d of [paths.root, paths.publish, paths.made, paths.brand, paths.state]) ensureDir(d);
  if (brandFrom) {
    for (const f of ["brand.json", "voice.md", "brand-guide.md", "my-brand.json", "my-youtube.json", "dictionary.json"]) {
      const src = path.join(brandFrom, f);
      // The voice, guide and word list are the client's to edit: a re-run keeps their edited copies.
      const dest = path.join(paths.brand, f), last = path.join(paths.brand, ".kit-my-brand.json");
      // my-brand.json is kept only when they edited it since the last kit; an untouched copy takes the new kit's settings.
      const edited = f === "my-brand.json" && fs.existsSync(dest) && fs.existsSync(last) && fs.existsSync(src)
        && fs.readFileSync(dest, "utf8") !== fs.readFileSync(last, "utf8") && fs.readFileSync(dest, "utf8") !== fs.readFileSync(src, "utf8");
      const keep = edited || (["voice.md", "brand-guide.md", "dictionary.json"].includes(f) && fs.existsSync(dest));
      if (fs.existsSync(src) && !keep) fs.copyFileSync(src, dest);
      if (edited) fs.copyFileSync(src, path.join(paths.brand, "my-brand.kit-new.json"));
      if (f === "my-brand.json" && fs.existsSync(src)) fs.copyFileSync(src, last);
    }
    const fonts = path.join(brandFrom, "fonts");
    if (fs.existsSync(fonts)) {
      ensureDir(paths.fonts);
      for (const f of fs.readdirSync(fonts)) fs.copyFileSync(path.join(fonts, f), path.join(paths.fonts, f));
    }
  }
  const existing = fs.existsSync(paths.config) ? readJSON(paths.config) : {};
  // Defaults at creation are separate from runtime defaults: old configs with no trial key keep normal reels.
  const defaults = structuredClone(STUDIO_DEFAULTS);
  if (!fs.existsSync(paths.config)) {
    defaults.reels.trial = "both";
    defaults.filming.enabled = true;
    defaults.autoPost = "draft";
    defaults.poster = { storyClip: true };
    defaults.stories = { enabled: true, slots: ["11:00"] };
    defaults.slotsWhenGuideReady = structuredClone(newKitSlots);
  }
  const next = merge(merge(defaults, existing), config);
  if (next.reels.rawIntake !== false) ensureDir(paths.rawReels);
  writeJSON(paths.config, { _how: "Your reels and posts settings. Edit and save; the next run uses them. Times are in timezone. Re-run the installer to change the Metricool brand or the image route.", ...next });
  if (photosDir(next, paths) === paths.photos) ensureDir(paths.photos);
  return paths;
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { loadStudio, studioPaths, withDefaults, studioLog } from "./content-studio.mjs";
import { isClientMode } from "./client-mode.mjs";
import { readLedger, readAppleMap, appleLedger, badShot, detectPhotos, exportPhoto, PHOTO_RULES, IMAGE } from "./photos.mjs";
import { ensureDir, writeJSON, readJSON, warn } from "./util.mjs";

/**
 * Apple Photos for a client's own Mac: find the good photos of the client in their Photos library, copy them into
 * <studio>/Photos/Apple Photos, and let the rest of the studio (face finder, bad shots, the ledger, Claude's pick)
 * treat them like any other photo in the folder. Everything here runs inside the Reels Photos helper app (see
 * apple-photos-helper.mjs), because that app is the one that holds Full Disk Access and the right to control Photos.
 *
 * The library is only ever read, from a private temporary copy of Photos.sqlite: the real database is never opened,
 * so Photos is never disturbed. Nothing in a library is changed. Person and album are kept as Photos UUIDs, never
 * row numbers, because Photos renumbers those.
 */

const APPLE_EPOCH = 978307200;
/** Which photos qualify: the client's face is the largest one, and at most two other faces are half its size or more. */
export const APPLE_RULES = { minShortSide: 1000, maxOthers: 2, otherRatio: 0.5 };
const UUID = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i;
const MAX_EXPORTS = 15, MAX_MS = 8 * 60000, FAILS_BEFORE_GIVING_UP = 3;

/** The Apple Photos library is read only on a client's own Mac, never on Greg's own (his library is his). */
export const appleAllowed = (env = process.env) => env.REEL_APPLE_PHOTOS === "1" || isClientMode(env);
export function requireAppleAllowed(env = process.env) {
  if (!appleAllowed(env)) throw new Error("Apple Photos is read only on the client's own Mac. This Mac is not set up as a client's.");
}

const fail = (code, message) => Object.assign(new Error(message), { code });

/** The library to read: studio.json's, REEL_PHOTOS_LIBRARY, or the system library in Pictures. */
export function libraryPath(config, env = process.env, home = os.homedir()) {
  return config?.applePhotos?.library || env.REEL_PHOTOS_LIBRARY || path.join(home, "Pictures", "Photos Library.photoslibrary");
}

/* ---------- reading the library ---------- */

/**
 * Copy Photos.sqlite (and its -wal and -shm, where recent rows sit) into a private temporary folder and open the copy.
 * {db, close} - close() deletes the copy. Errors carry a code: "denied" (the Mac said no), "no-library".
 */
export async function openLibraryCopy(lib) {
  const { DatabaseSync } = await import("node:sqlite");
  const src = path.join(lib, "database", "Photos.sqlite");
  if (!fs.existsSync(path.join(lib, "database")) && !fs.existsSync(lib)) throw fail("no-library", "No Photos library was found.");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reels-photos-"));
  fs.chmodSync(tmp, 0o700);
  const close = () => { try { db?.close(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); };
  let db;
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { fs.copyFileSync(src + suffix, path.join(tmp, `Photos.sqlite${suffix}`)); }
      catch (e) { if (suffix === "" || !["ENOENT"].includes(e.code)) throw e; }
    }
    const copy = path.join(tmp, "Photos.sqlite");
    try { db = new DatabaseSync(copy, { readOnly: true }); db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get(); }
    catch { try { db?.close(); } catch {} db = new DatabaseSync(copy); db.exec("PRAGMA query_only = ON"); }
  } catch (e) {
    close();
    if (e.code === "EPERM" || e.code === "EACCES") throw fail("denied", "This Mac does not let Reels Photos read your Photos library yet.");
    if (e.code === "ENOENT") throw fail("no-library", "No Photos library was found.");
    throw fail("error", `The Photos library could not be read: ${String(e.message).split("\n")[0]}`);
  }
  return { db, close };
}

/** Which tables and columns this Photos version has: the album join table, the aesthetic score, optional columns. */
export function schemaInfo(db) {
  const columns = (table) => { try { return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name)); } catch { return new Set(); } };
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
  const asset = columns("ZASSET"), computed = columns("ZCOMPUTEDASSETATTRIBUTES"), face = columns("ZDETECTEDFACE"), person = columns("ZPERSON"), album = columns("ZGENERICALBUM");
  // Entity numbers come from Z_PRIMARYKEY. The album join table is named for the entity that owns the relationship
  // (the album entity or one of its sub-entities); it only counts when it has both Z_<albumEnt>ALBUMS and Z_<assetEnt>ASSETS.
  let rows = [];
  try { rows = db.prepare("SELECT Z_ENT ent, Z_NAME name, Z_SUPER sup FROM Z_PRIMARYKEY").all(); } catch {}
  const byName = Object.fromEntries(rows.map((r) => [r.name, r.ent]));
  const assetEnt = byName.Asset, albumRoot = byName.GenericAlbum;
  const underAlbum = (ent) => { for (let cur = ent, hops = 0; cur != null && hops < 10; hops++) { if (cur === albumRoot) return true; cur = rows.find((r) => r.ent === cur)?.sup; } return false; };
  let join = null, joinWhy = "";
  if (assetEnt == null || albumRoot == null) joinWhy = "this Photos library does not name its Asset and GenericAlbum entities";
  else {
    for (const r of rows.filter((x) => underAlbum(x.ent))) {
      const t = `Z_${r.ent}ASSETS`, cols = columns(t);
      if (tables.has(t) && cols.has(`Z_${r.ent}ALBUMS`) && cols.has(`Z_${assetEnt}ASSETS`)) { join = { table: t, albums: `Z_${r.ent}ALBUMS`, assets: `Z_${assetEnt}ASSETS` }; break; }
    }
    if (!join) joinWhy = `no album join table with Z_<album>ALBUMS and Z_${assetEnt}ASSETS columns was found`;
  }
  return {
    join, joinWhy,
    has: (table, col) => ({ ZASSET: asset, ZCOMPUTEDASSETATTRIBUTES: computed, ZDETECTEDFACE: face, ZPERSON: person, ZGENERICALBUM: album })[table]?.has(col) ?? false,
    aesthetic: asset.has("ZOVERALLAESTHETICSCORE") ? "asset" : computed.has("ZOVERALLAESTHETICSCORE") && computed.has("ZASSET") ? "computed" : null,
    screenshot: asset.has("ZISDETECTEDSCREENSHOT"),
    adjustments: asset.has("ZADJUSTMENTSSTATE"),
    faceSize: face.has("ZSIZE"),
  };
}

/** People merged into another person point at it (ZMERGETARGETPERSON): every record that ends up at the same person. */
function personGroups(db) {
  const rows = db.prepare("SELECT Z_PK pk, ZPERSONUUID uuid, ZFULLNAME fullName, ZDISPLAYNAME display, ZMERGETARGETPERSON target, ZKEYFACE keyFace FROM ZPERSON").all();
  const byPk = new Map(rows.map((r) => [r.pk, r]));
  const rootOf = (pk) => { let cur = byPk.get(pk), hops = 0; while (cur && cur.target && byPk.has(cur.target) && hops++ < 20) cur = byPk.get(cur.target); return cur?.pk ?? pk; };
  const groups = new Map();
  for (const r of rows) { const root = rootOf(r.pk); (groups.get(root) || groups.set(root, []).get(root)).push(r.pk); }
  return { rows, byPk, rootOf, groups };
}

const nameOf = (r) => String(r?.fullName || r?.display || "").trim();

/** Named people only, most faces first. A person merged into another is folded into it. */
export function listPeople(db, { limit = 12 } = {}) {
  const { byPk, groups } = personGroups(db);
  const eligible = `a.ZKIND=0 AND a.ZTRASHEDSTATE=0 AND a.ZHIDDEN=0`;
  const out = [];
  for (const [root, members] of groups) {
    const head = byPk.get(root);
    const name = nameOf(head) || members.map((m) => nameOf(byPk.get(m))).find(Boolean) || "";
    if (!name) continue;
    const marks = members.map(() => "?").join(",");
    const faces = db.prepare(`SELECT COUNT(*) n FROM ZDETECTEDFACE f WHERE f.ZPERSONFORFACE IN (${marks})`).get(...members).n;
    const photos = db.prepare(`SELECT COUNT(DISTINCT a.Z_PK) n FROM ZDETECTEDFACE f JOIN ZASSET a ON a.Z_PK=f.ZASSETFORFACE WHERE f.ZPERSONFORFACE IN (${marks}) AND ${eligible}`).get(...members).n;
    if (!photos) continue;
    let key = null;
    for (const m of [root, ...members]) {
      const kf = byPk.get(m)?.keyFace;
      if (!kf) continue;
      key = db.prepare("SELECT a.ZUUID uuid, a.ZDIRECTORY dir, a.ZFILENAME file FROM ZDETECTEDFACE f JOIN ZASSET a ON a.Z_PK=f.ZASSETFORFACE WHERE f.Z_PK=?").get(kf) || null;
      if (key) break;
    }
    out.push({ uuid: head.uuid, name, faces, photos, keyPhoto: key ? { uuid: key.uuid, dir: key.dir, file: key.file } : null });
  }
  return out.sort((a, b) => b.faces - a.faces || b.photos - a.photos || a.name.localeCompare(b.name)).slice(0, limit);
}

/** The client's own albums (not smart albums, not trashed), with how many photos each holds. */
export function listAlbums(db) {
  const info = schemaInfo(db);
  if (!info.join) return [];
  const trashed = info.has("ZGENERICALBUM", "ZTRASHEDSTATE") ? "AND IFNULL(g.ZTRASHEDSTATE,0)=0" : "";
  const rows = db.prepare(`SELECT g.ZUUID uuid, g.ZTITLE title, (SELECT COUNT(*) FROM ${info.join.table} j JOIN ZASSET a ON a.Z_PK=j.${info.join.assets}
    WHERE j.${info.join.albums}=g.Z_PK AND a.ZKIND=0 AND a.ZTRASHEDSTATE=0 AND a.ZHIDDEN=0) photos FROM ZGENERICALBUM g WHERE g.ZKIND=2 ${trashed} AND g.ZTITLE IS NOT NULL ORDER BY photos DESC, g.ZTITLE`).all();
  return rows.map((r) => ({ uuid: r.uuid, title: r.title, photos: r.photos }));
}

/** "2025-01-31" as Apple time (seconds since 2001), or null. */
const appleSeconds = (day) => {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? ms / 1000 - APPLE_EPOCH : null;
};

/**
 * The best photo of each moment that shows this person well: photos only (no videos, screenshots, hidden or trashed),
 * big enough, with the person's face the largest and no crowd. Best aesthetic score first. `exclude` = {uuids, moments}
 * already spent or refused. Returns [{uuid, moment, date, score, width, height, dir, file, edited}].
 */
export function selectCandidates(db, { person, album = "", since = "", exclude = {}, limit = 50, rules = APPLE_RULES } = {}) {
  const info = schemaInfo(db);
  const { rows, rootOf, groups } = personGroups(db);
  const me = rows.find((r) => r.uuid === person);
  if (!me) return [];
  const members = groups.get(rootOf(me.pk)) || [me.pk];
  const where = ["a.ZKIND=0", "a.ZTRASHEDSTATE=0", "a.ZHIDDEN=0", "MIN(a.ZWIDTH,a.ZHEIGHT) >= ?"];
  const params = [rules.minShortSide];
  if (info.screenshot) where.push("IFNULL(a.ZISDETECTEDSCREENSHOT,0)=0");
  where.push(`a.Z_PK IN (SELECT ZASSETFORFACE FROM ZDETECTEDFACE WHERE ZPERSONFORFACE IN (${members.map(() => "?").join(",")}))`);
  params.push(...members);
  if (album && !info.join) warn(`Apple Photos: the album filter is off (${info.joinWhy}); using all photos of the person`);
  if (album && info.join) {
    where.push(`a.Z_PK IN (SELECT ${info.join.assets} FROM ${info.join.table} WHERE ${info.join.albums} IN (SELECT Z_PK FROM ZGENERICALBUM WHERE ZUUID=?))`);
    params.push(album);
  }
  const floor = since ? appleSeconds(since) : null;
  if (floor != null) { where.push("a.ZDATECREATED >= ?"); params.push(floor); }
  const score = info.aesthetic === "asset" ? "a.ZOVERALLAESTHETICSCORE" : info.aesthetic === "computed" ? "c.ZOVERALLAESTHETICSCORE" : "NULL";
  const join = info.aesthetic === "computed" ? "LEFT JOIN ZCOMPUTEDASSETATTRIBUTES c ON c.ZASSET=a.Z_PK" : "";
  const base = `FROM ZASSET a ${join} WHERE ${where.join(" AND ")}`;
  const assets = db.prepare(`SELECT a.Z_PK pk, a.ZUUID uuid, a.ZMOMENT moment, a.ZDATECREATED created, a.ZWIDTH width, a.ZHEIGHT height, a.ZDIRECTORY dir, a.ZFILENAME file,
    ${info.adjustments ? "a.ZADJUSTMENTSSTATE" : "0"} adj, ${score} score ${base}`).all(...params);
  const sizeCol = info.faceSize ? "f.ZSIZE" : "1";
  const faceRows = db.prepare(`SELECT f.ZASSETFORFACE asset, f.ZPERSONFORFACE person, ${sizeCol} size FROM ZDETECTEDFACE f WHERE f.ZASSETFORFACE IN (SELECT a.Z_PK ${base})`).all(...params);
  const faces = new Map();
  for (const f of faceRows) (faces.get(f.asset) || faces.set(f.asset, []).get(f.asset)).push(f);
  const mine = new Set(members);
  const skipUuid = exclude.uuids || new Set(), skipMoment = exclude.moments || new Set();
  const best = new Map();
  for (const a of assets) {
    if (skipUuid.has(a.uuid)) continue;
    const moment = a.moment == null ? `u${a.uuid}` : String(a.moment);
    if (skipMoment.has(moment)) continue;
    const all = faces.get(a.pk) || [];
    const ownSize = Math.max(0, ...all.filter((f) => mine.has(f.person)).map((f) => Number(f.size) || 0));
    if (!ownSize) continue;
    const others = all.filter((f) => !mine.has(f.person));
    if (others.some((f) => (Number(f.size) || 0) > ownSize)) continue; // someone else is the main face
    if (others.filter((f) => (Number(f.size) || 0) >= ownSize * rules.otherRatio).length > rules.maxOthers) continue; // a crowd
    const row = { uuid: a.uuid, moment, date: new Date((a.created + APPLE_EPOCH) * 1000).toISOString().slice(0, 10), score: a.score == null ? -2 : Number(a.score), width: a.width, height: a.height, dir: a.dir, file: a.file, edited: Number(a.adj) > 0 };
    const held = best.get(moment);
    if (!held || row.score > held.score || (row.score === held.score && row.date > held.date)) best.set(moment, row);
  }
  return [...best.values()].sort((a, b) => b.score - a.score || b.date.localeCompare(a.date) || a.uuid.localeCompare(b.uuid)).slice(0, limit);
}

/* ---------- finding and exporting the file ---------- */

/** The original file of a photo inside the library, or null when it is not on this Mac (iCloud only). */
export function resolveOriginal(lib, uuid, rel) {
  const roots = [path.join(lib, "originals")];
  try { for (const s of fs.readdirSync(path.join(lib, "scopes"))) roots.push(path.join(lib, "scopes", s, "originals")); } catch {}
  const names = [rel, `${uuid[0]}/${uuid}.jpeg`, `${uuid[0]}/${uuid}.jpg`, `${uuid[0]}/${uuid}.heic`].filter(Boolean);
  for (const root of roots) for (const name of names) { const f = path.join(root, name); try { if (fs.statSync(f).isFile()) return f; } catch {} }
  return null;
}

/** A small preview file for a photo: Photos' own thumbnail when it keeps one, else the original. */
export function thumbnailSource(lib, { uuid, dir, file }) {
  const base = path.join(lib, "resources", "derivatives");
  for (const d of [dir, uuid?.[0]].filter(Boolean)) {
    let names = [];
    try { names = fs.readdirSync(path.join(base, d)).filter((n) => n.startsWith(`${uuid}_`) && /\.(jpe?g|png)$/i.test(n)); } catch {}
    const pick = names.find((n) => /_105_c\./.test(n)) || names[0];
    if (pick) return path.join(base, d, pick);
  }
  return resolveOriginal(lib, uuid, dir && file ? `${dir}/${file}` : null);
}

const appleQuote = (s) => `"${String(s).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** The AppleScript that has Photos export one photo (its edited version) into a folder. Throws on anything but a UUID. */
export function photosExportScript(uuid, dir) {
  if (!UUID.test(String(uuid))) throw new Error("That is not a Photos item id.");
  return `with timeout of 300 seconds\n  tell application "Photos" to export {media item id ${appleQuote(`${uuid}/L0/001`)}} to POSIX file ${appleQuote(dir)}\nend timeout`;
}

/** Run AppleScript with osascript. {status, stdout, stderr}. */
export function runOsascript(script, { timeoutMs = 330000 } = {}) {
  return new Promise((resolve) => {
    let out = "", err = "", done = false;
    const child = spawn("/usr/bin/osascript", ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => { child.kill("SIGKILL"); finish({ status: 1, stdout: out, stderr: `${err}timed out` }); }, timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => finish({ status: 1, stdout: out, stderr: String(e.message) }));
    child.on("close", (status) => finish({ status, stdout: out, stderr: err }));
  });
}

const deniedByMac = (r) => /-1743|not authori[sz]ed to send Apple events/i.test(`${r?.stderr || ""}`);

/** Photos running now? The sync quits Photos afterwards only when it was not. */
async function photosIsRunning() {
  const r = await new Promise((resolve) => { const c = spawn("/usr/bin/pgrep", ["-x", "Photos"], { stdio: "ignore" }); c.on("error", () => resolve({ status: 1 })); c.on("close", (status) => resolve({ status })); });
  return r.status === 0;
}

/** Export one photo through the Photos app into `dir`; returns the exported file, or throws with code "automation-denied". */
export async function exportFromPhotos(uuid, dir, { osascript = runOsascript } = {}) {
  const script = photosExportScript(uuid, dir);
  ensureDir(dir);
  const r = await osascript(script);
  if (deniedByMac(r)) throw fail("automation-denied", "Photos would not let Reels Photos control it.");
  if (r.status !== 0) throw fail("export", `Photos could not export that photo: ${String(r.stderr).trim().split("\n")[0]}`);
  const files = fs.readdirSync(dir).filter((n) => IMAGE.test(n) && !n.startsWith("."));
  if (!files.length) throw fail("export", "Photos exported nothing for that photo.");
  return path.join(dir, files[0]);
}

/** Can this app control Photos? Starts Photos if it is not running. "ok" | "denied" | "unknown" */
export async function checkAutomation({ osascript = runOsascript } = {}) {
  const r = await osascript('tell application "Photos" to get name');
  if (deniedByMac(r)) return "denied";
  return r.status === 0 ? "ok" : "unknown";
}

/* ---------- the sync ---------- */

function takeSyncLock(paths) {
  ensureDir(paths.state);
  const lock = path.join(paths.state, "apple-sync.lock");
  try { fs.mkdirSync(lock); }
  catch {
    let age = 0;
    try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch {}
    let dead = false;
    try { const pid = Number(fs.readFileSync(path.join(lock, "who"), "utf8").trim()); if (pid > 0) { try { process.kill(pid, 0); } catch (e) { dead = e.code === "ESRCH"; } } } catch {}
    if (!dead && age < 30 * 60000) return null;
    fs.rmSync(lock, { recursive: true, force: true });
    try { fs.mkdirSync(lock); } catch { return null; }
  }
  fs.writeFileSync(path.join(lock, "who"), String(process.pid));
  return () => fs.rmSync(lock, { recursive: true, force: true });
}

const writeSummary = (paths, s) => { try { writeJSON(paths.appleSync, s); } catch {} return s; };

/**
 * Copy new good photos of the client into <studio>/Photos/Apple Photos until `buffer` are waiting. Never throws for
 * an expected problem: the answer is {ok, db, photos, exported, kept, rejected, ready, why}, also saved to
 * .studio/apple-sync.json. Uses its own lock (apple-sync.lock), never the daily run's, because the daily run
 * calls this while it holds that one.
 * deps (tests): openLibrary, exportPhoto, detect, osascript, photosRunning, now, env
 */
export async function syncApplePhotos(studio, { deps = {} } = {}) {
  const env = deps.env || process.env;
  requireAppleAllowed(env);
  const { paths, config } = studio;
  const ap = config.applePhotos || {};
  const summary = { at: new Date().toISOString(), ok: false, db: "ok", photos: "unknown", exported: 0, kept: 0, rejected: 0, ready: 0, why: "" };
  if (!ap.enabled || !ap.person) return writeSummary(paths, { ...summary, why: "Apple Photos is not turned on for this studio." });
  const release = takeSyncLock(paths);
  if (!release) return { ...summary, why: "another Apple Photos sync is running" };
  const lib = libraryPath(config, env, deps.home);
  let opened, photosWasRunning = null, usedPhotos = false;
  const clock = deps.now || (() => Date.now());
  const started = clock();
  try {
    try { opened = await (deps.openLibrary || openLibraryCopy)(lib); }
    catch (e) {
      const db = ["denied", "no-library"].includes(e.code) ? e.code : "error";
      return writeSummary(paths, { ...summary, db, why: db === "denied" ? "Reels Photos cannot read your Photos library. Turn on Full Disk Access for it." : e.message });
    }
    const state = readAppleMap(paths.applePhotos);
    const items = state.items;
    const ledger = readLedger(paths.used);
    const spent = appleLedger(ledger);
    ensureDir(paths.appleDir);

    // Used exports are pruned; Made/ keeps the copy that went on the post.
    for (const [uuid, it] of Object.entries(items)) {
      if (it.status === "ready" && spent.uuids.has(uuid)) {
        fs.rmSync(path.join(paths.appleDir, it.file), { force: true });
        it.status = "pruned";
      } else if (it.status === "ready" && !fs.existsSync(path.join(paths.appleDir, it.file))) it.status = "pruned";
    }
    const isReady = (it) => it.status === "ready" && fs.existsSync(path.join(paths.appleDir, it.file));
    const buffer = Math.max(5, Math.min(100, Number(ap.buffer) || 30));
    const refused = new Set(Object.entries(items).filter(([, it]) => ["ready", "rejected", "pruned"].includes(it.status) || (it.status === "failed" && (it.fails || 0) >= FAILS_BEFORE_GIVING_UP)).map(([u]) => u));
    const exclude = {
      uuids: new Set([...spent.uuids, ...refused]),
      moments: new Set([...spent.moments, ...Object.values(items).filter(isReady).map((it) => String(it.moment))]),
    };
    let ready = Object.values(items).filter(isReady).length;
    const need = buffer - ready;
    if (need > 0) {
      const candidates = selectCandidates(opened.db, { person: ap.person, album: ap.album, since: ap.since, exclude, limit: need + 12 });
      const takenMoments = new Set(exclude.moments);
      const run = async (c) => {
        const name = `${c.date} ${c.uuid.slice(0, 8).toLowerCase()}.jpg`;
        const target = path.join(paths.appleDir, name);
        const original = !c.edited ? resolveOriginal(lib, c.uuid, c.dir && c.file ? `${c.dir}/${c.file}` : null) : null;
        const make = deps.exportPhoto || exportPhoto;
        if (original) await make(original, target);
        else {
          if (photosWasRunning === null) photosWasRunning = await (deps.photosRunning || photosIsRunning)();
          usedPhotos = true;
          const temp = fs.mkdtempSync(path.join(ensureDir(paths.work), "apple-export-"));
          try { await make(await exportFromPhotos(c.uuid, temp, { osascript: deps.osascript }), target); }
          finally { fs.rmSync(temp, { recursive: true, force: true }); }
        }
        return { name, target };
      };
      for (const c of candidates) {
        if (ready >= buffer || summary.exported >= MAX_EXPORTS || clock() - started > MAX_MS) break;
        if (takenMoments.has(c.moment)) continue;
        const prior = items[c.uuid] || {};
        let made = null;
        try {
          const { name, target } = made = await run(c);
          summary.exported++;
          const [report] = await (deps.detect || detectPhotos)([target]);
          const why = badShot(report, deps.rules || PHOTO_RULES);
          if (why) { fs.rmSync(target, { force: true }); items[c.uuid] = { file: name, moment: c.moment, date: c.date, status: "rejected", why, fails: 0, at: summary.at }; summary.rejected++; }
          else { items[c.uuid] = { file: name, moment: c.moment, date: c.date, status: "ready", why: "", fails: 0, at: summary.at }; ready++; takenMoments.add(c.moment); }
        } catch (e) {
          if (e.code === "automation-denied") { summary.photos = "denied"; summary.why = "Reels Photos cannot control Photos yet. Open System Settings, Privacy and Security, Automation, and turn on Photos under Reels Photos."; break; }
          if (made) fs.rmSync(made.target, { force: true });
          const fails = (prior.fails || 0) + 1;
          items[c.uuid] = { file: prior.file || "", moment: c.moment, date: c.date, status: "failed", why: String(e.message).split("\n")[0], fails, at: summary.at };
          summary.why = summary.why || String(e.message).split("\n")[0];
        }
      }
    }
    if (usedPhotos && summary.photos !== "denied") summary.photos = "ok";
    summary.ready = Object.values(items).filter(isReady).length;
    summary.kept = summary.ready;
    writeJSON(paths.applePhotos, { version: 1, items });
    summary.ok = summary.photos !== "denied" && summary.ready > 0;
    if (!summary.ok && !summary.why) summary.why = "no good photos of you were found yet";
    studioLog(paths, `Apple Photos: ${summary.exported} copied, ${summary.rejected} refused, ${summary.ready} ready${summary.why ? `; ${summary.why}` : ""}`);
    return writeSummary(paths, summary);
  } finally {
    try { opened?.close(); } catch {}
    if (usedPhotos && photosWasRunning === false) { try { await (deps.osascript || runOsascript)('tell application "Photos" to quit'); } catch {} }
    release();
  }
}

/* ---------- what the helper app does ---------- */

/** A small data: URL preview for a person's key photo, or "" when there is none. */
async function previewOf(lib, key, { make = exportPhoto, size = 160 } = {}) {
  if (!key) return "";
  const src = thumbnailSource(lib, key);
  if (!src) return "";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reels-thumb-"));
  try {
    const out = path.join(tmp, "t.jpg");
    await make(src, out, size);
    return `data:image/jpeg;base64,${fs.readFileSync(out).toString("base64")}`;
  } catch { return ""; } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/**
 * One job from ~/.reel/photos-jobs. "check": can the library be read (and, when asked, can Photos be controlled), who
 * is in it, which albums. "sync": copy photos. Returns the answer for the result file.
 */
export async function handleJob(job, { deps = {} } = {}) {
  const env = deps.env || process.env;
  requireAppleAllowed(env);
  const paths = studioPaths(job.studio);
  if (job.action === "sync") return { ...(await syncApplePhotos(loadStudio(job.studio, { publishing: false }), { deps })) };
  if (job.action !== "check") throw new Error("That Apple Photos job is not known.");
  const config = fs.existsSync(paths.config) ? withDefaults(readJSON(paths.config)) : withDefaults({});
  const lib = libraryPath(config, env, deps.home);
  const answer = { db: "ok", photos: "unknown", people: [], albums: [] };
  let opened;
  try { opened = await (deps.openLibrary || openLibraryCopy)(lib); }
  catch (e) { return { ...answer, db: ["denied", "no-library"].includes(e.code) ? e.code : "error", why: e.message }; }
  try {
    const people = listPeople(opened.db);
    answer.people = await Promise.all(people.map(async (p) => ({ uuid: p.uuid, name: p.name, photos: p.photos, thumb: await previewOf(lib, p.keyPhoto, { make: deps.exportPhoto || exportPhoto }) })));
    answer.albums = listAlbums(opened.db);
  } finally { opened.close(); }
  if (job.automation) {
    const was = await (deps.photosRunning || photosIsRunning)();
    answer.photos = await checkAutomation({ osascript: deps.osascript });
    if (!was) { try { await (deps.osascript || runOsascript)('tell application "Photos" to quit'); } catch {} }
  }
  return answer;
}


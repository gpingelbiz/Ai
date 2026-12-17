import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { loadStudio, studioPaths, studioDir, initStudio, readPosts, withDefaults, checkStudio, photosDir, photoDirs } from "./content-studio.mjs";
import { photoPool, pickPhotos, contactSheet, markUsed, photoKey, skipSummary, readAppleMap, readLedger } from "./photos.mjs";
import { readJSON, PKG_ROOT, ensureDir } from "./util.mjs";

/** `reel photos`, `reel daily` and `reel studio`: the Content Studio commands. */

export const STUDIO_USAGE = `Your reels and posts (your folders and posting settings)
  reel photos [status|check|sheet|pick <n>|use <file>...] [--studio <dir>] [--limit 36]
                                    the photo folder: what is usable, what was skipped and why, a contact sheet,
                                    the next picks; "use" marks photos as spent (they are never offered again)
  reel photos people|albums [--studio <dir>]  (Apple Photos, on the client's own Mac) who and which albums Photos knows
  reel photos sync [--studio <dir>]           copy the next good photos of you out of Apple Photos now
  reel photos not-me <file>...                that is not me: never use it (and delete it if it came from Apple Photos)
  reel photos install-helper [--studio <dir>] build the Reels Photos app and let this studio use it
  reel daily [--studio <dir>] [--dry-run] [--no-publish] [--only carousel|static] [--limit <n>] [--day YYYY-MM-DD]
                                    fill every open posting slot in the next days: job from the brand guide's mix,
                                    copy in the client's voice (Claude), unused photos, slides in their brand,
                                    a copy in Made/, scheduled into their Metricool
  reel studio init <dir> [--brand <Brand folder>] [--client "<name>"]   make a studio folder
  reel studio health [--studio <dir>]                                    check daily run, logins, failed posts and waiting reels
  reel studio status [--studio <dir>]                                    settings check, last posts, photo pool
  reel studio trends status|pull [--force] [--studio <dir>]               see saved trends or pull them now
  reel studio ig-scan [--own] [--json] [--studio <dir>]                    scan Instagram through Aside
  reel studio posts scan|make|wait|ready|serve|stop|done|fail|finish [--studio <dir>]
  reel studio publish scan|slot|claim|serve|info|trial|story|stop|done|fail|release [--studio <dir>]  commands for the Claude desktop publishing routine
  reel studio routine-receipt --nonce <n> --tasks '<json>' [--studio <dir>]  save the checked routine details
  reel studio verify-routines [--studio <dir>]                          check both routines are set up and have run
  reel studio verify-routines [--studio <dir>]                           check the saved routine details
  reel studio refresh-routines [--studio <dir>]                         point the routines at the launcher and the current prompt
  reel studio heartbeat start|discover|done|fail <task> [reason] | check   record or check a routine run
  reel studio storage [--yes] [--studio <dir>]                          show storage use; --yes removes old finished work
  reel studio reels [--studio <dir>]                                     edit and schedule the clips in Raw Reels
  reel studio agents [--studio <dir>] [--uninstall]                      the daily job and the Raw Reels watcher (launchd)
  The studio is --studio, else $REEL_STUDIO, else ~/Content Studio.`;

const opt = (args, options) => parseArgs({ args, options: { studio: { type: "string" }, help: { type: "boolean", short: "h" }, ...options }, allowPositionals: true, strict: true });

export async function photosCommand(args) {
  const { values, positionals } = opt(args, { limit: { type: "string" }, out: { type: "string" }, post: { type: "string" }, folder: { type: "string" } });
  if (values.help) return console.log(STUDIO_USAGE);
  const paths = studioPaths(values.studio);
  const config = fs.existsSync(paths.config) ? withDefaults(readJSON(paths.config)) : withDefaults({});
  const dirs = values.folder ? [path.resolve(values.folder)] : photoDirs(config, paths);
  const dir = dirs[0];
  const [cmd = "status", ...rest] = positionals;
  if (["people", "albums", "sync", "apple-job", "not-me", "install-helper"].includes(cmd)) return appleCommand(cmd, rest, { paths, config });
  const pool = await photoPool(dirs, { checksFile: paths.checks, ledgerFile: paths.used, appleFile: paths.applePhotos });
  if (cmd === "status") {
    console.log(`photos in ${dirs.join(" and ")}: ${pool.all.length}`);
    console.log(`  ready to post: ${pool.usable.length}`);
    console.log(`  already used: ${pool.used.length}`);
    console.log(`  skipped: ${pool.skipped.length}${pool.skipped.length ? ` (${skipSummary(pool.skipped)})` : ""}`);
    const ap = config.applePhotos;
    if (ap?.enabled) {
      let last = null;
      try { last = readJSON(paths.appleSync); } catch {}
      console.log(`  Apple Photos: on, photos of ${ap.personName || "you"}${ap.albumName ? `, album ${ap.albumName}` : ""}${ap.since ? `, since ${ap.since}` : ""}${last ? `; last sync ${String(last.at).slice(0, 16).replace("T", " ")}: ${last.ok ? `${last.ready} ready` : last.why || "needs attention"}` : "; not synced yet"}`);
    } else console.log("  Apple Photos: off");
    return;
  }
  if (cmd === "check") {
    for (const p of pool.all) console.log(`${p.used ? "USED " : p.why ? "SKIP " : "OK   "} ${p.rel}${p.why ? `  (${p.why})` : `  score ${p.score}${(p.faces || []).length ? `, ${p.faces.length} face${p.faces.length > 1 ? "s" : ""}` : ", no face"}`}`);
    return;
  }
  if (cmd === "sheet") {
    const list = pool.usable.slice(0, Number(values.limit || 36));
    if (!list.length) return console.log("no unused photos to show");
    const out = path.resolve(values.out || path.join(ensureDir(paths.work), "photo-sheet.jpg"));
    await contactSheet(list.map((p) => p.file), out);
    list.forEach((p, i) => console.log(`${i + 1}. ${p.rel}`));
    return console.log(out);
  }
  if (cmd === "pick") {
    for (const p of pickPhotos(pool.usable, Number(rest[0] || 1))) console.log(p.file);
    return;
  }
  if (cmd === "use") {
    const files = rest.map((f) => path.resolve(f));
    if (!files.length) throw new Error("reel photos use <file> [<file> ...]");
    markUsed(paths.used, files.map((file) => ({ file, key: photoKey(file) })), { post: values.post || "by hand", date: new Date().toISOString().slice(0, 10) });
    return console.log(`marked ${files.length} photo${files.length > 1 ? "s" : ""} as used`);
  }
  throw new Error(`unknown photos command: ${cmd}`);
}

/**
 * The Apple Photos commands. Reading the library happens in the Reels Photos helper app (through a job file), never in
 * this process, so Terminal and Claude never need access to the Photos library themselves.
 */
async function appleCommand(cmd, rest, { paths, config }) {
  const { requireAppleAllowed, handleJob } = await import("./apple-photos.mjs");
  const helper = await import("./apple-photos-helper.mjs");
  if (cmd === "apple-job") {
    // Run by the helper app. It never fails loudly: an unattended app has nobody to read an error.
    await helper.runJobs({ handle: (job) => handleJob(job) });
    return;
  }
  if (cmd === "install-helper") {
    const r = await helper.installHelper();
    helper.allowStudio({ studio: paths.root });
    console.log(r.installed ? `Built ${r.app}` : `${r.app} is up to date`);
    return console.log("Next: in System Settings, Privacy and Security, Full Disk Access, turn on Reels Photos.");
  }
  if (cmd === "not-me") {
    if (!rest.length) throw new Error("reel photos not-me <file> [<file> ...]");
    const state = readAppleMap(paths.applePhotos);
    const ledger = readLedger(paths.used);
    const date = new Date().toISOString().slice(0, 10);
    const dirInside = (f) => { const r = path.relative(paths.appleDir, f); return !r.startsWith("..") && !path.isAbsolute(r); };
    for (const f of rest.map((x) => path.resolve(x))) {
      const found = Object.entries(state.items).find(([, it]) => it.file && it.file === path.basename(f));
      const entry = { file: f, post: "not me", date, moment: found ? `apple:${found[1].moment}` : null };
      if (found) ledger[`apple:${found[0]}`] = entry;
      try { ledger[photoKey(f)] = entry; } catch {}
      if (dirInside(f)) fs.rmSync(f, { force: true });
    }
    fs.mkdirSync(path.dirname(paths.used), { recursive: true });
    fs.writeFileSync(paths.used, JSON.stringify(ledger, null, 2));
    return console.log(`marked ${rest.length} photo${rest.length > 1 ? "s" : ""} as not you; they will not be used again`);
  }
  requireAppleAllowed();
  const r = await helper.requestJob({ studio: paths.root, action: cmd === "sync" ? "sync" : "check", timeoutMs: cmd === "sync" ? 10 * 60000 : 180000 });
  if (r.error) throw new Error(r.error);
  if (cmd === "sync") {
    console.log(`Apple Photos: ${r.exported} copied, ${r.rejected} not good enough, ${r.ready} ready${r.why ? `. ${r.why}` : ""}`);
    if (r.ok === false || r.db !== "ok" || r.photos === "denied") process.exitCode = 1;
    return;
  }
  if (r.db !== "ok") throw new Error(r.db === "denied" ? "Reels Photos cannot read your Photos library yet. Turn on Full Disk Access for it (reel setup, Your photos)." : r.why || "Your Photos library could not be read.");
  if (cmd === "people") {
    if (!r.people.length) return console.log("Photos does not know anyone by name yet. Open Photos, click People, click your face and click Add Name.");
    r.people.forEach((p, i) => console.log(`${i + 1}. ${p.name} (${p.photos} photos)`));
  } else {
    if (!r.albums.length) return console.log("no albums");
    for (const a of r.albums) console.log(`${a.title} (${a.photos} photos)`);
  }
}

export async function dailyCommand(args) {
  const { values } = opt(args, { "dry-run": { type: "boolean" }, "no-publish": { type: "boolean" }, only: { type: "string" }, limit: { type: "string" }, day: { type: "string" } });
  if (values.help) return console.log(STUDIO_USAGE);
  if (values.only && !["carousel", "static"].includes(values.only)) throw new Error("--only is carousel or static");
  if (values.day && !/^\d{4}-\d{2}-\d{2}$/.test(values.day)) throw new Error("--day is a date like 2026-11-02");
  const { runDaily, dailySummary } = await import("./daily.mjs");
  const r = await runDaily(values.studio, { dryRun: values["dry-run"], noPublish: values["no-publish"], only: values.only || null, limit: values.limit ? Number(values.limit) : null, day: values.day || null });
  if (!r.skipped?.startsWith("The Claude routine")) console.log(dailySummary(r));
  if (r.made?.some((x) => x.status === "failed" || x.status === "not-posted")) process.exitCode = 1;
}

/* ---------- launchd ---------- */

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const slugOf = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * The agents' name for a studio: its folder, or, for a folder called "Content Studio" inside a client folder (Greg's
 * Mac, ~/Reels/clients/<client>/Content Studio), the client folder, so two clients' studios never share a label.
 * A studio in the home folder (a client's own Mac) keeps "content-studio".
 */
export function agentSlug(root, home = os.homedir()) {
  const base = slugOf(path.basename(root)) || "content-studio";
  const parent = path.dirname(path.resolve(root));
  return base === "content-studio" && parent !== path.resolve(home) && slugOf(path.basename(parent)) ? slugOf(path.basename(parent)) : base;
}

/** The two launchd agents: the daily run (every morning) and the Raw Reels and Publish watcher (on every drop, and hourly). */
export function studioAgents(root, { node = process.execPath, hour = 6, minute = 7, home = os.homedir() } = {}) {
  const slugged = agentSlug(root, home);
  const bin = path.join(PKG_ROOT, "bin", "reel.mjs");
  const log = path.join(root, ".studio", "launchd.log");
  // launchd starts with a bare PATH: node, claude (~/.local/bin), ffmpeg and cloudflared have to be findable.
  const env = { PATH: [path.dirname(node), path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"), REEL_STUDIO: root, PRODUCER_BROWSER_GPU_MODE: "hardware" };
  const plist = ({ label, args, extra }) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join("\n")}
  </dict>
${extra}
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
  const config = fs.existsSync(studioPaths(root).config) ? withDefaults(readJSON(studioPaths(root).config)) : withDefaults({});
  return [
    { label: `com.pingel.content-studio.daily.${slugged}`, plist: plist({ label: `com.pingel.content-studio.daily.${slugged}`, args: [node, bin, "daily", "--studio", root], extra: `  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>\n  <key>RunAtLoad</key><false/>` }) },
    { label: `com.pingel.content-studio.reels.${slugged}`, plist: plist({ label: `com.pingel.content-studio.reels.${slugged}`, args: [node, bin, "studio", "reels", "--studio", root], extra: `  <key>WatchPaths</key><array><string>${xml(path.join(root, "Raw Reels"))}</string><string>${xml(path.join(root, "Publish"))}</string></array>\n  <key>StartInterval</key><integer>3600</integer>\n  <key>ThrottleInterval</key><integer>60</integer>\n  <key>RunAtLoad</key><false/>` }) },
    { label: `com.pingel.content-studio.health.${slugged}`, plist: plist({ label: `com.pingel.content-studio.health.${slugged}`, args: [node, bin, "studio", "health", "--studio", root], extra: `  <key>StartCalendarInterval</key><array>${[9, 13, 18].map((h) => `<dict><key>Hour</key><integer>${h}</integer><key>Minute</key><integer>23</integer></dict>`).join("")}</array>` }) },
  ].filter((a) => config.daily.publisher !== "claude" || !a.label.includes(".daily.")).filter((a) => config.reels.publisher !== "claude" || !a.label.includes(".reels."));
}

export function installAgents(root, { uninstall = false, home = os.homedir(), run = spawnSync } = {}) {
  const dir = path.join(home, "Library", "LaunchAgents");
  const uid = process.getuid();
  const out = [];
  // Agents installed before agentSlug under the generic "content-studio" name for THIS studio: removed, so the
  // folder never has two watchers.
  for (const kind of ["daily", "reels", "health"]) {
    const label = `com.pingel.content-studio.${kind}.content-studio`;
    const file = path.join(dir, `${label}.plist`);
    if (studioAgents(root, { home })[0].label.endsWith(".content-studio") || !fs.existsSync(file)) continue;
    if (!fs.readFileSync(file, "utf8").includes(`<string>${xml(root)}</string>`)) continue;
    run("launchctl", ["bootout", `gui/${uid}/${label}`], { stdio: "ignore" });
    fs.rmSync(file, { force: true });
    out.push(`removed the old ${label}`);
  }
  for (const kind of ["reels", "daily"]) {
    const obsolete = `com.pingel.content-studio.${kind}.${agentSlug(root, home)}`;
    if (!studioAgents(root, { home }).some((a) => a.label === obsolete)) {
      run("launchctl", ["bootout", `gui/${uid}/${obsolete}`], { stdio: "ignore" });
      fs.rmSync(path.join(dir, `${obsolete}.plist`), { force: true });
      out.push(`removed ${obsolete}`);
    }
  }
  for (const a of studioAgents(root, { home })) {
    const file = path.join(dir, `${a.label}.plist`);
    run("launchctl", ["bootout", `gui/${uid}/${a.label}`], { stdio: "ignore" });
    if (uninstall) { fs.rmSync(file, { force: true }); out.push(`removed ${a.label}`); continue; }
    ensureDir(dir);
    fs.writeFileSync(file, a.plist);
    const r = run("launchctl", ["bootstrap", `gui/${uid}`, file], { encoding: "utf8" });
    out.push(r.status === 0 ? `on: ${a.label}` : `could not start ${a.label}: ${(r.stderr || "").trim()}`);
  }
  return out;
}

/**
 * The routine, heartbeat and storage commands. Their owning modules parse their own arguments; this only adds the
 * studio folder when the caller did not name one.
 */
export async function studioSupportCommand(cmd, rest, { loadModule = (file) => import(file) } = {}) {
  const named = rest.indexOf("--studio");
  const studio = loadStudio(named >= 0 ? rest[named + 1] : undefined);
  const args = named >= 0 ? rest : [...rest, "--studio", studio.paths.root];
  if (cmd === "routine-receipt") return (await loadModule("./studio-routine.mjs")).routineReceiptCommand(args);
  if (cmd === "refresh-routines") return (await loadModule("./studio-routine.mjs")).refreshRoutines({ home: os.homedir(), studioRoot: studio.paths.root });
  if (cmd === "verify-routines") return (await loadModule("./studio-routine.mjs")).verifyRoutines(studio.paths.root);
  if (cmd === "heartbeat") return (await loadModule("./heartbeat.mjs")).heartbeatCommand(args);
  const { cleanupStorage, storageSummary } = await loadModule("./storage.mjs");
  const report = cleanupStorage({ yes: rest.includes("--yes"), studio: studio.paths.root });
  return { summary: storageSummary(report), ...report };
}

export async function studioCommand(args) {
  const [cmd, ...rest] = args;
  if (!cmd || cmd === "help" || cmd === "--help") return console.log(STUDIO_USAGE);
  if (["routine-receipt", "verify-routines", "refresh-routines", "heartbeat", "storage"].includes(cmd)) {
    const result = await studioSupportCommand(cmd, rest);
    // routine-receipt and heartbeat print their own line; the others print their result.
    if (cmd === "verify-routines" || cmd === "refresh-routines" || cmd === "storage") console.log(cmd === "storage" ? result.summary : JSON.stringify(result, null, 2));
    return;
  }
  if (cmd === "posts") return (await import("./studio-posts.mjs")).postsCommand(rest);
  if (cmd === "trends") {
    const { values, positionals } = opt(rest, { force: { type: "boolean" } });
    if (values.help) return console.log(STUDIO_USAGE);
    const [action] = positionals;
    if (!["status", "pull"].includes(action)) throw new Error("Choose trends status or trends pull.");
    const { readTrends, refreshTrends } = await import("./trends.mjs");
    const paths = studioPaths(values.studio);
    if (action === "pull") await refreshTrends(loadStudio(paths.root, { publishing: false }), { pull: true, force: values.force });
    const entries = Object.entries(readTrends(paths)).map(([source, { status, pulled, fresh }]) => [source, { status, pulled, fresh }]);
    return console.log(JSON.stringify(Object.fromEntries(entries), null, 2));
  }
  if (cmd === "ig-scan") {
    const { values } = opt(rest, { own: { type: "boolean" }, json: { type: "boolean" } });
    if (values.help) return console.log(STUDIO_USAGE);
    let scanInstagram;
    try { ({ scanInstagram } = await import("./ig-scan.mjs")); }
    catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return console.log("The Instagram scan is unavailable.");
    }
    const result = await scanInstagram(loadStudio(values.studio, { publishing: false }), { own: values.own });
    return console.log(values.json ? JSON.stringify(result, null, 2) : result?.note || "Instagram scan finished.");
  }
  if (cmd === "publish") {
    const { publishCommand } = await import("./studio-publish.mjs");
    return publishCommand(rest);
  }
  if (cmd === "init") {
    const { values, positionals } = opt(rest, { brand: { type: "string" }, client: { type: "string" } });
    const dir = studioDir(positionals[0] || values.studio);
    const paths = initStudio(dir, { brandFrom: values.brand ? path.resolve(values.brand) : null, config: values.client ? { client: values.client } : {} });
    return console.log(paths.root);
  }
  if (cmd === "status") {
    const { values } = opt(rest, {});
    const paths = studioPaths(values.studio);
    if (!fs.existsSync(paths.config)) return console.log(`no studio at ${paths.root}`);
    const { publishHolds } = await import("./studio-publish.mjs");
    const held = publishHolds({ paths });
    for (const hold of held) console.log(`${hold.entry || hold.id}: ${hold.message}`);
    const problems = checkStudio(readJSON(paths.config));
    console.log(problems.length ? `studio.json needs fixing:\n- ${problems.join("\n- ")}` : `studio.json: OK (${paths.root})`);
    const posts = readPosts(paths).sort((a, b) => `${a.day} ${a.time}`.localeCompare(`${b.day} ${b.time}`)).slice(-10);
    for (const p of posts) console.log(`  ${p.day} ${p.time} ${p.format.padEnd(8)} ${p.status.padEnd(10)} ${p.hook || ""}${p.why ? ` (${p.why})` : ""}`);
    await photosCommand(["status", "--studio", paths.root]);
    return;
  }
  if (cmd === "health") {
    const { values } = opt(rest, {});
    const { studioHealth } = await import("./studio-health.mjs");
    const r = await studioHealth(values.studio);
    console.log(r.message);
    // Reels and Posts kits have no maintenance health job, so their daily check-in rides on this one.
    const { sendCheckin } = await import("./checkin.mjs");
    await sendCheckin({ state: path.join(os.homedir(), ".reel", "maintenance") });
    if (r.issues.length) process.exitCode = 1;
    return;
  }
  if (cmd === "reels") {
    const { values } = opt(rest, {});
    const { runReels } = await import("./studio-reels.mjs");
    const results = await runReels(values.studio);
    for (const r of results) console.log(`${r.clip || r.hook || r.id}: ${r.status}${r.plannerUrl ? ` ${r.plannerUrl}` : ""}${r.why ? ` (${r.why})` : ""}`);
    return;
  }
  if (cmd === "agents") {
    const { values } = opt(rest, { uninstall: { type: "boolean" } });
    const root = loadStudio(values.studio).paths.root;
    for (const line of installAgents(root, { uninstall: values.uninstall })) console.log(line);
    return;
  }
  throw new Error(`unknown studio command: ${cmd}`);
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

/**
 * Reel progress: one small JSON file per job in flight under ~/.reel/progress/<job id>.json, so a client (and the
 * /reel-check skill in their Claude) can see where each reel is. The watcher starts and finishes a job, the edit
 * pipeline marks the stage it is in, and the publish step records the draft or scheduled time.
 *
 * Recording must never break or slow an edit: every recorder call swallows its errors and returns null. Writes are
 * atomic (temporary file, then rename) and the files are readable by their owner only. Finished jobs stay 48 hours.
 */

export const KEEP_MS = 48 * 3600 * 1000;
export const STUCK_MINUTES = 45;
export const FOLLOW_LIMIT_MS = 30 * 60 * 1000;

// The plain stage names a client reads.
export const STAGES = Object.freeze({
  waiting: "Waiting in line",
  words: "Reading your words",
  cuts: "Cutting the pauses",
  captions: "Adding captions and graphics",
  broll: "Adding B-roll",
  making: "Making the video",
  checking: "Checking it",
  ready: "Ready",
  clips: "Finding and cutting your clips",
  youtube: "Making your YouTube edit",
  carousel: "Making your carousel",
  write: "Writing the words",
  pick: "Picking photos",
  slides: "Making the slides",
  sending: "Sending to Metricool",
  draft: "Sent to Metricool as a draft",
  held: "Held for a check",
  failed: "Failed",
  posted: "Posted",
});

// Each internal edit step (src/pipeline.mjs EDIT_STEPS) and the plain stage it belongs to.
export const STEP_STAGE = Object.freeze({
  setup: STAGES.words, words: STAGES.words, secondOpinion: STAGES.words, wordFix: STAGES.words,
  cutPlan: STAGES.cuts, earCheck: STAGES.cuts, cleanFootage: STAGES.cuts, speakerFollow: STAGES.cuts,
  captionsHook: STAGES.captions, cards: STAGES.captions,
  broll: STAGES.broll,
  layout: STAGES.making, audioExtras: STAGES.making, finish: STAGES.making,
});

const { waiting, words, cuts, captions, broll, making, checking, ready, clips, youtube, carousel, write, pick, slides, sending } = STAGES;
// The stages a route goes through, and a rough default time in minutes when there is no history yet.
export const ROUTES = Object.freeze({
  reel: { label: "Reel", steps: [waiting, words, cuts, captions, making, checking, ready], estMin: 4 },
  broll: { label: "Reel with B-roll", steps: [waiting, words, cuts, captions, broll, making, checking, ready], estMin: 8 },
  runway: { label: "Reel with Runway B-roll", steps: [waiting, words, cuts, captions, broll, making, checking, ready], estMin: 12 },
  vsl: { label: "VSL", steps: [waiting, words, cuts, captions, making, checking, ready], estMin: 12 },
  stitch: { label: "Stitched reel", steps: [waiting, words, cuts, captions, making, checking, ready], estMin: 6 },
  carousel: { label: "Carousel", steps: [waiting, words, carousel, ready], estMin: 6 },
  long: { label: "Clips from a long video", steps: [waiting, clips, ready], estMin: 25 },
  youtube: { label: "YouTube edit", steps: [waiting, youtube, ready], estMin: 30 },
  // Posts the Content Studio makes by itself (src/daily.mjs): the carousel, the static post and the story.
  "post-carousel": { label: "Carousel", steps: [write, pick, slides, checking, sending, ready], estMin: 6 },
  "post-static": { label: "Static post", steps: [write, pick, slides, checking, sending, ready], estMin: 4 },
  "post-story": { label: "Story", steps: [write, slides, checking, sending, ready], estMin: 3 },
});
const FORMAT_ROUTE = { carousel: "post-carousel", static: "post-static", story: "post-story", reel: "reel", clip: "long" };

const RESULTS = ["ready", "held", "failed", "posted", "draft", "scheduled"];
const safeId = (id) => String(id || "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").slice(0, 120);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const iso = (ms) => new Date(ms).toISOString();

export const progressDir = ({ env = process.env, home } = {}) => env.REEL_PROGRESS_DIR || path.join(home || env.HOME || os.homedir(), ".reel", "progress");

const fileFor = (id, ctx) => path.join(progressDir(ctx), `${safeId(id)}.json`);

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function readJob(file) {
  try {
    const job = JSON.parse(fs.readFileSync(file, "utf8"));
    return job && typeof job === "object" && job.id && Array.isArray(job.steps) ? job : null;
  } catch { return null; }
}

const guard = (fn) => (...args) => { try { return fn(...args); } catch { return null; } };

// ---------------------------------------------------------------------------------------------------------------
// Time estimates: the middle of the last few finished jobs of this route, else the route's default.

const historyFile = (ctx) => path.join(progressDir(ctx), ".history.json");
function readHistory(ctx) { try { return JSON.parse(fs.readFileSync(historyFile(ctx), "utf8")) || {}; } catch { return {}; } }

export function estimateMinutes(route, ctx = {}) {
  const base = ROUTES[route]?.estMin ?? 5;
  const past = (readHistory(ctx)[route] || []).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (past.length < 3) return base;
  return Math.max(1, Math.round(past[Math.floor(past.length / 2)]));
}

/** Minutes left: the larger of the share of stages still to go and the clock against the estimate; at least one. */
export function etaFor(job, now = Date.now()) {
  if (job.done) return 0;
  const est = job.estMin || ROUTES[job.route]?.estMin || 5;
  const elapsed = Math.max(0, (now - Date.parse(job.startedAt)) / 60000);
  const last = Math.max(1, job.steps.length - 1);
  const share = est * (1 - Math.min(1, Math.max(0, (job.stepIndex - 1) / last)));
  return Math.max(1, Math.ceil(Math.max(share, est - elapsed)));
}

// ---------------------------------------------------------------------------------------------------------------
// Recording

/** Begin a job. Returns the job (its `estMin` is the time shown in the start notification), or null on any error. */
export const startJob = guard(({ id, name, route = "reel", folder, now = Date.now(), env = process.env, home } = {}) => {
  const r = ROUTES[route] || ROUTES.reel;
  const ctx = { env, home };
  pruneJobs({ ...ctx, now });
  const estMin = estimateMinutes(route, ctx);
  const job = {
    id: safeId(id), name: String(name || id), route, folder: folder || r.label, stage: r.steps[0], stepIndex: 1, steps: [...r.steps],
    startedAt: iso(now), stageSince: iso(now), updatedAt: iso(now), estMin, etaMin: estMin, done: false, result: null, detail: "", output: "", files: [],
  };
  writeAtomic(fileFor(job.id, ctx), job);
  return job;
});

/** Move a job to a stage. A stage the route does not have, or one earlier than the current one, is ignored. */
export const markStage = guard((id, stage, { detail, now = Date.now(), env = process.env, home } = {}) => {
  const ctx = { env, home }, file = fileFor(id, ctx), job = readJob(file);
  if (!job || job.done) return null;
  const at = job.steps.indexOf(stage);
  if (at < 0 || at + 1 < job.stepIndex) return null;
  if (at + 1 === job.stepIndex && !detail) return job;
  const moved = at + 1 !== job.stepIndex;
  const next = { ...job, stage, stepIndex: at + 1, stageSince: moved ? iso(now) : job.stageSince, updatedAt: iso(now), detail: detail ?? job.detail };
  next.etaMin = etaFor(next, now);
  writeAtomic(file, next);
  return next;
});

const finishedFiles = (output) => {
  if (!output) return [];
  try {
    if (fs.statSync(output).isDirectory()) return fs.readdirSync(output).filter((f) => /\.(mp4|mov|m4v)$/i.test(f) && !f.startsWith("."));
  } catch { /* a file that moved is still named by its path */ }
  return [path.basename(output)];
};

/** Close a job with a result: ready, held, failed, posted, draft or scheduled. */
export const finishJob = guard((id, { result = "ready", detail = "", output = "", work = "", when = "", now = Date.now(), env = process.env, home } = {}) => {
  if (!RESULTS.includes(result)) return null;
  const ctx = { env, home }, file = fileFor(id, ctx), job = readJob(file);
  if (!job) return null;
  const stage = stageForResult(result, when);
  const files = output ? finishedFiles(output) : job.files || [];
  const next = { ...job, done: true, result, stage, detail, output: output || job.output, work: work || job.work || "", files,
    stepIndex: result === "failed" || result === "held" ? job.stepIndex : job.steps.length, finishedAt: iso(now), updatedAt: iso(now), etaMin: 0 };
  writeAtomic(file, next);
  if (!job.done && ["ready", "held"].includes(result)) {
    const history = readHistory(ctx), minutes = Math.max(1, Math.round((now - Date.parse(job.startedAt)) / 60000));
    history[job.route] = [...(history[job.route] || []), minutes].slice(-10);
    writeAtomic(historyFile(ctx), history);
  }
  return next;
});

/** Forget a job that never really started (a clip still copying). */
export const dropJob = guard((id, { env = process.env, home } = {}) => { fs.rmSync(fileFor(id, { env, home }), { force: true }); return true; });

export function stageForResult(result, when = "") {
  if (result === "draft") return STAGES.draft;
  if (result === "scheduled") return when ? `Scheduled for ${when}` : "Scheduled";
  if (result === "held") return STAGES.held;
  if (result === "failed") return STAGES.failed;
  if (result === "posted") return STAGES.posted;
  return STAGES.ready;
}

/** "2026-12-14", "09:00" -> "Monday 9:00 AM" (the day and time are already in the studio's time zone). */
export function friendlyWhen(day, time) {
  const d = String(day || "").match(/^(\d{4})-(\d{2})-(\d{2})$/), t = String(time || "").match(/^(\d{1,2}):(\d{2})/);
  if (!d || !t) return [day, time].filter(Boolean).join(" ");
  const weekday = new Date(Date.UTC(+d[1], +d[2] - 1, +d[3])).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  const hour = Number(t[1]);
  return `${weekday} ${hour % 12 || 12}:${t[2]} ${hour < 12 ? "AM" : "PM"}`;
}

/**
 * The publish step: a finished reel went to Metricool as a draft or a scheduled post (or could not be sent). It
 * finds the job that made the file; a reel dragged into Publish by hand gets a small job of its own.
 */
export const recordPublish = guard(({ video, result, when = "", detail = "", name, format = "reel", now = Date.now(), env = process.env, home } = {}) => {
  if (!["draft", "scheduled", "failed", "posted"].includes(result)) return null;
  const ctx = { env, home }, file = path.basename(String(video || ""));
  let job = listJobs({ ...ctx, now, prune: false }).all.filter((j) => (j.files || []).includes(file)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!job) {
    job = startJob({ id: `post-${now}-${safeId(file).slice(0, 40)}`, name: name || file, route: FORMAT_ROUTE[format] || "reel", now, ...ctx });
    if (!job) return null;
    job = { ...job, steps: [STAGES.ready], stage: STAGES.ready, stepIndex: 1, files: [file] };
  }
  const posts = [...(job.posts || []).filter((p) => p.file !== file), { file, result, when, detail, at: iso(now) }];
  const line = (p) => `${posts.length > 1 ? `${p.file}: ` : ""}${p.result === "scheduled" ? `scheduled for ${p.when}` : p.result === "draft" ? "sent to Metricool as a draft" : p.result === "failed" ? `not posted (${p.detail})` : "posted"}`;
  const next = { ...job, posts, done: true, result, stage: stageForResult(result, when), detail: posts.length === 1 && result !== "failed" ? "" : posts.map(line).join("; "), finishedAt: iso(now), updatedAt: iso(now), etaMin: 0,
    stepIndex: job.steps.length };
  writeAtomic(fileFor(job.id, ctx), next);
  return next;
});

/** The notice a client gets when a finished piece reaches Metricool: [title, message]. */
export function publishNotice(client, name, draft, day, time) {
  return [`${client ? `${client}: ` : ""}${draft ? "Sent to Metricool" : "Scheduled"}`, draft ? `${name} sent to Metricool as a draft` : `${name} scheduled for ${friendlyWhen(day, time)}`];
}

/**
 * One post the Content Studio is making: starts a job (its id is the post id, so the publish step finds it) and
 * returns { stage(name), finish(result, { detail }) }. Without a working recorder every call does nothing.
 */
export function trackPost({ id, name, format, now = Date.now(), env = process.env, home } = {}) {
  const job = startJob({ id: `post-${id}-${now}`, name: name || id, route: FORMAT_ROUTE[format] || "post-carousel", now, env, home });
  if (!job) return { id: null, stage() {}, finish() {} };
  guard(() => writeAtomic(fileFor(job.id, { env, home }), { ...job, files: [String(id)] }))();
  return {
    id: job.id,
    stage: (stage) => { markStage(job.id, stage, { env, home }); },
    finish: (result, { detail = "", when = "" } = {}) => { finishJob(job.id, { result, detail, when, env, home }); },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Reading

/** Remove jobs not touched for 48 hours. Returns how many went. */
export function pruneJobs({ env = process.env, home, now = Date.now() } = {}) {
  let removed = 0;
  const dir = progressDir({ env, home });
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (/\.tmp$/.test(name)) { if (now - fs.statSync(file).mtimeMs > 3600000) { fs.rmSync(file, { force: true }); removed++; } continue; }
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      const job = readJob(file);
      const last = job ? Date.parse(job.updatedAt) : fs.statSync(file).mtimeMs;
      if (!Number.isFinite(last) || now - last > KEEP_MS) { fs.rmSync(file, { force: true }); removed++; }
    } catch { /* leave a file we could not judge */ }
  }
  return removed;
}

/** Every job, newest first: { inFlight, finished, all }, each with minutes so far, minutes left and minutes on this stage. */
export function listJobs({ env = process.env, home, now = Date.now(), prune = true } = {}) {
  if (prune) pruneJobs({ env, home, now });
  const dir = progressDir({ env, home });
  let names = [];
  try { names = fs.readdirSync(dir); } catch { names = []; }
  const all = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const job = readJob(path.join(dir, name));
    if (!job || now - Date.parse(job.updatedAt) > KEEP_MS) continue;
    const startedMs = Date.parse(job.startedAt), endMs = job.done ? Date.parse(job.finishedAt || job.updatedAt) : now;
    all.push({ ...job, minutesSoFar: Math.max(0, Math.round((endMs - startedMs) / 60000)), etaMin: job.done ? 0 : etaFor(job, now),
      minutesOnStage: job.done ? 0 : Math.max(0, Math.round((now - Date.parse(job.stageSince || job.startedAt)) / 60000)) });
  }
  all.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return { inFlight: all.filter((j) => !j.done), finished: all.filter((j) => j.done), all };
}

// ---------------------------------------------------------------------------------------------------------------
// Edit pipeline hook

/** What runEdit calls at each step boundary. Without a job in the environment it does nothing. */
export function envProgress(env = process.env) {
  const id = env.REEL_PROGRESS_JOB;
  if (!id || env.REEL_PROGRESS_STEPS === "0" || env.REEL_PROGRESS === "0") return { step() {} };
  return { step(stepName) { const stage = STEP_STAGE[stepName]; if (stage) markStage(id, stage, { env }); } };
}

/** The steps map with each step announcing itself first. A broken recorder never reaches the edit. */
export function withProgress(steps, progress) {
  if (!progress || typeof progress.step !== "function") return steps;
  return Object.fromEntries(Object.entries(steps).map(([name, fn]) => [name, (...args) => {
    try { progress.step(name); } catch { /* recording is best effort */ }
    return fn(...args);
  }]));
}

// ---------------------------------------------------------------------------------------------------------------
// Words

const mins = (n) => plural(n, "minute");

export function describeJob(j) {
  const head = `${j.name} (${j.folder})`;
  if (!j.done) {
    const stuck = j.minutesOnStage > STUCK_MINUTES ? ` It has been on this step for ${mins(j.minutesOnStage)}, which is longer than usual.` : "";
    return `${head}\n  Now: ${j.stage}, step ${j.stepIndex} of ${j.steps.length}. ${mins(j.minutesSoFar)} so far, about ${mins(j.etaMin)} left.${stuck}`;
  }
  const at = new Date(Date.parse(j.finishedAt || j.updatedAt));
  const day = Date.now() - at.getTime() > 20 * 3600000 ? ` on ${at.toLocaleDateString("en-US", { weekday: "long" })}` : "";
  return `${head}\n  ${j.stage}${j.detail ? `. ${j.detail}` : ""} (${mins(j.minutesSoFar)} to make${day})`;
}

export function formatProgress({ inFlight, finished }) {
  const lines = [];
  lines.push("Reels being made now");
  if (inFlight.length) for (const j of inFlight) lines.push(describeJob(j));
  else lines.push("None. Nothing is being made right now.");
  lines.push("", "Finished in the last 48 hours");
  if (finished.length) for (const j of finished) lines.push(describeJob(j));
  else lines.push("Nothing yet.");
  return lines.join("\n");
}

const signature = (j) => `${j.stage}|${j.stepIndex}|${j.done}|${j.result}`;
const changeLine = (j) => j.done ? `${j.name}: ${j.stage}${j.detail ? `. ${j.detail}` : ""}` : `${j.name}: ${j.stage} (step ${j.stepIndex} of ${j.steps.length}, about ${mins(j.etaMin)} left)`;

/**
 * Print a line each time a reel changes stage, until every reel that was in flight has finished or 30 minutes pass.
 * `now` and `sleep` are injectable so a test runs on a fake clock.
 */
export async function followProgress({ print = console.log, json = false, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), intervalMs = 10000, limitMs = FOLLOW_LIMIT_MS, env = process.env, home } = {}) {
  const started = now();
  const seen = new Map();
  const emit = (j) => print(json ? JSON.stringify({ id: j.id, name: j.name, stage: j.stage, stepIndex: j.stepIndex, steps: j.steps.length, etaMin: j.etaMin, done: j.done, result: j.result, detail: j.detail }) : changeLine(j));
  let first = true;
  for (;;) {
    const report = listJobs({ env, home, now: now(), prune: false });
    for (const j of report.inFlight) {
      if (seen.get(j.id) !== signature(j)) { seen.set(j.id, signature(j)); emit(j); }
    }
    for (const j of report.finished) {
      if (seen.has(j.id) && seen.get(j.id) !== signature(j)) { seen.set(j.id, signature(j)); emit(j); }
    }
    if (first && !report.inFlight.length) { if (!json) print("No reels are being made right now."); return 0; }
    first = false;
    if (![...seen.keys()].some((id) => report.inFlight.some((j) => j.id === id))) return 0;
    if (now() - started >= limitMs) { if (!json) print("Still working after 30 minutes. Run reel progress again to look."); return 0; }
    await sleep(intervalMs);
  }
}

const USAGE = "Use reel progress [--json] [--follow].";

export async function progressCommand(args = [], { print = console.log, env = process.env, home, now = Date.now, sleep, intervalMs, limitMs } = {}) {
  const [sub, ...rest] = args;
  const value = (flag) => { const i = rest.indexOf(flag); return i >= 0 ? rest[i + 1] : undefined; };
  // Internal commands the watcher script calls. They print nothing that could break a job and never fail it.
  if (sub === "start") {
    const job = startJob({ id: rest[0], name: value("--name"), route: value("--route"), folder: value("--folder"), env, home });
    if (job) print(String(job.estMin));
    return 0;
  }
  if (sub === "mark") { markStage(rest[0], rest[1], { detail: value("--detail"), env, home }); return 0; }
  if (sub === "finish") {
    finishJob(rest[0], { result: value("--result") || "ready", detail: value("--detail") || "", output: value("--output") || "", work: value("--work") || "", when: value("--when") || "", env, home });
    return 0;
  }
  if (sub === "drop") { dropJob(rest[0], { env, home }); return 0; }
  const known = new Set(["--json", "--follow"]);
  const bad = args.find((a) => !known.has(a));
  if (bad) throw new Error(USAGE);
  const json = args.includes("--json");
  if (args.includes("--follow")) return followProgress({ print, json, env, home, now, sleep, intervalMs, limitMs });
  const report = listJobs({ env, home, now: now() });
  print(json ? JSON.stringify({ inFlight: report.inFlight, finished: report.finished }) : formatProgress(report));
  return 0;
}

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";
import {
  startJob, markStage, finishJob, dropJob, listJobs, pruneJobs, recordPublish, trackPost, progressDir, etaFor, friendlyWhen, publishNotice,
  formatProgress, progressCommand, followProgress, envProgress, withProgress, STAGES, STEP_STAGE, ROUTES, KEEP_MS,
} from "../src/progress.mjs";
import { EDIT_STEPS } from "../src/pipeline.mjs";
import { runSelfcheck, formatSelfcheck } from "../src/selfcheck.mjs";
import { framesCommand, frameTimes } from "../src/frames.mjs";

// Every listJobs call below passes NOW-based time: listJobs drops jobs older than 48 h by the real clock otherwise,
// which made these tests start failing on 2026-12-14 at 15:00 UTC.
const NOW = Date.parse("2026-12-12T15:00:00Z");
const min = (n) => n * 60000;
function home(t) {
  const h = fs.mkdtempSync(path.join(os.tmpdir(), "progress-test-"));
  t.after(() => fs.rmSync(h, { recursive: true, force: true }));
  return h;
}
const ctx = (h) => ({ env: {}, home: h });

test("a job file is written atomically, owner only, under ~/.reel/progress", (t) => {
  const h = home(t);
  const job = startJob({ id: "My Clip-1", name: "My Clip.mov", route: "broll", now: NOW, ...ctx(h) });
  assert.equal(job.stage, STAGES.waiting);
  const file = path.join(h, ".reel/progress/My-Clip-1.json");
  assert.equal(progressDir(ctx(h)), path.join(h, ".reel/progress"));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp")), []);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const k of ["name", "folder", "stage", "stepIndex", "steps", "startedAt", "updatedAt", "etaMin", "done", "result", "detail"]) assert.ok(k in saved, k);
  assert.equal(saved.folder, "Reel with B-roll");
  assert.equal(saved.steps.at(-1), "Ready");
});

test("stages only move forward, unknown stages are ignored, the route decides the steps", (t) => {
  const h = home(t);
  startJob({ id: "a", name: "a.mov", route: "reel", now: NOW, ...ctx(h) });
  assert.equal(markStage("a", STAGES.captions, { now: NOW + 1000, ...ctx(h) }).stepIndex, 4);
  assert.equal(markStage("a", STAGES.words, { now: NOW + 2000, ...ctx(h) }), null, "no going back");
  assert.equal(markStage("a", STAGES.broll, { now: NOW + 3000, ...ctx(h) }), null, "a plain reel has no B-roll step");
  assert.equal(markStage("nope", STAGES.words, ctx(h)), null);
  const [j] = listJobs({ ...ctx(h), now: NOW + 4000 }).inFlight;
  assert.equal(j.stage, STAGES.captions);
});

test("finishing records the result, the files and the work folder, and keeps the history for estimates", (t) => {
  const h = home(t);
  const out = path.join(h, "done"); fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "Clip 1 - Hook.mp4"), "x"); fs.writeFileSync(path.join(out, "caption.txt"), "x");
  for (let i = 0; i < 3; i++) {
    startJob({ id: `l${i}`, name: "long.mov", route: "long", now: NOW, ...ctx(h) });
    finishJob(`l${i}`, { result: "ready", output: out, work: "/w", detail: "2 clips", now: NOW + min(10), ...ctx(h) });
  }
  const done = listJobs({ ...ctx(h), now: NOW + min(11) }).finished[0];
  assert.equal(done.result, "ready");
  assert.deepEqual(done.files, ["Clip 1 - Hook.mp4"]);
  assert.equal(done.work, "/w");
  assert.equal(done.stage, "Ready");
  assert.equal(startJob({ id: "l9", name: "long.mov", route: "long", now: NOW, ...ctx(h) }).estMin, 10, "the middle of past runs, not the default 25");
  assert.equal(finishJob("l9", { result: "bogus", ...ctx(h) }), null);
});

test("finished jobs stay 48 hours, then are pruned; a read only list prunes nothing", (t) => {
  const h = home(t);
  startJob({ id: "old", name: "old.mov", now: NOW - KEEP_MS - min(5), ...ctx(h) });
  finishJob("old", { result: "ready", now: NOW - KEEP_MS - min(1), ...ctx(h) });
  startJob({ id: "new", name: "new.mov", now: NOW - min(5), ...ctx(h) });
  finishJob("new", { result: "failed", detail: "boom", now: NOW - min(1), ...ctx(h) });
  const dir = progressDir(ctx(h));
  assert.equal(listJobs({ ...ctx(h), now: NOW, prune: false }).all.length, 1, "expired job hidden");
  assert.ok(fs.existsSync(path.join(dir, "old.json")), "read only list leaves it");
  assert.equal(pruneJobs({ ...ctx(h), now: NOW }), 1);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => !f.startsWith(".")).sort(), ["new.json"]);
  assert.equal(dropJob("new", ctx(h)), true);
});

test("a broken recorder never throws", () => {
  const bad = { env: { REEL_PROGRESS_DIR: "/dev/null/nope" } };
  assert.equal(startJob({ id: "x", name: "x", ...bad }), null);
  assert.equal(markStage("x", STAGES.words, bad), null);
  assert.equal(finishJob("x", bad), null);
  assert.equal(recordPublish({ video: "a.mp4", result: "draft", ...bad }), null);
  assert.equal(trackPost({ id: "p", format: "static", ...bad }).id, null);
  assert.doesNotThrow(() => trackPost({ id: "p", ...bad }).stage("x"));
});

test("time left: by the stages still to go, never under a minute", () => {
  const job = { route: "reel", estMin: 8, steps: ROUTES.reel.steps, stepIndex: 1, startedAt: new Date(NOW).toISOString(), done: false };
  assert.equal(etaFor(job, NOW), 8);
  assert.equal(etaFor({ ...job, stepIndex: 4 }, NOW + min(1)), 7);
  assert.equal(etaFor({ ...job, stepIndex: 6 }, NOW + min(30)), 2);
  assert.equal(etaFor({ ...job, done: true }, NOW), 0);
});

test("the edit pipeline marks plain stages in order, with an injected recorder", () => {
  const seen = [];
  const steps = withProgress(Object.fromEntries(Object.keys(EDIT_STEPS).map((k) => [k, () => seen.push(`ran ${k}`)])), { step: (n) => seen.push(`mark ${n}`) });
  for (const k of Object.keys(EDIT_STEPS)) steps[k]();
  assert.equal(seen.length, Object.keys(EDIT_STEPS).length * 2);
  assert.equal(seen[0], "mark setup");
  assert.equal(seen[1], "ran setup");
  for (const k of Object.keys(EDIT_STEPS)) assert.ok(STEP_STAGE[k], `${k} has a plain stage`);
  const order = Object.keys(EDIT_STEPS).map((k) => STEP_STAGE[k]);
  const reel = ROUTES.broll.steps;
  const positions = order.map((s) => reel.indexOf(s));
  assert.ok(positions.every((p, i) => p >= 0 && (i === 0 || p >= positions[i - 1])), "stages never go backwards");
  assert.doesNotThrow(() => withProgress({ a: () => 1 }, { step() { throw new Error("recorder broke"); } }).a());
  assert.equal(withProgress({ a: () => 7 }, { step() { throw new Error("x"); } }).a(), 7);
});

test("runEdit uses the recorder from deps, and does nothing without a job in the environment", async () => {
  const { runEdit } = await import("../src/pipeline.mjs");
  const marks = [];
  await assert.rejects(runEdit("/no/such/file.mp4", {}, { progress: { step: (n) => marks.push(n) }, steps: { setup: async () => { throw new Error("stop here"); } } }), /stop here/);
  assert.deepEqual(marks, ["setup"]);
  assert.doesNotThrow(() => envProgress({}).step("setup"));
  assert.doesNotThrow(() => envProgress({ REEL_PROGRESS_STEPS: "0", REEL_PROGRESS_JOB: "x" }).step("setup"));
});

test("envProgress marks the job named in the environment", (t) => {
  const h = home(t);
  const env = { REEL_PROGRESS_JOB: "e1", HOME: h };
  startJob({ id: "e1", name: "e.mov", route: "reel", env, home: h });
  envProgress(env).step("cutPlan");
  assert.equal(listJobs({ env, home: h }).inFlight[0].stage, STAGES.cuts);
});

test("reel progress: plain text and JSON", async (t) => {
  const h = home(t);
  startJob({ id: "run", name: "coaching tips.mov", route: "broll", now: NOW - min(4), ...ctx(h) });
  markStage("run", STAGES.captions, { now: NOW - min(2), ...ctx(h) });
  startJob({ id: "fin", name: "old tip.mov", route: "reel", now: NOW - min(60), ...ctx(h) });
  finishJob("fin", { result: "held", detail: "Held, not ready to post. Why: a word is cut off", now: NOW - min(50), ...ctx(h) });
  const out = [];
  assert.equal(await progressCommand([], { print: (x) => out.push(x), now: () => NOW, ...ctx(h) }), 0);
  const text = out.join("\n");
  assert.match(text, /Reels being made now\ncoaching tips\.mov \(Reel with B-roll\)\n  Now: Adding captions and graphics, step 4 of 8\. 4 minutes so far, about \d+ minutes? left\./);
  assert.match(text, /Finished in the last 48 hours\nold tip\.mov \(Reel\)\n  Held for a check\. Held, not ready to post\. Why: a word is cut off/);
  assert.doesNotMatch(text, /[—–]/);
  const json = [];
  await progressCommand(["--json"], { print: (x) => json.push(x), now: () => NOW, ...ctx(h) });
  const parsed = JSON.parse(json[0]);
  assert.equal(parsed.inFlight[0].stage, STAGES.captions);
  assert.equal(parsed.finished[0].result, "held");
  await assert.rejects(progressCommand(["--nope"], { print() {}, ...ctx(h) }), /Use reel progress/);
  assert.match(formatProgress({ inFlight: [], finished: [] }), /Nothing is being made right now[\s\S]*Nothing yet/);
});

test("the watcher's internal commands start, mark, finish and drop, and print only the estimate", async (t) => {
  const h = home(t);
  const out = [];
  await progressCommand(["start", "j1", "--name", "a.mov", "--route", "reel"], { print: (x) => out.push(x), ...ctx(h) });
  assert.deepEqual(out, ["4"]);
  await progressCommand(["mark", "j1", STAGES.cuts], ctx(h));
  await progressCommand(["finish", "j1", "--result", "ready", "--output", path.join(h, "x.mp4"), "--work", "/w", "--detail", "In Reel 1."], { print: (x) => out.push(x), ...ctx(h) });
  const j = listJobs({ ...ctx(h) }).finished[0];
  assert.equal(j.result, "ready");
  assert.equal(j.work, "/w");
  assert.deepEqual(out, ["4"]);
  await progressCommand(["drop", "j1"], ctx(h));
  assert.equal(listJobs(ctx(h)).all.length, 0);
});

test("--follow prints a line on each change and stops when everything has finished (fake clock)", async (t) => {
  const h = home(t);
  let clock = NOW;
  startJob({ id: "f", name: "tip.mov", route: "reel", now: clock, ...ctx(h) });
  const lines = [];
  const script = [
    () => markStage("f", STAGES.words, { now: clock, ...ctx(h) }),
    () => markStage("f", STAGES.words, { now: clock, ...ctx(h) }),
    () => markStage("f", STAGES.making, { now: clock, ...ctx(h) }),
    () => finishJob("f", { result: "scheduled", when: "Monday 9:00 AM", detail: "tip scheduled", now: clock, ...ctx(h) }),
  ];
  const sleep = async (ms) => { clock += ms; (script.shift() || (() => {}))(); };
  assert.equal(await followProgress({ print: (x) => lines.push(x), now: () => clock, sleep, intervalMs: 10000, ...ctx(h) }), 0);
  assert.deepEqual(lines.map((l) => l.replace(/about \d+ minutes?/, "about N")), [
    "tip.mov: Waiting in line (step 1 of 7, about N left)",
    "tip.mov: Reading your words (step 2 of 7, about N left)",
    "tip.mov: Making the video (step 5 of 7, about N left)",
    "tip.mov: Scheduled for Monday 9:00 AM. tip scheduled",
  ]);
});

test("--follow stops after 30 minutes, and says so when nothing is running", async (t) => {
  const h = home(t);
  const lines = [];
  assert.equal(await followProgress({ print: (x) => lines.push(x), ...ctx(h) }), 0);
  assert.deepEqual(lines, ["No reels are being made right now."]);
  startJob({ id: "slow", name: "slow.mov", route: "youtube", now: NOW, ...ctx(h) });
  let clock = NOW, sleeps = 0;
  const more = [];
  await followProgress({ print: (x) => more.push(x), now: () => clock, sleep: async (ms) => { sleeps++; clock += ms; }, intervalMs: 60000, ...ctx(h) });
  assert.equal(sleeps, 30);
  assert.match(more.at(-1), /Still working after 30 minutes/);
});

test("publish: a finished reel is found by its file, a hand dropped one gets its own job, a failure keeps its reason", (t) => {
  const h = home(t);
  const out = path.join(h, "Reel 1"); fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "Hook.mp4"), "x");
  startJob({ id: "j", name: "raw.mov", route: "reel", now: NOW, ...ctx(h) });
  finishJob("j", { result: "ready", output: path.join(out, "Hook.mp4"), now: NOW + 1, ...ctx(h) });
  const r = recordPublish({ video: "/Publish/Hook.mp4", result: "scheduled", when: friendlyWhen("2026-12-14", "09:00"), now: NOW + 2, ...ctx(h) });
  assert.equal(r.id, "j");
  assert.equal(r.stage, "Scheduled for Monday 9:00 AM");
  assert.equal(listJobs({ ...ctx(h), now: NOW + 5 }).all.length, 1);
  const own = recordPublish({ video: "Dragged.mp4", result: "draft", name: "Dragged", now: NOW + 3, ...ctx(h) });
  assert.equal(own.stage, "Sent to Metricool as a draft");
  const bad = recordPublish({ video: "Dragged.mp4", result: "failed", detail: "Metricool is not connected", now: NOW + 4, ...ctx(h) });
  assert.equal(bad.stage, "Failed");
  assert.match(bad.detail, /Metricool is not connected/);
  assert.equal(friendlyWhen("2026-12-14", "15:30"), "Monday 3:30 PM");
  assert.deepEqual(publishNotice("Acme", "Tip", true, "2026-12-14", "09:00"), ["Acme: Sent to Metricool", "Tip sent to Metricool as a draft"]);
  assert.equal(publishNotice("", "Tip", false, "2026-12-14", "09:00")[1], "Tip scheduled for Monday 9:00 AM");
});

test("posts: carousels, static posts and stories show their type and plain stages", (t) => {
  const h = home(t);
  const tr = trackPost({ id: "2026-12-14-0900-carousel", name: "2026-12-14 09:00 carousel", format: "carousel", now: NOW, ...ctx(h) });
  tr.stage(STAGES.write); tr.stage(STAGES.pick); tr.stage(STAGES.slides); tr.stage(STAGES.checking); tr.stage(STAGES.sending);
  const [j] = listJobs({ ...ctx(h), now: NOW + min(1) }).inFlight;
  assert.equal(j.folder, "Carousel");
  assert.equal(j.stage, "Sending to Metricool");
  assert.equal(j.stepIndex, 5);
  const sent = recordPublish({ video: "2026-12-14-0900-carousel", result: "scheduled", when: "Monday 9:00 AM", format: "carousel", now: NOW + 5, ...ctx(h) });
  assert.equal(sent.id, j.id, "the publish step finds the job by the post id");
  assert.equal(listJobs({ ...ctx(h), now: NOW + 6 }).all.length, 1);
  const story = trackPost({ id: "s", name: "story", format: "story", now: NOW + min(1), ...ctx(h) });
  story.finish("held", { detail: "Held by its check." });
  const stat = trackPost({ id: "t", name: "static", format: "static", now: NOW + min(1), ...ctx(h) });
  const all = listJobs({ ...ctx(h), now: NOW + min(2) }).all.map((x) => x.folder).sort();
  assert.deepEqual(all, ["Carousel", "Static post", "Story"]);
  assert.equal(stat.id.startsWith("post-t-"), true);
});

test("the daily run records posts without touching how it posts (source checks)", () => {
  const daily = fs.readFileSync(path.join(PKG_ROOT, "src/daily.mjs"), "utf8");
  assert.match(daily, /trackPost\(/);
  assert.match(daily, /tracker\?\.stage\(STAGES\.slides\)/);
  assert.match(daily, /recordPublish\(\{ video: record\.id, result: draft \? "draft" : "scheduled"/);
  assert.match(daily, /try \{\n    recordPublish/);
  const extras = fs.readFileSync(path.join(PKG_ROOT, "src/studio-extras.mjs"), "utf8");
  assert.match(extras, /trackPost\(\{ id, name: `\$\{day\} \$\{time\} story`, format: "story" \}\)/);
});

test("the watcher marks the job, never fails it, and keeps its notifications to start and end", () => {
  const sh = fs.readFileSync(path.join(PKG_ROOT, "scripts/watch-reel.sh"), "utf8");
  assert.match(sh, /prog\(\) \{ node "\$HERE\/\.\.\/bin\/reel\.mjs" progress "\$@" >\/dev\/null 2>&1 \|\| true; \}/);
  assert.match(sh, /PROG_EST="\$\(node "\$HERE\/\.\.\/bin\/reel\.mjs" progress start .*\)" \|\| PROG_EST=""/);
  assert.match(sh, /notify "Started: \$base" "About \$PROG_EST minute/);
  assert.match(sh, /REEL_PROGRESS_NOTIFY:-1\}" != 0 \] && \[ "\$\{REEL_CLIENT_MODE:-0\}" = 1 \]/);
  assert.match(sh, /case "\$MODE" in long\|youtube\) export REEL_PROGRESS_STEPS=0/);
  assert.match(sh, /trap prog_exit EXIT/);
  assert.equal((sh.match(/notify "Started/g) || []).length, 1, "one extra notification, no per step spam");
  assert.doesNotMatch(sh, /prog mark[^\n]*notify|notify[^\n]*prog mark/);
  for (const lines of sh.split("\n").filter((l) => /^\s*prog (mark|finish|drop)/.test(l))) assert.doesNotMatch(lines, /\|\| exit|set -e/);
  for (const stage of ["Checking it", "Finding and cutting your clips", "Making your YouTube edit", "Making your carousel"]) assert.ok(sh.includes(`"${stage}"`), stage);
  assert.ok((sh.match(/prog_finish --result/g) || []).length >= 8);
  // every stage the script marks exists in a route
  for (const m of sh.matchAll(/prog mark "\$PROG_JOB" "([^"]+)"/g)) assert.ok(Object.values(STAGES).includes(m[1]), m[1]);
});

test("a real watcher job leaves a progress record, and a broken recorder cannot stop it", (t) => {
  const h = home(t);
  const bin = path.join(h, ".local/bin"); fs.mkdirSync(bin, { recursive: true });
  const node = process.execPath;
  for (const [name, body] of Object.entries({ ffprobe: 'console.log("60")', osascript: "" })) fs.writeFileSync(path.join(bin, name), `#!${node}\n${body}\n`, { mode: 0o755 });
  // the editor stand-in fails: the job ends as failed and the record says so
  fs.writeFileSync(path.join(bin, "reel"), "#!/bin/bash\nexit 1\n", { mode: 0o755 });
  const clip = path.join(h, "Tip.mov"); fs.writeFileSync(clip, "x");
  const env = { HOME: h, PATH: `${bin}:${path.dirname(node)}:/usr/bin:/bin`, REEL_WATCH_ROOT: path.join(h, "Reels"), REEL_WATCH_DONE: path.join(h, "done"), REEL_WATCH_FAST: "1", REEL_WATCH_PRUNE_DAYS: "0", REEL_WATCH_CAPTION: "0" };
  const r = spawnSync("/bin/bash", [path.join(PKG_ROOT, "scripts/watch-reel.sh"), clip, "reel"], { env, encoding: "utf8", timeout: 60000 });
  assert.equal(r.status, 1, r.stderr);
  const jobs = listJobs({ env, home: h }).all;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].result, "failed");
  assert.equal(jobs[0].name, "Tip.mov");
  assert.equal(jobs[0].work, path.join(h, "Reels/videos/tip"));
  // a recorder that cannot write changes nothing about the outcome
  fs.writeFileSync(path.join(h, "blocked"), "x");
  const r2 = spawnSync("/bin/bash", [path.join(PKG_ROOT, "scripts/watch-reel.sh"), clip, "reel"], { env: { ...env, REEL_PROGRESS_DIR: path.join(h, "blocked/x") }, encoding: "utf8", timeout: 60000 });
  assert.equal(r2.status, 1);
});

test("selfcheck: a Reels in progress row; stuck on one step more than 45 minutes is a failure naming the step; read only", async (t) => {
  const h = home(t);
  const tools = async () => ({ rows: [{ k: "ffmpeg", v: "ok", ok: true, required: true }] });
  const base = { home: h, env: {}, now: NOW, deps: { toolRows: tools, launchctl: () => ({ status: 0 }), uid: 501 } };
  let r = await runSelfcheck(base);
  const row = (res) => res.checks.find((c) => c.name === "Reels in progress");
  assert.equal(row(r).ok, true);
  assert.match(row(r).detail, /nothing is being made/);
  startJob({ id: "a", name: "tip.mov", route: "broll", now: NOW - min(20), ...ctx(h) });
  markStage("a", STAGES.captions, { now: NOW - min(10), ...ctx(h) });
  const before = fs.readdirSync(progressDir(ctx(h))).map((f) => [f, fs.statSync(path.join(progressDir(ctx(h)), f)).mtimeMs]);
  r = await runSelfcheck(base);
  assert.equal(row(r).ok, true);
  assert.match(row(r).detail, /tip\.mov \(Reel with B-roll\): Adding captions and graphics, step 4 of 8/);
  assert.equal(r.inProgress[0].name, "tip.mov");
  assert.match(formatSelfcheck(r), /✓ Reels in progress/);
  startJob({ id: "b", name: "stuck.mov", route: "reel", now: NOW - min(80), ...ctx(h) });
  markStage("b", STAGES.cuts, { now: NOW - min(50), ...ctx(h) });
  r = await runSelfcheck(base);
  assert.equal(row(r).ok, false);
  assert.match(row(r).detail, /stuck\.mov has been on "Cutting the pauses" for 50 minutes/);
  assert.doesNotMatch(row(r).detail, /tip\.mov/);
  assert.ok(row(r).fix);
  assert.equal(r.ok, false);
  assert.deepEqual(fs.readdirSync(progressDir(ctx(h))).length, before.length + 1, "selfcheck wrote nothing");
});

test("the content desk skill: one desk, triggers, steps and safe rules", () => {
  const text = fs.readFileSync(path.join(PKG_ROOT, "client-skills/content-desk/SKILL.md"), "utf8");
  const m = text.match(/^---\nname: content-desk\ndescription: (.+)\n---\n/);
  assert.ok(m, "frontmatter");
  for (const phrase of ["/content-desk", "/reel-check", "where is my reel", "how is my reel doing", "is it done yet", "is everything working", "fix my reel", "the captions are wrong", "change the hook", "cut the end", "a word is spelled wrong", "the text covers my face", "redo this reel", "fix my carousel", "change slide 3", "wrong photo", "the caption has a typo", "redo today's post", "fix my story"]) assert.ok(m[1].includes(phrase), phrase);
  for (const needle of ["reel progress", "reel progress --follow", "reel selfcheck --json", "--test-reel", "reel frames", "plan.json", "`captions`", "words.json", "reel build", "reel gate", "reel check", "fixed 1", "fixes.txt", "reel photos not-me", "reel slides", "reel preflight", "Publish", "message Greg", "Scheduled.txt", "code fix"]) assert.ok(text.includes(needle), needle);
  assert.match(text, /Never run `reel studio health`/);
  assert.match(text, /Never edit brand files, presets or settings/);
  assert.match(text, /never delete an original|Never delete an original/);
  assert.match(text, /do not change Metricool/);
  assert.doesNotMatch(text, /\d{3}[-. ]\d{3}[-. ]\d{4}/);
  assert.doesNotMatch(text, /[—–]/);
  assert.doesNotMatch(text, new RegExp("/Users/|@[a-z0-9-]+\\.(com|net)", "i"));
  const check = fs.readFileSync(path.join(PKG_ROOT, "client-skills/reel-check/SKILL.md"), "utf8");
  assert.match(check, /content-desk/);
  assert.ok(check.length < 1500, "reel-check is a short pointer, not a second copy of the steps");
});

test("reel frames writes small pictures to a new temporary folder only", async (t) => {
  const h = home(t);
  const video = path.join(h, "v.mp4"); fs.writeFileSync(video, "x");
  const calls = [];
  const exec = (cmd, args) => { calls.push([cmd, args]); if (cmd === "ffprobe") return { status: 0, stdout: "10\n" }; fs.writeFileSync(args.at(-1), "png"); return { status: 0, stdout: "" }; };
  const tmp = path.join(h, "tmp"); fs.mkdirSync(tmp);
  const printed = [];
  assert.equal(await framesCommand([video], { print: (x) => printed.push(x), exec, tmp }), 0);
  assert.equal(printed.length, 5);
  assert.ok(printed.every((f) => f.startsWith(path.join(tmp, "reel-frames-"))));
  assert.deepEqual(fs.readdirSync(h).sort(), ["tmp", "v.mp4"], "nothing written beside the video");
  assert.deepEqual(frameTimes(10, "1,4,9"), [1, 4, 9]);
  assert.equal(frameTimes(0).length, 5);
  await assert.rejects(framesCommand([], { exec, tmp }), /Use reel frames/);
  await assert.rejects(framesCommand([path.join(h, "gone.mp4")], { exec, tmp }), /No video/);
  const cli = fs.readFileSync(path.join(PKG_ROOT, "src/cli.mjs"), "utf8");
  assert.match(cli, /reel frames <video>/);
  assert.match(cli, /reel progress \[--json\] \[--follow\]/);
  assert.match(cli, /case "progress"/);
});

test("reel progress runs from the real command line against a temp home", (t) => {
  const h = home(t);
  startJob({ id: "cli", name: "tip.mov", route: "reel", now: Date.now(), ...ctx(h) });
  const r = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin/reel.mjs"), "progress"], { env: { HOME: h, PATH: process.env.PATH }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /tip\.mov \(Reel\)\n  Now: Waiting in line, step 1 of 7/);
});

function watcherRun(t, { client, stitch = false }) {
  const h = home(t);
  const bin = path.join(h, ".local/bin"); fs.mkdirSync(bin, { recursive: true });
  const node = process.execPath;
  fs.writeFileSync(path.join(bin, "ffprobe"), `#!${node}\nconsole.log("60")\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "osascript"), `#!/bin/bash\necho "$@" >> "${h}/notes.txt"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "reel"), "#!/bin/bash\n" + (stitch ? `case "$1" in stitch) printf 'held' > "$2/why it's held.txt"; exit 1;; esac\n` : "") + "exit 1\n", { mode: 0o755 });
  const target = path.join(h, stitch ? "stitch folder" : "Tip.mov");
  if (stitch) fs.mkdirSync(target); else fs.writeFileSync(target, "x");
  const env = { HOME: h, PATH: `${bin}:${path.dirname(node)}:/usr/bin:/bin`, REEL_WATCH_ROOT: path.join(h, "Reels"), REEL_WATCH_DONE: path.join(h, "done"), REEL_WATCH_FAST: "1", REEL_WATCH_PRUNE_DAYS: "0", REEL_WATCH_CAPTION: "0", ...(client ? { REEL_CLIENT_MODE: "1" } : {}) };
  const r = spawnSync("/bin/bash", [path.join(PKG_ROOT, "scripts/watch-reel.sh"), target, stitch ? "stitch" : "reel"], { env, encoding: "utf8", timeout: 60000 });
  const notes = fs.existsSync(path.join(h, "notes.txt")) ? fs.readFileSync(path.join(h, "notes.txt"), "utf8") : "";
  return { r, notes, jobs: listJobs({ env, home: h }).all };
}

test("the Started notice is for client kits only; the end notice stays for everyone", (t) => {
  const kit = watcherRun(t, { client: true });
  assert.match(kit.notes, /About 4 minutes\." with title "Started: Tip\.mov"/);
  assert.match(kit.notes, /Reel failed/);
  const greg = watcherRun(t, { client: false });
  assert.doesNotMatch(greg.notes, /Started/);
  assert.match(greg.notes, /Reel failed/, "today's behaviour is unchanged");
});

test("a held stitch (exit 76) is recorded as Held for a check, not dropped", (t) => {
  const run = watcherRun(t, { client: true, stitch: true });
  assert.equal(run.r.status, 76, run.r.stderr);
  assert.equal(run.jobs.length, 1);
  assert.equal(run.jobs[0].result, "held");
  assert.equal(run.jobs[0].stage, "Held for a check");
});

test("selfcheck: a stuck normal reel points to the watch log, only a stitch points to a note", async (t) => {
  const h = home(t);
  const base = { home: h, env: {}, now: NOW, deps: { toolRows: async () => ({ rows: [] }), launchctl: () => ({ status: 0 }), uid: 501 } };
  startJob({ id: "n", name: "tip.mov", route: "reel", now: NOW - min(90), ...ctx(h) });
  let r = await runSelfcheck(base);
  const fix = (res) => res.checks.find((c) => c.name === "Reels in progress").fix;
  assert.match(fix(r), /watch log/);
  assert.match(fix(r), /message Greg with the clip name/);
  assert.doesNotMatch(fix(r), /why it failed/);
  dropJob("n", ctx(h));
  startJob({ id: "s", name: "folder", route: "stitch", now: NOW - min(90), ...ctx(h) });
  r = await runSelfcheck(base);
  assert.match(fix(r), /why it failed/);
});

test("every reel command the content desk skill tells Claude to run parses", (t) => {
  const text = fs.readFileSync(path.join(PKG_ROOT, "client-skills/content-desk/SKILL.md"), "utf8");
  const h = home(t);
  const fill = (s) => s.replace(/"<raw video>"/g, `"${h}/raw.mov"`).replace(/"<work folder>\/[^"]*"/g, `"${h}/work/x"`).replace(/"<work folder>"/g, `"${h}/work"`)
    .replace(/"<reel file>"/g, `"${h}/none.mp4"`).replace(/"<spec copy>"/g, `"${h}/spec.json"`).replace(/"<fixed folder>[^"]*"/g, `"${h}/fixed"`).replace(/"<photo file>"/g, `"${h}/p.jpg"`)
    .replace(/<seconds>/g, "12").replace(/"<phrase>"/g, '"that is all"').replace(/"<text>"/g, '"New hook"').replace(/<style>/g, "outline").replace(/"word"/g, '"word"');
  const lines = [...text.matchAll(/`(reel (?:edit|build|gate|check|frames|slides|preflight|policy|photos not-me|progress)[^`]*)`/g)].map((m) => m[1]);
  assert.ok(lines.length >= 9, `found ${lines.length}`);
  const seen = new Set();
  for (const line of lines) {
    const cmd = fill(line).replace(/^reel /, "");
    if (seen.has(cmd)) continue; seen.add(cmd);
    const args = [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    // `--out`-less examples and "--end-after ... or --no-x" prose lists are checked flag by flag below
    const r = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin/reel.mjs"), ...args], { env: { HOME: h, PATH: process.env.PATH }, encoding: "utf8", timeout: 60000 });
    assert.doesNotMatch(r.stderr + r.stdout, /Unknown option|ERR_PARSE_ARGS|Unexpected argument|unknown option/i, `${cmd}\n${r.stderr}`);
  }
  // flags named in prose after a reel edit line must be real edit options
  for (const flag of ["--end-at", "--end-after", "--no-bad-takes", "--no-cuts", "--no-zooms", "--no-layout", "--hook", "--title-style", "--redact"]) {
    assert.ok(text.includes(flag), flag);
    const r = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin/reel.mjs"), "edit", path.join(h, "none.mov"), flag, ...(["--no-bad-takes", "--no-cuts", "--no-zooms", "--no-layout"].includes(flag) ? [] : ["1"])], { env: { HOME: h, PATH: process.env.PATH }, encoding: "utf8", timeout: 60000 });
    assert.doesNotMatch(r.stderr, /Unknown option|ERR_PARSE_ARGS/i, flag);
  }
  // reel build takes no output option, and the skill says how the render is kept safe
  assert.doesNotMatch(text, /reel build[^`\n]*( -o | --output)/);
  assert.match(text, /`reel build` has no output option/);
  assert.match(text, /original\.mp4/);
  assert.match(text, /fixed N\.mp4/);
  assert.match(text, /in pixels on a 1920 tall frame/);
  assert.doesNotMatch(text, /0 at the top to 1 at the bottom/);
  assert.doesNotMatch(text, / - /);
});

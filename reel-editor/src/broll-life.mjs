import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { claudeLook, hasClaude } from "./claude.mjs";
import { visionJSON, videoFrames, contactSheet, localClipCheck, QC_MEASUREMENTS } from "./broll-qc.mjs";
import { hasRunway, animateStill, estimateClip, organization, fitPrompt } from "./runway.mjs";
import { measureMotion, measureJumps, cleanStretch, positiveDescription } from "./broll-runway.mjs";
import { recordUsage, reelUsageNote } from "./usage.mjs";
import { log, warn, readJSON, writeJSON, ensureDir, run, r3 } from "./util.mjs";

/**
 * A look's drawn stills, brought to life (Greg 2026-12-02: "Yes, build it"). The still has already been picked for
 * the words and checked, so Runway only has to make that same picture move: one small movement of the thing in it.
 * Done by hand on six reels, 5 of 7 first takes were usable, against about 1 in 3 for freshly picked Runway shots.
 * The clip takes the still's place only when it passes a narrow check (no jump, the camera holds, nothing new comes
 * into view, nothing moves the way the real thing could not). Anything else, and the still stays a still.
 */
export const LIFE_VERSION = "life-v1";

/** Things whose movement gives the fake away however good the picture is (Dec 2: a desk clock's hour hand swept round). */
const STILL_ONLY = /\b(clock|watch|stopwatch|timer|calendar|planner|diary|phone|smartphone|cell ?phone|tablet|ipad|monitor|laptop|computer|screen|display|tv|television|receipt|invoice|newspaper|mirror)s?\b/i;
/** Asked-for moods come back invented: steam grew into smoke, light "flickers" redrew the room. */
const FAKE_MOVES = /\b(steam|steams|steaming|smoke|smokes|mist|fog|vapou?r|glow|glows|glowing|flicker|flickers|flickering|shimmer|shimmers|sparkle|sparkles|zoom|zooms|pan|pans|camera)\b/i;

const CHECKS = {
  newThing: "Does anything come into view that is not in the still: an object, a person, another hand, lettering, a label, a second copy of something? A thing that only leaves the picture, or plain background uncovered behind something that moved away, is not new.",
  face: "Is any part of a person's face visible at any time (chin, mouth, nose, eyes)?",
  text: "Is there printed lettering, digits, a label, a logo or writing on a screen that is not in the still, or that changes or garbles during the video? Handwriting, a signature or marks that the movement itself makes are not a defect.",
  impossible: "Does anything move in a way the real thing could not: clock hands sweeping round, steam or smoke that keeps growing, liquid from nowhere, an object sliding or turning by itself, something stretching, melting or changing shape?",
  hands: "Does any hand gain or lose fingers, fuse with something, bend the wrong way or change shape?",
  camera: "Does the camera pan, tilt, zoom or drift, so that the whole background shifts?",
  person: "Does a person's body, shoulder, arm or head shift, lean or travel across the picture? A hand doing its one small movement, with the wrist and forearm that carry it, is not a defect.",
  gone: "Does the main thing the asked movement is about leave the picture, get covered or hidden so it can no longer be seen, or disappear, at any time, even if it comes back later? Give the frame where it starts to leave or be covered, never the frame where it comes back. Being partly covered the way the asked movement itself says (fingers closing around a key they are handed) is not gone, and neither is a small part passing the edge while most of it stays in view.",
  wrong: "Does the main thing do something clearly different from the asked movement: travel the opposite way (up instead of down, out instead of in, away instead of toward) or do a different action (lifted away instead of set down, put back instead of picked up)? Give the frame where it first goes the other way. Doing less of the asked movement, doing it slowly, holding nearly still, or something else in the picture moving naturally is not this.",
};

const sentence = (s) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t ? (/[.!?]$/.test(t) ? t : `${t}.`) : ""; };
const isStill = (s) => !s.video && s.stillSource === "codex" && /\.(png|jpe?g)$/i.test(String(s.file || "")) && fs.existsSync(s.file);

/** Asks what one small movement would make the still read as real footage, or whether it should stay a still. */
export function lifeMovePrompt({ file, text = "", scene = "" }) {
  return `Look at ${JSON.stringify(file)}. It is a still picture used as a two-second cutaway in a talking reel, over these spoken words: ${JSON.stringify(text)}.
${scene ? `It was drawn from this brief: ${JSON.stringify(scene)}.\n` : ""}The picture will be brought to life as video. Name the ONE small movement that would make it read as real footage shot on a phone, or say it should stay a still.
Rules for the movement:
- It belongs to something already in the picture and is what that thing naturally does in use: a pen writes, keys change hands, a hand lifts a headset off its hook, a page turns, a pour continues, leaves move outside a window.
- One movement that can keep going for two seconds. Never a chain of steps.
- Nothing new comes into the picture and the camera does not move.
- A person in the picture stays where they are. Only a hand that is already doing something may move. Never a movement that could bring a face into the picture.
- No steam, smoke, mist, light changes, glows or flickers: they come out invented.
Keep it a still (keep=true) when the main thing in the picture is a clock, watch or timer; a calendar or planner page; a phone, tablet, monitor, laptop or any screen; printed or handwritten words such as a receipt, a letter or a sign; a mirror; or when the only natural movement would be a person shifting or turning.
Write "move" as one plain sentence in the present tense that names the thing that moves, under 25 words. Use "" when keep is true.
Reply JSON only: {"seen":"what is in the picture, one sentence","subject":"the main thing, 1 to 4 words","keep":true|false,"move":"...","why":"..."}`;
}

const validMove = (r) => typeof r?.seen === "string" && !!r.seen.trim() && typeof r.subject === "string" && !!r.subject.trim() && typeof r.keep === "boolean" &&
  typeof r.move === "string" && (r.keep || !!r.move.trim() && r.move.length <= 240);

/** The writer's answer with the hard rules applied on top of it: { keep: true, why } or { keep: false, move, subject }. */
export function lifePlan(reply = {}) {
  const subject = String(reply.subject || "").trim(), move = sentence(reply.move);
  if (reply.keep || !move) return { keep: true, subject, why: sentence(reply.why) || "It reads best as a still." };
  const banned = subject.match(STILL_ONLY)?.[0];
  if (banned) return { keep: true, subject, why: `A ${banned.toLowerCase()} does not move like the real thing on video.` };
  const mood = move.match(FAKE_MOVES)?.[0];
  if (mood) return { keep: true, subject, why: `The movement asked for ${mood.toLowerCase()}, which comes out invented.` };
  return { keep: false, subject, move };
}

/** Runway's motion line: the one movement, and the rest of the approved picture held where it is. */
export function lifeMotion(plan, { repair = "" } = {}) {
  return fitPrompt(`${positiveDescription(plan.move, "The subject moves gently.")} Real-time movement beginning immediately. Everything else in the picture stays exactly where it is. Locked camera.${repair ? ` ${repair}` : ""}`);
}

/** How much of the picture differs from the first frame, frame by frame: the share of a 64x64 grid, at 8 fps. */
export async function measureHold(file, { runFn = run, fps = 8, size = 64, level = 28 } = {}) {
  const raw = `${file}.hold.gray`;
  try {
    await runFn("ffmpeg", ["-y", "-loglevel", "error", "-i", file, "-vf", `fps=${fps},scale=${size}:${size},format=gray`, "-f", "rawvideo", raw], { quiet: true });
    const px = fs.readFileSync(raw), n = size * size, count = Math.floor(px.length / n);
    if (count < 2) throw new Error("not enough frames to compare with the still");
    const shares = [];
    for (let i = 0; i < count; i++) {
      let changed = 0;
      for (let j = 0; j < n; j++) if (Math.abs(px[i * n + j] - px[j]) > level) changed++;
      shares.push(r3(changed / n));
    }
    return { fps, shares };
  } finally { fs.rmSync(raw, { force: true }); }
}

/** What the reviewer is asked about a clip made from an approved still. */
export function lifeCheckPrompt({ still, sheets, frames, move, text = "", subject = "" }) {
  return `${JSON.stringify(still)} is an approved still picture. The contact sheets ${JSON.stringify(sheets)} show a short video made from it, in page order and row-major time order, at ${frames.map((f) => f.time).join(", ")} seconds. Every frame has its time printed below it. Read the still and EVERY page.
The video should be that same picture come to life with one small movement: ${JSON.stringify(move)}.${subject ? ` The main thing in it is ${JSON.stringify(subject)}.` : ""}
It plays as a two-second cutaway over these spoken words: ${JSON.stringify(text)}.
First say what actually moves. Then answer each question yes or no on its own. For every yes give the FIRST printed frame time at which it is visible and say exactly what you see. For no use time=null and say what you compared.
A thing that leaves and comes back, or goes wrong and later looks right, is timed at the frame where it starts to leave or go wrong, never where it comes back.
${Object.entries(CHECKS).map(([key, question]) => `${key}: ${question}`).join("\n")}
alive: is there clear, natural movement a viewer would notice, rather than a frozen picture?
real: looking only at the part of the video BEFORE the first yes above (the whole video when every answer is no), would a viewer take it for ordinary footage shot on a phone?
Ordinary motion blur on a fast hand is not a defect. Look at how a thing travels between frames before calling it new: something that crosses the picture steadily was there all along. A smaller, slower or partial version of the asked movement is not a defect; the main thing going the opposite way, doing a different action, or leaving the picture is.
Reply JSON only: {"moves":"...","checks":{${Object.keys(CHECKS).map((key) => `${JSON.stringify(key)}:{"yes":true|false,"time":S|null,"why":"..."}`).join(",")}},"alive":true|false,"real":true|false,"why":"..."}`;
}

const validCheck = (r) => typeof r?.moves === "string" && typeof r.alive === "boolean" && typeof r.real === "boolean" &&
  Object.keys(CHECKS).every((key) => { const a = r.checks?.[key]; return a && typeof a.yes === "boolean" && typeof a.why === "string" && (!a.yes || Number.isFinite(a.time) && a.time >= 0); });

/** The stretch of the clip the reel can use: jump-free, ending before the first defect, with the most movement in it. */
export function lifeWindow({ clean, defectTimes = [], changes = [], fps = 8, want, min, margin = 0.1 }) {
  const from = clean.from, to = Math.min(clean.to, ...defectTimes.map((t) => t - margin));
  const room = Math.floor((to - from) * 1000) / 1000;
  if (!(room >= min - 1e-6)) return null;
  const duration = Math.min(want, room);
  const moved = (t) => { let sum = 0; for (let i = Math.floor(t * fps); i < Math.floor((t + duration) * fps); i++) sum += changes[i] || 0; return sum; };
  let inPoint = from, best = moved(from);
  for (let t = from + 1 / fps; t + duration <= to + 1e-6; t += 1 / fps) { const score = moved(t); if (score > best + 1e-9) { best = score; inPoint = t; } }
  return { inPoint: r3(inPoint), duration: r3(duration), movement: r3(best / Math.max(1, Math.floor(duration * fps))) };
}

/**
 * One verdict from the measurements and the reviewer's answers. Every defect carries the time it starts, and the
 * used stretch ends before the first of them: a visor label that drifts in after a second costs the tail, not the take.
 */
export function lifeVerdict({ check, motion = {}, hold = { fps: 8, shares: [] }, jumps = [], found = [], clipDuration, want, min, limits = {} }) {
  // Stricter than a fresh Runway shot (0.18): this is an approved picture, and its framing is part of what was approved.
  const maxCamera = limits.maxCameraSpeed ?? Math.min(0.1, QC_MEASUREMENTS.maxCameraSpeed), maxChanged = limits.maxChanged ?? 0.45, floor = limits.motionThreshold ?? 0.3;
  const defects = [...found];
  if ((motion.cameraSpeed ?? 0) > maxCamera) defects.push({ key: "camera", time: 0, why: `the camera moves (${r3(motion.cameraSpeed)} frame widths a second)` });
  const swamped = hold.shares.findIndex((share) => share > maxChanged);
  if (swamped >= 0) defects.push({ key: "changed", time: r3(swamped / hold.fps), why: `${Math.round(hold.shares[swamped] * 100)}% of the picture differs from the still` });
  for (const [key, answer] of Object.entries(check?.checks || {})) if (answer.yes) defects.push({ key, time: r3(answer.time), why: answer.why });
  const clean = cleanStretch(jumps, clipDuration);
  const window = lifeWindow({ clean, defectTimes: defects.map((d) => d.time), changes: motion.changes || [], fps: motion.fps || 8, want, min });
  const reasons = [];
  if (!window) reasons.push(jumps.length && clean.to - clean.from < min ? `a hard jump at ${jumps.map((j) => `${j.time}s`).join(", ")} leaves no clean stretch` : defects.length ? defects.map((d) => `${d.key} at ${d.time}s: ${d.why}`).join("; ") : "the clip is too short");
  if (window && !(window.movement >= floor)) reasons.push(`nothing moves in the usable stretch (movement ${window.movement}, floor ${floor})`);
  if (check && !check.alive) reasons.push("the reviewer saw a frozen picture");
  if (check && !check.real) reasons.push(`it does not read as real footage: ${check.why || "no reason given"}`);
  const ok = !!window && !reasons.length;
  return { ok, ...(window || {}), defects, jumps, why: ok ? (defects.length ? `clean until ${Math.min(...defects.map((d) => d.time))}s` : "clean throughout") : reasons.join("; "), repair: ok ? null : lifeRepair({ defects, jumps, window, check }) };
}

/** What a second take is asked to do differently. Null when the failure is not one a new prompt can fix. */
export function lifeRepair({ defects = [], jumps = [], window, check }) {
  const has = (key) => defects.some((d) => d.key === key);
  if (has("face") || has("text")) return null;
  if (has("camera")) return "The camera is fixed on a tripod and the background never moves.";
  if (jumps.length && !window) return "One continuous take with one steady movement from the first frame to the last.";
  if (has("gone") || has("wrong")) return "The moving thing stays fully in the picture from the first frame to the last and travels only the way described.";
  if (has("newThing") || has("impossible") || has("hands") || has("person") || has("changed") || check && !check.real) return "Nothing else in the picture changes and nothing comes into view.";
  if (window || check && !check.alive) return "The movement begins in the first frame and is clearly visible.";
  return null;
}

/** A moving shot may hold a beat longer than the still did, where the edit has room for it. */
export function lifeTiming(shot, { want = 2, overrun = 0.4, busy = [], clear = 0.4, others = [], gap = 4, until = Infinity } = {}) {
  const end = shot.start + shot.duration;
  const limits = [shot.start + want, end + overrun, until,
    ...busy.filter((b) => b.start >= end - 1e-3).map((b) => b.start - clear),
    ...others.filter((o) => o !== shot && o.start > shot.start).map((o) => o.start - gap)];
  return r3(Math.max(end, Math.min(...limits)) - shot.start);
}

/** Looks at the clip beside its still and returns the verdict. */
export async function checkLifeClip({ file, still, plan, shot, want, min, dir, limits, deps = {} }) {
  const runner = deps.runFn || run, look = deps.claudeLook || claudeLook;
  const evidence = ensureDir(dir);
  const { jumps, duration: clipDuration } = await (deps.measureJumps || measureJumps)(file, { runFn: runner });
  const motion = await (deps.measureMotion || measureMotion)(file, clipDuration, { runFn: runner, dir: evidence });
  const hold = await (deps.measureHold || measureHold)(file, { runFn: runner });
  const samples = await (deps.videoFrames || videoFrames)(file, { runFn: runner });
  const { frames, sheets } = await (deps.contactSheet || contactSheet)(file, clipDuration, { dir: evidence, peakTime: motion.peakTime, samples, runFn: runner });
  // Apple's own text and face reading of every reviewed frame: a label that drifts into view ends the usable stretch.
  const local = await (deps.localClipCheck || localClipCheck)(frames, { dir: evidence, runFn: runner, look, pick: { shows: plan.subject } });
  const found = local.ok ? [] : [{ key: /text/i.test(local.why) ? "text" : "face", time: r3(local.reports.at(-1)?.time ?? 0), why: local.why }];
  const first = path.join(evidence, "still.jpg");
  await runner("ffmpeg", ["-y", "-loglevel", "error", "-i", still, "-frames:v", "1", "-vf", "scale=360:640:force_original_aspect_ratio=increase,crop=360:640", first], { quiet: true });
  const prompt = lifeCheckPrompt({ still: path.basename(first), sheets: sheets.map((s) => path.relative(evidence, s)), frames, move: plan.move, text: shot.text || "", subject: plan.subject });
  let check = null, next = prompt;
  for (let attempt = 0; attempt < 2 && !check; attempt++) {
    try {
      const reply = visionJSON(await look(next, { cwd: evidence, timeoutMs: 180000 }));
      if (validCheck(reply)) check = reply;
      else next = `${prompt}\nYour last reply left out a field or a time. Look again and answer every question.`;
    } catch (e) { if (attempt) throw e; }
  }
  if (!check) throw Object.assign(new Error("the clip review gave no usable answer"), { code: "CHECK_UNAVAILABLE" });
  const verdict = { ...lifeVerdict({ check, motion, hold, jumps, found, clipDuration, want, min, limits }), clipDuration, check, measured: { cameraSpeed: motion.cameraSpeed, mean: motion.mean, changed: Math.max(...hold.shares) }, checkVersion: "life-check-v2" };
  writeJSON(path.join(evidence, "verdict.json"), verdict);
  return verdict;
}

/**
 * Brings each drawn still in `shots` to life where a clean take results, and returns the shots. A still whose clip
 * fails, a reel over its budget, or a Mac without Runway or Claude keeps the still: this step never loses a cutaway.
 */
export async function bringStillsToLife({ shots = [], workDir, duration, cta, busy = [], tail = 1, settings = {}, look = {}, force = false, deps = {} }) {
  const stills = shots.filter(isStill);
  if (!settings?.enabled || !stills.length) return shots;
  if (!(deps.hasRunway || hasRunway)() || !(deps.hasClaude || hasClaude)()) { log("b-roll: stills stay stills (bringing them to life needs Runway and Claude)"); return shots; }
  const dir = ensureDir(path.join(workDir, "broll", "life")), statePath = path.join(dir, "life.json");
  const saved = fs.existsSync(statePath) ? readJSON(statePath) : {};
  const state = saved.version === LIFE_VERSION ? saved : { version: LIFE_VERSION, entries: {}, tasks: [], usage: [] };
  const save = () => { const tmp = `${statePath}.tmp`; writeJSON(tmp, state); fs.renameSync(tmp, statePath); };
  const journal = { tasks: state.tasks, save };
  const runner = deps.runFn || run, vision = deps.claudeLook || claudeLook, animate = deps.animateStill || animateStill;
  const videoModel = settings.videoModel || "gen4.5", seconds = Math.round(settings.seconds ?? 3);
  const cost = estimateClip({ seconds, videoModel }).video, cap = settings.maxCreditsPerReel ?? 110;
  const want = settings.duration ?? 2, min = settings.minDuration ?? look.minDuration ?? 1.4, tries = 1 + (settings.retries ?? 1);
  const spent = () => state.usage.reduce((sum, i) => sum + (i.credits || 0), 0);
  const merge = (items = []) => { for (const item of items) { const at = item.taskId ? state.usage.findIndex((i) => i.taskId === item.taskId) : -1; if (at < 0) state.usage.push(item); else state.usage[at] = item; } save(); };
  const before = state.usage.length, spentBefore = spent();
  let balance = null, asked = false;
  // Within this reel's cap, and never below the balance the look wants kept.
  const afford = () => spent() + cost <= cap && (balance == null || balance - (spent() - spentBefore) - cost >= (settings.keepCredits ?? 0));
  const out = [...shots];
  for (const shot of [...stills].sort((a, b) => a.start - b.start)) {
    const at = out.indexOf(shot), stamp = `still at ${shot.start}s`;
    const key = createHash("sha256").update(fs.readFileSync(shot.file)).update(`${videoModel}|${seconds}`).digest("hex").slice(0, 16);
    const entry = !force && state.entries[key]?.done ? state.entries[key] : (state.entries[key] = { ...(force ? {} : state.entries[key]), done: false });
    const longer = lifeTiming(shot, { want, overrun: settings.overrun ?? 0.4, busy, clear: look.cardClear ?? 0.4, others: out, gap: look.gap ?? 4, until: Math.min(duration - tail, cta?.start ?? Infinity) });
    const place = (clip) => {
      const { motion: _push, camera: _camera, ...rest } = shot;
      out[at] = { ...rest, duration: clip.duration, file: clip.file, still: shot.file, original: clip.original, full: clip.full, inPoint: clip.inPoint, video: true, move: "none", kind: "ambient", motion: clip.motion, action: entry.plan.move, videoModel: clip.videoModel, stillSource: "codex", life: { subject: entry.plan.subject, attempts: clip.attempts }, licence: { provider: "runway", taskIds: clip.taskIds } };
    };
    if (entry.done) {
      if (entry.ok && entry.clip && fs.existsSync(entry.clip.file) && entry.clip.duration <= longer + 1e-6) { place(entry.clip); log(`b-roll: ${stamp} already brought to life (${entry.plan.subject})`); }
      continue;
    }
    try {
      if (!asked) { asked = true; try { balance = (await (deps.organization || organization)()).creditBalance; } catch (e) { warn(`runway: balance unavailable (${e.message})`); } }
      if (!afford()) { log(`b-roll: ${stamp} stays a still (this reel's ${cap} credit budget for moving stills is spent, or the balance is short)`); continue; }
      if (!entry.plan) {
        const small = path.join(dir, `${key}.still.jpg`);
        await runner("ffmpeg", ["-y", "-loglevel", "error", "-i", shot.file, "-frames:v", "1", "-vf", "scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280", small], { quiet: true });
        const reply = visionJSON(await vision(lifeMovePrompt({ file: path.basename(small), text: shot.text || "", scene: shot.pick?.scene || shot.scene || "" }), { cwd: dir, timeoutMs: 180000 }));
        if (!validMove(reply)) throw Object.assign(new Error("no usable movement was written for the still"), { code: "CHECK_UNAVAILABLE" });
        entry.plan = lifePlan(reply); entry.seen = reply.seen; save();
      }
      if (entry.plan.keep) { entry.done = true; entry.ok = false; entry.why = entry.plan.why; save(); log(`b-roll: ${stamp} stays a still (${entry.why})`); continue; }
      const seed = Number.parseInt(key.slice(0, 8), 16) >>> 0;
      entry.attempts ||= [];
      for (let n = entry.attempts.length; n < tries; n++) {
        if (n && (!entry.attempts[n - 1].repair || !afford())) break;
        const repair = n ? entry.attempts[n - 1].repair : "";
        const motion = lifeMotion(entry.plan, { repair }), mp4 = path.join(dir, `${key}-take${n + 1}.mp4`), items = [];
        try { await animate({ png: shot.file, mp4, motion, seconds, videoModel, seed: (seed + n) >>> 0, runFn: runner, fetchFn: deps.fetchFn, sleepFn: deps.sleepFn, items, journal: { ...journal, scope: key }, beforeBuy: () => { if (!afford()) throw Object.assign(new Error("budget spent"), { code: "BUDGET" }); } }); }
        finally { merge(items); }
        const verdict = await (deps.checkLifeClip || checkLifeClip)({ file: mp4, still: shot.file, plan: entry.plan, shot, want: longer, min: Math.min(min, shot.duration), dir: path.join(dir, `${key}-check${n + 1}`), limits: settings, deps });
        entry.attempts.push({ file: mp4, motion, ok: verdict.ok, why: verdict.why, repair: verdict.repair, inPoint: verdict.inPoint, duration: verdict.duration }); save();
        if (verdict.ok) {
          const file = path.join(dir, `${key}.mp4`);
          await runner("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(verdict.inPoint), "-i", mp4, "-t", String(verdict.duration), "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "17", "-r", "30", "-g", "30", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file], { quiet: true });
          entry.clip = { file, full: mp4, original: mp4.replace(/\.mp4$/i, ".original.mp4"), inPoint: verdict.inPoint, duration: verdict.duration, motion, videoModel, attempts: n + 1, taskIds: state.tasks.filter((t) => t.scope === key).map((t) => t.taskId).filter(Boolean) };
          entry.ok = true; break;
        }
        log(`b-roll: ${stamp} take ${n + 1} refused (${String(verdict.why).slice(0, 200)})`);
        if (!verdict.repair) break;
      }
      entry.done = true; entry.ok = !!entry.ok;
      if (entry.ok) { place(entry.clip); log(`b-roll: ${stamp} brought to life for ${entry.clip.duration}s (${entry.plan.subject}: ${entry.plan.move})`); }
      else { entry.why = entry.attempts.at(-1)?.why || "no take was made"; log(`b-roll: ${stamp} stays a still (no clean take)`); }
      save();
    } catch (e) {
      // A paid task still running, or a review that could not be read, is picked up again on the next build.
      entry.error = String(e.message).split("\n")[0]; save();
      warn(`b-roll: ${stamp} stays a still for now (${entry.error})`);
    }
  }
  const fresh = state.usage.slice(before);
  if (fresh.length) {
    let after = null;
    try { after = (await (deps.organization || organization)()).creditBalance; } catch {}
    try { (deps.recordUsage || recordUsage)({ reel: path.basename(workDir), items: fresh, balance: after }); } catch (e) { warn(`usage ledger: ${e.message}`); }
    const note = path.join(workDir, "runway usage.txt"), text = reelUsageNote(state.usage, { balance: after });
    if (fs.existsSync(note) && !/^Stills brought to life/m.test(fs.readFileSync(note, "utf8"))) fs.appendFileSync(note, `\nStills brought to life\n${text}`);
    else if (!fs.existsSync(note)) fs.writeFileSync(note, `Stills brought to life\n${text}`);
  }
  const alive = out.filter((s) => s.life).length;
  log(`b-roll: ${alive} of ${stills.length} still${stills.length === 1 ? "" : "s"} brought to life, ${spent()} credits`);
  return out;
}

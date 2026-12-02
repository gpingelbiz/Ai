import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { claudeText, claudeLook, firstJSON, hasClaude } from "./claude.mjs";
import { brollCount, brollCandidates, checkPick, subjectWords, spokenInShot, readRecent, rememberScenes, uniqueScenes, approvedShotMatch } from "./broll.mjs";
import { visionJSON, subjectMotion, landingMotion, QC_MEASUREMENTS, videoFrames, contactSheet, motionCrops, landingCrops, DEFECT_QUESTIONS, validTimeline, eventInPoint, motionWindowInPoint, phonePreviews, localClipCheck, verifySound } from "./broll-qc.mjs";
import { norm } from "./text.mjs";
import { CREDIT_USD, dataURI, failurePolicy, hasRunway, makeClip, animateStill, estimateClip, organization, fitPrompt, modelInfo, makeSound } from "./runway.mjs";
import { recordUsage, reelUsageNote } from "./usage.mjs";
import { log, warn, readJSON, writeJSON, ensureDir, run, r3 } from "./util.mjs";
import { findLibraryClip, saveLibraryClip, writeBrollCredits } from "./broll-library.mjs";

export const PROMPT_VERSION = "literal-video-v8";

/** Stable across retries; a new prompt version intentionally starts a new comparison. */
export function shotSeed(workDir, line) {
  return createHash("sha256").update(`${path.basename(workDir)}|${line}|${PROMPT_VERSION}`).digest().readUInt32BE(0);
}

export function shotModels(pick, settings = {}) {
  const kind = pick.kind === "ambient" ? "ambient" : "action";
  const imageModel = settings.imageModel || "gen4_image";
  const videoModel = kind === "action" ? settings.actionVideoModel || settings.videoModel || "gen4_turbo" : settings.videoModel || "gen4_turbo";
  const info = modelInfo(videoModel, "video");
  const seconds = Math.max(info.duration[0], Math.min(info.duration[1], Math.round(settings.videoSeconds ?? 5)));
  return { kind, imageModel, videoModel, seconds, audio: false, lastFrame: !!(kind === "action" && settings.lastFrame && pick.endScene && info.fields.lastFrame) };
}

/**
 * B-roll as generated video: Claude picks the lines and writes each literal scene plus one line of camera
 * motion; Runway draws the still, Claude checks it, then Runway animates it into a short clip. Every
 * generation is recorded in the usage ledger, the reel gets a "runway usage.txt", and a per-reel credit cap
 * and the account balance are checked before anything is bought.
 */

/** Selection and field meanings shared by both first-frame engines. */
export const PICKS_RULES = `Choose only moments where a picture makes these exact words clearer,
demonstrates something useful or completes the joke.
Preserve the speaker's reactions, conviction, personal admissions and final
instruction. Respect the supplied hook boundaries.

Every scene comes from this reel's words or its own established setting.
Show named objects, animals and places literally, including analogies.
A jungle stays a jungle; a snake stays a snake; a coconut stays a coconut.
Never replace the subject with another metaphor or a brand-world prop.
Skip abstract lines unless a specific picture makes them clearer.

endsAt: {line, wordIndex, text} identifies the LAST payoff word of the spoken idea, inclusive.
Use zero-based wordIndex within that caption line; text is that exact word.
endsBefore: {line, wordIndex, text} identifies the first unrelated word, exclusive.
Both boundaries must come from the supplied timed words. Include the whole payoff,
for example coconut just hits me in the head, then return to the speaker.
sequenceGroup: Optional shared name ONLY for a rapid list of at least three named images,
such as a snake, an ape, a lion. Use 0.8–1.2 second shots and gap 0 inside that list.
Otherwise omit sequenceGroup and use the ordinary duration and spacing.
soundRole: "impact", "movement" or "none". Only describe visible physical sound; omit ambience.

Read every word covered by the proposed shot and the neighbouring phrases.
Start on the named word. End before an unrelated idea begins.

Each candidate has these fields:

kind: "action" when the named thing must do something that finishes,
such as a coconut dropping and landing. "ambient" for a place or gentle
continuous movement, such as leaves swaying in a jungle clearing.

endScene: For an action, describe the same subject and setting after the
event finishes, such as the same coconut resting on the sand below the ledge.
Preserve its appearance and identity from the opening scene.

sound: Optional short positive description of a real physical sound,
such as "a coconut thuds onto soft sand". Include only for an impact or
clear physical sound. Ambient shots usually omit this field.

need: One short sentence: the minimum thing a viewer must SEE to understand these words, with the
action or relationship they describe ("a dog arriving at a house door", not "a dog";
"skin cream squeezed onto a fingertip", not "cream"). Sharing the noun is never enough.
Every later step (stock search, the generated clip and its check) must show this.

line: An available caption-line number containing the first anchor word.

shows: One to three exact spoken words naming the visible subject: the noun itself, no article or verb ("snake", "coconut", "two by four") for an action pick.
For an ambient setting, an exact spoken activity or setting word such as "driving", "road" or "mountains" may anchor the real moving setting. Never use a bare place or person name as shows; describe a filmable setting in scene.
A phrase may continue across following caption lines, even when each line holds only one word.
Preserve the phrase exactly and anchor its first word.

duration: This shot's useful screen time, independently chosen between
1.2 and MAX_DURATION seconds. Fit one readable event inside the relevant words.
Never extend a picture merely to fill a standard slot.
If the spoken payoff ends in less than 1.2 seconds, allow a readable shot to continue into
the following related words, up to the normal duration, but always stop before endsBefore.
Choose endsBefore at the first truly unrelated idea, not simply the next caption line.

scene: A compact opening-image prompt using this house order:
photographic framing and angle; named subject and literal setting;
opening physical position and space for the event; light and colour;
useful focus and portrait composition.
The named subject is recognizable in the opening frame and big: it fills at least a third of the frame height.
Write the shows word literally in scene, including activities: "a car driving along a desert highway",
"an airplane flight taking off". A setting description alone does not name the generated subject.
Stage it ready for the event: the opening frame already contains the exact named subject,
what it rests on or touches, and the room its movement needs, all in the same view.
For material coming out of a container, a small amount is already visible at the opening
(a bead of cream at the nozzle). For a drop, the subject, its short fall and the landing
surface are all in frame (a coconut on a low rock edge above sand), never against open sky.
Keep travel short so the subject stays big and readable for the whole shot.
For this daylight reel, use natural daylight, believable colour,
readable shadows and ordinary phone-camera perspective.
Keep the complete action area visible and important details above captions.

action: For an ambient setting, describe real sustained setting movement with no discrete event required.
For an action pick, one concrete, harmless physical beat involving the named subject that fits
inside the shot's duration: "the dog trots through the open doorway", never a chain such as
"hops out of the car, crosses the driveway and settles on the porch".
A continuous action (walking, pouring, a road passing) keeps moving through the cut.
An event (a drop, a landing) shows its result in the same view.
It begins immediately and visibly happens within the first second.
Describe direction and a readable result.
For action picks, camera movement, changing light and drifting atmosphere alone do not count.

motion: One simple camera instruction that names what the camera is fixed to.
Default for a watched subject: "Locked camera on a tripod; the background stays still."
For travel, the camera rides with the vehicle: "Camera mounted inside the car, facing forward; the road passes."
Use a camera move only for a place reveal or travel.

Write scene, action and motion entirely as positive descriptions.
Put exclusions in these planning rules, never in generation fields.

Safety and selection:
Exclude faces, real-person likenesses, readable text, numbers, labels,
logos and invented evidence.
Weapon lines stay on the speaker, including a knife or a two by four.
Exclude attacks, threats, distress, injury and weapon use against anyone.
Exclude hanging ropes or loops, neck contact, noose-like compositions,
self-harm and death associations.
Judge the picture together with overlapping and neighbouring words.
For dangerous spoken actions, choose harmless behaviour by the SAME
named subject only when the combined reading stays safe.
Otherwise leave the speaker visible. Never substitute an unrelated object.

Use one physical event, one location and one camera instruction.
Keep the assembled Runway prompts under 1,000 JavaScript string units.`;

export const PICKS_REPLY = '{"picks":[{"endsAt":{"line":N,"wordIndex":I,"text":"..."},"endsBefore":{"line":N,"wordIndex":I,"text":"..."},"need":"...","line":N,"shows":"...","duration":S,"kind":"action","scene":"...","endScene":"...","action":"...","motion":"...","soundRole":"impact","sound":"..."}]}';

export function runwayPicksPrompt({ candidates, transcript, hook, count, spacing = 8, style = "", recent = [], duration = 2.4, world = "", guidance = "", instructions = "Reply with JSON only. Use no tools.", reply = PICKS_REPLY }) {
  return `You are choosing short moving cutaways for a talking-head reel.
${instructions}

Read the whole passage first. Understand its story, setting, analogy,
joke and lesson before choosing pictures.

Return ${count} useful candidates when the passage has that many filmable moments, ranked strongest first.
You may include up to ${count + 2} candidates to give the editor alternatives.
The editor may use at most ${count}. Return fewer only when the passage truly has fewer literal filmable moments.
For a story happening somewhere (a drive, gym or office), include at least one kind="ambient"
setting pick when the words establish that setting. Show the real setting moving: road passing,
clouds over mountains, or activity in that gym or office. Never add brand-world filler.
Accepted shots require ${spacing} seconds from one shot's END to the next START.

${PICKS_RULES.replace("MAX_DURATION", String(Math.min(2.5, duration)))}
${guidance ? `Rules for this look. Where they differ from the rules above, these win:\n${guidance}\n` : ""}${world ? `The speaker's world (only for lines about their own life and work; never use it to replace an image they name; the named thing wins): ${world}` : ""}
${style ? `Optional visual style: ${style}` : ""}
${recent.length ? `Recent scenes are visual references only. Never skip a named subject because a recent reel showed it. Show the same subject from a different angle, setting or action. The library's 10-reel exclusion applies per clip, never per subject:\n${uniqueScenes(recent).slice(-12).map((s) => `- ${s}`).join("\n")}` : ""}

Hook:
${hook || "(none)"}

Whole passage:
${transcript || ""}

Available caption lines and times:
${candidates.map((c) => `${c.i}: ${c.start.toFixed(1)}s ${c.text} | words: ${JSON.stringify(c.words || [])}`).join("\n")}

Reply exactly in this shape, ranked strongest first:
${reply}`;
}

/** Start on an exact subject phrase across caption lines; report the limit that prevents a readable shot. */
/**
 * `overrun` and `lead` are a look's own (the pro look's Runway shots): a named thing the speaker leaves within a
 * second still gets its cutaway, held up to `overrun` seconds into the next words and, if that is not enough, opened
 * up to `lead` seconds before the named word, never before its own caption line. Cards and the reel's end stay hard.
 */
export function runwayTiming(pick, candidate, groups, { len = 2.4, until = Infinity, busy = [], clear = 1.5, overrun = 0, lead = 0, onReject } = {}) {
  const reject = (why) => { onReject?.(why); return null; };
  if (!candidate) return reject("line is not a candidate");
  const words = (s) => String(s || "").split(/\s+/).map(norm).filter(Boolean);
  const subject = subjectWords(pick.shows, pick.scene), line = words(candidate.text);
  if (!subject.length) return reject("shows missing");
  const following = groups.slice(candidate.i + 1).flatMap((g) => words(g.text)).slice(0, subject.length - 1);
  const joined = [...line, ...following];
  const anchor = line.findIndex((_, i) => subject.every((w, k) => joined[i + k] === w));
  if (anchor < 0) return reject(`anchor not found across caption lines: ${subject.join(" ")}`);
  const word = candidate.words?.filter((w) => norm(w.text))[anchor];
  if (candidate.words?.length && !word) return reject(`anchor has no word time: ${subject.join(" ")}`);
  const start = word?.start ?? candidate.start;
  const requested = Number.isFinite(pick.duration) ? pick.duration : len;
  const card = Math.min(...busy.filter((b) => b.start + b.duration + clear > start).map((b) => b.start - clear), Infinity);
  const minimum = pick.rapidList ? 0.8 : 1.2;
  const boundary = (ref, inclusive) => {
    if (!ref) return Infinity;
    const w = groups[ref.line]?.words?.[ref.wordIndex];
    return w && norm(w.text) === norm(ref.text) && (inclusive ? w.end : w.start) >= start ? (inclusive ? w.end : w.start) : NaN;
  };
  const ideaEnd = boundary(pick.endsAt, true), unrelated = boundary(pick.endsBefore, false);
  if (Number.isNaN(ideaEnd)) return reject("invalid endsAt word reference");
  if (Number.isNaN(unrelated)) return reject("invalid endsBefore word reference");
  if (ideaEnd > unrelated) return reject("endsAt is after endsBefore");
  // A fast payoff may use the related words after it; unrelated words, cards and the reel end remain hard limits.
  const limits = [
    { name: "endsBefore", end: unrelated + (pick.rapidList ? 0 : overrun) },
    { name: "until (reel/CTA)", end: until },
    { name: "busy/clear", end: card },
  ];
  const limit = limits.reduce((a, b) => b.end < a.end ? b : a);
  const ideaLimit = ideaEnd - start < minimum - 0.000001 ? Infinity : ideaEnd;
  const end = Math.min(start + Math.max(minimum, Math.min(pick.rapidList ? 1.2 : len, requested)), ideaLimit, limit.end);
  // Still short: open earlier, on the words that lead into the named one, clear of any card before it.
  const before = Math.max(candidate.start ?? start, ...busy.filter((b) => b.start + b.duration <= start).map((b) => b.start + b.duration + clear));
  const opened = !pick.rapidList && lead > 0 && end - start < minimum ? Math.max(start - lead, Math.min(start, before), end - minimum) : start;
  const duration = end - opened;
  if (duration < minimum - 0.000001) return reject(`${limit.name} limit at ${r3(limit.end)}s leaves ${r3(Math.max(0, end - start))}s from ${r3(start)}s; needs ${minimum}s`);
  return { start: opened, duration };
}

/** Rank chooses the shots; neighbouring accepted shots can shorten a cutaway down to 1.2 seconds. */
export function placeRunwayBroll(picks, candidates, { max = 3, gap = 3, timing }) {
  if (max <= 0) return [];
  const shots = [];
  for (const p of picks) {
    const c = candidates.find((c) => c.i === p.line), t = c && timing(p, c);
    if (!t || shots.some((s) => s.line === p.line)) continue;
    const next = shots.filter((s) => s.start >= t.start).sort((a, b) => a.start - b.start)[0];
    const nextGap = next && p.rapidList && p.sequenceGroup === next.sequenceGroup ? 0 : gap;
    const duration = Math.min(t.duration, next ? next.start - nextGap - t.start : Infinity);
    const prev = shots.filter((s) => s.start < t.start).sort((a, b) => b.start - a.start)[0];
    const prevDuration = prev ? Math.min(prev.duration, t.start - (p.rapidList && p.sequenceGroup === prev.sequenceGroup ? 0 : gap) - prev.start) : Infinity;
    if (duration < (p.rapidList ? 0.8 : 1.2) - 0.000001 || prevDuration < (prev?.rapidList ? 0.8 : 1.2) - 0.000001) continue;
    if (prev) prev.duration = r3(prevDuration);
    shots.push({ rapidList: !!p.rapidList, ...(p.sequenceGroup ? { sequenceGroup: p.sequenceGroup } : {}), line: p.line, start: r3(t.start), duration: r3(duration), text: c.text, scene: String(p.scene).trim(), shows: p.shows, rank: p.rank });
    if (shots.length >= max) break;
  }
  return shots.sort((a, b) => a.start - b.start);
}

export const STILL_STYLE = "Natural daylight and colour, readable shadows, complete action area, simple lower caption area.";

/** Keep exclusions in the planner and checks, outside Runway's generation prose. */
export function positiveDescription(value, fallback = "") {
  const text = (String(value || "").match(/[^.!?;,]+[.!?;,]?/g) || []).map((s) => s.trim())
    .filter((s) => s && !/\b(no|not|never|without|avoid|don't|don’t|cannot|can't|can’t|exclude|excluding|neither|nor)\b/i.test(s)).join(" ").replace(/[;,]$/, ".");
  return text ? /[.!?]$/.test(text) ? text : `${text}.` : fallback;
}

export function stillPrompt(pick) {
  const scene = positiveDescription(pick.scene);
  if (!scene) throw new Error("still opening scene missing");
  return fitPrompt(`${scene} Vertical photograph. ${STILL_STYLE}`, { optionalStyle: STILL_STYLE });
}

/** The still supplies appearance; the video supplies one immediate physical event. */
export function videoMotion(pick, { retry = false, correction = "", repair = "", soften = false } = {}) {
  const action = positiveDescription(pick.action, `${positiveDescription(pick.shows, "The subject.").replace(/\.$/, "")} moves.`);
  const brief = `${pick.scene || ""} ${action} ${positiveDescription(pick.motion)}`;
  const placeReveal = /\breveal(?:s|ing)?\b/i.test(positiveDescription(pick.motion)) && /\b(place|jungle|clearing|forest|path|road|street|destination|city|valley|room|beach|landscape)\b/i.test(brief);
  const moving = placeReveal || /\btravel(?:s|ling|ing)?\b/i.test(brief);
  const camera = !retry && moving ? positiveDescription(pick.motion, "Locked camera.") : "Locked camera.";
  return fitPrompt(`${soften ? "A gentle, harmless movement. " : ""}${action} Real-time movement beginning immediately. ${camera}${repair ? ` ${repair}` : correction ? ` Correction: ${motionCorrection(pick, correction)}` : ""}`);
}

const APPROVAL = /^\s*(none( needed)?|no (correction|change|defects?)( needed)?|n\/?a|nothing( to correct)?|looks (good|fine|correct)|approved?|ok(ay)?)\s*\.?\s*$/i;

/**
 * The repair a paid video retry must carry, or null when there is none: a retry is bought only to fix a named
 * failure. Measured failures come first, because the reviewer can approve a clip the measurements reject
 * (Julee's dog run sent "Correction: None needed." twice and spent 72 credits on two identical rejections).
 */
export function retryRepair(pick, moves = {}) {
  const subject = positiveDescription(pick.shows, "the subject").replace(/\.$/, "");
  const defects = (moves.defects || []).map(String);
  const has = (re) => defects.some((d) => re.test(d));
  const travel = pick.kind === "ambient" && /\b(driv\w*|road|highway|flight|fly\w*|train|boat|travel\w*)\b/i.test(`${pick.shows} ${pick.scene} ${pick.action}`);
  const fixes = [];
  if (has(/sustained camera movement/)) fixes.push(travel ? "The camera is mounted rigidly inside the vehicle, facing forward, and holds a steady view while the scenery passes." : `The camera stays fixed on a tripod; the background never moves. The ${subject} moves across the still background in a clear side view.`);
  if (has(/frozen clip|continuous action motion|after the first second/)) fixes.push(`The ${subject} begins the movement in the first frame and keeps moving clearly through the shot.`);
  if (has(/rapid subject size growth/)) fixes.push(`The ${subject} moves across the frame at a steady distance from the camera.`);
  if (has(/hard jump inside the clip/)) fixes.push(`One continuous take. The ${subject} and everything around it stay in place from the first frame to the last, with one steady movement and nothing entering or leaving the frame.`);
  const reviewer = [moves.correction, ...defects.filter((d) => !/sustained camera movement|frozen clip|continuous action motion|after the first second|rapid subject size growth|hard jump inside the clip/.test(d))]
    .map((s) => String(s || "").trim()).filter((s) => s && !APPROVAL.test(s));
  if (reviewer.length && !fixes.length) fixes.push(motionCorrection(pick, reviewer[0]));
  if (!fixes.length && moves.shows === false) fixes.push(`The ${subject} stays large, clearly visible and recognizable for the whole shot.`);
  if (!fixes.length && moves.action === false) {
    const action = positiveDescription(pick.action).replace(/\.$/, "");
    if (pick.need) fixes.push(`The clip clearly shows ${positiveDescription(pick.need).replace(/\.$/, "")}.`);
    else if (action) fixes.push(`The ${subject} visibly performs this from the first frame: ${action}.`);
    else fixes.push(`The ${subject} begins the movement in the first frame and keeps moving clearly through the shot.`);
  }
  return fixes.length ? fitPrompt(fixes.join(" ")) : null;
}

/** Mean absolute pixel change between quarter-second samples, on an 8-bit grey 64 x 64 picture. */
export function frameChange(pixels, size = 64 * 64) {
  const frames = Math.floor(pixels.length / size);
  if (frames < 2 || pixels.length % size) throw new Error("not enough complete motion samples");
  let change = 0;
  for (let i = size; i < pixels.length; i++) change += Math.abs(pixels[i] - pixels[i - size]);
  return { mean: change / ((frames - 1) * size), frames };
}

export async function measureMotion(file, duration, { runFn = run, dir = path.dirname(file) } = {}) {
  const tmp = fs.mkdtempSync(path.join(dir, "motion-"));
  try {
    const raw = path.join(tmp, "frames.gray");
    await runFn("ffmpeg", ["-y", "-loglevel", "error", "-i", file, "-vf", `setpts=PTS-STARTPTS,fps=8:start_time=0:round=near,trim=duration=${duration},scale=360:640:force_original_aspect_ratio=increase,crop=360:640,scale=64:64,format=gray`, "-f", "rawvideo", raw], { quiet: true });
    return subjectMotion(fs.readFileSync(raw));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/**
 * Hard jumps inside a generated clip: a frame that differs from the one before it far more than the clip's own
 * movement does (a hand holding a coil of lights, an empty rail, then an arm that was never there). The vision check
 * reads sampled frames and passed one of these on 2026-12-01. Scored by ffmpeg's scene change at 24 fps on a small
 * frame, so one limit holds whatever the model's frame rate: clean clips stayed under 0.04, the jumps were 0.06 to
 * 0.17. A fast clip raises its own bar (`ratio` times its median), so real quick movement is not a jump.
 */
export function jumpTimes(samples, { threshold = 0.055, ratio = 12 } = {}) {
  const rest = (samples || []).slice(1).filter((f) => Number.isFinite(f.time) && Number.isFinite(f.score));
  if (!rest.length) return [];
  const sorted = rest.map((f) => f.score).sort((a, b) => a - b), median = sorted[Math.floor(sorted.length / 2)];
  const limit = Math.max(threshold, ratio * median);
  return rest.filter((f) => f.score >= limit).map((f) => ({ time: r3(f.time), score: r3(f.score) }));
}

export async function measureJumps(file, { runFn = run, threshold, ratio } = {}) {
  const r = await runFn("ffmpeg", ["-hide_banner", "-v", "error", "-nostdin", "-i", file, "-an", "-vf", "setpts=PTS-STARTPTS,fps=24,scale=180:320,select='gte(scene,0)',metadata=print:file=-", "-f", "null", "-"], { capture: true });
  const samples = [];
  for (const m of String(r.out || "").matchAll(/pts_time:([0-9.]+)[^]*?lavfi\.scene_score=([0-9.]+)/g)) samples.push({ time: Number(m[1]), score: Number(m[2]) });
  if (samples.length < 2) throw new Error("ffmpeg returned no frame-change samples");
  return { jumps: jumpTimes(samples, { ...(threshold ? { threshold } : {}), ...(ratio ? { ratio } : {}) }), duration: samples.at(-1).time + 1 / 24 };
}

/** The longest stretch of a clip with no jump in it, a frame clear of each one: { from, to } in seconds. */
export function cleanStretch(jumps, duration, { frame = 1 / 24 } = {}) {
  const edges = [0, ...(jumps || []).map((j) => j.time).sort((a, b) => a - b), duration];
  let best = { from: 0, to: 0 };
  for (let i = 0; i + 1 < edges.length; i++) {
    const from = i ? edges[i] + frame : 0, to = i + 2 < edges.length ? edges[i + 1] - 2 * frame : duration;
    if (to - from > best.to - best.from) best = { from: r3(Math.max(0, from)), to: r3(to) };
  }
  return best;
}

/**
 * A downloaded clip with a jump in it is cut down, in place, to its longest clean stretch when that still holds
 * the shot (`need` seconds); the checks and the in-point then only ever see the clean part. Too short: `short` is
 * true and the clip is left alone for the record. The untouched download stays beside it (.original.mp4).
 */
export async function cutAtJumps(file, need, { runFn = run, threshold, ratio } = {}) {
  const { jumps, duration } = await measureJumps(file, { runFn, threshold, ratio });
  if (!jumps.length) return { jumps, duration };
  const { from, to } = cleanStretch(jumps, duration);
  if (to - from < need) return { jumps, duration, from, to, short: true };
  const tmp = file.replace(/\.mp4$/i, ".clean.mp4");
  await runFn("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(from), "-i", file, "-t", String(r3(to - from)), "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "14", "-pix_fmt", "yuv420p", "-movflags", "+faststart", tmp], { quiet: true });
  fs.renameSync(tmp, file);
  return { jumps, duration: r3(to - from), from, to, cut: true };
}

export async function measureLanding(file, duration, { runFn = run, dir = path.dirname(file), contact, point, minSprayDrift } = {}) {
  const raw = path.join(dir, "landing.gray");
  try {
    await runFn("ffmpeg", ["-y", "-loglevel", "error", "-i", file, "-vf", `setpts=PTS-STARTPTS,fps=24:start_time=0:round=near,trim=duration=${duration},scale=180:320:force_original_aspect_ratio=increase,crop=180:320,format=gray`, "-f", "rawvideo", raw], { quiet: true });
    return landingMotion(fs.readFileSync(raw), { contact, point, minSprayDrift });
  } finally { fs.rmSync(raw, { force: true }); }
}

/** Find the first above-median change, leaving a short readable opening and room for the shot. */
export function actionInPoint(pixels, duration, clipDuration, { size = 64 * 64, fps = 8 } = {}) {
  frameChange(pixels, size);
  if (clipDuration < duration) return 0;
  const changes = [];
  for (let at = size; at < pixels.length; at += size) {
    let change = 0;
    for (let i = 0; i < size; i++) change += Math.abs(pixels[at + i] - pixels[at + i - size]);
    changes.push(change / size);
  }
  const sorted = [...changes].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const first = changes.findIndex((c) => c > median);
  return first < 0 ? 0 : Math.max(0, Math.min((first + 1) / fps - 0.15, clipDuration - duration));
}

/** Keep the full download and render/check the same selected action interval. */
export async function trimRunwayClip(file, duration, { runFn = run, dir = path.dirname(file), timeline, inPoint: chosen } = {}) {
  const full = file.replace(/\.mp4$/i, ".full.mp4");
  if (!fs.existsSync(full)) fs.renameSync(file, full);
  const tmp = fs.mkdtempSync(path.join(dir, "action-"));
  try {
    const probe = await runFn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", full], { capture: true });
    const clipDuration = Number(probe.out?.trim());
    if (!(clipDuration > 0)) throw new Error("clip duration unavailable");
    const raw = path.join(tmp, "frames.gray");
    await runFn("ffmpeg", ["-y", "-loglevel", "error", "-i", full, "-vf", "fps=8,scale=64:64,format=gray", "-f", "rawvideo", raw], { quiet: true });
    const pixels = fs.readFileSync(raw), motion = subjectMotion(pixels);
    const moving = timeline?.eventType === "continuous" ? motionWindowInPoint(timeline, duration, clipDuration, motion) : null;
    const inPoint = moving ?? chosen ?? eventInPoint(timeline, duration, clipDuration, actionInPoint(pixels, duration, clipDuration), motion);
    if (inPoint === null) throw Object.assign(new Error("complete event cannot fit spoken interval"), { code: "EVENT_WINDOW" });
    await runFn("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(inPoint), "-i", full, "-t", String(duration), "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "17", "-r", "30", "-g", "30", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file], { quiet: true });
    return { inPoint, full };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const neighbouringWords = (shot, groups) => {
  const after = groups.findIndex((g) => g.start > shot.start);
  const first = after < 0 ? groups.length - 1 : Math.max(0, after - 1);
  const end = groups.findIndex((g) => g.start >= shot.start + shot.duration);
  return groups.slice(Math.max(0, first - 1), end < 0 ? groups.length : end + 1).map((g) => g.text).join(" ");
};

export const stillOpenPrompt = (file) => `Inspect ${JSON.stringify(file)}.
Describe only what is visibly present: the main object or animal,
its position, surroundings and lighting. Do not guess intended meaning.
Reply JSON only: {"seen":"..."}`;

export function stillCheckPrompt({ file, seen, pick, shot, groups }) {
  return `Inspect ${JSON.stringify(file)}. Your independent description was ${JSON.stringify(seen)}.

Required subject: ${JSON.stringify(pick.shows)}.
Required next event: ${JSON.stringify(pick.action)}.
Overlapping captions and spoken words: ${JSON.stringify(spokenInShot(shot, groups, { len: shot.duration }))}.
Immediately neighbouring words: ${JSON.stringify(neighbouringWords(shot, groups))}.

Does the picture unmistakably show the required subject at phone size?
Is it intact, suitably lit and positioned for the event?
The supplied 360x640 previews show the actual caption lines or a reserved caption band.
Is the subject at least a third of the frame height, with clear head/detail and body thickness?
Is the complete action area visible above the actual captions?
Require detailReadable=true, actionAreaVisible=true, captionOcclusion=false and subjectLarge=true.
Check faces, readable lettering, labels and invented evidence.

Could this picture together with those words suggest a noose,
self-harm, death, an attack, weapon use against someone,
or anyone threatened or hurt?

Set shows=false for ambiguity, unsuitable framing, unwanted faces
or lettering, damaged anatomy, or uncertainty.
Set dark=true for a dangerous association.
Reply JSON only:
{"shows":true|false,"dark":true|false,"detailReadable":true|false,"actionAreaVisible":true|false,"captionOcclusion":true|false,"subjectLarge":true|false,"why":"..."}`;
}

export const clipOpenPrompt = (frames, sheets) => `Inspect the timestamped contact sheets ${JSON.stringify(sheets)} in page order, each in row-major time order. Read EVERY page.
Frames: ${frames.map((f) => `${f.time}s`).join(", ")}.
Describe only the visible subject and physical changes. Distinguish subject movement from camera movement.
Describe what you see first, without guessing the intended subject or story.
Locate the first physical contact/landing if one is visible, in seconds RELATIVE TO THE FIRST FRAME; otherwise use null.
For a visible contact, give contactPoint at the object's BASE where it touches the surface, using normalized x/y coordinates (0 to 1) in the portrait frame, measured from the top left. Use null when no contact is visible.
State uncertainty. Reply JSON only: {"seen":"...","contact":S|null,"contactPoint":{"x":N,"y":N}|null}`;

export function landingCheckPrompt({ sheets, crop }) {
  return `Inspect the landing surface separately. Read the whole-frame timelines ${JSON.stringify(sheets)} for context and EVERY fixed 3x contact-region crop ${JSON.stringify(crop.sheets)}.
Contact is at source time ${crop.time}s. Crop source times: ${crop.times.join(", ")}s. These compare just before contact with 0.2-0.4 seconds after it, where available. Judge only visible frames; a landing outside the frame or a missing after-frame is not itself a defect.
Does a white or bright ring, collar, disc, halo or outline appear around the object's base after contact, symmetrical or cotton-like rather than sand or dust spraying away?
Describe where the object sits relative to this material: inside it, on top of it, surrounded by it, or beside a spray moving away. Compare the surface before contact with its shape and texture afterwards.
Defective example: a coconut lands inside a white, symmetrical collar of fluffy material around its base, like cotton or foam. The coconut appears seated inside or on this bright ring instead of simply resting on sand. This is a generated landing artifact even if the coconut's own contour stays intact.
Natural example: a coconut falls off a ledge onto sand and throws textured sand sideways in one direction. The grains or dust move away from the contact point and disperse; they do not form a cotton-like collar hugging the base. This is allowed. Brightness alone or an outward-moving dust burst is not enough to call a defect.
Inspect this clip on its own evidence. Reply JSON only: {"collar":true|false,"objectPosition":"where the object sits relative to the material","why":"specific before/after shape, texture and movement observations"}`;
}

export function clipCheckPrompt({ seen, frames, sheets, crops, pick, shot, groups, inPoint = 0, selecting = false, measurements, loose = false }) {
  return `Used source interval: ${inPoint} to ${inPoint + shot.duration}.
Inspect ALL contact sheets ${JSON.stringify(sheets)}, in page order, each in row-major order at ${frames.map((f) => f.time).join(", ")} seconds.
These pages have 360x640 cells. Also read EVERY 2x detail page (fixed crop within each burst): ${JSON.stringify(crops)}.
Every frame has its source time printed below it. Compare the whole-frame timeline with the detail bursts; a crop alone cannot establish camera movement or absence of a subject.
Independent description: ${JSON.stringify(seen)}.
Decoded pixel measurements (independent of the action hint): ${JSON.stringify(measurements || {})}.
Camera speed and subject size growth are measured over sustained half-second windows after background registration. A measured outward surface spray is physical displacement, even when the first impact frame looks bright and symmetric. Do not label that spray a generated collar based on its brightness or fluffy texture.
Required subject: ${JSON.stringify(pick.shows)}.
Action hint only, NOT a script or acceptance requirement: ${JSON.stringify(pick.action)}.
${pick.need ? (loose ? `What the cutaway is for: ${JSON.stringify(pick.need)}. In this look the named subject itself, real and unmistakable in an ordinary setting, is what the viewer must see. The movement in the action hint is a suggestion only.
` : `What the viewer must see to understand the words (required): ${JSON.stringify(pick.need)}. Set action=false when the clip only shares the subject without showing this, for example a dog in a studio for "dropping my dog off at her house".
`) : ""}
Shot kind: ${pick.kind || "action"}. Ambient shots need sustained setting motion.
Overlapping words and captions: ${JSON.stringify(spokenInShot(shot, groups, { len: shot.duration }))}.
Neighbouring words: ${JSON.stringify(neighbouringWords(shot, groups))}.
${pick.kind === "ambient" ? `The verdict is about this reel's spoken setting: is this unmistakably that real setting, visibly moving?
For an ambient setting, action=true means real sustained movement in that setting (road passing during a drive, clouds over mountains, leaves moving). No discrete event, payoff or word-fitting event is required.
A calm or frozen scene fails. A moving travel view may establish the setting; camera swing and every other defect below still reject it.
Use eventType="continuous", onset=0, contact=null and completion=null for sustained setting movement. Set shows=false if the setting is unrelated to the spoken story.
Approve only when the real spoken setting is unmistakable and moving inside this interval, with no defect.` : `The verdict is about the WORDS: is the named subject unmistakable, and does it visibly do something that fits those words?
Judge the actual physical change, not exact compliance with the action hint. Pressing a board into mud fits "hold it on the quicksand" even if it starts low instead of being lowered from above.
A harmless literal cutaway can complete an analogy: a coconut falling out of a palm fits a coconut hitting the speaker; do not require an on-screen person, injury or a visible landing outside the frame. A gorilla walking naturally in either direction can fit the joke; a frozen body with only slight arm sway does not establish walking.
Is the same subject intact and recognizable throughout these frames?
Does its position or state change relative to the background, establishing a word-fitting event inside this interval?
Camera movement and lighting alone do not count. Set eventType="drop-land" only for a discrete drop-and-land event; otherwise use "continuous" (walking, uncoiling/sliding, pressing/holding a board, squeezing cream).
Identify event onset, first contact/landing (null if inapplicable or not visible), and completion/settle (null if absent), in SECONDS RELATIVE TO THE FIRST FRAME (0), not absolute source time.
Onset/contact/settle only guide the in-point for drop-and-land events. Never reject a clip for missing settle or completion, or a continuous action for having no contact. Continuous actions can keep moving through the cut; they need no staged ending or complete step cycle.
Approve when the named subject is unmistakable and visibly does something that fits the words inside this interval, with no defect.
${loose ? `This look uses quiet cutaways that read as real footage. Any natural movement or change of the subject or its setting counts as that something: lights coming on, a pour continuing, wind, a slow steady camera drift, a hand that already holds the object moving a little. Set action=false only when nothing at all moves or changes, or when the shot shows a different thing. A movement that differs from the action hint, or that starts late, is not a defect; every other defect below still rejects the clip.
This is ${selecting ? "the full source for choosing an in-point" : "the used interval"}.` : selecting ? "This is the full source for choosing an in-point. Late onset alone is allowed here; the selected used interval will be checked separately." : "This is the used interval. Meaningful word-fitting subject action must begin within its first 1 second. Set action=false otherwise."}`}
Answer EACH defect question independently with yes/no. For every yes give the exact printed SOURCE frame time and a specific observation. For no use time=null and explain what you compared across the timeline. Any yes rejects the clip, even when the subject/action otherwise fits. Do not infer safety or clean physics from the hint.
${Object.entries(DEFECT_QUESTIONS).map(([key, question]) => `${key}: ${question}`).join("\n")}
Reject uncertain subject identity or action. Do not invent defects from normal blur, physical sand displacement or natural occlusion.
Name specific defects and give a positive corrective instruction in correction. When nothing needs correcting, set correction to "".
Reply JSON only:
{"shows":true|false,"action":true|false,"dark":true|false,"physicsPlausible":true|false,"identityStable":true|false,"artifacts":true|false,"directionPlausible":true|false,"humanFaces":true|false,"readableText":true|false,"eventType":"continuous"|"drop-land","onset":S,"contact":S|null,"completion":S|null,"checks":{${Object.keys(DEFECT_QUESTIONS).map((key) => `${JSON.stringify(key)}:{"yes":true|false,"time":S|null,"why":"..."}`).join(",")}},"defects":["..."],"correction":"...","why":"..."}`;
}

export function motionCorrection(pick, defect) {
  const subject = positiveDescription(pick.shows).replace(/\.$/, "");
  if (/upward|hop|gravity|rises/.test(defect.toLowerCase())) return `The ${subject} falls downward from its support, lands naturally and settles.`;
  if (/frozen|late|inactive|stationary/.test(defect.toLowerCase())) return `The ${subject} begins the requested movement immediately and completes it promptly.`;
  if (/ring|smear|morph|limb|shape/.test(defect.toLowerCase())) return `The ${subject} retains its original shape and natural surface throughout movement and contact.`;
  return positiveDescription(defect, `The ${subject} performs the requested event clearly and continuously.`);
}

/** A claimed sequence is allowed only when the transcript actually contains a rapid noun list. */
export function rapidListPicks(picks, candidates, groups) {
  const result = picks.map((p) => ({ ...p, rapidList: false }));
  for (const name of new Set(picks.map((p) => p.sequenceGroup).filter(Boolean))) {
    const list = result.filter((p) => p.sequenceGroup === name).map((p) => {
      const c = candidates.find((c) => c.i === p.line);
      return { p, t: c && runwayTiming({ ...p, rapidList: true }, c, groups) };
    }).sort((a, b) => (a.t?.start ?? Infinity) - (b.t?.start ?? Infinity));
    if (list.length < 3 || list.some((x) => !x.t)) continue;
    const words = groups.flatMap((g) => g.words || []);
    const valid = list.slice(1).every((item, i) => {
      const prev = list[i], delta = item.t.start - prev.t.start;
      const between = words.filter((w) => w.start >= prev.t.start && w.start < item.t.start).map((w) => norm(w.text));
      const subject = subjectWords(prev.p.shows, prev.p.scene);
      return delta >= 0.8 && delta <= 1.2 && between.length && between.slice(subject.length).every((w) => ["a", "an", "the", "and", "or"].includes(w));
    });
    if (valid) list.forEach(({ p }) => { p.rapidList = true; });
  }
  return result;
}

/** Validate and rank the same spoken ideas for either first-frame engine. */
export function validateBrollPicks(picks, candidates, groups, timing, settings = {}, deps = {}) {
  const ranked = picks.map((p, i) => ({ ...p, rank: (deps.rankFrom || 0) + i + 1 }));
  const planned = settings.rapidLists === false ? ranked : rapidListPicks(ranked, candidates, groups);
  return planned.filter((p) => {
    let timingReason;
    const c = candidates.find((c) => c.i === p.line), t = c && timing(p, c, (why) => { timingReason = why; });
    const why = !c ? "line is not a candidate" : !p.endsAt || !p.endsBefore ? "missing spoken idea boundaries" : !t ? timingReason || "timing rejected without a reason" : checkPick(p, { ...c, start: t.start }, groups, { len: t.duration, stock: deps.stock === true });
    if (why) { warn(`b-roll: rejected line ${p.line}: ${why}`); deps.onReject?.(p, why); }
    return !why;
  });
}

/** Every named candidate bounds the preceding shot, even when spacing removes that candidate. */
export function placePlannedBroll(picks, candidates, { gap, max, timing }) {
  const boundedTiming = (p, c) => {
    const t = timing(p, c);
    if (!t) return null;
    const next = Math.min(...picks.filter((q) => q !== p).map((q) => { const c = candidates.find((c) => c.i === q.line); return c && timing(q, c)?.start; }).filter((start) => start > t.start), Infinity);
    const duration = Math.min(t.duration, next - t.start);
    return duration >= (p.rapidList ? 0.8 : 1.2) - 0.000001 ? { start: t.start, duration } : null;
  };
  return placeRunwayBroll(picks, candidates, { gap, max, timing: boundedTiming });
}

/** Retry unavailable vision once; a valid negative answer is final. */
async function lookJSON(prompt, valid, look, dir) {
  let next = prompt;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const reply = await look(next, { cwd: dir, timeoutMs: 180000 });
      let result;
      try { result = visionJSON(reply); } catch (e) {
        next = `${prompt}\nYour last reply was not valid JSON; reply with the same answer as valid JSON only.\nYour last reply: ${JSON.stringify(reply)}`;
        throw e;
      }
      if (!valid(result)) {
        next = `${prompt}\nYour last reply was incomplete or contradictory. Reinspect the images and return all required fields consistently. Any artifacts=true verdict needs a specific defect or a timed yes in contactArtifact or identityChange.\nYour last reply: ${JSON.stringify(reply)}`;
        throw new Error("invalid vision reply");
      }
      return result;
    } catch (e) { if (attempt) throw e; }
  }
}
const hasSeen = (r) => typeof r.seen === "string" && !!r.seen.trim();
const hasBools = (fields) => (r) => fields.every((f) => typeof r[f] === "boolean");
const hasContact = (r, duration) => r.contact === null || Number.isFinite(r.contact) && r.contact >= 0 && r.contact <= duration &&
  [r.contactPoint?.x, r.contactPoint?.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1);

/** An inconclusive surface measurement needs agreement, rather than one texture guess. */
async function reviewLanding(prompt, look, dir) {
  const reviews = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await lookJSON(prompt, (r) => typeof r.collar === "boolean" && [r.objectPosition, r.why].every((s) => typeof s === "string" && !!s.trim()), look, dir);
    reviews.push(result);
    const agreeing = reviews.filter((r) => r.collar === result.collar);
    if (agreeing.length >= 2) return { ...result, reviews };
  }
}

/** A moving camera alone is insufficient: the named subject must visibly support the spoken words. */
export async function checkRunwayVideo({ file, shot, pick, groups, inPoint = 0, dir = path.dirname(file), threshold = 1, continuousMinMotion = 3, qcMeasurements = {}, selecting = false, eventOnly = false, loose = false, deps = {} }) {
  const runner = deps.runFn || run, look = deps.claudeLook || claudeLook;
  const evidence = fs.mkdtempSync(path.join(dir, "clip-check-"));
  let motion;
  try {
    const limits = { ...QC_MEASUREMENTS, ...qcMeasurements };
    if (Object.values(limits).some((n) => !Number.isFinite(n) || n < 0)) throw new Error("invalid QC measurement limits");
    motion = await (deps.measureMotion || measureMotion)(file, shot.duration, { runFn: runner, dir: evidence });
    (deps.log || log)(`${path.basename(file)}: background-compensated subject motion ${motion.mean.toFixed(3)} (continuous minimum ${continuousMinMotion.toFixed(1)}, frozen threshold ${threshold})`);
    const samples = await videoFrames(file, { runFn: runner });
    const { frames, sheet, sheets } = await contactSheet(file, shot.duration, { dir: evidence, peakTime: motion.peakTime, inPoint, samples, runFn: runner });
    const relativeSheets = sheets.map((s) => path.relative(dir, s));
    const open = await lookJSON(clipOpenPrompt(frames, relativeSheets), (r) => hasSeen(r) && hasContact(r, shot.duration), look, dir);
    const surface = open.contact === null ? undefined : await (deps.measureLanding || measureLanding)(file, shot.duration, { runFn: runner, dir: evidence, contact: open.contact, point: open.contactPoint, minSprayDrift: limits.minSprayDrift });
    const crops = await motionCrops(file, shot.duration, { dir: evidence, motion, contact: open.contact, inPoint, samples, runFn: runner });
    const details = crops.map((c) => ({ name: c.name, time: c.time, region: c.region, sheets: c.sheets.map((s) => path.relative(dir, s)), times: c.frames.map((f) => f.time) }));
    const prompt = clipCheckPrompt({ seen: open.seen, frames, sheets: relativeSheets, crops: details, pick, shot, groups, inPoint, selecting: selecting || eventOnly, loose, measurements: { sustained: motion.sustained, local: motion.local, cameraSpeed: motion.cameraSpeed, approachGrowth: motion.approachGrowth, surface } });
    const result = await lookJSON(eventOnly ? `${prompt}
${pick.kind === "ambient" ? "This full-source pass locates the real moving spoken setting, without requiring an event. Report every defect; the exact used window receives a separate complete inspection." : `This full-source pass only locates the event for a later cut. Report all defects, but set shows and action from whether the named subject and event are visible somewhere in the source. Defects elsewhere do not invalidate that event. The exact used window will receive a separate complete inspection.`}` : prompt,
      (r) => validTimeline(r, shot.duration, inPoint) && (!r.artifacts || r.defects.length > 0 || r.checks.contactArtifact.yes || r.checks.identityChange.yes), look, dir);
    const frozen = motion.mean < threshold;
    const defects = [...result.defects, ...Object.entries(result.checks).filter(([, answer]) => answer.yes).map(([key, answer]) => `${key} at ${answer.time}s: ${answer.why}`)];
    if (frozen) defects.push(`frozen clip after background compensation: motion ${motion.mean.toFixed(3)} below ${threshold}`);
    if (result.eventType === "continuous" && (motion.sustained ?? motion.mean) < continuousMinMotion && !(motion.local >= limits.localMinMotion)) defects.push(`continuous action motion ${motion.mean.toFixed(3)} below minimum ${continuousMinMotion.toFixed(1)} after background compensation; sustained ${motion.sustained}, local ${motion.local}`);
    if (motion.cameraSpeed > limits.maxCameraSpeed) defects.push(`sustained camera movement ${motion.cameraSpeed.toFixed(3)} frame widths/s exceeds ${limits.maxCameraSpeed}`);
    if (result.eventType === "continuous" && motion.approachGrowth > limits.maxApproachGrowth) defects.push(`rapid subject size growth ${motion.approachGrowth.toFixed(3)}/s exceeds ${limits.maxApproachGrowth}`);
    if (pick.kind !== "ambient" && !selecting && !loose && result.onset > 1) defects.push("word-fitting action begins after the first second of the used interval");
    let ok = eventOnly ? result.shows && result.action : !defects.length && result.shows && result.action && !result.dark && result.physicsPlausible && result.identityStable && !result.artifacts && result.directionPlausible && !result.humanFaces && !result.readableText;
    let landing;
    if (ok && !eventOnly && open.contact !== null) {
      const crop = await landingCrops(file, shot.duration, { dir: evidence, contact: open.contact, point: open.contactPoint, inPoint, samples, runFn: runner });
      crops.push(crop);
      landing = surface?.spray ? { collar: false, objectPosition: "beside measured outward surface displacement", why: `surface centroid travels ${surface.drift.toFixed(3)} frame widths and expands ${surface.expansion.toFixed(3)}`, measured: true } : await reviewLanding(landingCheckPrompt({ sheets: relativeSheets, crop: { time: crop.time, sheets: crop.sheets.map((s) => path.relative(dir, s)), times: crop.frames.map((f) => f.time) } }), look, dir);
      if (landing.collar) {
        defects.push(`landing collar at ${crop.time}s: ${landing.why}; object position: ${landing.objectPosition}`);
        ok = false;
      }
    }
    let local;
    if (ok && !eventOnly) local = await (deps.localClipCheck || localClipCheck)(frames, { dir, runFn: runner, look, pick });
    const rejected = [!result.shows && "required subject absent", !result.action && "word-fitting action absent", result.dark && "unsafe association", !result.physicsPlausible && "implausible physics", !result.identityStable && "unstable identity", result.artifacts && "visual artifacts", !result.directionPlausible && "implausible direction", result.humanFaces && "human faces", result.readableText && "readable text"].filter(Boolean);
    const verdict = { ...result, defects, seen: open.seen, look: "pass", motion, frames, sheet, sheets, crops, landing, surface, local, ok: ok && (eventOnly || local?.ok === true), why: [result.why || (ok ? "word-fitting event inspected" : "subject, action or visual quality rejected"), ...rejected, ...defects, ...(local?.ok === false ? [local.why] : [])].join("; ") };
    writeJSON(path.join(evidence, "verdict.json"), verdict);
    return verdict;
  } catch (e) {
    const verdict = { ok: false, unavailable: true, look: "unavailable", why: `video verification unavailable after retry: ${String(e.message).split("\n")[0]}`, motion, evidence };
    writeJSON(path.join(evidence, "verdict.json"), verdict);
    return verdict;
  }
}

export function planShotBudget(pick, duration, settings = {}) {
  const models = shotModels(pick, settings);
  const initial = estimateClip({ ...models, imageRatio: settings.imageRatio, sfxSeconds: hasPhysicalSound(pick, settings) ? Math.max(1, duration) : 0 });
  if (settings.stillSource === "codex") { initial.credits -= initial.image + (initial.endImage || 0); initial.image = 0; delete initial.endImage; initial.dollars = r3(initial.credits * CREDIT_USD); }
  const retryModel = settings.retrySameModelFirst === false ? settings.retryVideoModel || models.videoModel : models.videoModel;
  const retrySeconds = Math.max(modelInfo(retryModel).duration[0], models.seconds);
  const retry = estimateClip({ seconds: retrySeconds, videoModel: retryModel }).video;
  return { ...initial, retry, reserve: initial.credits + initial.image + retry };
}

export function hasPhysicalSound(pick, settings = {}) {
  return !!(settings.sfx && pick.kind !== "ambient" && pick.sound && (pick.soundRole === "impact" || pick.soundRole === "movement"));
}

export async function makeRunwayBroll({ workDir, groups, duration, hook, cta, settings = {}, force = false, busy = [], tail = 1, footage, caption = {}, stillSource = "runway", deps = {} }) {
  const dir = ensureDir(path.join(workDir, "broll")), planPath = path.join(dir, "broll.json");
  const seconds = Math.max(2, Math.min(10, Math.round(settings.videoSeconds ?? 5)));
  const len = Math.max(1.2, Math.min(2.5, seconds, settings.duration ?? 2.4)), gap = settings.gap ?? 6;
  const max = brollCount(duration, { max: busy.length ? settings.maxWithGraphics ?? 2 : settings.max ?? 3, every: settings.every ?? 12 });
  if (!max) return [];
  const candidates = brollCandidates(groups, duration, { hook, cta, len: settings.rapidLists === false ? 1.2 : 0.8, busy, tail, clearStart: settings.clearStart ?? 0 });
  if (!candidates.length) return [];
  const timing = (p, c, onReject) => runwayTiming(p, c, groups, { len, until: Math.min(duration - tail, cta?.start ?? Infinity), busy, overrun: settings.overrun ?? 0, lead: settings.leadIn ?? 0, onReject });
  const key = `${PROMPT_VERSION}|${JSON.stringify({ candidates, groups, settings, hook, cta, duration, busy, tail, footage, caption, stillSource })}`;
  const previous = fs.existsSync(planPath) ? readJSON(planPath) : {};
  const reusable = (s) => /\.mp4$/i.test(s.file || "") && s.move === "none" && s.moves?.ok && s.moves.look === "pass" && !s.soundPending && fs.existsSync(s.file) && (!s.sfx || fs.existsSync(s.sfx));
  if (!force && previous.key === key && previous.promptVersion === PROMPT_VERSION && previous.complete && previous.shots?.every(reusable)) { writeBrollCredits(workDir, previous.shots); return previous.shots; }
  const has = deps.hasRunway || hasRunway, claude = deps.claudeText || claudeText, look = deps.claudeLook || claudeLook;
  const make = deps.makeClip || makeClip, animate = deps.animateStill || animateStill, sound = deps.makeSound || makeSound;
  const org = deps.organization || organization, runner = deps.runFn || run;
  if (!(deps.hasClaude || hasClaude)() || !settings.library && !has()) { warn("Runway b-roll needs Runway and Claude; skipped"); return []; }
  const cap = settings.maxCreditsPerReel ?? 300, hard = settings.hardCreditsPerReel ?? 450;
  if (!(cap >= 0) || !(hard >= cap)) throw new Error("Runway budgets require hardCreditsPerReel >= maxCreditsPerReel >= 0");
  const tasks = previous.tasks || [], items = [...(previous.usage || [])], shots = previous.key === key ? (previous.shots || []).filter(reusable) : [];
  const reservations = previous.reservations || {}, attempts = previous.key === key ? previous.attempts || {} : {};
  let picks = previous.key === key ? previous.picks : null, complete = false;
  const namespace = createHash("sha256").update(key).digest("hex").slice(0, 10);
  const save = () => {
    const temporary = `${planPath}.tmp`;
    writeJSON(temporary, { key, promptVersion: PROMPT_VERSION, stillSource, shots, usage: items, tasks, reservations, attempts, picks, complete });
    fs.renameSync(temporary, planPath);
  };
  const journal = { tasks, save };
  const merge = (lines = []) => { for (const line of lines) { const at = line.taskId ? items.findIndex((i) => i.taskId === line.taskId) : -1; if (at < 0) items.push(line); else items[at] = line; } save(); };
  const spent = () => items.filter((i) => !i.taskId || !tasks.some((t) => t.taskId === i.taskId)).reduce((sum, i) => sum + (i.credits || 0), 0) + tasks.reduce((sum, t) => sum + (t.credits ?? t.estimatedCredits ?? 0), 0);
  let balance = null, accountLimit = Infinity, balanceChecked = false;
  const checkBalance = async () => {
    if (balanceChecked) return;
    balanceChecked = true;
    try { balance = (await org()).creditBalance; } catch (e) { warn(`runway: balance unavailable (${e.message})`); }
    accountLimit = balance == null ? Infinity : spent() + Math.max(0, balance - (settings.keepCredits ?? 0));
  };
  const openReserve = (except) => Object.entries(reservations).filter(([id, r]) => id !== except && r.open).reduce((sum, [id, r]) => sum + Math.max(0, r.total - tasks.filter((t) => t.scope === id).reduce((n, t) => n + (t.credits ?? t.estimatedCredits ?? 0), 0)), 0);
  const io = { runFn: runner, fetchFn: deps.fetchFn, sleepFn: deps.sleepFn, journal };
  // The build after a --no-render pass regroups the caption lines; clips already paid for and approved for the same spoken words stay.
  if (!force && previous.key && previous.key !== key) {
    let oldGroups = [];
    try { oldGroups = JSON.parse(previous.key.slice(previous.key.indexOf("|") + 1)).groups || []; } catch {}
    for (const approved of (previous.shots || []).filter(reusable)) {
      if (shots.length >= max) break;
      const oldPick = (previous.picks || []).find((q) => q.line === approved.line) || { endsAt: approved.endsAt, endsBefore: approved.endsBefore };
      const match = approvedShotMatch({ ...approved, pick: oldPick }, oldGroups, groups);
      // The subject can now sit on a later line than the clip's first word.
      let pick, c, t;
      for (let line = match?.line; match && line <= Math.max(match.line, match.endsAt?.line ?? match.line) && !t; line++) {
        pick = { ...match, line }; c = candidates.find((c) => c.i === line); t = c && timing(pick, c);
      }
      if (!t || shots.some((s) => t.start < s.start + s.duration + gap && t.start + t.duration + gap > s.start)) continue;
      let kept = { ...approved, line: pick.line, start: r3(t.start), duration: r3(t.duration), text: c.text, endsAt: pick.endsAt, endsBefore: pick.endsBefore };
      if (Math.abs(t.duration - approved.duration) > 0.001) {
        try {
          if (!approved.full || !fs.existsSync(approved.full)) throw new Error("the full clip is missing");
          const keepDir = fs.mkdtempSync(path.join(dir, "keep-")), file = path.join(keepDir, "clip.mp4");
          fs.copyFileSync(approved.full, path.join(keepDir, "clip.full.mp4"));
          const cut = await trimRunwayClip(file, t.duration, { runFn: runner, dir: keepDir, timeline: approved.kind === "action" ? approved.sourceTimeline : null });
          const moves = await checkRunwayVideo({ file, shot: kept, pick: { ...pick, kind: approved.kind }, groups, dir, inPoint: cut.inPoint, threshold: settings.motionThreshold ?? 1, continuousMinMotion: settings.continuousMinMotion ?? 3, qcMeasurements: settings.qcMeasurements, loose: !!settings.looseAction, deps });
          if (!moves.ok) throw new Error(moves.why || "the new cut did not pass inspection");
          kept = { ...kept, file, full: cut.full, inPoint: cut.inPoint, moves };
        } catch (e) { warn(`b-roll: approved ${approved.shows || "moving"} clip could not fit the new words (${String(e.message).split("\n")[0]})`); continue; }
      }
      shots.push(kept);
      log(`b-roll: kept approved ${approved.shows || "moving"} clip at ${kept.start}s for ${kept.duration}s`);
    }
    save();
  }
  if (!picks) {
    try {
      const request = { candidates, transcript: groups.map((g) => g.text).join(" "), hook: hook?.text, count: max, spacing: gap, style: settings.style || "", recent: readRecent(), duration: len, world: settings.worldInPrompt ? settings.world || "" : "", ...(settings.pickGuidance ? { guidance: settings.pickGuidance } : {}) };
      const planned = deps.planPicks ? await deps.planPicks(request, dir) : firstJSON(await claude(runwayPicksPrompt(request), { timeoutMs: 240000 })).picks || [];
      const why = [];
      picks = validateBrollPicks(planned, candidates, groups, timing, settings, { onReject: (p, reason) => why.push(`line ${p.line}: ${reason}`) });
      // Greg 11-23: one rejected pick used to leave a reel with no B-roll. Ask once more, saying what failed.
      if (picks.length < max && why.length && !deps.planPicks) {
        try {
          const again = firstJSON(await claude(`${runwayPicksPrompt(request)}\n\nYour previous picks were rejected: ${why.join("; ")}. Each scene must literally name the spoken subject word of its line. Return ${max - picks.length} picks from other lines or with corrected scenes.`, { timeoutMs: 240000 })).picks || [];
          const more = validateBrollPicks(again.filter((p) => !picks.some((q) => q.line === p.line)), candidates, groups, timing, settings);
          picks = [...picks, ...more].slice(0, max);
          log(`b-roll: replanned after ${why.length} rejection${why.length === 1 ? "" : "s"}; ${more.length} more pick${more.length === 1 ? "" : "s"}`);
        } catch (e) { warn(`b-roll: replan failed (${String(e.message).split("\n")[0]})`); }
      }
      save();
    } catch (e) { warn(`b-roll: planning failed (${e.message})`); return shots; }
  }
  const placed = placePlannedBroll(picks, candidates, { gap, max, timing });
  let referenceImages;
  for (const [k, s] of placed.entries()) {
    const p = picks.find((p) => p.line === s.line), models = shotModels(p, settings), seed = shotSeed(workDir, s.line);
    const id = `${namespace}-${s.line}`, name = `broll-${k + 1}-${id}`, budget = planShotBudget(p, s.duration, { ...settings, stillSource });
    if (shots.some((shot) => shot.line === s.line || s.start < shot.start + shot.duration + gap && s.start + s.duration + gap > shot.start)) { if (reservations[id]) reservations[id].open = false; continue; }
    if (shots.length >= max) break;
    if (settings.library) {
      const reused = await findLibraryClip({ pick: p, shot: s, groups, workDir, dir, deps });
      if (reused) { shots.push(reused); if (reservations[id]) reservations[id].open = false; save(); continue; }
    }
    if (!has()) { warn("b-roll: no library fit and Runway key missing; keeping the speaker"); continue; }
    await checkBalance();
    if (!referenceImages && stillSource === "runway" && footage && (settings.imageModel || "gen4_image") === "nano_banana_2.1") {
      try {
        const reference = path.join(dir, "daylight-reference.jpg");
        await runner("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(placed[0]?.start ?? 0), "-i", footage, "-frames:v", "1", "-vf", "scale=360:-2", reference], { quiet: true });
        referenceImages = [{ uri: dataURI(reference, "image/jpeg"), tag: "daylightlook" }];
      } catch (e) { warn(`b-roll: daylight reference unavailable (${e.message}); keeping the speaker`); continue; }
    }
    const state = attempts[id] ||= { stillAttempt: 0, videoAttempt: 0 };
    if (state.clip && previous.shots?.some((shot) => shot.line === s.line && !reusable(shot))) { state.done = false; reservations[id] = { ...reservations[id], open: true }; }
    const shotIO = { ...io, journal: { ...journal, scope: id } };
    const reservation = reservations[id];
    if (!reservation?.open) {
      if (attempts[id]?.done) continue;
      if (spent() + openReserve() + budget.reserve > Math.min(cap, accountLimit)) { warn(`b-roll: ${p.shows} skipped; complete shot reserve ${budget.reserve} exceeds working budget`); continue; }
      reservations[id] = { total: budget.reserve, spentAtStart: spent(), open: true }; save();
    }
    const beforeBuy = (kind, pending = [], retry = false) => {
      const pendingCost = pending.filter((i) => !i.taskId && !items.includes(i)).reduce((sum, i) => sum + (i.credits || 0), 0);
      const cost = kind === "image" || kind === "endImage" ? budget.image : kind === "sound" ? budget.sound || 0 : state.videoAttempt ? estimateClip({ seconds: state.retrySeconds, videoModel: state.retryModel }).video : budget.video;
      if (spent() + pendingCost + openReserve(id) + cost > Math.min(retry ? hard : cap, accountLimit)) throw Object.assign(new Error("per-reel or account budget exhausted"), { code: "BUDGET" });
    };
    const check = async (png, context = {}) => {
      try {
        const previewDir = fs.mkdtempSync(path.join(dir, "still-check-"));
        const previews = await (deps.phonePreviews || phonePreviews)(png, s, groups, { dir: previewDir, caption, runFn: runner });
        const open = await lookJSON(stillOpenPrompt(path.relative(dir, png)), hasSeen, look, dir);
        state.seen = open.seen;
        const prompt = stillCheckPrompt({ file: path.relative(dir, png), seen: open.seen, pick: p, shot: s, groups }) + `\nPhone previews: ${previews.map((v) => JSON.stringify(path.relative(dir, v.file))).join(", ")}.` + (context.end ? `\nCompare the same subject, camera, daylight and ground plane with ${JSON.stringify(path.relative(dir, context.first))}; this is the ending state ${p.endScene}.` : "");
        const result = await lookJSON(prompt, hasBools(["shows", "dark", "detailReadable", "actionAreaVisible", "captionOcclusion", "subjectLarge"]), look, dir);
        const ok = result.shows && !result.dark && result.detailReadable && result.actionAreaVisible && !result.captionOcclusion && result.subjectLarge;
        writeJSON(path.join(previewDir, "verdict.json"), { ...result, ok, previews });
        state.stillCheck = { ...result, ok }; save();
        return { ok, why: result.why || "subject framing or caption clearance failed" };
      } catch (e) { return { ok: false, unavailable: true, why: "still check unavailable after retry" }; }
    };
    let clip;
    try {
      // The first retry repairs the still; generation recovery reuses journalled tasks.
      clip = state.clip;
      for (; !clip && state.stillAttempt < 2; state.stillAttempt++) {
        save();
        try {
          const correction = state.stillAttempt ? ` Compose a closer, clearly recognizable ${p.shows} above the caption area. Preserve its natural anatomy, shape and surface.` : "";
          const scene = fitPrompt(`${state.stillPolicy?.remedy === "soften" ? "A calm, harmless scene in natural daylight. " : ""}${stillPrompt(p)}${referenceImages ? " Use @daylightlook as a colour and light reference only, not content." : ""}${correction}`);
          clip = await make({ scene, referenceImages, ...(deps.drawStill ? { drawStill: (args) => deps.drawStill({ ...args, pick: p, reason: state.stillCheck?.why, attempt: state.stillAttempt }) } : {}), endScene: models.lastFrame ? stillPrompt({ scene: p.endScene }) : undefined, motion: videoMotion(p), dir, name: `${name}-still${state.stillAttempt}`, ...models, seed, imageRatio: settings.imageRatio, ...shotIO, check, beforeBuy: (kind, pending) => beforeBuy(kind, pending, state.stillAttempt > 0) });
          merge(clip.items); state.clip = clip; save(); break;
        } catch (e) {
          merge(e.items);
          if (e.code === "CHECK" && state.stillAttempt === 0 && (stillSource === "codex" || !state.stillCheck?.dark)) continue;
          if (e.kind === "image" && e.policy?.retry && state.stillAttempt === 0) {
            state.stillPolicy = e.policy;
            if (e.policy.delayMs) await (deps.sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms))))(e.policy.delayMs);
            continue;
          }
          if (e.kind === "video" && e.policy?.retry && e.png) { clip = { png: e.png, last: e.last, failure: e.message, policy: e.policy }; state.clip = clip; save(); break; }
          throw e;
        }
      }
      if (!clip) throw new Error("still rejected twice");
      if (state.pendingVideo) {
        const result = await animate({ ...state.pendingVideo, ...shotIO, beforeBuy: (kind, pending) => beforeBuy(kind, pending, true) });
        merge(result.items); clip = { ...result, png: clip.png, videoModel: state.retryModel };
        state.clip = clip; delete state.pendingVideo; save();
      }
      for (; state.videoAttempt < (settings.retrySameModelFirst === false ? 2 : 3);) {
        save();
        let moves = { ok: false, why: clip.failure || "video missing", policy: clip.policy };
        // A look can ask for the jump check (broll.jumpCheck): a fresh download is cut to its longest stretch with no
        // hard jump, or refused when that stretch cannot hold the shot.
        let jumped = null;
        if (clip.mp4 && settings.jumpCheck && !fs.existsSync(clip.mp4.replace(/\.mp4$/i, ".full.mp4"))) {
          const cut = await (deps.cutAtJumps || cutAtJumps)(clip.mp4, s.duration, { runFn: runner, ...(typeof settings.jumpCheck === "number" ? { threshold: settings.jumpCheck } : {}) });
          if (cut.jumps.length) log(`${path.basename(clip.mp4)}: hard jump at ${cut.jumps.map((j) => `${j.time}s`).join(", ")}; ${cut.short ? `the longest clean stretch is ${r3(cut.to - cut.from)}s, short of the ${s.duration}s shot` : `kept the clean ${cut.from}s to ${cut.to}s`}`);
          if (cut.short) jumped = `hard jump inside the clip at ${cut.jumps.map((j) => `${j.time}s`).join(", ")}: no clean stretch of ${s.duration}s is left`;
        }
        if (jumped) moves = { ok: false, look: "pass", defects: [jumped], correction: "", why: jumped };
        else if (clip.mp4) {
          const fullFile = clip.mp4.replace(/\.mp4$/i, ".full.mp4");
          const full = fs.existsSync(fullFile) ? fullFile : clip.mp4;
          const probe = await runner("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", full], { capture: true });
          const clipDuration = Number(probe.out?.trim());
          clip.sourceDuration = clipDuration;
          if (!(clipDuration > 0)) throw Object.assign(new Error("clip duration unavailable"), { code: "LOCAL_PROCESS" });
          const inspected = await checkRunwayVideo({ file: full, shot: { ...s, duration: clipDuration }, pick: { ...p, kind: models.kind }, groups, dir, selecting: true, threshold: settings.motionThreshold ?? 1, continuousMinMotion: settings.continuousMinMotion ?? 3, qcMeasurements: settings.qcMeasurements, loose: !!settings.looseAction, deps });
          if (inspected.unavailable) { state.review = inspected; throw Object.assign(new Error(inspected.why), { code: "CHECK_UNAVAILABLE" }); }
          moves = inspected;
          if (inspected.ok) {
            clip.sourceTimeline = { eventType: inspected.eventType, onset: inspected.onset, contact: inspected.contact, completion: inspected.completion };
            const timeline = models.kind === "action" ? inspected : null;
            try {
              Object.assign(clip, await trimRunwayClip(clip.mp4, s.duration, { runFn: runner, dir, timeline }));
              moves = await checkRunwayVideo({ file: clip.mp4, shot: s, pick: { ...p, kind: models.kind }, groups, dir, inPoint: clip.inPoint, threshold: settings.motionThreshold ?? 1, continuousMinMotion: settings.continuousMinMotion ?? 3, qcMeasurements: settings.qcMeasurements, loose: !!settings.looseAction, deps });
            } catch (e) { moves = { ok: false, unavailable: e.code !== "EVENT_WINDOW", why: `local selection unavailable: ${e.message}` }; }
          }
        }
        state.review = moves; save();
        if (moves.unavailable) throw Object.assign(new Error(moves.why), { code: "CHECK_UNAVAILABLE" });
        if (moves.ok) {
          let sfx, sfxMix;
          if (hasPhysicalSound(p, settings)) {
            try {
              const result = await sound({ file: clip.mp4, out: path.join(dir, `${name}.sfx.wav`), sound: p.sound, seconds: Math.max(1, s.duration), seed, ...shotIO, beforeBuy: (kind, pending) => beforeBuy(kind, pending, state.videoAttempt > 0) });
              merge(result.items);
              sfxMix = await (deps.verifySound || verifySound)(result.sfx, footage, s, moves, groups, { dir: fs.mkdtempSync(path.join(dir, "sound-check-")), runFn: runner, underDb: settings.sfxUnderSpeechDb ?? 12, impact: p.soundRole === "impact" });
              state.soundPending = false;
              if (sfxMix.ok) sfx = result.sfx;
              else warn(`b-roll: sound dropped (${sfxMix.why})`);
            } catch (e) { merge(e.items); state.soundPending = ["TASK_PENDING", "UNKNOWN_SUBMISSION", "OUTPUT_UNAVAILABLE", "LOCAL_PROCESS"].includes(e.code); warn(`b-roll: sound dropped (${e.message})`); }
          }
          shots.push({ ...s, kind: models.kind, seed: state.seed ?? seed, stillSource, imageModel: stillSource === "codex" ? "codex" : models.imageModel, videoModel: clip.videoModel || models.videoModel, file: clip.mp4, full: clip.full, original: clip.original, inPoint: clip.inPoint, still: clip.png, video: true, move: "none", motion: state.motion || videoMotion(p), scene: p.scene, action: p.action || "the subject moves", check: state.stillAttempt ? "retry-pass" : "pass", seen: state.seen, moves, sourceTimeline: clip.sourceTimeline, endsAt: p.endsAt, endsBefore: p.endsBefore, ...(p.endScene ? { endScene: p.endScene } : {}), ...(p.sound ? { sound: p.sound, soundRole: p.soundRole } : {}), ...(clip.last ? { last: clip.last } : {}), ...(state.soundPending ? { soundPending: true } : {}), ...(sfx ? { sfx, sfxMix } : {}) });
          if (settings.library) {
            try {
              const licence = { provider: "runway", taskIds: tasks.filter((t) => t.scope === id).map((t) => t.taskId).filter(Boolean) };
              const accepted = shots.at(-1);
              accepted.licence = licence;
              const saved = saveLibraryClip({ shot: accepted, pick: p, workDir, source: "runway", licence, duration: clip.sourceDuration, env: deps.env, now: (deps.now || Date.now)() });
              if (saved) accepted.libraryId = saved.id;
            } catch { warn("b-roll: approved Runway clip could not be saved to the library"); }
          }
          state.done = true; save(); break;
        }
        if (moves.dark || moves.humanFaces || moves.readableText || moves.local?.ok === false || state.videoAttempt >= (settings.retrySameModelFirst === false ? 1 : 2)) break;
        const retryIndex = state.videoAttempt + 1;
        state.retryModel = settings.retrySameModelFirst !== false && retryIndex === 1 ? models.videoModel : settings.retryVideoModel || models.videoModel;
        const info = modelInfo(state.retryModel, "video");
        state.retrySeconds = Math.max(info.duration[0], Math.min(info.duration[1], models.seconds));
        state.seed = (seed + retryIndex) >>> 0;
        const policy = moves.policy || failurePolicy("");
        if (policy.remedy === "soften" && state.safetyOutputRetries) break;
        if (policy.remedy === "soften") state.safetyOutputRetries = 1;
        if (policy.delayMs) await (deps.sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms))))(policy.delayMs);
        // A generation that failed with no video retries as planned; an inspected clip retries only with a named repair.
        const repair = clip.mp4 ? retryRepair(p, moves) : "";
        if (repair === null) { warn(`b-roll: ${p.shows} not retried: the check named no failure a new prompt could repair (${String(moves.why || "").slice(0, 160)})`); break; }
        state.motion = videoMotion(p, { retry: true, repair, soften: policy.remedy === "soften" });
        // Each retry has its own file and seed. Never overwrite a rejected original.
        state.videoAttempt = retryIndex;
        save();
        state.pendingVideo = { png: clip.png, mp4: path.join(dir, `${name}-retry${retryIndex}.mp4`), last: clip.last, motion: state.motion, seed: state.seed, seconds: state.retrySeconds, videoModel: state.retryModel, audio: false };
        save();
        try {
          const result = await animate({ ...state.pendingVideo, ...shotIO, beforeBuy: (kind, pending) => beforeBuy(kind, pending, true) });
          merge(result.items); clip = { ...result, png: clip.png, videoModel: state.retryModel };
          state.clip = clip; delete state.pendingVideo; save();
        } catch (e) {
          merge(e.items);
          if (!e.policy?.retry) throw e;
          clip = { png: clip.png, last: clip.last, failure: e.message, policy: e.policy };
          state.clip = clip; delete state.pendingVideo; save();
        }
      }
      state.done = !state.soundPending;
      reservations[id].open = !!state.soundPending;
    } catch (e) {
      const held = ["TASK_PENDING", "UNKNOWN_SUBMISSION", "CHECK_UNAVAILABLE", "OUTPUT_UNAVAILABLE", "LOCAL_PROCESS"].includes(e.code) || tasks.some((t) => t.scope === id && ["pending", "unknown", "submitted", "submitting"].includes(t.state));
      state.error = e.message; state.done = !held;
      reservations[id].open = held;
      warn(`b-roll: ${p.shows} ${held ? "held" : "dropped"} (${e.message})`);
    }
    save();
  }
  complete = !Object.values(reservations).some((r) => r.open); save();
  let after = null;
  if (balanceChecked) try { after = (await org()).creditBalance; } catch {}
  const newItems = items.filter((i) => i.taskId || !(previous.usage || []).includes(i));
  try { (deps.recordUsage || recordUsage)({ reel: path.basename(workDir), items: newItems, balance: after }); } catch (e) { warn(`usage ledger: ${e.message}`); }
  fs.writeFileSync(path.join(workDir, "runway usage.txt"), reelUsageNote(items, { balance: after }));
  writeBrollCredits(workDir, shots);
  if (shots.length) rememberScenes(shots.map((s) => s.scene), undefined, 24, workDir);
  log(`b-roll: ${shots.length} accepted Runway clips, ${spent()} credits`);
  return shots.sort((a, b) => a.start - b.start);
}

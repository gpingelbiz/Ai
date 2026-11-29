import fs from "node:fs";
import path from "node:path";
import { claudeText, firstJSON, hasClaude } from "./claude.mjs";
import { log, warn, readJSON, writeJSON, ensureDir, run, r3 } from "./util.mjs";

/**
 * Structure for a whole YouTube video: the promise, the chapters, the re-hooks, and the packaging copy. Claude
 * reads the sentence-timed transcript once. Rules from YouTube and the retention research (docs/long-form-youtube.md):
 * chapters start at 0:00, at least 3, at least 10 s each; re-hooks near 3:00 and 6:00 and every 2-3 min after.
 */

export function sentenceLines(groups) {
  // Caption groups are 2-4 word phrases; join them into sentences for the prompt, keeping the start time.
  const out = [];
  let cur = null;
  for (const g of groups) {
    if (!cur) cur = { start: g.start, text: g.text, lines: [out.length ? g.i ?? 0 : 0] };
    else cur.text += " " + g.text;
    if (/[.!?]$/.test(g.text.trim()) || cur.text.length > 160) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.map((s, i) => ({ i, start: r3(s.start), text: s.text.replace(/\s+/g, " ").trim() }));
}

/**
 * The three title + thumbnail pairs for YouTube's A/B test (up to 3 options, judged by watch time share). Each title has
 * its own job (lanes 02 and 08, 2026-11-29: YouTube's searchable versus intriguing split is real, "titles need a number"
 * is opinion) and each thumbnail its own concept from real frames (lane 03): the speaker answering, the sales problem on
 * screen, the fix. Pair 1 goes first because YouTube keeps the first option when a test has no clear winner.
 */
export const PACKAGE_JOBS = Object.freeze([
  Object.freeze({ job: "answer", concept: "answer", title: "answers a question a coach has", thumb: "the speaker answering it" }),
  Object.freeze({ job: "problem", concept: "problem", title: "names a problem a coach recognizes", thumb: "the sales problem on screen" }),
  Object.freeze({ job: "now", concept: "fix", title: "gives a reason to watch now", thumb: "the fix" }),
]);

/** Saved structures from before the pairs (titles only) are asked again once, so every package has its three jobs. */
export const STRUCTURE_VERSION = 2;

const GREG_HANDLE = "@officialgregpingel";

export function structurePrompt({ sentences, duration, handle = "", voice = "" }) {
  const mins = Math.round(duration / 60);
  return [
    "You are the editor and packager of one long-form YouTube video (a talking-head lesson). Reply with JSON only; use no tools.",
    `The video is ${mins} minutes. Use only what the speaker says; never invent claims, numbers or names.`,
    "",
    "Return:",
    '- promise: the on-screen hook for the first 3 seconds, 4-8 words, the key phrase in *asterisks*, true to the opening.',
    `- chapters: 3 to ${Math.max(3, Math.min(12, Math.round(duration / 120)))} chapters that follow the real topic changes. Each {sentence: <index where it starts>, title: 2-6 words, keyworded, plain language}. The first chapter starts at sentence 0. Chapters are at least 40 seconds apart.`,
    "- rehooks: 2 to 5 moments where the speaker opens a new problem or stake, near minute 3 and minute 6 and then every 2-3 minutes: {sentence, text: the line as a 4-8 word on-screen callout with the key phrase in *asterisks*}.",
    "- packages: exactly 3 title + thumbnail pairs for YouTube's A/B test, in this order, each with a different job:",
    '  1. job "answer": the title answers a question a coach already has, in the words they would type into search.',
    '  2. job "problem": the title names a problem a coach recognizes in their own sales, the kind they would stop for on the home page.',
    '  3. job "now": the title gives a reason to watch this now: what they can do right after, or what it costs them to wait (no fake urgency).',
    "  Each pair: {job, title: at most 70 characters, plain words, key words first, a promise the video delivers; why: one line on why the right coach clicks; proof: the index of the sentence where the video delivers that promise; thumb: {words: 1 to 3 words for the thumbnail that tell the same story as the title from the picture's side (answer: the answer in short, what the coach needs to hear; problem: the problem the way a coach would say it about their own sales; now: the fix as a short command), in the speaker's own words where you can, never the title repeated word for word, and never a word a viewer could not tie to the title at a glance; short: the same idea in 1 or 2 words; gold: the one word of those to color; sentence: the index of the moment to take the picture from (answer: the speaker answering the question on camera; problem: where the speaker names the problem; now: where the speaker gives the fix)}}.",
    "  The three titles must say clearly different things, and so must the three thumbnails. Never a dash of any kind, an income or money result, a number the speaker did not say, or a promise the video does not keep.",
    "- opening: the index of the sentence in the first 30 seconds that confirms what the titles promise.",
    "- description: 1-2 lines in the speaker's voice that say what the viewer gets (no links, no hashtags; the chapters are added after).",
    "- hashtags: 3.",
    "- pinned: one line for a pinned comment that asks the question the video raises.",
    String(handle).toLowerCase() === GREG_HANDLE ? "Never use the word AI in a title or a thumbnail, and never: unlock, game changer, elevate, leverage, 10x, grind, hack, autopilot, effortless, done for you, transform, journey, A to Z, runs without you, 3 to 5x." : "",
    voice ? `\nVoice:\n${voice.trim()}` : "",
    handle ? `\nThe speaker's handle: ${handle}` : "",
    "",
    "Sentences with start times (index: time text):",
    ...sentences.map((s) => `${s.i}: ${s.start.toFixed(1)}s ${s.text}`),
    "",
    'Reply: {"promise":"...","chapters":[{"sentence":0,"title":"..."}],"rehooks":[{"sentence":12,"text":"..."}],"packages":[{"job":"answer","title":"...","why":"...","proof":4,"thumb":{"words":"...","short":"...","gold":"...","sentence":4}},{"job":"problem",...},{"job":"now",...}],"opening":1,"description":"...","hashtags":["#a","#b","#c"],"pinned":"..."}',
  ].join("\n");
}

const clean = (s, max) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** Apply YouTube's chapter rules and keep the rest tidy. Returns null when the reply is unusable. */
export function normalizeStructure(raw, sentences, duration, { minChapter = 10, minGapChapters = 40, endSafe = 20 } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const at = (i) => sentences[Number(i)]?.start;
  let chapters = (Array.isArray(raw.chapters) ? raw.chapters : [])
    .map((c) => ({ start: at(c.sentence), title: clean(c.title, 48) }))
    .filter((c) => Number.isFinite(c.start) && c.title)
    .sort((a, b) => a.start - b.start);
  // YouTube needs the first chapter at 0:00. A first topic inside the opening gap is the opening and moves to 0:00;
  // a first topic further in keeps its own time and the opening gets a chapter of its own (2026-11-29: forcing a
  // later topic to 0:00 put its title on the opening).
  if (chapters.length && chapters[0].start <= Math.max(minChapter, minGapChapters)) chapters[0].start = 0;
  else if (chapters.length) chapters.unshift({ start: 0, title: clean(String(raw.promise || "").replace(/\*/g, ""), 48) || "Start here" });
  const kept = [];
  for (const c of chapters) {
    const prev = kept[kept.length - 1];
    if (prev && c.start - prev.start < Math.max(minChapter, minGapChapters)) continue;
    if (duration - c.start < minChapter) continue;
    kept.push({ start: r3(c.start), title: c.title });
  }
  chapters = kept.length >= 3 ? kept : [];
  const rehooks = (Array.isArray(raw.rehooks) ? raw.rehooks : [])
    .map((h) => ({ start: at(h.sentence), text: clean(h.text, 60) }))
    .filter((h) => Number.isFinite(h.start) && h.text && h.start > 45 && h.start < duration - endSafe)
    .sort((a, b) => a.start - b.start)
    .filter((h, i, arr) => !i || h.start - arr[i - 1].start >= 90)
    .slice(0, 5)
    .map((h) => ({ ...h, start: r3(h.start) }));
  const packages = normalizePackages(raw.packages, sentences);
  return {
    promise: clean(raw.promise, 60),
    chapters,
    rehooks,
    packages,
    titles: packages.length ? packages.map((p) => p.title) : (Array.isArray(raw.titles) ? raw.titles : []).map((t) => clean(t, 100)).filter(Boolean).slice(0, 3),
    opening: Number.isFinite(at(raw.opening)) ? r3(at(raw.opening)) : null,
    description: clean(raw.description, 400),
    hashtags: (Array.isArray(raw.hashtags) ? raw.hashtags : []).map((h) => (String(h).startsWith("#") ? String(h) : `#${h}`).replace(/\s+/g, "")).slice(0, 3),
    pinned: clean(raw.pinned, 200),
  };
}

/** Thumbnail words: the speaker's own, at most `max`, letters, digits and apostrophes only. */
export function thumbWords(text, max = 3) {
  const words = String(text ?? "").replace(/\*/g, "").replace(/[^\p{L}\p{N}'’\s]/gu, " ").split(/\s+/).filter(Boolean);
  return words.length <= max ? words : null;
}

/**
 * The three pairs in job order (answer, problem, now). A reply that skips a job or leaves its job off fills it from
 * the unused packages in order. Thumbnail words over 3 fall back to the short form, then to none.
 */
export function normalizePackages(raw, sentences) {
  const at = (i) => { const t = sentences[Number(i)]?.start; return Number.isFinite(t) ? r3(t) : null; };
  const list = (Array.isArray(raw) ? raw : []).filter((p) => p && typeof p === "object" && clean(p.title, 100));
  const used = new Set();
  const out = [];
  for (const spec of PACKAGE_JOBS) {
    let i = list.findIndex((p, k) => !used.has(k) && String(p.job || "").toLowerCase() === spec.job);
    if (i < 0) i = list.findIndex((p, k) => !used.has(k) && !PACKAGE_JOBS.some((j) => j.job === String(p.job || "").toLowerCase()));
    if (i < 0) continue;
    used.add(i);
    const p = list[i], th = p.thumb && typeof p.thumb === "object" ? p.thumb : {};
    const words = thumbWords(th.words) || thumbWords(th.short, 2) || [];
    const short = thumbWords(th.short, 2) || [];
    const goldWord = String(th.gold || "").replace(/[^\p{L}\p{N}'’]/gu, "").toLowerCase();
    const gold = words.find((w) => w.toLowerCase() === goldWord) || words.at(-1) || "";
    out.push({ job: spec.job, concept: spec.concept, title: clean(p.title, 100), why: clean(p.why, 160), proof: at(p.proof), proofText: clean(sentences[Number(p.proof)]?.text, 160), thumb: { words, short, gold, at: at(th.sentence) } });
  }
  return out;
}

export async function makeStructure({ workDir, groups, duration, handle = "", voice = "", force = false, endSafe = 20 }) {
  const planPath = path.join(workDir, "structure.json");
  const sentences = sentenceLines(groups);
  const key = sentences.map((s) => `${s.start}:${s.text}`).join("|");
  if (!force && fs.existsSync(planPath)) {
    const saved = readJSON(planPath);
    if (saved.key === key && saved.structure && saved.version === STRUCTURE_VERSION) { log(`structure: reusing ${saved.structure.chapters.length} chapters from ${planPath}`); return saved.structure; }
    if (saved.key === key && saved.structure) log("structure: the saved one has no title + thumbnail pairs; asking again");
  }
  if (!hasClaude()) { warn("the structure (chapters, titles) needs the Claude Code CLI; skipped"); return null; }
  try {
    log("structure: Claude is reading the whole video for chapters, re-hooks and titles…");
    const reply = await claudeText(structurePrompt({ sentences, duration, handle, voice }), { timeoutMs: 300000 });
    const structure = normalizeStructure(firstJSON(reply), sentences, duration, { endSafe });
    if (!structure) throw new Error("unusable reply");
    writeJSON(planPath, { version: STRUCTURE_VERSION, key, structure });
    log(`structure: ${structure.chapters.length} chapters, ${structure.rehooks.length} re-hooks, ${structure.packages.length} title + thumbnail pairs${structure.chapters.map((c) => `\n  ${fmt(c.start)} ${c.title}`).join("")}`);
    return structure;
  } catch (e) {
    warn(`structure: ${String(e.message).split("\n")[0]}; no chapters this time`);
    return null;
  }
}

export const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The description block YouTube reads chapters from: 0:00 first, one per line. */
export function descriptionText(structure, { duration, booking = "" } = {}) {
  const lines = [];
  if (structure.description) lines.push(structure.description, "");
  if (booking) lines.push(booking, "");
  const chapters = validChapters(structure.chapters, duration).chapters;
  if (chapters.length) {
    lines.push("Chapters");
    for (const c of chapters) lines.push(`${fmt(c.start)} ${c.title}`);
    lines.push("");
  }
  if (structure.hashtags.length) lines.push(structure.hashtags.join(" "));
  return lines.join("\n").trim() + "\n";
}

/** SRT from the cut words: one cue per caption line (2-4 words), times already in the finished video. */
export function srtText(groups) {
  const ts = (t) => {
    const ms = Math.round(t * 1000);
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000), f = ms % 1000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(f).padStart(3, "0")}`;
  };
  // Merge caption lines into readable cues of up to ~8 words / 4 s.
  const cues = [];
  let cur = null;
  for (const g of groups) {
    if (cur && (cur.words + g.words.length > 8 || g.end - cur.start > 4 || g.start - cur.end > 0.7)) { cues.push(cur); cur = null; }
    if (!cur) cur = { start: g.start, end: g.end, text: g.text, words: g.words.length };
    else { cur.end = g.end; cur.text += " " + g.text; cur.words += g.words.length; }
  }
  if (cur) cues.push(cur);
  return cues.map((c, i) => `${i + 1}\n${ts(c.start)} --> ${ts(c.end)}\n${c.text}\n`).join("\n") + "\n";
}

/**
 * Caption groups for the CC track straight from the spoken words, punctuation kept (the burned-in caption grouper
 * strips it): up to `per` words, a new group after a pause over `maxGap` s or a sentence end.
 */
export function srtGroups(words, { per = 4, maxGap = 0.7 } = {}) {
  const groups = [];
  let cur = null;
  for (const w of words || []) {
    const text = String(w?.text ?? "").trim();
    if (!text || !Number.isFinite(+w.start)) continue;
    const start = +w.start, end = Number.isFinite(+w.end) && +w.end > start ? +w.end : start + 0.3;
    if (cur && (cur.words.length >= per || start - cur.end > maxGap || /[.?!]["”')]*$/.test(cur.words.at(-1)))) { groups.push(cur); cur = null; }
    if (!cur) cur = { start, end, words: [] };
    cur.words.push(text); cur.end = end;
  }
  if (cur) groups.push(cur);
  return groups.map((g) => ({ start: r3(g.start), end: r3(g.end), text: g.words.join(" "), words: g.words }));
}

/** Problems YouTube or a viewer would hit in an SRT's cues: empty text, backwards or overlapping times, past the end. */
export function srtProblems(srt, duration) {
  const cues = String(srt).trim().split(/\n\s*\n/).filter(Boolean);
  const sec = (t) => { const m = /(\d+):(\d+):(\d+),(\d+)/.exec(t); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000 : NaN; };
  const out = [];
  let prevEnd = -Infinity;
  cues.forEach((cue, i) => {
    const [, times = "", ...text] = cue.split("\n");
    const [a, b] = times.split(" --> ").map(sec);
    if (!text.join(" ").trim()) out.push(`cue ${i + 1} has no words`);
    if (!(b > a)) out.push(`cue ${i + 1} ends before it starts`);
    if (a < prevEnd - 0.001) out.push(`cue ${i + 1} overlaps the one before`);
    if (Number.isFinite(duration) && b > duration + 0.5) out.push(`cue ${i + 1} runs past the end of the video`);
    prevEnd = b;
  });
  if (!cues.length) out.push("no captions");
  return out;
}

/** auto-editor's v3 timeline (Unlicense): the kept segments of the source, so Resolve or Premiere can take over. */
export function v3Timeline(segments, { source, fps = 30, width = 1920, height = 1080, sampleRate = 48000 }) {
  let at = 0;
  const clips = segments.map((s) => {
    const dur = Math.round((s.end - s.start) * fps);
    const c = { src: source, start: Math.round(at), dur, offset: Math.round(s.start * fps), stream: 0, speed: 1 };
    at += dur;
    return c;
  });
  return { version: "3", timebase: `${fps}/1`, background: "#000000", resolution: [width, height], samplerate: sampleRate, layout: "default", v: [clips.map((c) => ({ ...c, name: "video" }))], a: [clips.map((c) => ({ ...c, name: "audio", volume: 1 }))] };
}

/** Three clean best frames at 1920x1080 for the thumbnail (face big, mouth not mid-word), from the finished video. */
export async function thumbnailFrames(video, duration, outDir, { count = 3, personBinary } = {}) {
  const bin = personBinary ? await personBinary() : null;
  ensureDir(outDir);
  const times = [];
  for (let t = 1; t < duration - 1; t += Math.max(2, duration / 40)) times.push(+t.toFixed(2));
  let picks = times.slice(0, count);
  if (bin) {
    try {
      const { out } = await run(bin, [video, ...times.map(String), "--out", path.join(outDir, "person.png"), "--frame", path.join(outDir, "frame.png")], { capture: true });
      const j = JSON.parse(out.slice(out.indexOf("{")));
      const scored = [...(j.frames || [])].sort((a, b) => b.score - a.score);
      picks = [];
      for (const f of scored) { if (picks.every((p) => Math.abs(p - f.t) > 20)) picks.push(f.t); if (picks.length >= count) break; }
      for (const f of ["person.png", "frame.png"]) fs.rmSync(path.join(outDir, f), { force: true });
    } catch {}
  }
  const files = [];
  for (let k = 0; k < picks.length; k++) {
    const png = path.join(outDir, `Thumbnail ${k + 1}.png`);
    await run("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(picks[k]), "-i", video, "-frames:v", "1", "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080", png], { quiet: true });
    files.push(png);
  }
  return files;
}

/**
 * YouTube's chapter rules checked against the finished cut (saved, hand-edited or recut structures included): the first
 * at 0:00, ascending, at least 3, each at least `min` seconds long, none starting past the end. Returns the chapters
 * YouTube will accept, or none, and why.
 */
export function validChapters(chapters, duration, { min = 10 } = {}) {
  const list = (Array.isArray(chapters) ? chapters : []).filter((c) => Number.isFinite(+c?.start) && String(c?.title || "").trim());
  const why = (reason) => ({ chapters: [], reason });
  if (list.length < 3) return why(list.length ? `only ${list.length} chapter${list.length === 1 ? "" : "s"} (YouTube needs 3)` : "no chapters");
  if (+list[0].start !== 0) return why("the first chapter is not at 0:00");
  for (let i = 0; i < list.length; i++) {
    const end = i + 1 < list.length ? +list[i + 1].start : duration;
    if (!Number.isFinite(end)) return why("the video length is unknown");
    if (end - +list[i].start < min) return why(`chapter ${i + 1} "${list[i].title}" is under ${min} s`);
  }
  return { chapters: list, reason: "" };
}

/** YouTube shows end screens only on videos of at least 25 s. */
export const END_SCREEN_MIN = 25;

/**
 * The next lesson for the end screen: a YouTube link or 11-character video ID, or a title until it is up. Anything
 * else (empty, a link to another site) is no next lesson.
 */
export function parseNextLesson(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const id = /^[A-Za-z0-9_-]{11}$/.test(text) ? text : (/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/|embed\/))([A-Za-z0-9_-]{11})/.exec(text) || [])[1];
  if (id) return { id, url: `https://www.youtube.com/watch?v=${id}` };
  if (/^https?:\/\//i.test(text) || /[<>]/.test(text)) return null;
  return { title: text.replace(/\s+/g, " ").slice(0, 100) };
}

/**
 * End-screen plan: the last 20 s stay clean; the next lesson when there is one (else YouTube's best for the viewer)
 * plus subscribe. A video under 25 s gets none.
 */
export function endScreenPlan(duration, { seconds = 20, next = null } = {}) {
  if (!(duration >= END_SCREEN_MIN)) return { start: null, end: r3(duration || 0), elements: [], next: null, note: `No end screen: YouTube needs a video of at least ${END_SCREEN_MIN} s.` };
  const start = r3(Math.max(0, duration - seconds));
  const lesson = next && (next.id || next.title) ? next : null;
  const video = lesson ? { type: "video", source: "specific", ...(lesson.id ? { videoId: lesson.id, url: lesson.url } : { title: lesson.title }), position: "right" } : { type: "video", source: "best_for_viewer", position: "right" };
  const how = lesson
    ? `Set in YouTube Studio: End screen -> start at the time above -> Video -> Choose specific video: ${lesson.url || `"${lesson.title}" (pick it once it is up)`}.`
    : "Set in YouTube Studio: End screen -> start at the time above -> Video -> Best for viewer (no next lesson named; give one with --next).";
  return { start, end: r3(duration), elements: [video, { type: "subscribe", position: "left" }], next: lesson, note: `${how} The video keeps the last ${seconds} s free of overlays.` };
}

// Best-take picking across clips. Ported in approach from the best-take method in `shared/scripts/takes.py` of
// yerinsabraham/video-edit-skill (Apache-2.0), rewritten in JavaScript against this editor's own data shapes
// (word objects, clip places, the retake cutter's drop reasons). See src/VIDEO-EDIT-SKILL-LICENSE.md.
import fs from "node:fs";
import path from "node:path";
import { repeatedTake, placeGroups, keptRanges, sourceWords, rangesFor, midWord, token, fillers, planStitch as legacyPlanStitch } from "./stitch-plan.mjs";
import { run, readJSON, writeJSON, ensureDir } from "./util.mjs";

const CLAUSE_END = /[.!?,;:…]["'’”)]*$/;
const SENTENCE_END = /[.!?][’”"')]*$/;
// Common function words are left out of the content-word guard; `facts()` in stitch-plan.mjs already carries
// the weight of a number or a negation, so this guard is about the words that actually name the thing said.
const STOPWORDS = new Set(["a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "to", "of", "in", "on", "at", "for", "with", "and", "but", "or", "so", "as", "it", "its", "this", "that", "these", "those", "you", "your", "i", "we", "they", "he", "she", "do", "does", "did", "has", "have", "had", "not", "no"]);

const contentTokens = (words) => words.map((w) => token(w.text)).filter((t) => t && !fillers.has(t) && !STOPWORDS.has(t));

// A deliberate callback, named out loud, is never a retake: Greg saying he is about to repeat a line and then
// doing it three times in the same clip must keep every one of those lines.
const REPEAT_CUE = /\brepeat (?:that|this|it)\b|\bsay (?:that|it) again\b|\bone more time\b|\blet me say (?:that|this|it) again\b/;

/** True when a repeat cue sits in this clip's own words in roughly the 8 words or 4 s right before `beforeTime`. */
function repeatCueBefore(sourceWordsArr, beforeTime) {
  const window = [];
  for (let i = sourceWordsArr.length - 1; i >= 0 && window.length < 8; i--) {
    const w = sourceWordsArr[i];
    if (w.end > beforeTime + 1e-6) continue;
    if (beforeTime - w.end > 4) break;
    window.unshift(w);
  }
  return REPEAT_CUE.test(window.map((w) => w.text.toLowerCase()).join(" "));
}

/** A simple multiset overlap: the share of each side's tokens that the other side also has, against the longer side. */
function shareOf(a, b) {
  if (!a.length && !b.length) return 1;
  const left = new Map();
  for (const t of a) left.set(t, (left.get(t) || 0) + 1);
  let shared = 0;
  for (const t of b) { const n = left.get(t) || 0; if (n > 0) { shared++; left.set(t, n - 1); } }
  return shared / Math.max(a.length, b.length, 1);
}

/** Splits a clip's kept words into line units: a sentence end (. ! ?) or a pause of 0.6 s or more starts the
 * next unit. A unit under 3 words joins a neighbour, so a lone "okay" or "so" never stands as its own line. */
export function lineUnits(words) {
  if (!words.length) return [];
  const raw = [];
  let current = [];
  for (const w of words) {
    if (current.length) {
      const prev = current.at(-1);
      if (SENTENCE_END.test(prev.text) || w.start - prev.end >= 0.6) { raw.push(current); current = []; }
    }
    current.push(w);
  }
  if (current.length) raw.push(current);
  const merged = [];
  for (const unit of raw) {
    if (merged.length && (unit.length < 3 || merged.at(-1).length < 3)) merged[merged.length - 1] = merged.at(-1).concat(unit);
    else merged.push(unit);
  }
  return merged;
}

/** The base match, ignoring any announced repeat: same place; exact under 6 words, otherwise 70% of the words
 * in order (repeatedTake); at least 60% shared content words; and, for a line under 6 words, the match is either
 * the clip's whole speech or ends a sentence on both sides (so "okay so" at the top of two unrelated clips never
 * counts). Kept separate from `sameLine` so a cued line can still be checked for the sheet's note. */
function coreMatch(a, b) {
  if (a.clipKey === b.clipKey) return false;
  const repeat = repeatedTake({ place: a.place, words: a.words }, { place: b.place, words: b.words });
  if (!repeat) return false;
  if (Math.min(a.words.length, b.words.length) < 6) {
    const wholeOrEnds = (u) => u.isOnly || SENTENCE_END.test(u.words.at(-1).text);
    if (!(wholeOrEnds(a) && wholeOrEnds(b))) return false;
  }
  if (shareOf(contentTokens(a.words), contentTokens(b.words)) < 0.6) return false;
  return repeat;
}

/** Two units are the same line when they pass the base match (coreMatch) AND neither is part of an announced
 * repeat (cuedRun): Greg saying he is about to repeat a line and then doing it is never a retake to collapse, so
 * those lines never group with anything, however closely they match. */
export function sameLine(a, b) {
  if (a.cuedRun || b.cuedRun) return false;
  return coreMatch(a, b);
}

/** Groups line units in first-appearance order. A group never holds two units from the same clip; a unit joins
 * the group whose takes it best matches, or starts a new group when nothing matches. */
export function groupLines(units) {
  const groups = [];
  for (const u of units) {
    let best = null, bestShare = -1;
    for (const g of groups) {
      if (g.takes.some((t) => t.clipKey === u.clipKey)) continue;
      for (const t of g.takes) {
        if (!sameLine(u, t)) continue;
        const share = shareOf(contentTokens(u.words), contentTokens(t.words));
        if (share > bestShare) { bestShare = share; best = g; }
      }
    }
    if (best) best.takes.push(u);
    else groups.push({ takes: [u] });
  }
  return groups;
}

/** Restarts the retake cutter marked (stutter/bad-take) whose dropped word sits inside this take's own time span:
 * evidence the speaker stumbled here even though the cutter already cleaned it up. */
function restartsInside(take, sourceDrop, sourceWordsArr) {
  let n = 0;
  for (let i = 0; i < sourceWordsArr.length; i++) {
    if (!sourceDrop[i]) continue;
    if (sourceDrop[i] !== "stutter" && sourceDrop[i] !== "bad-take") continue;
    if (sourceWordsArr[i].start >= take.start - 1e-6 && sourceWordsArr[i].end <= take.end + 1e-6) n++;
  }
  return n;
}

/** Average dB and whether the take clips, read from a cached per-clip envelope (see audioEnvelope). */
export function envelopeLevel(envelope, start, end) {
  if (!envelope?.frames?.length) return null;
  const hop = envelope.hop || 0.02;
  const from = Math.max(0, Math.floor(start / hop)), to = Math.min(envelope.frames.length, Math.ceil(end / hop));
  const slice = envelope.frames.slice(from, to);
  if (!slice.length) return null;
  return { db: slice.reduce((s, f) => s + f.db, 0) / slice.length, clips: slice.some((f) => f.peak >= 0.98) };
}

/** A 20 ms voice-level reading of a clip's audio, cached at stitch/cache/<key>/envelope.json so a line's energy
 * score never re-measures a clip it has already read. */
export async function audioEnvelope(file, key, dir, { execute = run, hop = 0.02, rate = 8000 } = {}) {
  const cacheDir = ensureDir(path.join(dir, "cache", key)), cacheFile = path.join(cacheDir, "envelope.json");
  if (fs.existsSync(cacheFile)) return readJSON(cacheFile);
  const raw = path.join(cacheDir, "envelope.raw");
  await execute("ffmpeg", ["-y", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(rate), "-f", "s16le", raw], { capture: true });
  const buf = fs.existsSync(raw) ? fs.readFileSync(raw) : Buffer.alloc(0);
  const samplesPerHop = Math.max(1, Math.round(rate * hop));
  const frames = [];
  for (let i = 0; i + 1 < buf.length; i += samplesPerHop * 2) {
    let sumSq = 0, peak = 0, n = 0;
    for (let j = i; j + 1 < buf.length && j < i + samplesPerHop * 2; j += 2) {
      const sample = buf.readInt16LE(j) / 32768;
      sumSq += sample * sample; peak = Math.max(peak, Math.abs(sample)); n++;
    }
    frames.push({ db: n ? 20 * Math.log10(Math.max(1e-6, Math.sqrt(sumSq / n))) : -100, peak });
  }
  fs.rmSync(raw, { force: true });
  const result = { schemaVersion: 1, hop, frames };
  writeJSON(cacheFile, result);
  return result;
}

/** Higher is the better take. Local signals only: completeness against the longest take, fluency (fillers,
 * restarts, doubled words, long pauses), confidence when every take has it, energy against the line's middle
 * take, recency (the later recording wins a tie) and continuity with the previous pick. */
export function scoreTake(take, takes, { envelopes, prevPick } = {}) {
  const longest = Math.max(...takes.map((t) => t.tokens.length));
  let score = -1.2 * (1 - take.tokens.length / Math.max(1, longest));
  const lastWord = take.words.at(-1).text;
  if (!CLAUSE_END.test(lastWord)) score -= 0.3;
  if (/[-–—]$/.test(lastWord)) score -= 1.0;
  score -= 0.6 * take.words.filter((w) => fillers.has(token(w.text))).length;
  score -= 0.8 * take.restartsInside;
  score -= 0.8 * take.tokens.slice(1).filter((t, i) => t && t === take.tokens[i]).length;
  const gaps = take.words.slice(1).map((w, i) => w.start - take.words[i].end);
  score -= 0.5 * gaps.filter((g) => g > 0.9).length;
  if (takes.every((t) => t.confidence != null) && take.confidence < 0.6) score -= 0.4;
  if (envelopes) {
    const mine = envelopeLevel(envelopes[take.clipKey], take.start, take.end);
    const others = takes.map((t) => envelopeLevel(envelopes[t.clipKey], t.start, t.end)).filter(Boolean).map((e) => e.db).sort((x, y) => x - y);
    if (mine && others.length) {
      score += Math.max(-0.3, Math.min(0.3, (mine.db - others[Math.floor((others.length - 1) / 2)]) * 0.05));
      if (mine.clips) score -= 0.5;
    }
  }
  const byRecording = takes.slice().sort((a, b) => a.recorded - b.recorded);
  const rank = byRecording.indexOf(take);
  score += takes.length > 1 ? 0.15 * (rank / (takes.length - 1)) : 0;
  if (prevPick && prevPick.clipKey === take.clipKey && take.start - prevPick.end >= 0 && take.start - prevPick.end < 2.5) score += 0.35;
  return score;
}

/** One line per group, in first-appearance (group) order: the pick, why, and every take. `overrides` is the
 * result of parseTakes: per-line forced clip numbers, `all` (keep every take) or `drop` (leave it out). */
export function pickTakes(groups, overrides = {}, envelopes) {
  let prevPick = null;
  return groups.map((g, i) => {
    const id = `L${i + 1}`, takes = g.takes;
    const override = overrides[id];
    const factsDiffer = takes.length > 1 && takes.some((a) => takes.some((b) => a !== b && repeatedTake({ place: a.place, words: a.words }, { place: b.place, words: b.words })?.factsDiffer));
    if (override === "drop") return { id, takes, pick: null, dropped: true, keepAll: false, factsDiffer, reason: "dropped by you" };
    if (override === "all") return { id, takes, pick: null, dropped: false, keepAll: true, factsDiffer, reason: "every take kept (you)" };
    let pick, reason;
    const forced = override != null ? takes.find((t) => String(t.clipIndex) === String(override)) : null;
    if (forced) { pick = forced; reason = "chosen by you"; }
    else if (takes.length === 1) { pick = takes[0]; reason = "only take"; }
    else if (factsDiffer) {
      pick = takes.slice().sort((a, b) => a.recorded - b.recorded).at(-1);
      reason = "later take: the takes say a number or a no differently";
    } else {
      const scored = takes.map((t) => ({ t, s: scoreTake(t, takes, { envelopes, prevPick }) })).sort((a, b) => b.s - a.s);
      pick = scored[0].t;
      reason = pick.recorded === Math.max(...takes.map((t) => t.recorded)) ? "later retake" : "cleanest take";
    }
    if (!override && pick && !pick.silent) prevPick = pick;
    return { id, takes, pick, dropped: false, keepAll: false, factsDiffer, reason };
  });
}

/** Takes.txt / --use / --drop: `L3=2` forces clip 2 for line 3, `L3=all` keeps every take, `L5=drop` leaves a
 * line out, and a file holding just `all` turns picking off for this drop (today's full timeline). */
export function parseTakes(text) {
  if (!text) return { overrides: {}, all: false };
  const lines = text.split(/\r?\n/).map((l) => l.replace(/#.*$/, "").trim()).filter(Boolean);
  if (lines.length === 1 && /^all$/i.test(lines[0])) return { overrides: {}, all: true };
  const overrides = {};
  for (const line of lines) {
    const m = line.match(/^l?(\d+)\s*=\s*(.+)$/i);
    if (!m) continue;
    const id = `L${m[1]}`, value = m[2].trim().toLowerCase();
    overrides[id] = value;
  }
  return { overrides, all: false };
}

/** The table orderText draws from, and what stitch.mjs writes to stitch/takes.json. */
export function takeTable(lines, prepared) {
  const nameOf = (clipKey) => prepared.find((c) => c.key === clipKey)?.name || clipKey;
  return lines.filter((l) => l.takes.length > 1).map((l) => ({
    id: l.id,
    text: (l.keepAll ? l.takes[0] : l.pick || l.takes[0]).words.map((w) => w.text).join(" "),
    reason: l.reason,
    dropped: l.dropped,
    keepAll: l.keepAll,
    pick: l.pick ? { clip: nameOf(l.pick.clipKey), at: l.pick.start } : null,
    takes: l.takes.map((t) => ({ clip: nameOf(t.clipKey), at: t.start })),
  }));
}

function makeUnit(clip, words, idx, total) {
  const confs = words.map((w) => w.prob).filter((p) => p != null);
  return {
    clipKey: clip.key, clipIndex: clip.clipIndex, clipName: clip.name, clipFile: clip.file, place: clip.place,
    words, start: words[0].start, end: words.at(-1).end, index: idx, isOnly: total === 1, silent: false,
    tokens: words.map((w) => token(w.text)).filter((t) => t && !fillers.has(t)),
    recorded: clip.clipIndex,
    confidence: confs.length ? confs.reduce((s, p) => s + p, 0) / confs.length : null,
    restartsInside: restartsInside({ start: words[0].start, end: words.at(-1).end }, clip.sourceDrop, clip.sourceWordsArr),
    cuedBefore: repeatCueBefore(clip.sourceWordsArr, words[0].start),
  };
}

/** A clip with no kept words (silent, or everything the retake cutter dropped) never groups with anything;
 * it just holds its place in the scan order with the same up-to-4-second placeholder keptRanges already gives it. */
function makeSilentUnit(clip) {
  return { clipKey: clip.key, clipIndex: clip.clipIndex, clipName: clip.name, clipFile: clip.file, place: clip.place, words: [], start: 0, end: 0, index: 0, isOnly: true, silent: true, tokens: [], recorded: clip.clipIndex, confidence: null, restartsInside: 0, cuedBefore: false, cuedRun: false };
}

function lineNote(line) {
  const names = line.takes.map((t) => t.clipName).join(", ");
  if (line.dropped) return `${line.id} ("${line.takes[0].words.map((w) => w.text).join(" ")}"): left out, said in ${names}.`;
  if (line.keepAll) return `${line.id} ("${line.takes[0].words.map((w) => w.text).join(" ")}"): every take kept, said in ${names}.`;
  const pickedName = line.pick.clipName;
  return `${pickedName}: This looks like a retake of a line said in ${names}, so only ${pickedName} was used.${line.factsDiffer ? " The takes say a number or a no differently. Check the later one is the one you want." : ""}`;
}

/** Pure planning only, cross-clip best-take picking on top of the stitch retake rule. Every word and source time
 * still comes from indexed real footage. `opts.enabled` false (or a bare "all" override) reproduces the plain
 * clip-level planStitch exactly; so does a drop with no repeated line, since nothing needs picking. */
export function planLines(index, opts = {}) {
  const prepared = placeGroups(index).map((clip, i) => {
    const kept = keptRanges(clip), src = sourceWords(clip);
    return { ...clip, ...kept, clipIndex: i + 1, sourceDrop: src.drop, sourceWordsArr: src.words };
  });
  const notes = [];
  for (const clip of prepared) if (clip.lowResolution) notes.push(`${clip.name}: The short side is under 720 pixels. An original copy may look clearer.`);

  // Cued notes are kept apart from the rest: they must survive even a "nothing repeated" drop, where planStitch
  // below returns the plain clip-level timeline untouched rather than rebuilding it from these groups.
  const cuedNotes = [];
  const allUnits = [];
  for (const clip of prepared) {
    const kept = clip.ranges.flatMap((r) => r.words);
    if (!kept.length) { allUnits.push(makeSilentUnit(clip)); continue; }
    const units = lineUnits(kept);
    // Once a cue is heard, every later line in this same clip is part of the same announced repeat, not just the
    // one right after it (Greg says it once, then runs the whole loop back). Those lines never group with
    // anything (sameLine), so nothing here collapses; a cue that would otherwise have matched an earlier clip's
    // line still earns a one-line note, so the sheet says why both stayed in full.
    let cuedFrom = false;
    units.forEach((words, idx) => {
      const unit = makeUnit(clip, words, idx, units.length);
      if (unit.cuedBefore) {
        const match = allUnits.find((seen) => !seen.silent && coreMatch(unit, seen));
        if (match) cuedNotes.push(`${clip.name}: You said you'd repeat this, so it and ${match.clipName} both play in full.`);
      }
      cuedFrom = cuedFrom || unit.cuedBefore;
      unit.cuedRun = cuedFrom;
      allUnits.push(unit);
    });
  }
  const groups = groupLines(allUnits);
  const repeated = groups.some((g) => g.takes.length > 1);
  const lines = pickTakes(groups, opts.overrides || {}, opts.envelopes);
  return { prepared, notes, cuedNotes, lines, repeated };
}

/** Builds the final segment list from picked lines, joining back-to-back picks from the same clip into one
 * range (every unpicked take counts as dropped, so no range reaches into it), in first-appearance order. */
export function assembleTimeline(prepared, lines, notes) {
  const held = [];
  const byKey = new Map(prepared.map((c) => [c.key, c]));
  // Flatten to one entry per rendered take: a line with keepAll contributes every one of its takes, in clip order.
  const picks = [];
  for (const line of lines) {
    if (line.dropped) { notes.push(lineNote(line)); continue; }
    if (line.keepAll) { notes.push(lineNote(line)); for (const t of line.takes.slice().sort((a, b) => a.recorded - b.recorded)) picks.push(t); continue; }
    if (line.takes.length > 1) notes.push(lineNote(line));
    picks.push(line.pick);
  }
  // Cluster consecutive picks that are the same clip's directly neighbouring line units into one range. A
  // silent take never clusters with anything (there is nothing to join); it keeps its own placeholder range.
  const clusters = [];
  for (const take of picks) {
    const prior = clusters.at(-1);
    if (!take.silent && prior && !prior.silent && prior.clipKey === take.clipKey && prior.lastIndex === take.index - 1) { prior.lastIndex = take.index; prior.takes.push(take); }
    else clusters.push({ clipKey: take.clipKey, lastIndex: take.index, silent: take.silent, takes: [take] });
  }
  const segments = [];
  let frame = 0;
  for (const cluster of clusters) {
    const clip = byKey.get(cluster.clipKey);
    const ranges = cluster.silent ? clip.ranges : (() => {
      const keep = new Set(cluster.takes.flatMap((t) => t.words));
      const drop = clip.sourceWordsArr.map((w, i) => clip.sourceDrop[i] || !keep.has(w));
      return rangesFor(clip.sourceWordsArr, drop, clip.duration);
    })();
    for (const range of ranges) {
      const frames = Math.round((range.out - range.in) * 30);
      if (frames < 1) { held.push(`${clip.name} is too short to read.`); continue; }
      const previous = segments.at(-1);
      const segment = { clip: clip.file, key: clip.key, name: clip.name, in: range.in, out: range.out, words: range.words, place: clip.place, join: previous ? previous.place === clip.place ? "take" : "place" : "start", start: frame / 30, end: (frame + frames) / 30, frames };
      if (segment.join === "take" && (midWord(segment) || midWord(previous))) held.push(`The join at ${clip.name} cuts through a word. Leave a little space around the spoken line and try again.`);
      segments.push(segment); frame += frames;
    }
  }
  if (!segments.some((s) => s.words.length)) held.push("None of these clips has speech. Add the talking clips and try again.");
  if (frame > 180 * 30) held.push("The stitched reel is over 180 seconds. Split these clips into two reel folders.");
  return { schemaVersion: 1, fps: 30, frames: frame, duration: frame / 30, segments, notes, held };
}

/** Cross-clip best-take picking on top of stitch-plan.mjs's planStitch. `opts.enabled` false, a Takes.txt/--use
 * holding just "all" (opts.overrides.all), or a drop with no repeated line all give exactly today's timeline,
 * by calling the plain clip-level planStitch rather than trying to reproduce it a second way. */
export function planStitch(index, opts = {}) {
  if (!opts.enabled || opts.overrides?.all) return legacyPlanStitch(index);
  const { prepared, notes, cuedNotes, lines, repeated } = planLines(index, { overrides: opts.overrides?.overrides || {}, envelopes: opts.envelopes });
  if (!repeated) {
    const legacy = legacyPlanStitch(index);
    return cuedNotes.length ? { ...legacy, notes: [...legacy.notes, ...cuedNotes] } : legacy;
  }
  const timeline = assembleTimeline(prepared, lines, notes);
  timeline.notes.push(...cuedNotes);
  timeline.lines = takeTable(lines, prepared);
  return timeline;
}

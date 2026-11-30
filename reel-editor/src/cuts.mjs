import { SDR_FILTER, SDR_TAGS } from "./hdr.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run, r3, log, warn, NO_AUTOROTATE } from "./util.mjs";

export const PACE = { off: Infinity, slow: 1.0, medium: 0.6, fast: 0.35, tight: 0.2 };
const FILLERS = new Set(["um", "uh", "uhm", "umm", "uhh", "erm", "hmm", "mm", "ah", "er", "mhm"]);
// Function words where a close repeat is almost always a stutter ("I I think", "How, how was").
const STUTTER_WORDS = new Set(["i", "the", "a", "an", "to", "and", "so", "but", "we", "you", "it", "is", "in", "of", "for", "if", "what", "when", "they", "he", "she", "my", "our", "this", "that's", "it's", "how", "why", "where", "who", "there", "that", "i'm", "we're", "you're", "they're", "just", "like"]);
import { norm } from "./text.mjs";
// Sign-offs: a reel ends on its last point, so a closing "thanks for watching" inside the last seconds is dropped.
export const SIGN_OFFS = ["thanks for watching", "thank you for watching", "see you in the next", "see you next time", "see you on the next", "catch you in the next", "like and subscribe", "like comment subscribe", "hit the follow", "follow for more", "link in bio", "link in my bio", "peace out", "catch you later", "that's it for today", "that's all for today", "until next time"];
// These conversational closers need a sentence boundary so quoted advice stays intact.
const CONVERSATIONAL_TAILS = ["have a great day", "have a good day", "i just wanted you to have", "talk soon", "see you", "anyway", "that's it", "what's next on my plate", "hey guys", "hey everyone", "hey folks", "hi everyone", "hello everyone", "good morning", "good evening", "goodbye", "bye everyone", "what am i doing next", "what should i do next", "what was i saying", "what do i need to do next", "where was i"];
const sentenceEnd = (text) => /[.!?][\"”’']*$/.test(String(text).trim());
const token = (text) => norm(String(text).replace(/’/g, "'"));
// A closing invitation is the point of the reel, never a sign-off ("I invite you to join me for the Bootcamp", Nov 24).
const isCta = (words) => /^(?:(?:so|and|now|please) )*(?:dm me|message me|text me|send (?:me|this|it)|share (?:this|it)|comment\b|tell me\b|follow me\b|(?:come )?join (?:me|us)\b|(?:i(?:'d)? (?:would )?(?:love to |like to |want to )?)?invite you\b|book (?:a|an|your)\b|sign up\b|register\b|apply\b)/.test(words.map((w) => token(w.text)).join(" "));

/** Index of the first word of a sign-off phrase that starts inside the last `tail` seconds, else -1. */
export function findSignOff(words, duration, { tail = 10, conversational = true } = {}) {
  const toks = words.map((w) => token(w.text));
  let finalLine = words.length - 1;
  while (finalLine > 0 && !sentenceEnd(words[finalLine - 1].text)) finalLine--;
  // A final intentional ask is itself the point, even if small talk preceded it.
  if (isCta(words.slice(Math.max(0, finalLine)))) return -1;
  for (let i = 0; i < toks.length; i++) {
    if (words[i].start < duration - tail) continue;
    for (const phrase of [...SIGN_OFFS, ...(conversational ? CONVERSATIONAL_TAILS : [])]) {
      if (CONVERSATIONAL_TAILS.includes(phrase) && i > 0 && !sentenceEnd(words[i - 1].text) && words[i].start - words[i - 1].end < 0.8) continue;
      // A single deliberate ask is an ending, even when it contains a closer phrase.
      let line = i;
      while (line > 0 && !sentenceEnd(words[line - 1].text)) line--;
      if (isCta(words.slice(line))) continue;
      const p = phrase.split(" ").map(token);
      if (i + p.length > toks.length) continue;
      let ok = true;
      for (let k = 0; k < p.length; k++) if (toks[i + k] !== p[k]) { ok = false; break; }
      if (ok && CONVERSATIONAL_TAILS.includes(phrase)) {
        // Do not mistake a quoted closer followed by more advice for the ending.
        for (let j = i; j + 1 < words.length; j++) {
          if (!sentenceEnd(words[j].text)) continue;
          const rest = toks.slice(j + 1).join(" ");
          if (![...SIGN_OFFS, ...CONVERSATIONAL_TAILS].some((p) => rest === p || rest.startsWith(`${p} `))) { ok = false; break; }
        }
      }
      if (ok) return i;
    }
  }
  return -1;
}
/** Diagnose the final ten seconds. Times use the same clock as the supplied words. */
export function endingReport(words, duration, { tail = 10, minTail = 1.5 } = {}) {
  const spoken = (words || []).filter((w) => !w.drop && Number.isFinite(w.start) && Number.isFinite(w.end));
  if (!spoken.length || !Number.isFinite(duration)) return null;
  const last = spoken.at(-1);
  const i = findSignOff(spoken, duration, { tail });
  if (i > 0) {
    const point = spoken[i - 1];
    const end = duration - last.end > minTail ? duration : last.end;
    return { lastPointEnd: point.end, tailStart: spoken[i].start, tailSeconds: r3(end - point.end), tailText: spoken.slice(i).map((w) => w.text).join(" "), reason: "conversational tail" };
  }
  if (duration - last.end > minTail && last.end >= duration - tail) {
    return { lastPointEnd: last.end, tailStart: last.end, tailSeconds: r3(duration - last.end), tailText: "", reason: "silence or room tone after the last word" };
  }
  return null;
}

const endsClause = (t) => /[.,!?;:]$/.test(String(t).trim());
const JOINERS = new Set(["when", "whenever", "where", "wherever", "while", "if", "because", "cause", "'cause", "and", "but", "or", "so", "then", "as", "than", "until", "till", "before", "after", "since", "unless"]);

/**
 * Bad-take detection: a phrase of 3..8 words that is repeated shortly after is a restart.
 * Everything from the false start up to the restart is dropped (the second take is kept).
 * Returns an array parallel to words: null | "bad-take" | "stutter".
 */
export function findBadTakes(words, { minPhrase = 3, maxPhrase = 8, maxTail = 5, maxSpan = 10 } = {}) {
  const toks = words.map((w) => norm(String(w.text).replace(/’/g, "'")));
  const drop = new Array(words.length).fill(null);
  const family = (t) => t === "an" ? "a" : t === "it's" ? "it" : t;
  const commaOnly = (t) => /^[,\s"“”‘’]*$/.test(String(t).replace(/[\p{L}\p{N}']/gu, ""));
  for (let m = 0; m < toks.length;) {
    let end = m + 1;
    // Scribe puts commas between hesitations. Sentence ends and other clause marks still protect repetition.
    while (end < toks.length && STUTTER_WORDS.has(toks[m]) && family(toks[end]) === family(toks[m]) && commaOnly(words[end - 1].text) && words[end].start - words[end - 1].end < 0.6) end++;
    for (let k = m; k < end - 1; k++) {
      // "it, it's" completes a word; "it's it" can be a finished contraction followed by a new thought.
      if (toks[k] !== "it's" || toks[end - 1] !== "it") drop[k] = "stutter";
    }
    m = end;
  }
  for (let m = 0; m + 1 < toks.length; m++) {
    // A cut-off word ("W-", "o-") is always a false start; the next word can come after a breath (1.02 s at 0:20 of the jungle reel).
    if (/[-–—]$/.test(String(words[m].text).trim()) && words[m + 1].start - words[m].end <= 1.5) {
      drop[m] = "stutter";
      // The restart often repeats the words just before the cut-off one ("What this-- What I mean", IMG_4766 clip 4
      // kept "What What"): those 1-3 words are part of the abandoned take too, unless a clause ends between them.
      for (let k = Math.min(3, m); k >= 1; k--) {
        const before = toks.slice(m - k, m), after = toks.slice(m + 1, m + 1 + k);
        if (after.length < k || before.some((t, n) => t !== after[n])) continue;
        if (words.slice(m - k, m).some((w) => endsClause(w.text))) continue;
        for (let n = m - k; n < m; n++) drop[n] = "bad-take";
        break;
      }
    }
  }
  let i = 0;
  while (i < toks.length) {
    let found = null;
    for (let k = Math.min(maxPhrase, toks.length - i); k >= minPhrase && !found; k--) {
      for (let j = i + 1; j <= Math.min(toks.length - k, i + k + maxTail); j++) {
        let ok = true;
        for (let m = 0; m < k; m++) if (drop[i + m] || drop[j + m] || toks[i + m] !== toks[j + m]) { ok = false; break; }
        if (!ok) continue;
        if (words[j].start - words[i].start > maxSpan) continue;
        // A clause boundary anywhere in the abandoned span means a deliberate repetition, not a restart. So does a
        // quote that closes there: "I need to have a good month" becomes "I need to have 11 conversations today."
        // lost its first half as a false start (Nov 30).
        let clause = false;
        for (let m = i; m < j; m++) if (endsClause(words[m].text) || /["”]$/.test(String(words[m].text).trim())) { clause = true; break; }
        if (clause) continue;
        // A joining word between a finished phrase and its copy is a parallel line, not a restart:
        // "what I wanted to do when I wanted to do it" (Greg's VSL, 2026-11-10, lost "I wanted to do when").
        let joined = false;
        for (let m = i + k; m < j; m++) if (JOINERS.has(toks[m])) { joined = true; break; }
        if (joined) continue;
        found = { j, k };
        break;
      }
    }
    if (found) {
      for (let m = i; m < found.j; m++) drop[m] = "bad-take";
      i = found.j;
    } else i++;
  }
  return drop;
}

/**
 * Build the keep-list.
 * - silence: off | slow | medium | fast | tight (gap threshold between words; tight is the measured pacing preset:
 *   no dead air over about 0.2 s between phrases)
 * - beats: a pause after a comma, colon or list marker up to this long is a natural beat and stays (0 = off)
 * - endAt: optional SOURCE seconds. Preserve a word crossing the boundary and its audio pad.
 * - endHold: optional source seconds to keep after the last word (clamped to available footage)
 * - badTakes / fillers: drop those words and force a cut around them
 * Returns { segments:[{start,end}], removed:[{start,end,reason}], words:[...with drop], originalDuration, keptDuration }.
 */
export function planCuts(words, duration, { silence = "fast", badTakes = true, fillers = true, signOff = true, pad = 0.12, minGapCut = 0.15, minSegment = 0.3, beats = 0, endAt = null, endHold = 0 } = {}) {
  if (endAt != null && (!Number.isFinite(endAt) || endAt <= 0 || endAt > duration)) throw new Error("Ending time must be within the source video.");
  if (endAt != null && !words.some((w) => w.start < endAt)) throw new Error("Ending time falls before the first word.");
  const thr = PACE[silence] ?? PACE.fast;
  const beatAfter = (w) => /[,;:]$|^(first|second|third|so|now|look)[,]?$/i.test(String(w?.text || "").trim());
  const drop = badTakes ? findBadTakes(words) : new Array(words.length).fill(null);
  const tailReport = signOff ? endingReport(words, duration) : null;
  if (signOff) {
    // Keep existing brief verbal punctuation ("That's it."). Longer tails and other
    // recognized farewells are removed, as are the legacy canned sign-offs.
    const legacy = findSignOff(words, duration, { conversational: false });
    const briefPunctuation = tailReport && tailReport.tailText.split(/\s+/).map(token).join(" ") === "that's it" && words.at(-1).end - tailReport.lastPointEnd <= 1.5;
    const i = tailReport?.reason === "conversational tail" && !briefPunctuation
      ? words.findIndex((w) => w.start >= tailReport.tailStart) : legacy;
    if (i >= 0) for (let k = i; k < words.length; k++) drop[k] = "sign-off";
    // A recording that stops mid-word ("so go set-") ends on its last finished sentence when one is close by.
    const last = words.length - 1;
    if (last > 0 && /[-—]$/.test(String(words[last].text).trim())) {
      let k = last - 1;
      while (k >= 0 && !/[.!?,;]$/.test(String(words[k].text).trim())) k--;
      if (k >= 0 && words[last].end - words[k].end <= 4) for (let j = k + 1; j <= last; j++) drop[j] = drop[j] || "cut-off";
    }
  }
  if (fillers) {
    words.forEach((w, i) => {
      if (drop[i] || !FILLERS.has(norm(w.text))) return;
      const prevGap = i > 0 ? w.start - words[i - 1].end : 1;
      const nextGap = i + 1 < words.length ? words[i + 1].start - w.end : 1;
      // A filler glued into the flow on both sides can't be cut cleanly; leave it.
      if (prevGap < 0.12 && nextGap < 0.12) return;
      drop[i] = "filler";
    });
  }

  // An explicit end wins over automatic closers, including an intentional CTA the caller selected.
  if (endAt != null) for (let i = 0; i < words.length; i++) {
    if (words[i].start >= endAt && words[i].end > endAt) drop[i] = "ending";
    else if (drop[i] === "sign-off" || drop[i] === "cut-off") drop[i] = null;
  }

  const removed = [];
  const segs = [];
  let cur = null;
  let pending = []; // dropped regions (one per reason run) waiting for the next kept word
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (drop[i]) {
      const last = pending[pending.length - 1];
      if (last && last.reason === drop[i]) last.end = Math.max(last.end, w.end);
      else pending.push({ start: w.start, end: w.end, reason: drop[i] });
      continue;
    }
    const gap = cur ? w.start - cur.lastEnd : 0;
    if (cur && !pending.length && (gap <= thr || (beats > 0 && gap <= beats && beatAfter(words[i - 1])))) {
      cur.lastEnd = Math.max(cur.lastEnd, w.end);
      continue;
    }
    if (cur) {
      let end = cur.lastEnd + pad;
      if (pending.length) end = Math.min(end, pending[0].start);
      segs.push({ start: cur.start, end, forced: cur.forced });
    }
    let start = w.start - pad;
    let forced = false;
    if (pending.length) {
      start = Math.max(start, pending[pending.length - 1].end);
      removed.push(...pending);
      pending = [];
      forced = true;
    }
    if (segs.length) start = Math.max(start, segs[segs.length - 1].end);
    cur = { start, lastEnd: w.end, forced };
  }
  if (cur) segs.push({ start: cur.start, end: cur.lastEnd + pad, forced: cur.forced });
  if (pending.length) {
    removed.push(...pending);
    if (segs.length) segs[segs.length - 1].end = Math.min(segs[segs.length - 1].end, pending[0].start);
  }

  const out = [];
  for (const s of segs) {
    const a = Math.max(0, s.start);
    const b = Math.min(duration, s.end);
    if (b <= a) continue;
    const prev = out[out.length - 1];
    // Every segment holds a kept word, so a sliver under minSegment is merged into its neighbour, never dropped
    // (an isolated 40 ms word between two pauses used to vanish from both video and captions).
    if (prev && (b - a < minSegment || (!s.forced && a - prev.end < minGapCut))) prev.end = r3(Math.max(prev.end, b));
    else out.push({ start: r3(a), end: r3(b) });
  }
  if (!out.length) {
    if (endAt != null) throw new Error("Ending time leaves no spoken words.");
    out.push({ start: 0, end: r3(duration) });
  }
  // Preserve the complete selected word and the existing 120 ms consonant/audio pad.
  // Mark the entire excluded tail intentional so the audio guard cannot restore it as room noise.
  if (endAt != null) {
    const lastWord = words.filter((_, i) => !drop[i]).at(-1);
    const stop = Math.min(duration, Math.max(endAt, lastWord?.end || 0) + pad, words.find((_, i) => drop[i] === "ending")?.start ?? duration);
    out[out.length - 1].end = r3(Math.min(out.at(-1).end, stop));
    if (out.at(-1).end < duration) removed.push({ start: out.at(-1).end, end: duration, reason: "ending" });
  }

  // Optional VSL hold: retain source footage after the final kept word, without restoring a dropped take.
  if (endAt == null && Number.isFinite(endHold) && endHold > 0) {
    const lastWord = words.filter((_, i) => !drop[i]).at(-1);
    const nextDropped = words.find((w, i) => drop[i] && w.start >= (lastWord?.end ?? duration));
    if (lastWord) out.at(-1).end = r3(Math.min(duration, nextDropped?.start ?? duration, Math.max(out.at(-1).end, lastWord.end + endHold)));
  }

  const silences = [];
  let t = 0;
  for (const s of out) {
    if (s.start - t > 0.001) silences.push({ start: r3(t), end: s.start, reason: "silence" });
    t = s.end;
  }
  if (duration - t > 0.001) silences.push({ start: r3(t), end: r3(duration), reason: "silence" });

  if (signOff && tailReport?.reason === "silence or room tone after the last word" && out.at(-1).end < duration) {
    removed.push({ start: out.at(-1).end, end: duration, reason: "sign-off" });
  }
  const kept = out.reduce((acc, s) => acc + (s.end - s.start), 0);
  return {
    segments: out,
    removed: [...removed.map((x) => ({ start: r3(x.start), end: r3(x.end), reason: x.reason })), ...silences].sort((a, b) => a.start - b.start),
    originalDuration: r3(duration),
    keptDuration: r3(kept),
    words: words.map((w, i) => (drop[i] ? { ...w, drop: drop[i] } : w)),
  };
}

/**
 * Snap segment edges to the source frame grid. Video trims land on frames while audio trims are sample-exact, so
 * unaligned edges leave up to a frame of mismatch per cut and 25 cuts can put the lips a few frames out.
 */
export function snapSegments(segments, fps, duration) {
  const q = 1 / (fps || 30);
  const out = [];
  for (const s of segments) {
    let a = Math.round(s.start / q) * q;
    let b = Math.round(s.end / q) * q;
    if (duration != null) b = Math.min(b, duration);
    a = Math.max(0, a);
    if (b - a < q) b = a + q;
    const prev = out[out.length - 1];
    if (prev && a < prev.end) a = prev.end;
    if (b <= a) continue;
    out.push({ ...s, start: r3(a), end: r3(b) });
  }
  return out;
}

/** Move kept words onto the cut timeline. Dropped words and words outside every segment disappear. */
/**
 * True when a clip is mostly not talking: speech covers under 15% of it, or it has a handful of words (under 8) that
 * cover under 35%. A walk-up or vlog shot like that has no dead air to cut; the footage is the content.
 */
/**
 * Words the transcript has but nobody can hear: the other side of a call leaking from earbuds, a voice in the next
 * room. Scribe writes them down at -60 dB, the silence cut keeps any stretch with words, and the reel runs 6 to 24 s
 * of silence with captions over it (Greg's 85 min training video, 2026-11-18). A word is dropped when its loudest
 * moment sits far under this recording's own speech and under an absolute floor; quiet but real speech stays.
 */
export function dropInaudibleWords(words, env, { below = 24, floor = -45, pad = 0.03, minWords = 4 } = {}) {
  const db = env?.db || [];
  const step = env?.step || 0.02;
  if (!db.length || !Array.isArray(words) || words.length < minWords) return { words, dropped: [] };
  const level = (w) => {
    const i0 = Math.max(0, Math.floor((w.start - pad) / step));
    const i1 = Math.min(db.length, Math.ceil((w.end + pad) / step));
    let max = -Infinity;
    for (let i = i0; i < i1; i++) if (db[i] > max) max = db[i];
    return max;
  };
  const levels = words.map(level);
  const known = levels.filter(Number.isFinite).sort((a, b) => a - b);
  if (!known.length) return { words, dropped: [] };
  // The speaker is the loud part of the clip: on a call most of the words can be the quiet caller, so a median would
  // take their level for speech (2026-11-18 clip 2: 124 of 200 words inaudible).
  const speech = known[Math.min(known.length - 1, Math.floor(known.length * 0.8))];
  const cutoff = Math.min(floor, speech - below);
  const kept = [];
  const dropped = [];
  words.forEach((w, i) => (Number.isFinite(levels[i]) && levels[i] < cutoff ? dropped : kept).push(w));
  // Nothing left would mean the whole clip is quiet, not that it is someone else: keep it as it was.
  if (kept.length < Math.min(minWords, words.length)) return { words, dropped: [] };
  return { words: kept, dropped, cutoff: Math.round(cutoff), speech: Math.round(speech) };
}

/**
 * A pause can hide inside one word's timing. The transcript starts a word where the last one ended and runs it to
 * where it is said ("I" timed 5.24 to 7.06 s in an IMG_4766 clip, Nov 29: 1.7 s of room, then the word). The cutter
 * only sees gaps between words, so that pause stayed in the reel. Here a word whose span holds `minQuiet` s or more
 * with no sound is fitted to the side its sound is on (the side with more of it when both have some), keeping
 * `margin` of room. The pause is then a gap like any other, and the silence rules and the audio check rule on it.
 * Sound is judged the way guardSilenceCuts judges it: over the room level plus 12 dB, for 80 ms or more. A word with
 * no sound at all is left alone (dropInaudibleWords rules on those).
 * Returns { words, fitted: [{ text, from: [start, end], to: [start, end] }] }.
 */
export function fitWordsToSound(words, env, { minQuiet = 0.5, margin = 0.04, minLoud = 0.08, minDur = 0.08 } = {}) {
  const db = env?.db || [], step = env?.step || 0.02;
  if (!db.length || !Array.isArray(words) || !words.length) return { words, fitted: [] };
  const sorted = [...db].sort((a, b) => a - b);
  const loudDb = Math.min(-30, Math.max(-48, sorted[Math.floor(sorted.length * 0.1)] + 12));
  const minRun = Math.max(1, Math.round(minLoud / step)), need = Math.round(minQuiet / step);
  const fitted = [];
  const out = words.map((w) => {
    if (!(w.end - w.start >= minQuiet + minDur)) return w;
    const i0 = Math.max(0, Math.floor(w.start / step)), i1 = Math.min(db.length, Math.ceil(w.end / step));
    // A sound counts only when it lasts; one that runs past the word's edge is measured whole.
    const sound = new Array(Math.max(0, i1 - i0)).fill(false);
    let run = [];
    for (let i = Math.max(0, i0 - minRun); i <= Math.min(db.length, i1 + minRun); i++) {
      if (i < db.length && i < i1 + minRun && db[i] > loudDb) { run.push(i); continue; }
      if (run.length >= minRun) for (const k of run) if (k >= i0 && k < i1) sound[k - i0] = true;
      run = [];
    }
    let best = null, from = null;
    for (let k = 0; k <= sound.length; k++) {
      const quiet = k < sound.length && !sound[k];
      if (quiet && from == null) from = k;
      if (!quiet && from != null) { if (!best || k - from > best[1] - best[0]) best = [from, k]; from = null; }
    }
    if (!best || best[1] - best[0] < need) return w;
    const before = sound.slice(0, best[0]).filter(Boolean).length, after = sound.slice(best[1]).filter(Boolean).length;
    if (!before && !after) return w;
    let start = w.start, end = w.end;
    if (after >= before) start = Math.min(end - minDur, Math.max(w.start, (i0 + best[1]) * step - margin));
    else end = Math.max(start + minDur, Math.min(w.end, (i0 + best[0]) * step + margin));
    fitted.push({ text: w.text, from: [w.start, w.end], to: [r3(start), r3(end)] });
    return { ...w, start: r3(start), end: r3(end) };
  });
  return { words: out, fitted };
}

export function mostlyNotTalking(words, duration) {
  if (!(duration >= 3)) return false;
  const spoken = (words || []).reduce((s, w) => s + Math.max(0, (w.end ?? 0) - (w.start ?? 0)), 0);
  const share = spoken / duration;
  return share < 0.15 || ((words || []).length < 8 && share < 0.35);
}

export function remapWords(words, segments) {
  let off = 0;
  const map = segments.map((s) => {
    const m = { ...s, off };
    off += s.end - s.start;
    return m;
  });
  const out = [];
  for (const w of words) {
    if (w.drop) continue;
    const mid = (w.start + w.end) / 2;
    const s = map.find((m) => mid >= m.start && mid <= m.end);
    if (!s) continue;
    const segLen = s.end - s.start;
    const ns = Math.max(s.off, s.off + (w.start - s.start));
    const ne = Math.min(s.off + segLen, s.off + (w.end - s.start));
    out.push({ text: w.text, start: r3(ns), end: r3(Math.max(ne, ns + 0.05)) });
  }
  return out;
}

/** Pick a clean source-timeline room sample from the existing dBFS envelope. */
export function findRoomTone(env, words, duration, { min = 0.4, max = 1.5, clear = 0.08, trim = 0.05, quietDb = 6, spikeDb = 6 } = {}) {
  const step = Number(env?.step);
  const db = Array.isArray(env?.db) ? env.db : [];
  const limit = Math.min(Number(duration) || 0, db.length * step);
  if (!(step > 0) || !(limit > 0) || !db.length || max < min || min <= 0) return null;
  const levels = db.filter(Number.isFinite).sort((a, b) => a - b);
  if (!levels.length) return null;
  const floor = levels[Math.floor((levels.length - 1) * 0.1)];
  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  const occupied = (words || [])
    .filter((w) => Number.isFinite(w?.start) && Number.isFinite(w?.end) && w.end > w.start)
    .map((w) => ({ start: Math.max(0, w.start - clear), end: Math.min(limit, w.end + clear) }))
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start);
  const merged = [];
  for (const span of occupied) {
    const prev = merged[merged.length - 1];
    if (prev && span.start <= prev.end) prev.end = Math.max(prev.end, span.end);
    else merged.push({ ...span });
  }
  const gaps = [];
  let at = 0;
  for (const span of merged) {
    if (span.start > at) gaps.push({ start: at, end: span.start, edge: at === 0 });
    at = Math.max(at, span.end);
  }
  if (at < limit) gaps.push({ start: at, end: limit, edge: true });

  // Room-bed selection follows erm's quiet-region idea (MIT), using our envelope instead of decoding again.
  const candidates = [];
  const minFrames = Math.ceil(min / step);
  const maxFrames = Math.max(minFrames, Math.floor(max / step));
  for (const gap of gaps) {
    const i0 = Math.max(0, Math.ceil((gap.start - 1e-9) / step));
    const i1 = Math.min(db.length, Math.floor((gap.end + 1e-9) / step));
    const longest = Math.min(maxFrames, i1 - i0);
    for (let n = longest; n >= minFrames; n--) {
      let found = false;
      for (let i = i0; i + n <= i1; i++) {
        const xs = db.slice(i, i + n);
        if (xs.some((v) => !Number.isFinite(v))) continue;
        const mid = median(xs);
        if (mid > floor + quietDb || Math.max(...xs) > mid + spikeDb) continue;
        candidates.push({ start: i * step, end: (i + n) * step, db: mid, edge: gap.edge });
        found = true;
      }
      if (found) break; // this gap's longest clean windows are enough
    }
  }
  candidates.sort((a, b) => Number(b.edge) - Number(a.edge) || (b.end - b.start) - (a.end - a.start) || a.db - b.db || a.start - b.start);
  const best = candidates[0];
  if (!best || best.end - best.start <= trim * 2) return null;
  return { start: r3(best.start + trim), end: r3(best.end - trim), db: r3(best.db) };
}

/** Carry a source-time level envelope through the kept segments, which are concatenated in reel time. */
export function remapEnvelope(env, segments) {
  const step = Number(env?.step);
  const source = env?.db;
  if (!(step > 0) || !Array.isArray(source) || !source.length || !Array.isArray(segments) || !segments.length) return { step: step > 0 ? step : 0.02, db: [] };
  const kept = segments.filter((s) => Number.isFinite(s?.start) && Number.isFinite(s?.end) && s.end > s.start);
  if (kept.length !== segments.length) return { step, db: [] };
  const sourceDuration = source.length * step;
  if (kept.some((s) => s.start < 0 || s.end > sourceDuration + step)) return { step, db: [] };
  const duration = kept.reduce((sum, s) => sum + s.end - s.start, 0);
  const db = [];
  let seg = 0, off = 0;
  for (let i = 0; i * step < duration - step / 2; i++) {
    const t = i * step;
    while (seg + 1 < kept.length && t >= off + kept[seg].end - kept[seg].start - step / 100) {
      off += kept[seg].end - kept[seg].start;
      seg++;
    }
    const sourceT = kept[seg].start + (t - off);
    const j = Math.min(source.length - 1, Math.max(0, Math.floor((sourceT + step / 100) / step)));
    db.push(Number.isFinite(source[j]) ? source[j] : -120);
  }
  return { step, db };
}

/** One ffmpeg pass: trim+concat the kept segments, optional audio clean-up, constant frame rate.
 *  hdr: convert BT.2020/HLG video to tagged BT.709 SDR (captions disappear in HyperFrames otherwise; see hdr.mjs). */
/**
 * Voice chain, in signal order: sum to mono (phone side mics add comb filtering), high-pass, spectral denoise, de-ess,
 * gentle compression, a limiter, then loudness to -16 LUFS (the delivered mix is normalized again to -14 at the end).
 * Studio sound (studio.mjs) denoises the voice with DeepFilterNet first and passes it in as `audioInput` with its own
 * chain (leveler + de-click instead of the spectral denoiser).
 */
export const VOICE_CHAIN = "pan=mono|c0=0.5*c0+0.5*c1,highpass=f=80,afftdn=nr=12:nf=-45:tn=1,deesser=i=0.4:m=0.5:f=0.5,acompressor=threshold=0.09:ratio=3:attack=10:release=150:makeup=2,alimiter=limit=0.89:attack=5:release=50,loudnorm=I=-16:TP=-1.5:LRA=11,aformat=channel_layouts=stereo";

const FINISH_TARGETS = { luma: 0.388, contrast: 0.238, saturation: 0.339, warmth: 0.03 };
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const short = (n, places = 4) => Number(n.toFixed(places)).toString();
const median = (xs) => {
  const sorted = [...xs].filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return NaN;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * One stable finishing chain for a whole source clip. Inputs are normalized measurements (0..1, except warmth,
 * which is signed red minus blue). The controls are ceilings: good footage keeps identity tone and colour.
 */
export function finishFilter(stats, options = {}) {
  if (options.enabled === false || !stats || ![stats.luma, stats.contrast, stats.saturation, stats.warmth].every(Number.isFinite)) return "";
  const filters = [];
  const maxEv = clamp(Number(options.maxEv ?? 0.2) || 0, 0, 1);
  let ev = 0;
  if (options.exposure === "auto" || options.exposure == null) {
    if (stats.luma < FINISH_TARGETS.luma - 0.015) ev = clamp(Math.log2(FINISH_TARGETS.luma / Math.max(0.01, stats.luma)), 0, maxEv);
  } else if (Number.isFinite(Number(options.exposure))) {
    ev = clamp(Number(options.exposure), -maxEv, maxEv);
  }
  const contrastMax = clamp(Number(options.contrast ?? 0.06) || 0, 0, 0.2);
  const contrast = stats.contrast < FINISH_TARGETS.contrast - 0.01
    ? Math.min(contrastMax, FINISH_TARGETS.contrast - stats.contrast)
    : 0;
  if (Math.abs(ev) > 0.001 || contrast > 0.001) {
    const gain = 2 ** ev;
    const point = (x) => {
      const lift = (gain - 1) * x * (1 - x);
      const shape = x < 0.5 ? -contrast * (0.5 - x) : contrast * (x - 0.5);
      return clamp(x + lift + shape, 0, 1);
    };
    filters.push(`curves=all='0/0 0.18/${short(point(0.18))} 0.5/${short(point(0.5))} 0.82/${short(point(0.82))} 1/1'`);
  }

  if ((options.wb === "auto" || options.wb == null) && (Number(options.maxKelvin ?? 300) || 0) > 0) {
    const delta = stats.warmth - FINISH_TARGETS.warmth;
    if (Math.abs(delta) > 0.015) {
      const maxKelvin = clamp(Number(options.maxKelvin ?? 300), 0, 2000);
      const kelvin = clamp((delta / 0.1) * maxKelvin, -maxKelvin, maxKelvin);
      const balance = kelvin / 7500;
      filters.push(`colorbalance=rm=${short(-balance)}:bm=${short(balance)}`); // no pl=1: preserving lightness posterised saturated neon on real footage (2026-10-30 test)
    }
  }

  const saturationFloor = clamp(Number(options.saturation ?? 0.94), 0.5, 1);
  const excessSaturation = stats.saturation - FINISH_TARGETS.saturation;
  if (excessSaturation > 0.015) {
    const correction = clamp((excessSaturation - 0.015) / 0.065, 0, 1);
    const saturation = 1 - (1 - saturationFloor) * correction;
    if (saturation < 0.999) filters.push(`hue=s=${short(saturation)}`);
  }

  if (options.denoise === "light") filters.push("hqdn3d=0.8:0.6:3:2.5");
  const sharpen = options.sharpen === "auto"
    ? (Number.isFinite(stats.sharpness) && stats.sharpness < 0.045 ? 0.22 : 0)
    : clamp(Number(options.sharpen) || 0, 0, 0.35);
  if (sharpen > 0) filters.push(`unsharp=5:5:${short(sharpen)}:5:5:0`);
  const grain = clamp(Number(options.grain) || 0, 0, 1);
  if (grain > 0) filters.push(`noise=alls=${short(grain * 3)}:allf=t+u`);
  return filters.join(",");
}

/** Measure twelve evenly spaced, 96px samples in one ffmpeg decode (or twelve seeks with `seek`). Settings are then held for the whole clip. */
export async function measureClip(input, { duration = null, preFilter = "", seek = false, sampleTimes = null, lumaMode = "rgb24", noAutorotate = false } = {}) {
  if (!["rgb24", "signalstats"].includes(lumaMode)) throw new Error("unknown luma measurement domain");
  if (sampleTimes && (!Array.isArray(sampleTimes) || sampleTimes.length !== 12 || Array.from(sampleTimes).some((v) => !Number.isFinite(v) || v < 0))) throw new Error("expected twelve finite sample times");
  if (!(duration > 0)) {
    const { out } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", input], { capture: true });
    duration = Number(out.trim());
  }
  if (!(duration > 0)) throw new Error("source duration is unavailable");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-finish-"));
  const raw = path.join(dir, "sample.rgb");
  const frameBytes = 96 * 96 * 3;
  try {
    const sampleRate = 12 / duration;
    const first = duration / 24;
    const vf = [
      preFilter,
      `fps=fps=${short(sampleRate, 8)}:start_time=${short(first, 8)}:round=near`,
      "scale=96:96:flags=area",
      "signalstats",
      "metadata=print:file=-",
      "format=rgb24",
    ].filter(Boolean).join(",");
    let result, pixels;
    const rotation = noAutorotate ? NO_AUTOROTATE : [];
    if (seek || sampleTimes) {
      // Long sources (a 30+ minute keynote) are sampled by seeking to the same 12 points instead of decoding every frame.
      const frameVf = [preFilter, "scale=96:96:flags=area", "signalstats", "metadata=print:file=-", "format=rgb24"].filter(Boolean).join(",");
      const outs = [], chunks = [];
      for (let frame = 0; frame < 12; frame++) {
        const one = path.join(dir, `sample-${frame}.rgb`);
        const r = await run("ffmpeg", ["-y", "-hide_banner", "-nostats", "-loglevel", "error", ...rotation, "-ss", short(sampleTimes?.[frame] ?? first + frame / sampleRate, 6), "-i", input, "-an", "-vf", frameVf, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", one], { capture: true });
        outs.push(r.out, r.err); chunks.push(fs.readFileSync(one));
      }
      result = { out: outs.join("\n"), err: "" };
      pixels = Buffer.concat(chunks);
    } else {
      result = await run("ffmpeg", ["-y", "-hide_banner", "-nostats", "-loglevel", "error", ...rotation, "-i", input, "-an", "-vf", vf, "-frames:v", "12", "-pix_fmt", "rgb24", "-f", "rawvideo", raw], { capture: true });
      pixels = fs.readFileSync(raw);
    }
    const frames = Math.floor(pixels.length / frameBytes);
    const yavg = [...`${result.out}\n${result.err}`.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
    if (pixels.length !== 12 * frameBytes || (lumaMode === "signalstats" && yavg.length < 12)) throw new Error(`expected 12 samples, got ${frames}`);
    const lumas = [], contrasts = [], saturations = [], warmth = [], sharpness = [];
    for (let frame = 0; frame < 12; frame++) {
      const base = frame * frameBytes;
      const ys = new Float64Array(96 * 96);
      let satSum = 0, warmSum = 0, ySum = 0;
      for (let p = 0; p < 96 * 96; p++) {
        const off = base + p * 3;
        const r = pixels[off], g = pixels[off + 1], b = pixels[off + 2];
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        ys[p] = y;
        ySum += y;
        const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
        satSum += hi ? (hi - lo) / hi : 0;
        if (y >= 38 && y <= 230) warmSum += (r - b) / 255;
      }
      const yMean = ySum / ys.length;
      lumas.push(yMean / 255);
      let variance = 0, edges = 0, edgeCount = 0;
      for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
        const p = y * 96 + x;
        variance += (ys[p] - yMean) ** 2;
        if (x) { edges += Math.abs(ys[p] - ys[p - 1]); edgeCount++; }
        if (y) { edges += Math.abs(ys[p] - ys[p - 96]); edgeCount++; }
      }
      contrasts.push(Math.sqrt(variance / ys.length) / 255);
      saturations.push(satSum / ys.length);
      warmth.push(warmSum / ys.length);
      sharpness.push(edges / edgeCount / 255);
    }
    return {
      // Exposure uses the same display RGB samples as contrast, independent of source bit depth.
      // The daily finish explicitly retains its legacy YAVG domain.
      luma: lumaMode === "signalstats" ? median(yavg.slice(0, 12)) / 255 : median(lumas),
      contrast: median(contrasts),
      saturation: median(saturations),
      warmth: median(warmth),
      sharpness: median(sharpness),
      frames: 12,
      diagnostics: { nativeYavg: median(yavg.slice(0, 12)) },
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function applyCuts(input, segments, output, { hasAudio = true, cleanAudio = true, fps = 30, hdr = false, scaleTo = null, encoder = "auto", audioInput = null, voiceChain = VOICE_CHAIN, roomTone = null, finish = null, sourceDuration = null, finishMeasurement = null, mirror = false } = {}) {
  const baseVideoFilters = [hdr ? SDR_FILTER : null, mirror ? "hflip" : null, scaleTo ? `scale=${scaleTo.width}:${scaleTo.height}:force_original_aspect_ratio=increase:force_divisible_by=2` : null].filter(Boolean);
  let measured = finishMeasurement;
  if (finish?.enabled && !measured) {
    try {
      const stats = await measureClip(input, { duration: sourceDuration, preFilter: baseVideoFilters.join(","), lumaMode: "signalstats" });
      measured = { stats, chain: finishFilter(stats, finish) };
      log(`finish: luma ${stats.luma.toFixed(3)}, contrast ${stats.contrast.toFixed(3)}, saturation ${stats.saturation.toFixed(3)}, warmth ${stats.warmth >= 0 ? "+" : ""}${stats.warmth.toFixed(3)}, sharpness ${stats.sharpness.toFixed(3)} → ${measured.chain || "identity"}`);
    } catch (error) {
      measured = { stats: null, chain: "", failed: true };
      warn(`finish: measurement failed (${String(error.message).split("\n")[0]}); skipped`);
    }
  }
  const parts = [];
  const maps = [];
  // audioInput: a denoised voice WAV on the source's timeline replaces the source's own audio track.
  const ain = audioInput ? "[1:a]" : "[0:a]";
  const cutDuration = segments.reduce((sum, s) => sum + s.end - s.start, 0);
  const useRoomTone = hasAudio && Number.isFinite(roomTone?.start) && Number.isFinite(roomTone?.end) && roomTone.end > roomTone.start && cutDuration > 0;
  segments.forEach((s, i) => {
    parts.push(`[0:v]trim=start=${s.start}:end=${s.end},setpts=PTS-STARTPTS[v${i}]`);
    if (hasAudio) {
      const d = s.end - s.start;
      const f = Math.min(0.02, d / 4);
      parts.push(`${ain}atrim=start=${s.start}:end=${s.end},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${f}:curve=qsin,afade=t=out:st=${r3(d - f)}:d=${f}:curve=qsin[a${i}]`);
    }
    maps.push(hasAudio ? `[v${i}][a${i}]` : `[v${i}]`);
  });
  let fc = `${parts.join(";")};${maps.join("")}concat=n=${segments.length}:v=1:a=${hasAudio ? 1 : 0}[vcat]${hasAudio ? "[a]" : ""}`;
  // HDR (HLG/PQ, BT.2020) sources become tagged BT.709 SDR so the renderer composites captions normally.
  // Scale down to cover the canvas (never up): a 4K phone clip encodes and renders 4x faster at 1080p, and the
  // composer crops to the canvas anyway. A wider source keeps its full width for panning.
  const vf = [...baseVideoFilters, measured?.chain || null].filter(Boolean).join(",");
  fc += `;[vcat]${vf || "null"}[v]`;
  let audioOut = "[a]";
  if (useRoomTone) {
    const samples = Math.max(1, Math.floor((roomTone.end - roomTone.start) * 48000));
    fc += `;${ain}atrim=start=${roomTone.start}:end=${roomTone.end},asetpts=PTS-STARTPTS,aresample=48000,aloop=loop=-1:size=${samples},atrim=duration=${r3(cutDuration)},asetpts=PTS-STARTPTS,volume=-12dB[room];[a][room]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[abed]`;
    audioOut = "[abed]";
  }
  if (hasAudio && cleanAudio) {
    fc += `;${audioOut}${voiceChain}[ao]`;
    audioOut = "[ao]";
  }
  const common = [
    "-y", "-loglevel", "error", "-stats",
    "-i", input,
    ...(audioInput ? ["-i", audioInput] : []),
    "-filter_complex", fc,
    "-map", "[v]",
    ...(hasAudio ? ["-map", audioOut] : ["-an"]),
    "-fps_mode", "cfr", "-r", String(fps),
  ];
  const tail = [
    "-pix_fmt", "yuv420p",
    ...(hdr ? SDR_TAGS : []),
    ...(hasAudio ? ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"] : []),
    "-movflags", "+faststart",
    output,
  ];
  // The Apple hardware encoder is several times faster than libx264 for this intermediate; fall back if it is missing.
  const useHw = encoder === "videotoolbox" || (encoder === "auto" && process.platform === "darwin" && process.env.REEL_SW_ENCODE !== "1");
  try {
    if (useHw) {
      try {
        await run("ffmpeg", [...common, "-c:v", "h264_videotoolbox", "-q:v", "72", "-allow_sw", "1", ...tail], { quiet: true });
        return output;
      } catch (e) {
        if (encoder === "videotoolbox") throw e;
      }
    }
    await run("ffmpeg", [...common, "-c:v", "libx264", "-preset", "medium", "-crf", "18", ...tail]);
    return output;
  } catch (e) {
    if (measured?.chain) {
      warn(`finish: filter failed (${String(e.message).split("\n")[0]}); retrying without it`);
      return applyCuts(input, segments, output, { hasAudio, cleanAudio, fps, hdr, scaleTo, encoder, audioInput, voiceChain, roomTone, finish, sourceDuration, finishMeasurement: { ...measured, chain: "", failed: true } });
    }
    if (!useRoomTone) throw e;
    warn("room tone: mix failed, cuts fade to silence as before");
    return applyCuts(input, segments, output, { hasAudio, cleanAudio, fps, hdr, scaleTo, encoder, audioInput, voiceChain, roomTone: null, finish, sourceDuration, finishMeasurement: measured });
  }
}

/** Audio level every `step` seconds, in dBFS, from the first audio track (one ffmpeg pass, mono 16 kHz). */
export async function audioEnvelope(input, { step = 0.02 } = {}) {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const tmp = path.join(os.tmpdir(), `reel-env-${process.pid}-${Date.now()}.raw`);
  await run("ffmpeg", ["-y", "-loglevel", "error", "-i", input, "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-f", "s16le", tmp]);
  try {
    const buf = fs.readFileSync(tmp);
    const n = Math.floor(16000 * step);
    const db = [];
    for (let off = 0; off + n * 2 <= buf.length; off += n * 2) {
      let sum = 0;
      for (let k = 0; k < n; k++) { const v = buf.readInt16LE(off + k * 2); sum += v * v; }
      const rms = Math.sqrt(sum / n) / 32768;
      db.push(rms > 0 ? 20 * Math.log10(rms) : -120);
    }
    return { step, db };
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * Never cut a sound. Transcript timings can be off by a few hundred ms (Whisper starts words early, Scribe has been
 * seen ending one early), so every silence gap is checked against the real audio level. Loud frames inside a gap are
 * kept: the cut shrinks to the longest quiet run, or is dropped when no run is long enough. Gaps that also remove a
 * filler, stutter or bad take are left alone (those cuts are meant to remove sound). The first and last gaps are
 * checked too, so a clipped opening word is not trimmed away.
 * Returns { cuts, restored } with segments, removed and keptDuration rebuilt.
 */
export function guardSilenceCuts(cuts, env, duration, { minLen = 0.12, margin = 0.04, minLoud = 0.08, reach = 1.0 } = {}) {
  const { step, db } = env;
  if (!db.length) return { cuts, restored: 0 };
  // Room noise is measured inside the planned gaps, not across the speech: that is where the floor matters.
  const gapDb = [];
  let tg = 0;
  for (const s of [...cuts.segments, { start: duration, end: duration }]) {
    for (let i = Math.floor(tg / step); i < Math.min(db.length, Math.floor(s.start / step)); i++) gapDb.push(db[i]);
    tg = s.end;
  }
  const sorted = (gapDb.length >= 10 ? gapDb : [...db]).sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const loudDb = Math.min(-30, Math.max(-48, floor + 12)); // a little above this recording's room noise
  // A sound counts only when it lasts: a breath or a click is a frame or two, a word is not.
  const minRun = Math.max(1, Math.round(minLoud / step));
  const loud = (t0, t1) => {
    const out = [];
    const i0 = Math.max(0, Math.floor(t0 / step)), i1 = Math.min(db.length, Math.ceil(t1 / step));
    let run = [];
    for (let i = i0; i <= i1; i++) {
      if (i < i1 && db[i] > loudDb) { run.push(i); continue; }
      if (run.length >= minRun) out.push(...run);
      run = [];
    }
    return out;
  };
  const intentional = cuts.removed.filter((r) => r.reason !== "silence");
  const touchesIntentional = (a, b) => intentional.some((r) => r.start < b && r.end > a);
  const segs = cuts.segments.map((s) => ({ ...s }));
  let restored = 0;

  // Only sound within `reach` s of a word is a word the transcript timed short. Sound further from any word is the
  // room, a fan or Greg reading the chat (6 s of it came back into an IMG_4766 clip, Nov 27), not speech to keep.
  // Leading and trailing silence: pull the first/last segment out to cover any sound.
  if (segs.length && segs[0].start > 0 && !touchesIntentional(0, segs[0].start)) {
    const hits = loud(Math.max(0, segs[0].start - reach), segs[0].start);
    if (hits.length) { segs[0].start = r3(Math.max(0, hits[0] * step - margin)); restored++; }
  }
  const last = segs[segs.length - 1];
  if (last && last.end < duration && !touchesIntentional(last.end, duration)) {
    const hits = loud(last.end, Math.min(duration, last.end + reach));
    if (hits.length) { last.end = r3(Math.min(duration, (hits[hits.length - 1] + 1) * step + margin)); restored++; }
  }

  // Gaps between segments.
  const out = [segs[0]];
  for (let k = 1; k < segs.length; k++) {
    const prev = out[out.length - 1];
    const cur = segs[k];
    const g0 = prev.end, g1 = cur.start;
    const near = (i) => i * step <= g0 + reach || i * step >= g1 - reach;
    const hits = g1 > g0 && !touchesIntentional(g0, g1) ? loud(g0, g1).filter(near) : [];
    if (!hits.length) { out.push(cur); continue; }
    restored++;
    // Longest quiet run inside the gap.
    let best = null, runStart = null;
    const i0 = Math.floor(g0 / step), i1 = Math.ceil(g1 / step);
    for (let i = i0; i <= i1; i++) {
      const quiet = i < i1 && !(db[i] > loudDb && near(i));
      if (quiet && runStart == null) runStart = i;
      if (!quiet && runStart != null) {
        if (!best || i - runStart > best[1] - best[0]) best = [runStart, i];
        runStart = null;
      }
    }
    if (best && (best[1] - best[0]) * step - 2 * margin >= minLen) {
      prev.end = r3(Math.max(g0, best[0] * step + margin));
      cur.start = r3(Math.min(g1, best[1] * step - margin));
      out.push(cur);
    } else {
      prev.end = cur.end; // nothing quiet enough to cut: keep the whole gap
    }
  }

  const silences = [];
  let t = 0;
  for (const s of out) {
    if (s.start - t > 0.001) silences.push({ start: r3(t), end: s.start, reason: "silence" });
    t = s.end;
  }
  if (duration - t > 0.001) silences.push({ start: r3(t), end: r3(duration), reason: "silence" });
  const kept = out.reduce((acc, s) => acc + (s.end - s.start), 0);
  const planned = cuts.removed.filter((r) => r.reason === "silence").length;
  return {
    cuts: { ...cuts, segments: out, removed: [...intentional, ...silences].sort((a, b) => a.start - b.start), keptDuration: r3(kept) },
    restored,
    noisy: planned >= 4 && restored / planned > 0.5,
  };
}


/**
 * Take ranges out of a cut plan (source seconds), for the master gate's dead-air retry: every kept segment that
 * overlaps a range is split around it. Returns a new cuts object with segments, removed and keptDuration rebuilt.
 */
export function removeRanges(cuts, ranges = [], reason = "dead-air") {
  const cutsOut = { ...cuts, removed: [...(cuts.removed || [])] };
  let segs = cuts.segments.map((x) => ({ ...x }));
  for (const r of ranges) {
    const a = Number(r.start), b = Number(r.end);
    if (!(b > a)) continue;
    segs = segs.flatMap((sg) => {
      if (b <= sg.start || a >= sg.end) return [sg];
      const parts = [];
      if (a > sg.start + 0.05) parts.push({ ...sg, end: r3(a) });
      if (b < sg.end - 0.05) parts.push({ ...sg, start: r3(b) });
      return parts;
    });
    cutsOut.removed.push({ start: r3(a), end: r3(b), reason });
  }
  cutsOut.segments = segs;
  cutsOut.removed.sort((x, y) => x.start - y.start);
  cutsOut.keptDuration = r3(segs.reduce((acc, sg) => acc + (sg.end - sg.start), 0));
  return cutsOut;
}

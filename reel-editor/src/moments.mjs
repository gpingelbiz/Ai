import { r3 } from "./util.mjs";
import { noDashes } from "./text.mjs";

/**
 * Clean-edge clip picking (after jevcut, cutawan and ripeclips, all MIT). Claude never writes a timestamp: code
 * numbers every sentence (L012) and every real place a clip could start or end (a sentence end, a pause), Claude
 * points at labels, and code maps labels back to times. Pass 1 finds the moments by their quotable line; pass 2
 * picks, for each moment, the opening among the real boundaries before it and the EARLIEST ending that completes
 * the thought. A gate then rejects openings that lean on something said before (a dangling "that", "and", "so").
 */

const END_MARK = /[.!?]["'”’)\]]*$/;
const TRAIL = /(\.\.\.|…)["'”’)\]]*$/;
// A sentence end, not a trail-off ("But it's...").
export const sentenceEnd = (text) => END_MARK.test(String(text).trim()) && !TRAIL.test(String(text).trim());

/** Sentences as addressable lines: [{id:"L000", i0, i1, start, end, text}]. A pause of `pause` s also ends one. */
export function sentenceLines(words, { pause = 0.9, maxWords = 40 } = {}) {
  const out = [];
  let i0 = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i], next = words[i + 1];
    const gap = next ? next.start - w.end : Infinity;
    if (sentenceEnd(String(w.text).trim()) || gap >= pause || i - i0 + 1 >= maxWords || !next) {
      const ws = words.slice(i0, i + 1);
      out.push({ id: `L${String(out.length).padStart(3, "0")}`, i0, i1: i, start: r3(ws[0].start), end: r3(ws[ws.length - 1].end), text: ws.map((x) => x.text).join(" ") });
      i0 = i + 1;
    }
  }
  return out;
}

/**
 * Energy per line, the non-LLM salience from auto-video-editor (MIT): loudness against the recording's median,
 * speech rate against its median, and exclamations. Returns [{id, loud, fast, tag}] with tag "" | "[energy]".
 */
export function lineEnergy(lines, envelope, { top = 0.12 } = {}) {
  const db = envelope?.db || [], step = envelope?.step || 0.02;
  const meanDb = (a, b) => {
    const s = Math.max(0, Math.floor(a / step)), e = Math.min(db.length, Math.ceil(b / step));
    const v = db.slice(s, e).filter((x) => x > -70);
    return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null;
  };
  const rows = lines.map((l) => ({ id: l.id, db: meanDb(l.start, l.end), wps: (l.i1 - l.i0 + 1) / Math.max(0.3, l.end - l.start), bang: /!/.test(l.text) }));
  const med = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const mDb = med(rows.map((r) => r.db)), mWps = med(rows.map((r) => r.wps));
  // A score per line (dB over the median, plus speech rate over the median, plus an exclamation), and only the top
  // `top` share gets the tag: a hint is useless when half the transcript carries it.
  const words = (l) => l.i1 - l.i0 + 1;
  const score = rows.map((r, k) => (words(lines[k]) < 4 || r.db == null ? -Infinity : (r.db - mDb) / 3 + (mWps > 0 ? (r.wps / mWps - 1) * 2 : 0) + (r.bang ? 1 : 0)));
  const cut = [...score].filter(Number.isFinite).sort((a, b) => b - a)[Math.max(0, Math.floor(rows.length * top) - 1)] ?? Infinity;
  return rows.map((r, k) => {
    const on = Number.isFinite(score[k]) && score[k] >= Math.max(1, cut);
    return { id: r.id, loud: r.db != null && r.db - mDb >= 3, fast: mWps > 0 && r.wps >= 1.25 * mWps, tag: on ? "[energy]" : "" };
  });
}

/** Real places a clip can start or end: before a sentence and after it. [{at, kind, line}] in time order. */
export function cutPoints(lines, words) {
  const pts = [];
  for (const l of lines) {
    const prev = words[l.i0 - 1], next = words[l.i1 + 1];
    // Start just before the first word (inside the silence when there is one); end just after the last word decays.
    const startAt = prev ? Math.max(prev.end, l.start - 0.15) : Math.max(0, l.start - 0.15);
    const endAt = next ? Math.min(next.start, l.end + 0.25) : l.end + 0.25;
    // A real start follows a finished sentence (the line before ended one), not just any pause.
    pts.push({ at: r3(startAt), kind: "start", line: l.id, sentence: !prev || sentenceEnd(String(prev.text).trim()) });
    pts.push({ at: r3(endAt), kind: "end", line: l.id, sentence: sentenceEnd(l.text.trim()) });
  }
  return pts;
}

/** Pass 1 prompt: find moments by their quotable line. The transcript carries line labels, no times. */
export function momentsPrompt({ lines, energy = [], count, duration, voice = "", minLen = 30, maxLen = 90 }) {
  const tag = new Map(energy.map((e) => [e.id, e.tag]));
  const mark = (l) => `${l.id}${tag.get(l.id) ? " " + tag.get(l.id) : ""}| ${l.text}`;
  return [
    "You are a short-form editor mining one long talking-head recording for Instagram reels. Reply with JSON only; use no tools.",
    `The recording is ${Math.round(duration / 60)} minutes. Find up to ${count * 3} moments that would hold a cold viewer as a ${minLen}-${maxLen} second reel: a claim or value said plainly, one idea, its proof, and a payoff where the lesson lands, with specifics (numbers, names, real moments) and a line worth quoting. Prefer the speaker being direct; skip warm-ups, housekeeping, thanks, the talk's own recap, reading the chat or answering viewers, and anything that only makes sense after an earlier part of the talk. For a question-and-answer, the answer is the moment.`,
    "Each moment is named by its ANCHOR: the one line a viewer would quote. Point at lines by their label (L012); never write times.",
    "The anchor is said first in the reel, so it must be a full claim that makes sense on its own to someone who heard nothing else: never the answer to a question asked nearby, an item from a list, a recap of what was just explained (\"One change and keep the floor.\"), or a line about someone not named in it. Never anchor on the talk's own wrap-up or recap (after \"let me bring this home\", \"to recap\"): that stretch runs through several ideas.",
    "Lines marked [energy] were said louder or faster than usual: a hint, not a rule.",
    "Score 0-100 for how well it would hold a cold viewer, and write a hook: 4-8 words, true to what is said, the key phrase in *asterisks* taken word for word from the anchor line (the reel opens on the line that says it), and no dashes.",
    voice ? `\nVoice:\n${voice.trim()}` : "",
    "",
    ...lines.map(mark),
    "",
    'Reply: {"moments":[{"anchor":"L042","hook":"...","why":"one line","score":0-100}]}',
  ].join("\n");
}

/**
 * Pass 1 asked several times, merged (IMG_4766 v6, Nov 29: one ask picked different moments run to run, and the three
 * new ones were the three recuts). Anchors within `near` seconds of each other are one moment. A moment's votes are
 * the asks that named a line within `voteNear` seconds of it, and moments rank by votes, then by their mean score over
 * the asks that found them. Each
 * keeps the anchor most asks named (then the higher score), and one other anchor as an alternate, tried only when the
 * first cannot be built into a clip (the same passage read as "a bad day isn't a lost day" in one ask and "a floor
 * under the floor" in another). Returns up to `limit` moments, the first `alternateFor` of them with their alternates,
 * best first, deterministic.
 */
export const MOMENT_PASSES = 3;
export function mergeMoments(runs, lines, { near = 25, voteNear = 45, limit = 24, alternates = 1, alternateFor = limit } = {}) {
  const index = new Map(lines.map((l, k) => [l.id, k]));
  const all = [];
  runs.forEach((run, r) => {
    const seen = new Set();
    for (const m of run || []) {
      const k = index.get(m?.anchor);
      if (k == null || seen.has(m.anchor)) continue;
      seen.add(m.anchor);
      all.push({ anchor: m.anchor, k, t: lines[k].start, score: Math.max(0, Math.min(100, Number(m.score) || 0)), hook: noDashes(m.hook), why: String(m.why || "").trim(), run: r });
    }
  });
  all.sort((a, b) => b.score - a.score || a.k - b.k || a.run - b.run);
  const groups = [];
  for (const c of all) {
    const g = groups.find((x) => Math.abs(x.t - c.t) <= near);
    if (g) g.members.push(c); else groups.push({ t: c.t, members: [c] });
  }
  const mean = (xs) => xs.reduce((n, x) => n + x, 0) / xs.length;
  const ranked = groups.map((g) => {
    const runsIn = [...new Set(g.members.map((m) => m.run))];
    // Each ask counts once, by its best score in the group.
    const score = mean(runsIn.map((r) => Math.max(...g.members.filter((m) => m.run === r).map((m) => m.score))));
    const byAnchor = [...new Set(g.members.map((m) => m.anchor))].map((anchor) => {
      const ms = g.members.filter((m) => m.anchor === anchor);
      return { anchor, k: ms[0].k, named: new Set(ms.map((m) => m.run)).size, score: mean(ms.map((m) => m.score)), best: ms[0] };
    }).sort((a, b) => b.named - a.named || b.score - a.score || a.k - b.k);
    // A long story is anchored on different lines by different asks (the ice block: "walk away right before it pays",
    // "the heat wasn't wasted", "but something is"), so an ask votes for the moment when it named any line within
    // `voteNear` seconds of it.
    const votes = new Set(all.filter((c) => Math.abs(c.t - g.t) <= voteNear).map((c) => c.run)).size;
    return { votes, score, k: byAnchor[0].k, byAnchor };
  }).sort((a, b) => b.votes - a.votes || b.score - a.score || a.k - b.k).slice(0, limit);
  const out = [];
  ranked.forEach((g, rank) => {
    g.byAnchor.slice(0, 1 + (rank < alternateFor ? alternates : 0)).forEach((a, n) => out.push({
      anchor: a.anchor, hook: a.best.hook, why: a.best.why, score: Math.round(g.score), votes: g.votes, asks: runs.length, ...(n ? { alternateOf: g.byAnchor[0].anchor } : {}),
    }));
  });
  return out;
}

/** The region around an anchor: openings (O labels) up to `before` s earlier, endings (E labels) that keep it in range. */
export function region(lines, points, anchorId, { before = 45, min = 25, max = 90 } = {}) {
  const ai = lines.findIndex((l) => l.id === anchorId);
  if (ai < 0) return null;
  const a = lines[ai];
  // Only whole-sentence boundaries are offered when there are any: a pause mid-sentence is a real silence but not
  // a place a clip can start or finish.
  const whole = (list) => (list.some((p) => p.sentence) ? list.filter((p) => p.sentence) : list);
  const opens = whole(points.filter((p) => p.kind === "start" && p.at <= a.start + 0.01 && p.at >= a.start - before));
  if (!opens.length) return null;
  const earliest = Math.min(...opens.map((p) => p.at));
  const ends = whole(points.filter((p) => p.kind === "end" && p.at >= a.end - 0.01 && p.at - earliest <= max && p.at - a.start <= max));
  if (!ends.length) return null;
  const first = lines.findIndex((l) => l.id === opens[0].line);
  const last = lines.findIndex((l) => l.id === ends[ends.length - 1].line);
  const O = opens.map((p, k) => ({ ...p, label: `O${k + 1}` }));
  const E = ends.map((p, k) => ({ ...p, label: `E${k + 1}` }));
  const text = [];
  for (let k = first; k <= last; k++) {
    const l = lines[k];
    const o = O.find((p) => p.line === l.id);
    const e = E.find((p) => p.line === l.id);
    text.push(`${o ? `«${o.label}» ` : ""}${l.id === anchorId ? ">> " : ""}${l.text}${e ? ` «${e.label}»` : ""}`);
  }
  return { anchor: anchorId, opens: O, ends: E, text: text.join("\n"), min, max };
}

/** Pass 2 prompt: for every region, the opening and the earliest complete ending, by label. */
export function edgesPrompt(regions) {
  return [
    "You are tightening reel clips cut from a long recording. Reply with JSON only; use no tools.",
    "For each region below, the line marked >> is the moment's anchor. «O1», «O2»... mark the real places the clip may START; «E1», «E2»... mark where it may END.",
    "Opening: pick the latest opening that still makes sense to someone who saw nothing before: it must not lean on an earlier line (no dangling 'that', 'this', 'it', 'they', 'and', 'but', 'so' pointing back), and it should put a stake or a question in the first words. If the anchor is an answer, start on the answer or on the shortest setup it needs.",
    "Ending: pick the EARLIEST ending where the thought is complete and the payoff has landed. Never end on a setup, a question, or a half-finished list. Do not run on into the next topic.",
    "If no opening or no ending works, set ok to false and say why.",
    "",
    ...regions.map((r, i) => `=== Region ${i + 1} (anchor ${r.anchor})\n${r.text}`),
    "",
    'Reply: {"edges":[{"region":1,"open":"O2","end":"E3","ok":true,"note":"one line"}]}',
  ].join("\n");
}

/**
 * Pass 2 in batches of `size` regions, asked at the same time: all 15 regions of a 23-minute recording in one prompt
 * took Claude 488 s (IMG_4766, 2026-11-09), past any sane timeout. `ask(prompt)` resolves to the reply's parsed JSON.
 * Region numbers come back counted across all regions. A batch that fails only loses its own regions (they drop as
 * "no edges came back"); `onFail(error, from, to)` hears about it. Throws only when every batch failed.
 */
export async function askEdges(regions, ask, { size = 5, onFail = () => {} } = {}) {
  const batches = [];
  for (let i = 0; i < regions.length; i += size) batches.push(i);
  const replies = await Promise.allSettled(batches.map((i) => ask(edgesPrompt(regions.slice(i, i + size)))));
  const edges = [];
  replies.forEach((r, b) => {
    const from = batches[b], to = Math.min(regions.length, from + size);
    if (r.status === "rejected") return onFail(r.reason, from + 1, to);
    for (const e of r.value?.edges || []) {
      const n = Number(e.region);
      if (n >= 1 && n <= to - from) edges.push({ ...e, region: from + n });
    }
  });
  if (batches.length && replies.every((r) => r.status === "rejected")) throw replies[0].reason;
  return edges;
}

// "So" is left out: a story often opens on it ("So I heard this once...") without pointing back at anything.
// Reply words ("No, because...", "Yeah, totally") answer someone the viewer never heard.
const LEANS = new Set(["and", "but", "because", "which", "that", "this", "these", "those", "it", "they", "them", "he", "she", "also", "then", "or", "plus", "no", "yeah", "yes", "yep", "right", "exactly", "okay", "ok", "totally",
  // "It's the decision on a bad day..." / "That's the signal you're one stretch away" answer the line before (IMG_4766, Nov 28).
  "it's", "its", "that's", "thats"]);
// Same words as reel-edges.mjs OPENING_FILLER / CLEAR_OPENER (kept apart: that file imports this one).
const OPEN_FILLER = /^(so|like|um|uh)$/;
const CLEAR_OPEN = /^(?:So\s+(?:I|we|you|he|she|they|here|what|how|when|if|there)\b|Like (?:it or not|I said)\b)/;
const firstWord = (text) => String(text).trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z']/g, "") || "";

/** Code's gate on one clip: [{code, message}] problems with its edges (empty = clean). */
export function edgeProblems(clip, lines, words) {
  const out = [];
  const inside = words.filter((w) => w.start >= clip.start - 0.01 && w.end <= clip.end + 0.01);
  if (!inside.length) return [{ code: "empty", message: "no words in the clip" }];
  const fw = firstWord(inside[0].text);
  if (LEANS.has(fw)) out.push({ code: "leans-back", message: `opens on "${inside[0].text}", which leans on what came before` });
  else if (/[-—]$/.test(String(inside[0].text).trim())) out.push({ code: "leans-back", message: `opens on a false start ("${inside[0].text}")` });
  else if (/^[a-z]/.test(String(inside[0].text).trim()) && !/^i\b/.test(inside[0].text)) {
    const before = words[words.indexOf(inside[0]) - 1];
    if (before && !sentenceEnd(String(before.text).trim())) out.push({ code: "leans-back", message: `opens mid-sentence on "${inside[0].text}"` });
  }
  const lastText = String(inside[inside.length - 1].text).trim();
  if (!sentenceEnd(lastText)) out.push({ code: "mid-sentence-end", message: `ends on "${lastText}", mid-sentence` });
  if (/\?["')]*$/.test(lastText)) out.push({ code: "ends-on-question", message: "ends on a question" });
  const tail = clip.end - inside[inside.length - 1].end;
  if (tail > 0.6) out.push({ code: "dead-air-end", message: `${r3(tail)} s of silence after the last word` });
  const head = inside[0].start - clip.start;
  if (head > 0.5) out.push({ code: "dead-air-start", message: `${r3(head)} s before the first word` });
  return out;
}

/**
 * Turn Claude's picks into clips: map labels to times, enforce length, apply the gate (an opening that leans back
 * moves to the next opening that does not, when one keeps the clip in range), drop overlaps, best first.
 */
export function resolveClips({ moments, regions, edges, lines, words, duration, count, min = 25, max = 90, dropped = [] }) {
  const out = [];
  regions.forEach((r, k) => {
    const m = moments[k];
    const drop = (why) => dropped.push({ anchor: m?.anchor, hook: m?.hook, why });
    if (!r) return drop("no real boundaries around the anchor");
    const e = (edges || []).find((x) => Number(x.region) === k + 1);
    if (!e) return drop("no edges came back");
    if (e.ok === false) return drop(`Claude: ${e.note || "no clean edges"}`);
    let oi = r.opens.findIndex((p) => p.label === e.open);
    let end = r.ends.find((p) => p.label === e.end);
    if (oi < 0 || !end) return drop(`unknown label ${e.open}/${e.end}`);
    // Too short: run on to the next complete ending that reaches the minimum, if one is in the region.
    if (end.at - r.opens[oi].at < min) end = r.ends.find((p) => p.at - r.opens[oi].at >= min) || end;
    const startOf = (i) => r.opens[i].at;
    let clip = { start: startOf(oi), end: Math.min(duration, end.at) };
    // The gate: an opening that leans back moves to the next clean opening that keeps the clip long enough.
    let problems = edgeProblems(clip, lines, words);
    if (problems.some((p) => p.code === "leans-back")) {
      for (let j = oi + 1; j < r.opens.length; j++) {
        const cand = { start: startOf(j), end: clip.end };
        if (cand.end - cand.start < min) break;
        if (!edgeProblems(cand, lines, words).some((p) => p.code === "leans-back")) { clip = cand; oi = j; problems = edgeProblems(clip, lines, words); break; }
      }
    }
    // An ending mid-sentence or on a question runs on to the next whole sentence that ends without one.
    if (problems.some((p) => p.code === "mid-sentence-end" || p.code === "ends-on-question")) {
      for (const p of r.ends.filter((x) => x.at > clip.end + 0.01)) {
        const cand = { start: clip.start, end: Math.min(duration, p.at) };
        if (cand.end - cand.start > max + 5) break;
        const pr = edgeProblems(cand, lines, words);
        if (!pr.some((x) => x.code === "mid-sentence-end" || x.code === "ends-on-question")) { clip = cand; problems = pr; break; }
      }
    }
    const len = clip.end - clip.start;
    if (len < min || len > max + 5) return drop(`${r3(len)} s long`);
    if (out.some((o) => clip.start < o.end && clip.end > o.start)) return drop("overlaps a better clip");
    out.push({ start: r3(clip.start), end: r3(clip.end), hook: noDashes(m.hook), why: String(m.why || "").trim(), score: Math.max(0, Math.min(100, Math.round(Number(m.score) || 0))), anchor: r.anchor, edges: { open: r.opens[oi].label, end: e.end, note: String(e.note || "") }, problems });
    if (problems.length) out[out.length - 1].problems = problems;
  });
  // A clip with an edge problem ranks 10 points lower per problem, so a clean spare beats it.
  const rank = (c) => c.score - 10 * (c.problems?.length || 0);
  return out.sort((a, b) => rank(b) - rank(a)).slice(0, count);
}

/** One line per clip for the log and clips.txt. */
export function describeEdges(c) {
  return c.problems?.length ? `edges: ${c.problems.map((p) => p.message).join("; ")}` : "edges: clean start and finish";
}

/*
 * The shaped picker (Herk Edit Kit rules, MIT: EDITING-PLAYBOOK.md:123, short-form-edit SKILL.md:57/:80/:104 and
 * curiosity-and-entertainment.md:29/:49). A clip is up to three KEPT RANGES, not one window: the claim line first
 * (lifted from later when that is where it is said), then the body in source order, with chat reading, asides and
 * abandoned takes left out, ending on its payoff. Against our one-window clips on IMG_4766 (Nov 27) his rules opened
 * 4.9 vs 3.4 and kept one idea 4.75 vs 2.4. Claude points at line labels; code builds the ranges and enforces the
 * hard rules: no opener that refers back or reads the chat, the payoff inside the clip, 35 to 60 s in all.
 */
// min 30 (was 35, Nov 28): a 35 s floor made pass 2 pad short ideas with another point's setup (IMG_4766 v4 N8 played
// 20 s of "31 degrees / let me walk you through" before its calendar point). Herk: as long as the idea needs.
// maxKeeps was 3 until Nov 29: taking a signpost, a retold story or a line said twice out of the middle of a body needs
// more ranges, and with 3 the smallest gap closed again and brought those lines back (IMG_4766 v6 N8).
export const SHAPE_RULES = Object.freeze({ min: 30, max: 60, maxKeeps: 5, before: 60, after: 75, padIn: 0.08, padOut: 0.12, storySlack: 4, lowPlaying: 25 });

// An opener that leans on the talk around it: a cold viewer never saw "this whole segment" or "those lies".
const REFERS_BACK = /\b(this whole (segment|section|talk|thing|training|call|video)|(that|what) i just (went through|said|showed|covered|mentioned|talked about)|as i (said|mentioned)|like i said|earlier|before the break|those (lies|three|four|five|things|steps|points)|the three lies|we (just )?(talked|went) (about|over|through)|remember (when|what) i|going back to|last (week|time) (i|we))\b/i;
// The live room: reading the chat, answering viewers, asking for hands. Never a cold open, and left out of a body.
const READS_CHAT = /\b(do you guys (see|know|get|feel|follow|understand|remember)|you guys (see|get|feel|follow|with me)|(does|did) (that|this) make sense|make(s)? sense\?|are you (guys )?with me|the chat|in the chat|chat says|comments?|drop (it|a|your|that)|type (it|a|your|that)|raise your hand|hands? up|let me (see|read)|i see (you|some|a lot)|someone (said|says|asked|wrote)|shout ?out|you guys are (saying|writing)|who'?s (here|on|with us)|good (morning|afternoon|evening),? (everyone|everybody|guys)|can you (hear|see) me)\b/i;

// A viewer greeted by name ("Jess is in there.", "Mike's here"): case-sensitive, so the name must be capitalised, and
// common sentence starts ("It is here", "This is on") are not names, and the greeting ends the clause ("Sarah is on
// the call" is a story, not the room). IMG_4766 N3 kept "Jess is in there." (Nov 28).
const NAME_HERE = /(?:^|[.!?]\s+|\b(?:[Hh]ey|[Hh]i|[Oo]h|[Oo]kay|OK|[Yy]eah),?\s+)(?!(?:It|This|That|There|Here|He|She|What|Which|Who|Everything|Nothing|Something|Everyone|Nobody|Help|Time|Money|Today|Now|The|And|But|So)\b)[A-Z][a-z]+(?: and [A-Z][a-z]+)?(?: is|'s|\u2019s| are) (?:in there|in here|here|on here|on|with us|in the room|back)(?=\s*(?:[.!?,]|$))/;
/** The live room: reading the chat, answering viewers, greeting one by name. */
export const readsChat = (text) => READS_CHAT.test(String(text)) || NAME_HERE.test(String(text).trim());

// Someone the viewer has not met: "he", "his", "she", "her" (or "that book") with nobody named before it in the line
// (IMG_4766 N6, Nov 29: "Valley of disappointment, I think is what he calls it in his book." opened the reel two lines
// before James Clear is named). A capitalised word that is not a sentence start, or a person phrase ("my dad", "a
// client"), names who it is.
const PERSON_WORD = /\b(he|him|his|himself|she|her|hers|herself)\b/i;
const BOOK_WORD = /\b(that|this|the|their) book\b/i;
const PERSON_PHRASE = /\b(?:my|a|an|one|this|that|our|your|the)\s+(?:\w+\s+)?(?:dad|father|mom|mother|wife|husband|son|daughter|brother|sister|friend|buddy|client|coach|guy|man|woman|girl|boy|rep|kid|boss|mentor|author|partner|student|lady|dude|grandpa|grandma|uncle|aunt|neighbor|manager|closer|setter|teacher|pastor|trainer|prospect|buyer|customer|lead|seller|agent|owner|player|athlete)s?\b|\b(?:someone|somebody|anyone|anybody|everyone|everybody|nobody)\b/i;
const NOT_A_NAME = new Set(["I", "I'm", "I've", "I'll", "I'd", "So", "And", "But", "Or", "The", "A", "An", "It", "It's", "That", "That's", "This", "There", "Here", "What", "When", "Now", "Then", "If", "You", "We", "They", "Okay", "OK", "Yeah", "Like", "Right"]);
export function namesLater(text) {
  const t = String(text || "");
  const m = t.match(PERSON_WORD) || t.match(BOOK_WORD);
  if (!m) return null;
  const before = t.slice(0, m.index);
  if (PERSON_PHRASE.test(before)) return null;
  const tokens = before.split(/\s+/).filter(Boolean);
  for (let k = 1; k < tokens.length; k++) {
    const w = tokens[k].replace(/^["'“‘(]+/, "").replace(/[,.;:!?"'”’)]+$/, "");
    if (/[.!?]["'”’)]*$/.test(tokens[k - 1]) || NOT_A_NAME.has(w)) continue;
    if (/^[A-Z][a-z]/.test(w)) return null;
  }
  return m[0];
}

// A short line that only announces the next part ("Start with a win.", "Here's the move.", "Let me explain.").
const LONE_SETUP = /^(?:(?:so|okay|ok|alright|now),?\s+)?(?:start(?:ing)? with|let'?s start with|let me start with|first(?:,|\s+up|\s+off|\s+one)|here'?s the (?:move|thing|deal|point|key|secret|truth|first one|rule)|here'?s what (?:i mean|happens|you do)|let me (?:explain|show you|tell you|give you)|let'?s (?:talk about|look at|go with)|number one|(?:the|my) (?:rule|point|lesson|takeaway|move) is (?:this|simple))\b/i;
// A longer signpost that still only points at what comes next ("Now, here's the part I want you to hear.").
const LONG_SETUP = /\bhere'?s the part (?:i|that)\b|\bi want you to hear(?: this)?[.!]?$|^(?:so,? )?(?:the|my) (?:rule|point|lesson|takeaway) is this[.:]?$/i;
// A bare list marker names a place in a list and nothing else ("Fifth, and this is the one that changes the most
// outcomes.", "And one more rule, a hard one.", "One more thing about wins."), and "here's the thing I always talk
// about, right?" only points at the next line (IMG_4766 v8, Nov 29).
const BARE_MARKER = /^(?:(?:and|so|now|okay|ok|alright),?\s+)?(?:(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|next|last|lastly|finally),?\s+(?:and\s+)?(?:this|that|here)(?:'s|\s+is|\s+one\s+is)\b|one more (?:rule|thing|point|tip|one)\b|(?:one|the) last (?:rule|thing|point|tip|one)\b)/i;
const TALK_ABOUT = /\bhere'?s the thing i (?:always |keep )?(?:talk(?:ing)? about|say|tell (?:people|everyone|you))\b/i;
export const loneSetup = (text) => {
  const t = String(text || "").trim(), n = t.split(/\s+/).length;
  return (n <= 6 && LONE_SETUP.test(t)) || (n <= 10 && LONG_SETUP.test(t)) || (n <= 12 && (BARE_MARKER.test(t) || TALK_ABOUT.test(t)));
};

// A list marker: "Third is you stop overreacting to noise." / "Second, you build your day around who shows up."
const ORDINAL_LINE = /^(?:(?:and|so|then|now),?\s+)?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|next|lastly|finally|number (?:one|two|three|four|five))\b/i;
export const ordinalLine = (text) => ORDINAL_LINE.test(String(text || "").trim());
// Where the speaker starts a new part of a list or a sequence: an ordinal line, "Phase two is...", "Step three",
// "And one more rule". The lines from one start to the next are one part, in the speaker's own structure.
const MARK_N = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const LIST_MARK = /^(?:(?:and|so|then|now|okay|ok|alright),?\s+)?(?:(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b|(number|phase|step|stage|part|rule|habit|lesson|tip|level|key|reason)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b|(one more (?:rule|thing|point|tip)|next|lastly|finally)\b)/i;
/** A line that starts a part of a list: { family, n } ("Third, ..." is ordinal 3, "Phase two is ..." is phase 2), n null for "one more rule" and the like. Null for any other line. */
export function listMark(text) {
  const m = String(text || "").trim().match(LIST_MARK);
  if (!m) return null;
  if (m[1]) return { family: "ordinal", n: MARK_N[m[1].toLowerCase()] };
  if (m[2]) return { family: m[2].toLowerCase(), n: MARK_N[m[3].toLowerCase()] ?? Number(m[3]) };
  return { family: "more", n: null };
}
export const sectionStart = (text) => !!listMark(text);
/**
 * The parts of every list in the talk, parsed once: [{ a, b }] line indexes, each from the line that starts a part to
 * the line before the next part of the same list. A list inside a part ("Fifth, ... First, the people who've already
 * bought. Second, the warm follow-ups. ... Sixth, ...") is followed down and back up by its numbers. A part is
 * recorded only when its own list marks its end (the next number, or "one more rule") within `reach` lines. When a
 * number could continue either the inner list or the one around it, it is the outer one if the inner items were a
 * line or two each.
 */
const PARTS = new WeakMap();
function listParts(lines, reach = 30) {
  if (PARTS.has(lines)) return PARTS.get(lines);
  const items = [];
  let stack = []; // one level per open list: { family, next, a (its open part's first line), short }
  const close = (lv, end) => { if (end - lv.a <= reach) items.push({ a: lv.a, b: end }); };
  lines.forEach((l, j) => {
    const m = listMark(l.text);
    if (!m) return;
    if (m.n == null) { if (stack.length) close(stack.at(-1), j - 1); stack = []; return; }
    const fits = stack.map((lv, d) => (lv.family === m.family && lv.next === m.n ? d : -1)).filter((d) => d >= 0);
    if (fits.length) {
      let d = fits.at(-1);
      const inner = stack[d];
      if (fits.length > 1 && inner.short && j - inner.a <= 2) d = fits.at(-2);
      close(stack[d], j - 1);
      stack = stack.slice(0, d + 1);
      stack[d] = { ...stack[d], next: m.n + 1, short: stack[d].short && j - stack[d].a <= 2, a: j };
    } else if (m.n === 1) stack.push({ family: m.family, next: 2, a: j, short: true });
    else stack = [{ family: m.family, next: m.n + 1, a: j, short: true }];
  });
  PARTS.set(lines, items);
  return items;
}
/**
 * The part of a list that line `k` sits in: [first, last] line indexes. The smallest part around it that is more than
 * a line or two (three lines, or 12 s); a short item of an inner list belongs to the part that holds that list. Null
 * when line k is in no part whose end is marked.
 */
export function itemSpan(lines, k) {
  if (!(k >= 0)) return null;
  const around = listParts(lines).filter((p) => p.a <= k && p.b >= k && (p.b - p.a >= 2 || lines[p.b].end - lines[p.a].start >= 12)).sort((x, y) => (x.b - x.a) - (y.b - y.a));
  return around.length ? [around[0].a, around[0].b] : null;
}
// The talk winding up ("let me just bring this all the way home"): what follows is its recap, several ideas in a row.
const WRAP_UP = /\b(?:bring (?:this|it) (?:all )?(?:the way )?home|to wrap (?:this |it |things )?up|wrap(?:ping)? (?:this|it|things) up|to recap\b|in summary|to sum (?:it |this )?up|land the plane|as we close|before (?:we|i) (?:close|wrap)|that'?s (?:it|all) for today)/i;
export const wrapsUp = (text) => WRAP_UP.test(String(text || ""));
// A claim that counts its list ("three phases most people go through"): the list is the idea.
const COUNTS_LIST = /\b(?:two|three|four|five|six|seven|\d+)\s+(?:\w+\s+)?(?:phases|steps|things|rules|habits|ways|kinds|types|reasons|levels|stages|parts|questions|numbers|moves|tiers|keys|times)\b/i;

// The opening must stand alone (IMG_4766 v6, Nov 29). An answer ("Maybe it's your first block of calls...", said after
// "what are the three things that kept the chain alive?") or a recap fragment ("One change and keep the floor.") only
// makes sense after the lines it leans on.
const ANSWERS = /^(?:maybe|perhaps|probably),?\s+(?:it|it'?s|its|that|that'?s|they|they'?re)\b/i;
const COUNT_FRAGMENT = /^(?:one|two|three|four|five|[1-5])\s+[a-z'-]+(?:,|\.|\s+and\b|\s+or\b)/i;
export function standsAloneProblem(text) {
  const t = String(text || "").trim().replace(/^["'“‘([{]+/, "");
  if (ANSWERS.test(t)) return `opens on "${t.split(/\s+/).slice(0, 2).join(" ")}", the answer to a question the viewer has not heard`;
  if (t.split(/\s+/).length <= 7 && COUNT_FRAGMENT.test(t)) return `opens on "${t.split(/\s+/).slice(0, 2).join(" ").replace(/[,.]$/, "")}", a recap or list item, not a full claim`;
  return null;
}

/** Problems with a line as the clip's first words ([] = it can open a reel). `next` is the line after it. */
/** A short question about something nobody has named: "Why does this matter?", "Why is this?", "What does that mean?". */
export const pointingQuestion = (text) => {
  const t = String(text || "").trim();
  return /\?["'”’)]*$/.test(t) && t.split(/\s+/).length <= 7 && /^(?:(?:so|and|but),?\s+)?(?:why|how|what|where|when|who)\b.*\b(?:this|that|it|these|those)\b/i.test(t);
};
export function openerProblems(line, next = null) {
  const out = [];
  const text = String(line?.text || "").trim();
  if (!text) return [{ code: "empty", message: "no opening line" }];
  if (LEANS.has(firstWord(text))) out.push({ code: "leans-back", message: `opens on "${text.split(/\s+/)[0]}", which leans on what came before` });
  // A pause can end a line mid-sentence; the next line then starts lower case ("moments, I'm gonna say, two moments...").
  else if (/^[a-z]/.test(text) && !/^i\b/.test(text)) out.push({ code: "leans-back", message: `opens mid-sentence on "${text.split(/\s+/)[0]}"` });
  // The master check's clean-edges rule (reel-edges.mjs): "So", "Like", "Um" open as filler unless a clear opener
  // follows ("So I...", "Like it or not"). Nov 28: three new clips of the Nov 18 training failed it on "Like," / "So".
  else if (OPEN_FILLER.test(firstWord(text)) && !CLEAR_OPEN.test(text.replace(/^["'“‘([{]+/, ""))) out.push({ code: "leans-back", message: `opens on the filler "${text.split(/\s+/)[0]}"` });
  if (REFERS_BACK.test(text)) out.push({ code: "refers-back", message: `opens by referring back ("${text.match(REFERS_BACK)[0]}")` });
  // "Remember, mundane habits, they're your moat..." calls back to the talk (IMG_4766 v7 B N4, Nov 29).
  const callback = text.match(/^(remember|again|once again|so again|like i said|as i said)\b[,.]?\s/i);
  if (callback && !/^remember (when|the (first|last) time|that time)\b/i.test(text)) out.push({ code: "refers-back", message: `opens on "${callback[1]}", which calls back to the talk` });
  // A short question about something nobody has named ("Why does this matter?", "Why is this?"): what it is about
  // comes later (IMG_4766 v8 B N7, Nov 29).
  if (pointingQuestion(text)) out.push({ code: "refers-back", message: `asks about something not named yet ("${text}")` });
  // "What helps is knowing exactly what to do at 9:00..." answers a problem the viewer never heard (v8 B N8).
  const cleft = text.match(/^what (?:helps|works|fixes (?:it|this|that)|matters here|changed|happened|(?:i|we) mean|(?:this|that|it) means)\b/i);
  if (cleft) out.push({ code: "refers-back", message: `opens on "${cleft[0]}", which answers something said before` });
  const who = namesLater(text);
  if (who) out.push({ code: "names-later", message: `opens on "${who}", someone the viewer has not met yet` });
  const alone = standsAloneProblem(text);
  if (alone) out.push({ code: "not-alone", message: alone });
  if (readsChat(text)) out.push({ code: "reads-chat", message: `opens on the live room ("${(text.match(READS_CHAT) || text.match(NAME_HERE))[0].replace(/^[.!?]\s+/, "")}")` });
  // The middle of a list ("Third, you start with your body...") leans on the items before it.
  // "One is right after a win, the other is..." points at a list set up before it (IMG_4766, Nov 28).
  const ordinal = text.match(/^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|next|lastly|finally|number (one|two|three|four|five)|step (one|two|three|four|five)|(the )?(first|second|third|other|last) one is|one is|the other is|another is)\b/i);
  if (ordinal) out.push({ code: "refers-back", message: `opens on "${ordinal[0]}", the middle of a list` });
  // A question to the room answered by a list of shouted answers ("Working out, gratitude texts, right? Cardio.").
  if (/\?["')]*$/.test(text) && next && /,/.test(next.text) && String(next.text).split(/\s+/).length <= 10) out.push({ code: "reads-chat", message: "opens on a question to the room that the next line answers from the chat" });
  return out;
}

/** The region shown to Claude for shaping: every line within `before` s before and `after` s after the anchor. */
export function shapeRegion(lines, anchorId, { before = SHAPE_RULES.before, after = SHAPE_RULES.after } = {}) {
  const ai = lines.findIndex((l) => l.id === anchorId);
  if (ai < 0) return null;
  const a = lines[ai];
  const inside = lines.filter((l) => l.end >= a.start - before && l.start <= a.end + after);
  const text = inside.map((l) => `${l.id === anchorId ? ">> " : ""}${l.id} (${r3(l.end - l.start)}s)| ${l.text}`).join("\n");
  return { anchor: anchorId, ids: inside.map((l) => l.id), text };
}

/** Pass 2, shaped: the lead, the body, what to leave out and where the payoff lands, by line label. */
export function shapesPrompt(regions, { min = SHAPE_RULES.min, max = SHAPE_RULES.max } = {}) {
  return [
    "You are cutting Instagram reels for a cold viewer out of a long talking-head recording. Reply with JSON only; use no tools.",
    "For each region below, the line marked >> is the moment's anchor. Lines are labelled L###, with their length in seconds. Shape one reel:",
    "- lead: the line the reel OPENS on: the line that says the region's hook (shown on screen at the start), usually the anchor. The claim or the value, a complete sentence a cold viewer understands in the first 3 seconds, on its own: never the answer to a question, a list item, or a recap of what was just said. It may be said later in the region: it is moved to the front and taken out of the body. Never a line that refers back to the talk (\"this whole segment\", \"earlier\", \"those lies\", \"like I said\"), never the live room (reading the chat, answering viewers, \"raise your hand\"), never a question to the audience.",
    "- from and to: the body, in the recording's order: only the lines that prove and land THIS claim (its example, story or steps). Start where this idea starts: never on setup for a different point, an earlier story or analogy about something else, or housekeeping (\"let me walk you through\", \"go Google...\"). Stop when the idea has landed; never run on into the next topic or the talk's recap.",
    "- drop: lines inside the body to leave out: reading the chat or answering viewers, asides, false starts and abandoned takes, a line said twice, and a story or example told a second time (the same point retold with new words: keep the clearer telling and drop every line of the other).",
    "- retold: check the body for the same story, example or analogy told twice, even in other words or after an aside (the grocery example told once as \"you shop when you're full\" and again as \"if you're hungry... how much ends up in the cart\"). Give each telling as [first line, last line], the clearer telling FIRST: only that one is kept. Leave retold out when nothing is told twice.",
    "- payoff: the line where the promised lesson lands, and the last line of the reel: everything from the lead's proof up to it is kept, nothing after it. It must be kept (inside the body, not dropped). When the lead already states the lesson and its proof comes after it, the payoff is the line that lands that proof, not the lead again. If the lesson never lands in the region, set ok to false.",
    // Claude aims at the length but does not rule on it (IMG_4766, Nov 29). Asked to refuse an idea under 30 s, it
    // refused the best moment once as "about 28.7 s" (it measures 37.6 s). Told to ignore length altogether, it cut
    // good moments down to 24 s. So it shapes for ${min} to ${max} s, never pads, and gives the lines either way: code
    // measures them and drops a reel under the minimum.
    `- The kept lines should run ${min} to ${max} seconds in all: the claim, its full proof (the example, story or steps that belong to it) and the landing. Never pad: do not add another point, another story or the talk's recap to reach the length; a ${min} s reel that says one idea beats a longer one with other material. When this idea alone looks shorter than ${min} s, still give its own lines and nothing else: the lines are measured afterwards, and a reel that is too short is simply not made. Set ok to false only when the lesson never lands or no line can open it.`,
    "- hook: leave it out when the region's hook names what the body proves. When the hook names something the body only mentions in passing (the body is about another idea), write a new hook from the payoff line: 4-8 words, true to what is said, its key phrase in *asterisks* word for word from the payoff, and no dashes.",
    "",
    ...regions.map((r, i) => `=== Region ${i + 1} (anchor ${r.anchor}${r.hook ? `, hook "${String(r.hook).replace(/"/g, "'")}"` : ""})\n${r.text}`),
    "",
    'Reply: {"shapes":[{"region":1,"lead":"L042","from":"L036","to":"L051","drop":["L040"],"payoff":"L050","ok":true,"note":"one line"}]} (add "hook" only when you rewrite it, and "retold":[["L060","L063"],["L055","L058"]] only when a story is told twice)',
  ].join("\n");
}

/** Pass 2 in batches, asked at the same time (same contract as askEdges). */
export async function askShapes(regions, ask, { size = 5, onFail = () => {} } = {}) {
  const batches = [];
  for (let i = 0; i < regions.length; i += size) batches.push(i);
  const replies = await Promise.allSettled(batches.map((i) => ask(shapesPrompt(regions.slice(i, i + size)))));
  const shapes = [];
  replies.forEach((r, b) => {
    const from = batches[b], to = Math.min(regions.length, from + size);
    if (r.status === "rejected") return onFail(r.reason, from + 1, to);
    for (const e of r.value?.shapes || []) {
      const n = Number(e.region);
      if (n >= 1 && n <= to - from) shapes.push({ ...e, region: from + n });
    }
  });
  if (batches.length && replies.every((r) => r.status === "rejected")) throw replies[0].reason;
  return shapes;
}

// What the on-screen hook promises, so the lead can be checked against it. IMG_4766 (Nov 28): on N2, N3 and N7 the
// lead was a setup line ("You're putting in effort...", "By 4:00 in the afternoon...") while the hook's claim was said
// elsewhere, once outside the clip; the hand picks (4.9 on openings) open on the claim line itself.
const HOOK_STOP = new Set(["a", "an", "the", "is", "are", "was", "were", "be", "been", "am", "i", "im", "you", "your", "youre", "we", "they", "he", "she", "it", "its", "that", "thats", "this", "these", "those", "to", "of", "and", "or", "but", "in", "on", "at", "for", "with", "as", "if", "so", "do", "does", "did", "will", "would", "just", "than", "then", "there", "here", "what", "who", "whos", "how", "why", "when", "about", "from", "by", "me", "my", "our", "us", "them", "their", "his", "her", "have", "has", "had", "very", "really", "all", "any", "some", "more", "most", "also", "into", "out", "up", "get", "got", "ca", "wo", "do", "is", "was", "are", "were", "does", "did", "has", "have", "had"]);
const hookToken = (w) => String(w).toLowerCase().replace(/n[’']t\b/g, "").replace(/[’']s\b/g, "").replace(/[^a-z0-9]/g, "");
const contentWords = (text) => String(text).replace(/\*/g, " ").split(/\s+/).map(hookToken).filter((w) => w.length > 1 && !HOOK_STOP.has(w));
// One word form matches another ("feeling" / "feel", "takes" / "take"): equal, or one a prefix of the other within 3 letters.
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 3 && (a.startsWith(b) || b.startsWith(a)));

/** True when a line says what the hook promises: every word of its *key phrase* and at least half its other words. */
export function saysHook(text, hook) {
  const key = contentWords([...String(hook || "").matchAll(/\*([^*]+)\*/g)].map((m) => m[1]).join(" "));
  const all = contentWords(hook);
  if (!all.length) return true;
  const have = contentWords(text);
  const found = (w) => have.some((h) => sameWord(h, w));
  if (!key.every(found)) return false;
  return all.filter(found).length >= Math.ceil(all.length * (key.length ? 0.5 : 0.6));
}

// A lead that starts on a list word or a link ("First, the calendar is a playbook") keeps its line without that word.
// A conjunction ("And the results look the same") goes only from a line that says the hook or the setup it leans on:
// elsewhere the rest still leans on what came before.
const STRIP_LEAD = new Set(["remember", "again", "first", "second", "third", "fourth", "fifth", "next", "now", "okay", "ok", "alright", "also", "plus", "then", "finally", "lastly", "like", "um", "uh"]);
const STRIP_JOIN = new Set(["and", "but", "because", "so"]);
/** The line without its first word when that word is a list word (or, with `joins`, a conjunction), or null. Keeps at least 4 words. */
export function trimLead(line, words, { joins = false } = {}) {
  const w0 = words[line?.i0];
  const first = String(w0?.text || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!w0 || !(STRIP_LEAD.has(first) || (joins && STRIP_JOIN.has(first)))) return null;
  const i0 = line.i0 + 1;
  if (line.i1 - i0 + 1 < 4) return null;
  // The rest now starts the sentence, so it reads (and is checked) with a capital: "The calendar is a playbook".
  const text = words.slice(i0, line.i1 + 1).map((w) => w.text).join(" ");
  return { ...line, i0, start: r3(words[i0].start), text: text.charAt(0).toUpperCase() + text.slice(1), trimmed: String(w0.text) };
}

// The same thing said twice in other words: at least 3 shared content words, and 70% of the shorter line's.
const SAY_STOP = new Set(["the", "a", "an", "and", "or", "but", "so", "if", "of", "to", "in", "on", "at", "for", "with", "as", "is", "are", "was", "were", "be", "been", "am", "do", "does", "did", "have", "has", "had", "that", "this", "these", "those", "it", "its", "you", "your", "we", "our", "they", "their", "he", "she", "his", "her", "me", "my", "i", "not", "no", "just", "like", "gonna", "really", "actually", "then", "than", "when", "what", "because", "can", "will", "would", "about", "right", "okay", "ok", "um", "uh"]);
const sayTokens = (text) => [...new Set(String(text).toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !SAY_STOP.has(w) && !/^(you|we|they|i|it|that|there|he|she|dont|cant|wont|isnt|arent|wasnt|doesnt|didnt)(ll|re|ve|d|m|s)?$/.test(w)))];
export function sameSaying(a, b) {
  const A = sayTokens(a), B = sayTokens(b);
  if (A.length < 3 || B.length < 3) return false;
  const shared = A.filter((x) => B.some((y) => sameWord(x, y))).length;
  return shared >= 3 && shared / Math.min(A.length, B.length) >= 0.7;
}
/** A start abandoned and said again ("So the rule," before "the rule is this."): short, unfinished, all in the next line. */
export function falseStart(line, next) {
  const text = String(line?.text || "").trim();
  if (!next || text.split(/\s+/).length > 4 || END_MARK.test(text)) return false;
  const mine = sayTokens(text), theirs = sayTokens(next.text);
  return mine.length > 0 && mine.every((x) => theirs.includes(x));
}
// A story started over for the room ("Like, you've all done this." and then the grocery example again): the lines
// after such a line that still share words with the lines before it are the second telling. A backstop for the asks
// where Claude lists no `retold` (1 ask in 7 on IMG_4766 N3).
const RETELL = /^(?:(?:like|i mean|so|and|look),?\s+)*(?:you['’]?ve all|we['’]?ve all|you guys have all|everybody(?:'s| has)|everyone(?:'s| has)|in other words|put (?:it )?another way|let me say that again|think about it this way)\b/i;
// Looser than sameWord: "grocery" / "groceries", "shop" / "shopping" (the same start, all but the last two letters).
const sameStem = (a, b) => {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  if (n < 4) return false;
  let c = 0;
  while (c < n && a[c] === b[c]) c++;
  return c >= Math.max(4, n - 2);
};
export function retoldAfterMarker(lines, from, to, usable = () => true) {
  const out = [];
  for (let m = from + 1; m <= to; m++) {
    if (!usable(m) || !RETELL.test(String(lines[m].text).trim())) continue;
    const first = [];
    for (let k = m - 1; k >= from && first.length < 5; k--) if (usable(k)) first.push(...sayTokens(lines[k].text));
    const shared = new Set();
    let end = m, told = 0;
    for (let k = m + 1; k <= Math.min(to, m + 6); k++) {
      if (!usable(k)) break;
      const mine = sayTokens(lines[k].text);
      const hits = mine.filter((x) => first.some((y) => sameStem(x, y)));
      if (hits.length) { hits.forEach((h) => shared.add(h)); told++; end = k; }
      else if (String(lines[k].text).trim().split(/\s+/).length <= 3) end = k; // "A ton."
      else break;
    }
    if (told >= 2 && shared.size >= 2) { out.push([m, end]); m = end; }
  }
  return out;
}
// A line that starts a story or example: the over-length trim may not take it (IMG_4766 v6 N4 lost "Think about a
// block of ice sitting in a freezer." and the reel then warmed a room with no ice in it).
const STORY_OPEN = /^(?:so,?\s+)?(?:think about|think of|imagine|picture (?:this|a|an|the)|let'?s say|say you|suppose|here'?s an example|for example)\b/i;
// The line after the payoff that finishes it ("So at the end of the month... they've already planted the seeds.").
const CONSEQUENCE = /^(?:so|because|that'?s why|which means|that means|and that'?s (?:why|how))\b/i;
// A lead's direct continuation ("...wasn't wasted. It was the heat that made 32 possible.").
const PAIR_START = new Set(["it", "it's", "its", "that's", "thats", "because", "which"]);

/**
 * One shape into a clip: kept ranges in source seconds (the lead first, then the body), the payoff's place in clip
 * time, or { problem } when a hard rule fails. Cold-open guard: a lifted lead line is taken out of the body, so the
 * retake cutter never sees it twice and deletes the opening (H1/H2, Nov 27).
 */
export function buildShape(shape, lines, words, { min = SHAPE_RULES.min, max = SHAPE_RULES.max, maxKeeps = SHAPE_RULES.maxKeeps, storySlack = SHAPE_RULES.storySlack, padIn = SHAPE_RULES.padIn, padOut = SHAPE_RULES.padOut, hook = "", regionIds = null, anchor = null, noRestore = false } = {}) {
  const at = (id) => lines.findIndex((l) => l.id === id);
  // A reply that leaves `payoff` out means the body's last line (two of three v7 shapings did, told that the payoff
  // is "the last line of the reel").
  const fi = at(shape.from), ti = at(shape.to), li = at(shape.lead), pi = shape.payoff ? at(shape.payoff) : at(shape.to);
  if (fi < 0 || ti < fi) return { problem: `unknown body ${shape.from}-${shape.to}` };
  const dropIds = new Set((shape.drop || []).filter((id) => at(id) >= fi && at(id) <= ti));
  // Code drops the live room from the body even when Claude kept it.
  for (let k = fi; k <= ti; k++) if (readsChat(lines[k].text)) dropIds.add(lines[k].id);
  // A line that can open a reel as it is, or without its first word when that is a list word or a link (IMG_4766 N4,
  // Nov 28: "First, the calendar is a playbook" was given up for a line that leaned on the ice cube story).
  // `next` is the line heard after it: the source's next line, except for a lifted lead, which the body follows
  // (IMG_4766 N3: "The question to ask every morning is, 'Who... is closest to giving me a dollar?'" lifted to the
  // front was taken for a question the room answers, because of the line after it in the recording).
  const opener = (line, next = lines[at(line?.id) + 1], joins = false) => {
    if (!line) return null;
    if (!openerProblems(line, next).length) return line;
    const t = trimLead(line, words, { joins });
    // A step of a list with its list word stripped is still a step: five words or fewer read as a fragment ("First,
    // you find your fastest lever." gave "You find your fastest lever.", v8 B N6). A full sentence still opens ("You
    // start with your body before your phone.").
    if (t && ORDINAL_LINE.test(String(t.trimmed || "")) && String(t.text).trim().split(/\s+/).length <= 5) return null;
    return t && !openerProblems(t, next).length ? t : null;
  };
  // A hook line that answers the line before it ("That's the signal you're one stretch away") opens together with the
  // one or two lines it leans on, when they open cleanly and run at most 15 s: the hand picks open there (H2, H6).
  const withSetup = (k) => {
    const alone = opener(lines[k], null, true);
    if (alone) return alone;
    // A recap or an answer stays one with the lines before it in front: only a line that leans back is joined. A step
    // of a list is not joined either: its list word would sit in the middle of the opening.
    if (standsAloneProblem(lines[k].text) || ORDINAL_LINE.test(String(lines[k].text).trim())) return null;
    for (let j = k - 1; j >= Math.max(0, k - 2); j--) {
      if (readsChat(lines[j].text) || lines[k].end - lines[j].start > 15) break;
      const o = opener(lines[j], lines[j + 1], true);
      if (!o) continue;
      // Setup that comes right after a question is its answer, and the question is not in the opening. After a
      // question that only points ("Why does this matter?") the answer is a claim of its own once its "Because" goes.
      if (j > 0 && /\?["'”’)\]]*$/.test(String(lines[j - 1].text).trim()) && !pointingQuestion(lines[j - 1].text)) continue;
      const text = [o.text, ...lines.slice(j + 1, k + 1).map((l) => l.text)].join(" ");
      // The joined opening must not still point at someone nobody named (N6: the lines before "what he calls it in
      // his book" do not open, so the lead moves on to another line that says the hook).
      if (namesLater(text)) continue;
      return { ...lines[k], i0: o.i0, start: o.start, text, span: [j, k], ...(o.trimmed ? { trimmed: o.trimmed } : {}) };
    }
    return null;
  };
  if (pi < 0) return { problem: "no payoff line" };
  if (dropIds.has(lines[pi].id) || pi < fi || pi > ti) return { problem: `the payoff ${shape.payoff} is not inside the kept lines` };
  // Lines code takes out of the body whatever Claude kept (IMG_4766 v6, Nov 29): a signpost anywhere ("Here's the
  // move.", "So the rule, the rule is this."), a false start, a line said again within three lines (the earlier, less
  // finished one goes), and every telling of a retold story but the one Claude lists first. Never the payoff. They
  // come back only when the clip would otherwise run under the minimum.
  // The talk's own wrap-up is several ideas in a row (v7 B N4: the hand you're dealt, after a win / in a dip, "Nobody
  // claps for Tuesday" and the moat in 31 s). A wrap-up line in the body, kept or dropped, or just before it, ends it.
  for (let k = Math.max(0, fi - 2); k <= ti; k++) if (wrapsUp(lines[k].text)) return { problem: `the talk's wrap-up ("${String(lines[k].text).trim().slice(0, 60)}"): a recap, not one idea` };
  const cut = new Map();
  const kept = (k) => k >= fi && k <= ti && !dropIds.has(lines[k].id) && !cut.has(k);
  for (let k = fi; k <= ti; k++) {
    if (!kept(k) || k === pi) continue;
    if (loneSetup(lines[k].text)) cut.set(k, "signpost");
    else if (falseStart(lines[k], lines[k + 1])) cut.set(k, "false start");
  }
  // A list marker with no other item of its list in the clip ("Third is you stop overreacting to noise.") points at a
  // list the viewer never heard.
  const ordinals = [];
  for (let k = fi; k <= ti; k++) if (kept(k) && ordinalLine(lines[k].text)) ordinals.push(k);
  if (ordinals.length === 1 && ordinals[0] !== pi && String(lines[ordinals[0]].text).trim().split(/\s+/).length <= 8) cut.set(ordinals[0], "list marker");
  // Two developed items of one list are two ideas (v8 B N8: "First, the calendar is a playbook..." and, 19 s on,
  // "Second, you build your day around who will actually show up..."). A run of short items is one idea told as a
  // list ("First, the people who've already bought. Second, the warm follow-ups."), and so is a clip whose claim
  // counts the list ("three phases").
  if (!COUNTS_LIST.test(`${hook} ${li >= 0 ? lines[li].text : ""}`)) for (let n = 1; n < ordinals.length; n++) {
    const a = ordinals[n - 1], b = ordinals[n];
    if (b - a >= 4 && lines[b].start - lines[a].start >= 15) return { problem: `two items of a list in one clip ("${String(lines[a].text).trim().slice(0, 40)}" and "${String(lines[b].text).trim().slice(0, 40)}")` };
  }
  // Claude's retold tellings go first, so the line-by-line check below never takes the other telling as well (v7 A N8:
  // both tellings of "normal variation... stay on course" were cut, the clip fell under the minimum, and every cut
  // came back).
  const tellings = (Array.isArray(shape.retold) ? shape.retold : []).map((t) => (Array.isArray(t) ? [at(t[0]), at(t[1])] : null))
    .filter((t) => t && t[0] >= fi && t[1] <= ti && t[1] >= t[0] && t[1] - t[0] < 12);
  const protect = new Set();
  if (tellings.length >= 2) {
    const [keep, ...again] = tellings;
    for (let k = keep[0]; k <= keep[1]; k++) protect.add(k);
    for (const [a, b] of again) {
      if ((a <= keep[1] && b >= keep[0]) || (pi >= a && pi <= b)) continue; // overlaps the kept telling, or holds the payoff
      for (let k = a; k <= b; k++) if (kept(k)) cut.set(k, "story told twice");
    }
  } else {
    for (const [a, b] of retoldAfterMarker(lines, fi, ti, (k) => kept(k) || k === pi)) {
      if (pi >= a && pi <= b) continue;
      for (let k = a; k <= b; k++) if (kept(k)) cut.set(k, "story told twice");
    }
  }
  for (let a = fi; a <= ti; a++) {
    if (!kept(a)) continue;
    for (let b = a + 1; b <= Math.min(ti, a + 3); b++) {
      if (!kept(b) || !sameSaying(lines[a].text, lines[b].text)) continue;
      // The earlier, less finished one goes, unless it is the payoff or the telling Claude chose to keep.
      const gone = a === pi || (protect.has(a) && !protect.has(b)) ? b : a;
      if (gone !== pi) cut.set(gone, "said twice");
      break;
    }
  }
  // The lead keeps its direct continuation with it ("The heat you added at 31 wasn't wasted. It was the heat that made
  // 32 possible."): split, the second half lands somewhere else in the body. Not when that line is the landing.
  const paired = (lead) => {
    if (!lead) return lead;
    let [a, b] = lead.span || [at(lead.id), at(lead.id)];
    let text = lead.text, grew = false;
    // A lead that stops mid-sentence takes the rest of its sentence with it ("Nobody claps for Tuesday," was lifted
    // without "but Tuesday is where it's built.", which then played 30 s later, Nov 29): up to two more lines.
    // The same for a quote left open ("...you'd say, \"This isn't working." without "I'm wasting my time.\"", v7 B N5:
    // two earlier lines then played between the halves of the quote).
    const open = (t) => { const q = String(t); return (q.match(/"/g) || []).length % 2 === 1 || (q.match(/“/g) || []).length > (q.match(/”/g) || []).length; };
    for (let more = 0; more < 2 && lines[b + 1] && (!END_MARK.test(String(lines[b].text).trim()) || open(text)) && !readsChat(lines[b + 1].text) && lines[b + 1].end - lead.start <= 14; more++) {
      b++; text += ` ${lines[b].text}`; grew = true;
    }
    const n = b + 1, next = lines[n];
    if (!lead.span && !grew && a !== pi && n >= fi && n <= ti && kept(n) && n !== pi && n !== pi - 1
      && PAIR_START.has(firstWord(next.text)) && next.end - next.start <= 6 && next.end - lead.start <= 12 && !/\?["'”’)\]]*$/.test(String(next.text).trim())) {
      b = n; text += ` ${next.text}`; grew = true;
    }
    return grew ? { ...lead, text, span: [a, b] } : lead;
  };
  // The leads to try, best first. 1) The line in the region that says the hook and can open (the anchor first, then
  // the nearest to the body), lifted to the front, when Claude's lead does not say it: the hook names a claim and the
  // reel opens on the line that says it, even when that line is the payoff (the hand picks H5 and H6 do; the body
  // then ends on the line before it). 2) Claude's lead when it can open. 3) The body's own first kept line, only when
  // it says the hook: skipping further in opened IMG_4766 C7 on a fragment ("Something physical, a walk, a
  // workout...") after "Third, ..." was rejected, and N4's stand-in ("You might be at 31 degrees. Think of the ice
  // cube.") leaned on a story the viewer never heard. A lead whose clip breaks the length rule gives way to the next.
  const claude = li >= 0 ? lines[li] : null;
  const why = claude ? openerProblems(claude, lines[li + 1]).map((p) => p.message).join("; ") || "it does not say the hook" : "no lead";
  const tries = [];
  const own = opener(claude);
  if (hook && !(own && saysHook(own.text, hook))) {
    const ak = at(anchor);
    const near = (k) => (k >= fi && k <= ti ? 0 : Math.min(Math.abs(k - fi), Math.abs(k - ti)));
    const pool = (regionIds ? regionIds.map(at) : lines.map((_, k) => k).filter((k) => k >= fi && k <= ti))
      .filter((k) => k >= 0 && !readsChat(lines[k].text) && saysHook(lines[k].text, hook))
      .sort((x, y) => (y === ak) - (x === ak) || near(x) - near(y) || x - y);
    for (const k of pool) { const o = withSetup(k); if (o) { tries.push({ lead: paired(o), start: fi }); break; } }
  }
  if (own) tries.push({ lead: paired(own), start: fi });
  let k0 = fi;
  while (k0 <= Math.min(ti, pi) && dropIds.has(lines[k0].id)) k0++;
  const stand = k0 <= Math.min(ti, pi) ? opener(lines[k0]) : null;
  if (stand && (!hook || saysHook(stand.text, hook)) && !tries.some((x) => x.lead.id === stand.id)) tries.push({ lead: stand, start: k0 });
  if (!tries.length) return { problem: `no line can open it (${why})` };
  let first = null;
  // The code cuts come back when the clip would run under the minimum without them; the line after the payoff is
  // given up when it makes the clip too long.
  const fit = (lead, start, o = {}) => {
    let a = assemble(lead, start, o);
    if (a.problem && a.over && a.tail) a = assemble(lead, start, { ...o, tail: false });
    // Too short with every cut: the signposts and list markers come back first, the repeats only if it is still short.
    // Never to reach the floor on pauses alone: a clip that would still play more than 5 s under it (under 25 s for
    // the 30 s floor) keeps its cuts and fails (v8 B N3: "here's the, here's the thing I always talk about, right?"
    // came back into a reel that played 23 s).
    for (const keepCuts of ["signposts", true]) {
      if (noRestore || !(a.problem && a.short && cut.size)) break;
      const b = assemble(lead, start, { ...o, keepCuts });
      if (!b.problem && b.playing >= min - (SHAPE_RULES.min - SHAPE_RULES.lowPlaying)) return b;
    }
    return a;
  };
  for (const { lead, start } of tries) {
    let built = fit(lead, start);
    // A body that opens on its story ("Think about a block of ice...") may run a few seconds long before that line goes.
    if (built.over && STORY_OPEN.test(lines[start].text)) { const roomy = fit(lead, start, { slack: storySlack }); if (!roomy.problem) built = roomy; }
    // With the claim lifted to the front, the setup lines at the start of the body can go when the clip runs long
    // (IMG_4766 N2: "The heat you added at 31 wasn't wasted." first made 68.5 s), down to a line that follows cleanly.
    // A story is never trimmed from its opening line (v7 B N5: with "Think about a block of ice..." gone the body
    // began "For all that time,"): when it is still too long, this lead fails and another shaping or reading is tried.
    for (let k = start + 1; built.over && k < pi && !STORY_OPEN.test(lines[start].text); k++) {
      if (dropIds.has(lines[k].id) || (k >= (lead.span?.[0] ?? at(lead.id)) && k <= (lead.span?.[1] ?? at(lead.id))) || openerProblems(lines[k], lines[k + 1]).length) continue;
      const shorter = fit(lead, k);
      if (!shorter.over) built = shorter;
    }
    if (!built.problem) return built;
    first ||= built;
  }
  return first;

  function assemble(lead, start, { slack = 0, keepCuts = false, tail = true } = {}) {
    // The lead's lines: one, or a hook line with the setup it leans on.
    const [L0, L1] = lead.span || [at(lead.id), at(lead.id)];
    const inLead = (k) => k >= L0 && k <= L1;
    const lifted = L0 < start || L1 > ti || L0 !== lines.slice(start, ti + 1).findIndex((l) => !dropIds.has(l.id)) + start;
    // The body ends on the payoff: the complete takeaway is the last thing said (two lines past it ran into the next
    // example on IMG_4766: "...what to practice. 'I feel like I'm not doing enough.' Feeling."). When the payoff is
    // the lifted lead, the body ends on the line before it.
    // One more line is kept after the payoff when it finishes it ("Top performer fills the pipeline where they're
    // strong. So at the end of the month when they need two more deals, they've already planted the seeds."): inside
    // Claude's body, a consequence, a full sentence, not a question or a signpost (v6 N3 ended one line early).
    let end = pi;
    const after = lines[pi + 1];
    const tailed = tail && after && !inLead(pi) && pi + 1 <= ti && !dropIds.has(after.id) && !cut.has(pi + 1) && !inLead(pi + 1) && CONSEQUENCE.test(String(after.text).trim())
      && END_MARK.test(String(after.text).trim()) && !/\?["'”’)\]]*$/.test(String(after.text).trim()) && !/\bhere'?s\b/i.test(after.text) && !loneSetup(after.text) && after.end - after.start <= 8;
    if (tailed) end = pi + 1;
    // The lead is not said again in the body: a line that repeats it (within four lines of it) goes with the code cuts.
    const light = new Set(["signpost", "false start", "list marker"]);
    const skip = new Set(keepCuts === true ? [] : [...cut.keys()].filter((k) => !inLead(k) && !(keepCuts === "signposts" && light.has(cut.get(k)))));
    if (keepCuts !== true) for (let k = Math.max(start, L0 - 4); k <= Math.min(end, L1 + 4); k++) if (!inLead(k) && k !== pi && lines.slice(L0, L1 + 1).some((l) => sameSaying(l.text, lines[k].text))) skip.add(k);
    // The question the lead answered goes with it: "Why does this matter?" must not be left in front of some other
    // line once "Because the biggest threat to consistency isn't a bad day." has moved to the front.
    const asked = L0 - 1;
    if (keepCuts !== true && lifted && asked >= start && asked !== pi && String(lines[asked].text).trim().split(/\s+/).length <= 8 && /\?["'”’)\]]*$/.test(String(lines[asked].text).trim())) skip.add(asked);
    // A lead that sits in one part of a list ("First, you find your fastest lever... You can't find those levers if
    // you're steering by feeling.") is about that part: the body stays inside it. v8 A N6 led with a line from that
    // part ("Speed to respond is one of the quietest levers...") over 15 s of the lines before the list.
    const part = COUNTS_LIST.test(`${hook} ${lead.text}`) ? null : itemSpan(lines, at(lead.id));
    const body = [];
    for (let k = start; k <= end; k++) if (!dropIds.has(lines[k].id) && !(lifted && inLead(k)) && !skip.has(k) && (!part || (k >= part[0] && k <= part[1]))) body.push(k);
    // When the payoff is the lifted lead, the body must not end on a short line that leans on it ("One change, keep
    // your floor. That's like one of the biggest things.", v6 N7).
    while (lifted && inLead(pi) && body.length > 2) {
      const last = String(lines[body.at(-1)].text).trim();
      if (last.split(/\s+/).length <= 8 && (LEANS.has(firstWord(last)) || loneSetup(last))) body.pop(); else break;
    }
    // Runs of consecutive kept lines become ranges; the lead is its own range when lifted.
    const runs = [];
    if (lifted) runs.push(Array.from({ length: L1 - L0 + 1 }, (_, n) => L0 + n));
    for (const k of body) {
      const last = runs.at(-1);
      if (last && k === last.at(-1) + 1 && !(lifted && last === runs[0])) last.push(k); else runs.push([k]);
    }
    // At most maxKeeps ranges: the smallest gap in the body closes first (the lines between come back), never across
    // the lifted lead (a range is one stretch of the recording, and the lead must not play twice); when no gap can
    // close, the shortest body range without the payoff goes.
    while (runs.length > maxKeeps) {
      let best = -1, gap = Infinity;
      for (let r = lifted ? 2 : 1; r < runs.length; r++) {
        if (lifted && runs[r - 1].at(-1) < L0 && runs[r][0] > L1) continue;
        // Never bring the live room back to save a range.
        if (lines.slice(runs[r - 1].at(-1) + 1, runs[r][0]).some((l, n) => readsChat(l.text) || skip.has(runs[r - 1].at(-1) + 1 + n))) continue;
        const g = lines[runs[r][0]].start - lines[runs[r - 1].at(-1)].end;
        if (g < gap) { gap = g; best = r; }
      }
      if (best >= 0) {
        const a = runs[best - 1], b = runs[best];
        runs.splice(best - 1, 2, Array.from({ length: b.at(-1) - a[0] + 1 }, (_, n) => a[0] + n));
        continue;
      }
      const spare = runs.map((run, r) => ({ r, len: lines[run.at(-1)].end - lines[run[0]].start })).filter(({ r }) => !(lifted && r === 0) && !runs[r].includes(pi)).sort((x, y) => x.len - y.len)[0];
      if (!spare) break;
      runs.splice(spare.r, 1);
    }
    const keeps = runs.map((run) => {
      // A trimmed lead starts after its dropped first word ("First," / "Now,").
      const i0 = run[0] === L0 ? lead.i0 : lines[run[0]].i0, i1 = lines[run.at(-1)].i1;
      const before = words[i0 - 1], after = words[i1 + 1];
      return { start: r3(Math.max(before ? before.end : 0, words[i0].start - padIn)), end: r3(Math.min(after ? after.start : Infinity, words[i1].end + padOut)), lines: run.map((k) => lines[k].id) };
    });
    const length = keeps.reduce((n, k) => n + (k.end - k.start), 0);
    // What the finished reel will run: the edit cuts every pause over 0.6 s down to about 0.3 s. Measured on IMG_4766
    // (24 clips, Nov 29) this lands within a second of the final reel (61.2 s picked, 48.9 s estimated, 48.1 s final).
    // The maximum is judged on it, so a whole story is not trimmed, or refused, for pauses the edit removes anyway.
    let pauses = 0;
    for (const k of keeps) {
      const ws = words.filter((w) => w.start >= k.start - 0.01 && w.end <= k.end + 0.01);
      for (let i = 1; i < ws.length; i++) { const g = ws[i].start - ws[i - 1].end; if (g > 0.6) pauses += g - 0.3; }
    }
    const playing = length - pauses;
    // A trimmed lead lost its list word or filler, so it may come in up to a second under the minimum ("Like, just
    // kinda pause after it so it lands." made 35.0 s, trimmed 34.66 s).
    if (length < min - (lead.trimmed ? 1 : 0)) return { problem: `${r3(length)} s kept, under ${min} s`, short: true };
    if (playing > max + 2 + slack) return { problem: `${r3(length)} s kept (about ${r3(playing)} s once pauses are cut), over ${max} s`, over: lifted, tail: tailed };
    // Where the payoff lands in clip time.
    let t = 0, payoffTime = null;
    for (const k of keeps) {
      const pk = k.lines.indexOf(lines[pi].id);
      if (pk >= 0) { payoffTime = r3(t + (lines[pi].end - k.start)); break; }
      t += k.end - k.start;
    }
    if (payoffTime == null) return { problem: "the payoff line was not kept" };
    return { keeps: keeps.map(({ start, end }) => ({ start, end })), lifted, lead: lead.text, leadLine: lead.id, saysHook: !hook || saysHook(lead.text, hook), ...(lead.trimmed ? { trimmed: lead.trimmed } : {}), payoff: { line: lines[pi].text, time: payoffTime }, length: r3(length), playing: r3(playing), dropped: [...dropIds],
      ...(skip.size ? { cut: [...skip].sort((a, b) => a - b).map((k) => ({ line: lines[k].id, why: cut.get(k) || (k === L0 - 1 ? "the question the lead answers" : "repeats the lead") })) } : {}), ...(tailed ? { tail: lines[pi + 1].id } : {}) };
  }
}

/** Shapes into clips, best first, without overlapping kept ranges. */
/** One shape built for its moment: the hook (Claude's rewrite when the region says it) and the clip or its problem. */
export function shapeClip(s, m, r, lines, words, rules = {}) {
  // Pass 2 rewrites the hook from the payoff when the body proves another idea than the anchor's (IMG_4766 v4 N5:
  // "speed to respond" over a body about tracking daily numbers). The rewrite must be said in the region.
  const rewrite = noDashes(s.hook);
  const hook = rewrite && r.ids.some((id) => saysHook(lines.find((l) => l.id === id)?.text || "", rewrite)) ? rewrite : m.hook;
  return { hook, built: buildShape(s, lines, words, { ...rules, hook, regionIds: r.ids, anchor: r.anchor }) };
}

/**
 * The shaping asked several times, settled per moment (IMG_4766, Nov 29). With the moments steady, the clips that
 * still changed run to run were ideas near the 30 s floor: the same moment measured 31 s in two shapings and 17 s in
 * a third, and "Play the hand you're dealt" (16 to 22 s of its own lines) came back stretched to 41 s one time in
 * three. A moment is built only when more than half of the shapings that answered build into a clip, and then from
 * the middle one by length (the shorter of two): never the most padded. A failed ask is no vote. Returns one shape per
 * region: the chosen shaping, or `ok: false` with `why` for a moment voted out.
 */
export const SHAPE_ASKS = 3;
export function majorityShapes({ moments, regions, rounds, lines, words, rules = {} }) {
  const out = [];
  regions.forEach((r, k) => {
    if (!r) return;
    // A reply without its body labels is no answer, like a failed ask (a missing `payoff` means the last line).
    const answers = rounds.map((shapes) => (shapes || []).find((x) => Number(x.region) === k + 1)).filter((x) => x && (x.ok === false || (x.from && x.to)));
    if (!answers.length) return;
    const tried = answers.map((s) => ({ s, built: s.ok === false ? null : shapeClip(s, moments[k], r, lines, words, rules).built }));
    const good = tried.filter((t) => t.built && !t.built.problem).sort((x, y) => x.built.length - y.built.length);
    if (good.length * 2 > answers.length) return out.push({ ...good[Math.floor((good.length - 1) / 2)].s, region: k + 1, built: good.length, asked: answers.length });
    const whys = tried.filter((t) => !(t.built && !t.built.problem)).map((t) => (t.built ? t.built.problem : `Claude: ${t.s.note || "the lesson never lands"}`));
    out.push({ region: k + 1, ok: false, why: answers.length === 1 ? whys[0] : `${good.length} of ${answers.length} shapings made a clip (${[...new Set(whys)].join("; ")})` });
  });
  return out;
}

/** The clip a built shape makes: its ranges, its hook, and where it came from. */
function clipOf(m, r, s, hook, built) {
  return { start: r3(Math.min(...built.keeps.map((x) => x.start))), end: r3(Math.max(...built.keeps.map((x) => x.end))), keeps: built.keeps, lifted: built.lifted, payoff: built.payoff, length: built.length, playing: built.playing,
    hook: noDashes(hook), ...(hook !== m.hook ? { hookWas: noDashes(m.hook) } : {}), why: String(m.why || "").trim(), score: Math.max(0, Math.min(100, Math.round(Number(m.score) || 0))), ...(m.votes ? { votes: m.votes, asks: m.asks } : {}), anchor: r.anchor, lead: built.lead, ...(built.trimmed ? { trimmed: built.trimmed } : {}), shape: { lead: built.leadLine, asked: s.lead, from: s.from, to: s.to, drop: built.dropped, payoff: s.payoff, note: s.note || "" }, saysHook: built.saysHook, problems: [] };
}

export function resolveShapes({ moments, regions, shapes, lines, words, count, dropped = [], rules = {} }) {
  const out = [];
  regions.forEach((r, k) => {
    const m = moments[k];
    const drop = (why) => dropped.push({ anchor: m?.anchor, hook: m?.hook, why });
    if (!r) return drop("no lines around the anchor");
    const s = (shapes || []).find((x) => Number(x.region) === k + 1);
    if (!s) return drop("no shape came back");
    if (s.ok === false) return drop(s.why || `Claude: ${s.note || "the lesson never lands"}`);
    const { hook, built } = shapeClip(s, m, r, lines, words, rules);
    if (built.problem) return drop(built.problem);
    const overlaps = out.some((o) => o.keeps.some((a) => built.keeps.some((b) => a.start < b.end && b.start < a.end)));
    if (overlaps) return drop("overlaps a better clip");
    out.push(clipOf(m, r, s, hook, built));
  });
  // Moments more asks agreed on come first; within the same agreement, the higher score.
  return out.sort((a, b) => (b.votes || 0) - (a.votes || 0) || b.score - a.score).slice(0, count);
}

/**
 * Picker v9 (IMG_4766 v8 scored twice, Nov 29): every shape that builds is a candidate, each candidate is read
 * through as the viewer will hear it, and the best ones are kept.
 * - The majority rule dropped moments on a coin flip: "don't ease off" has a tight shape (24 s, under the floor) and a
 *   wide one (52 s), and whichever two of three asks returned decided the run. "Volume beats skill" was three tight
 *   shapes (17 s) in one run and never built.
 * - No step had read an assembled clip. The lead could point back ("Why does this matter?"), or name a side line of
 *   the body ("Speed to respond..." over 30 s on daily tracking), and nothing saw it.
 */

/** One built clip as the viewer hears it: the kept words in order, starting on a capital. */
export function heardText(built, words) {
  const text = built.keeps.map((k) => words.filter((w) => w.start >= k.start - 1e-6 && w.end <= k.end + 1e-6).map((w) => w.text).join(" ")).join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Every distinct shape that builds, per moment, from all the shaping asks. A moment whose every shaping ran short and
 * whose anchor sits in one part of a list (itemSpan) is tried once more as that whole part: it is one idea in the
 * speaker's own structure ("Phase one is raw volume... volume beats skill... built from the reps.").
 * Returns { candidates: [{ region, shape, hook, built, said, asked, text, minor?, rescued? }], failed: [{ region, why }] }.
 */
export function candidateShapes({ moments, regions, rounds, lines, words, rules = {} }) {
  const candidates = [], failed = [];
  const at = (id) => lines.findIndex((l) => l.id === id);
  regions.forEach((r, k) => {
    if (!r) return;
    const answers = rounds.map((shapes) => (shapes || []).find((x) => Number(x.region) === k + 1)).filter((x) => x && (x.ok === false || (x.from && x.to)));
    if (!answers.length) return;
    const tried = answers.map((s) => ({ s, ...(s.ok === false ? { built: null } : shapeClip(s, moments[k], r, lines, words, rules)) }));
    const mine = [];
    for (const t of tried) {
      if (!t.built || t.built.problem) continue;
      const key = JSON.stringify(t.built.keeps);
      const same = mine.find((c) => c.key === key);
      if (same) same.said++;
      else mine.push({ key, region: k + 1, shape: t.s, hook: t.hook, built: t.built, said: 1, asked: answers.length });
    }
    // A shape from a moment that most shapings could not build is the stretched reading of a short idea as often as
    // it is the right one ("don't ease off" with its two phases is right; "the first objection" at 34 s is padded).
    const builds = tried.filter((t) => t.built && !t.built.problem).length;
    for (const c of mine) if (builds * 2 <= answers.length) c.minor = true;
    if (!mine.length && tried.some((t) => t.built?.short)) {
      const span = itemSpan(lines, at(r.anchor));
      if (span) {
        const s = { region: k + 1, lead: r.anchor, from: lines[span[0]].id, to: lines[span[1]].id, ok: true, note: "the whole part of the list" };
        const { hook, built } = shapeClip(s, moments[k], r, lines, words, { ...rules, noRestore: true });
        if (!built.problem) mine.push({ key: "", region: k + 1, shape: s, hook, built, said: 0, asked: answers.length, rescued: true, minor: true });
      }
    }
    if (!mine.length) {
      const whys = tried.map((t) => (t.built ? t.built.problem : `Claude: ${t.s.note || "the lesson never lands"}`));
      failed.push({ region: k + 1, why: answers.length === 1 ? whys[0] : `0 of ${answers.length} shapings made a clip (${[...new Set(whys)].join("; ")})` });
    }
    for (const { key, ...c } of mine) candidates.push({ ...c, text: heardText(c.built, words) });
  });
  return { candidates, failed };
}

/** The read-through prompt: Claude scores each assembled clip on its opening and on being one idea. */
export function reviewPrompt(texts) {
  return [
    "You are checking short reels cut from one long talk. Each reel below is exactly what the viewer hears, in order. The viewer has not seen the talk and hears nothing before the first word.",
    "",
    "Score each reel on two things, 1 to 5.",
    "",
    "opening: can the FIRST sentence be understood by someone who heard nothing before it?",
    "- 5: a full claim, an instruction or a self-contained question. A claim that makes the viewer want the explanation is a good opening even when the reel explains its terms next (\"The heat you added at 31 wasn't wasted.\", \"There's always a floor under the floor.\", \"When it starts getting easier, don't ease off.\").",
    "- 3 or lower only when the sentence leans on an earlier line to be a sentence at all: it asks or tells about a \"this\" or \"that\" nobody has named (\"Why does this matter?\", \"What helps is...\", \"That's why...\"), names \"he\" or \"those\" with nobody named, answers a question nobody asked (\"Maybe it's...\"), is one step out of a list that reads as a fragment (\"You find your fastest lever.\"), sums up something explained earlier (\"One change and keep the floor.\"), or breaks off (an open quote, half a sentence).",
    "- A short instruction that is clear by itself is a 5 (\"You start with your body before your phone.\").",
    "",
    "These reels are cut claim first: the first sentence is lifted from where that part of the talk lands, and the lines after it are the talk's own run-up to it. So the second sentence often starts over with an instruction, a question or an example of its own (\"The biggest threat to consistency isn't a bad day. ... Build a minimum effective day. ...\"). That is still one idea when the rest explains, proves or answers the opening and the reel ends back on it.",
    "",
    "one_idea: is the whole reel about what the opening says?",
    "- 5: every line sets up, proves or lands the opening's claim.",
    "- 4: one idea with blemishes, however many: a list marker or signpost that points at things not in the reel (\"Fifth, and this is the one...\", \"And one more rule\", \"Third is...\"), a line said twice, a stumble left in, a flat last line. Blemishes never take it under 4.",
    "- 3 or lower, only for these two: the body is mostly about something else and the opening's subject shows up only in passing; or a second point starts partway and runs to the end (a new item of a list, or a new topic that could be its own reel with its own opening). An example, a story or a reason for the opening's claim is not a second point.",
    "",
    "second_point: if a different point starts partway and runs to the end, give the first words of the line where it starts; otherwise \"\". A different point has its own claim, is never tied back to the opening, and could open its own reel; it often comes in on a signpost (\"There's an attitude I love...\", \"Second, ...\", \"One more thing...\"). Proof, an example, a story, a reason or the consequence of the opening's claim is not a different point. When you name one, one_idea is 3 or lower.",
    "",
    "List every fault you scored down for, with its kind and the exact words:",
    "pointing-lead, list-item-lead, answer-lead, recap-lead, fragment-lead, off-topic-body, second-idea, lone-marker, said-twice, stumble, weak-ending.",
    "",
    "Reply with JSON only: {\"reels\":[{\"n\":1,\"opening\":5,\"one_idea\":5,\"second_point\":\"\",\"faults\":[{\"kind\":\"lone-marker\",\"words\":\"...\"}]}]}",
    "",
    ...texts.map((t, i) => `REEL ${i + 1}\n${t}\n`),
  ].join("\n");
}

/**
 * The read-through, asked `asks` times at once in batches of `size`. Returns one array per ask, aligned to `texts`:
 * { opening, oneIdea, faults } or null where that ask gave no usable answer for a reel. An ask that fails is all nulls.
 */
export const REVIEW_ASKS = 3;
export async function askReviews(texts, ask, { asks = REVIEW_ASKS, size = 12, onFail = () => {} } = {}) {
  const batches = [];
  for (let i = 0; i < texts.length; i += size) batches.push([i, texts.slice(i, i + size)]);
  const score = (v) => (Number.isFinite(Number(v)) && Number(v) >= 1 && Number(v) <= 5 ? Number(v) : null);
  return Promise.all(Array.from({ length: asks }, async () => {
    const out = new Array(texts.length).fill(null);
    await Promise.all(batches.map(async ([from, batch]) => {
      try {
        const reply = await ask(reviewPrompt(batch));
        for (const r of Array.isArray(reply?.reels) ? reply.reels : []) {
          const n = Number(r?.n), opening = score(r?.opening), oneIdea = score(r?.one_idea);
          if (!(n >= 1 && n <= batch.length) || opening == null || oneIdea == null) continue;
          const faults = (Array.isArray(r.faults) ? r.faults : []).map((f) => ({ kind: String(f?.kind || ""), words: String(f?.words || "").slice(0, 120) })).filter((f) => f.kind);
          // A named second point is a fault of its own, with the words where it starts.
          const second = String(r.second_point || "").trim();
          if (second && !faults.some((f) => f.kind === "second-idea")) faults.push({ kind: "second-idea", words: second.slice(0, 120) });
          out[from + n - 1] = { opening, oneIdea: second ? Math.min(oneIdea, 3) : oneIdea, faults };
        }
      } catch (e) { onFail(e, from + 1, from + batch.length); }
    }));
    return out;
  }));
}

/**
 * Each candidate's settled read-through. The score that counts is the middle one of the asks that answered (the lower
 * of two). Two kinds of candidate are held to their lowest score instead, so one doubting read is enough:
 * - a clip that plays under 25 s only clears the floor on its pauses, and is where padding hides (v8 B N3: 31.8 s
 *   picked, 23.3 s played);
 * - a `minor` shape, one most shapings of its moment could not build.
 * `ok` is false when the opening or the one-idea score that counts is 3 or under. `mean` ranks the clips. The faults
 * are the ones more than one ask named. Null when no ask answered.
 */
export function settleReviews(candidates, rounds, { lowPlaying = SHAPE_RULES.lowPlaying } = {}) {
  const mid = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];
  const avg = (xs) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10;
  return candidates.map((c, i) => {
    const got = rounds.map((r) => r?.[i]).filter(Boolean);
    if (!got.length) return null;
    const strict = c.built.playing < lowPlaying || !!c.minor;
    const opening = strict ? Math.min(...got.map((g) => g.opening)) : mid(got.map((g) => g.opening));
    const oneIdea = strict ? Math.min(...got.map((g) => g.oneIdea)) : mid(got.map((g) => g.oneIdea));
    const kinds = new Map();
    for (const g of got) for (const kind of new Set(g.faults.map((f) => f.kind))) kinds.set(kind, (kinds.get(kind) || 0) + 1);
    const faults = [...kinds].filter(([, n]) => n > 1 || got.length === 1).map(([kind]) => ({ kind, words: got.flatMap((g) => g.faults).find((f) => f.kind === kind)?.words || "" }));
    return { opening, oneIdea, mean: avg(got.map((g) => g.opening + g.oneIdea)), asks: got.length, ok: opening > 3 && oneIdea > 3, ...(strict ? { strict: true } : {}), faults };
  });
}

/**
 * The clips, from reviewed candidates. Each moment takes its best shape: one that passed the read-through, then the
 * higher scores, then the shape more asks gave, then one that plays 25 s or more, then the shorter. A moment whose
 * best shape failed the read-through is dropped with what was wrong. Moments then rank by how many moment asks named
 * them, the read-through's settled scores, and the first pass's score; a clip that overlaps a better one is dropped;
 * `count` are kept. A candidate nobody read (every ask failed for it) is kept, behind the ones that passed.
 */
export function resolveReviewed({ moments, regions, candidates, reviews, failed = [], count, dropped = [], lowPlaying = SHAPE_RULES.lowPlaying }) {
  const total = (v) => (v ? v.opening + v.oneIdea : 0);
  const rank = (v) => (v ? (v.ok ? 2 : 0) : 1);
  const said = (v) => `opening ${v.opening} of 5, one idea ${v.oneIdea} of 5${v.strict ? " on its lowest read" : ""}${v.faults.length ? ` (${v.faults.map((f) => `${f.kind}${f.words ? `: "${f.words.slice(0, 60)}"` : ""}`).join("; ")})` : ""}`;
  for (const f of failed) dropped.push({ anchor: moments[f.region - 1]?.anchor, hook: moments[f.region - 1]?.hook, why: f.why });
  const best = [];
  regions.forEach((r, k) => {
    const mine = candidates.map((c, i) => ({ c, v: reviews[i] })).filter(({ c }) => c.region === k + 1)
      .sort((x, y) => rank(y.v) - rank(x.v) || total(y.v) - total(x.v) || y.c.said - x.c.said || (y.c.built.playing >= lowPlaying) - (x.c.built.playing >= lowPlaying) || x.c.built.playing - y.c.built.playing);
    if (!mine.length) return;
    const { c, v } = mine[0], m = moments[k];
    if (v && !v.ok) return dropped.push({ anchor: m.anchor, hook: m.hook, why: `read through: ${said(v)}${mine.length > 1 ? `, the best of ${mine.length} shapes` : ""}` });
    best.push({ k, c, v, clip: { ...clipOf(m, r, c.shape, c.hook, c.built), ...(v ? { review: { opening: v.opening, oneIdea: v.oneIdea, mean: v.mean, asks: v.asks, ...(v.faults.length ? { faults: v.faults } : {}) } } : {}), shapes: mine.length, ...(c.rescued ? { rescued: "list part" } : c.minor ? { minor: true } : {}) } });
  });
  best.sort((x, y) => (y.clip.votes || 0) - (x.clip.votes || 0) || rank(y.v) - rank(x.v) || total(y.v) - total(x.v) || y.clip.score - x.clip.score || x.k - y.k);
  const out = [];
  for (const { clip } of best) {
    if (out.some((o) => o.keeps.some((a) => clip.keeps.some((b) => a.start < b.end && b.start < a.end)))) { dropped.push({ anchor: clip.anchor, hook: clip.hook, why: "overlaps a better clip" }); continue; }
    if (out.length >= count) { dropped.push({ anchor: clip.anchor, hook: clip.hook, why: `ranked after the ${count} kept` }); continue; }
    out.push(clip);
  }
  return out;
}

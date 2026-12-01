import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planCuts, guardSilenceCuts, fitWordsToSound } from "./cuts.mjs";

/**
 * The whisper.cpp week (Greg 2026-11-28, "Ok do it"): on Greg's reels the local engine's transcript stays the one the
 * edit uses, and whisper.cpp hears the same audio alongside. Both are kept (words-second.json or words.json, and
 * words-whisper-cpp.json) and scored against the main transcript (ElevenLabs Scribe on Greg's presets): word error
 * rate, word starts, cut points (the word edges around a pause of 0.3 s or more, where the cutter cuts) and caption
 * starts (a new sentence or after a 0.5 s pause). Each reel writes engine-trial.json and one line to
 * ~/Reels/.engine-trial/trial.jsonl; scripts/engine-trial-report.mjs reads the week. Same scoring as
 * ~/Reels/research/2026-11-28-whisper-metal/score.py.
 *
 * A clip of a long recording arrives with its words already cut from the recording's transcript, so nothing is
 * transcribed in its edit and, until 2026-12-01, nothing was recorded: 15 clips on Nov 30 left no row. Now both local
 * engines hear the clip's own footage and are scored against the words it came with (src/edit/words.mjs).
 */
export const TRIAL_LOG = (env = process.env, home = os.homedir()) => env.REEL_ENGINE_TRIAL_LOG || path.join(home, "Reels/.engine-trial/trial.jsonl");

/**
 * A transcript can be the yardstick only when neither local engine made it: ElevenLabs Scribe today. A transcript
 * with no engine named (typed by hand, an .srt) has no word times to trust, so it is no yardstick either.
 */
export const LOCAL_ENGINES = Object.freeze(["faster-whisper", "whisper-cpp", "hyperframes"]);
export const scorable = (engine) => Boolean(engine) && !LOCAL_ENGINES.includes(engine);

const statOf = (file) => {
  try { const st = fs.statSync(file); return { size: st.size, mtimeMs: Math.round(st.mtimeMs) }; } catch { return null; }
};

/**
 * This work folder already holds a trial of this very file (same path, size and modified time). A clip edited again
 * from the same cut (`reel clips --only 6`) is not heard twice; a clip cut again is.
 */
export function alreadyRecorded(workDir, source) {
  try {
    const row = JSON.parse(fs.readFileSync(path.join(workDir, "engine-trial.json"), "utf8"));
    const now = statOf(source);
    return Boolean(row?.source === source && row.sourceStat && now && row.sourceStat.size === now.size && row.sourceStat.mtimeMs === now.mtimeMs && row.engines?.["whisper-cpp"] && !row.engines["whisper-cpp"].error);
  } catch { return false; }
}

export function tokens(words) {
  const out = [];
  for (const w of words || []) {
    for (let t of String(w.text).toLowerCase().replace(/%/g, " percent").split(/[\s\-–—]+/)) {
      t = t.replace(/(?<=\d),(?=\d)/g, "").replace(/[^a-z0-9']/g, "").replace(/^'+|'+$/g, "");
      if (t) out.push({ t, start: +w.start, end: +w.end, raw: String(w.text) });
    }
  }
  return out;
}

/** Token edit distance with the matched pairs (only equal tokens pair). Null when the pair is too long to align. */
export function alignTokens(ref, hyp, { maxCells = 25e6 } = {}) {
  const n = ref.length, m = hyp.length;
  if ((n + 1) * (m + 1) > maxCells) return null;
  const back = new Uint8Array((n + 1) * (m + 1));
  let prev = new Uint32Array(m + 1), cur = new Uint32Array(m + 1);
  for (let j = 0; j <= m; j++) { prev[j] = j; back[j] = 2; }
  for (let i = 1; i <= n; i++) {
    cur[0] = i; back[i * (m + 1)] = 1;
    for (let j = 1; j <= m; j++) {
      const sub = prev[j - 1] + (ref[i - 1].t !== hyp[j - 1].t ? 1 : 0), del = prev[j] + 1, ins = cur[j - 1] + 1;
      const best = Math.min(sub, del, ins);
      cur[j] = best;
      back[i * (m + 1) + j] = best === sub ? 0 : best === del ? 1 : 2;
    }
    [prev, cur] = [cur, prev];
  }
  const pairs = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const b = back[i * (m + 1) + j];
    if (i > 0 && j > 0 && b === 0) { if (ref[i - 1].t === hyp[j - 1].t) pairs.push([i - 1, j - 1]); i--; j--; }
    else if (i > 0 && (j === 0 || b === 1)) i--;
    else j--;
  }
  return { edits: prev[m], pairs: pairs.reverse() };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
};
const ms = (x) => (x == null ? null : Math.round(x * 1000));
const spread = (xs) => {
  const a = xs.map(Math.abs);
  return { n: a.length, medianMs: ms(median(a)), within100: a.length ? Math.round((a.filter((x) => x <= 0.1).length / a.length) * 1000) / 1000 : null };
};

/** One engine's words against the reference words. */
export function scoreWords(refWords, hypWords) {
  const ref = tokens(refWords), hyp = tokens(hypWords);
  if (!ref.length) return { refWords: 0, hypWords: hyp.length };
  const al = alignTokens(ref, hyp);
  if (!al) return { refWords: ref.length, hypWords: hyp.length, skipped: "too long to compare" };
  const byRef = new Map(al.pairs);
  const starts = al.pairs.map(([i, j]) => hyp[j].start - ref[i].start);
  const cuts = [], captions = [];
  for (let i = 0; i < ref.length - 1; i++) {
    if (ref[i + 1].start - ref[i].end >= 0.3) {
      if (byRef.has(i)) cuts.push(hyp[byRef.get(i)].end - ref[i].end);
      if (byRef.has(i + 1)) cuts.push(hyp[byRef.get(i + 1)].start - ref[i + 1].start);
    }
  }
  for (let i = 1; i < ref.length; i++) {
    if ((/[.!?]["')]*$/.test(ref[i - 1].raw) || ref[i].start - ref[i - 1].end >= 0.5) && byRef.has(i)) captions.push(hyp[byRef.get(i)].start - ref[i].start);
  }
  return {
    refWords: ref.length,
    hypWords: hyp.length,
    wer: Math.round((al.edits / ref.length) * 10000) / 10000,
    start: spread(starts),
    lagMs: ms(median(starts)),
    cutPoints: spread(cuts),
    captionStarts: spread(captions),
  };
}

/**
 * Clipped words: cut the reel from these words the way the edit would (words fitted to their sound, planCuts with the
 * preset's cut settings, then the audio guard), and list the main transcript's words that a silence cut takes more
 * than 40 ms of while the cut plan from the main transcript keeps them. Filler and bad-take cuts remove words on
 * purpose and are not counted.
 */
export function clippedWords({ words, reference, duration, cuts = {}, envelope = null, plan = planCuts, guard = guardSilenceCuts }) {
  if (!words?.length || !reference?.length || !(duration > 0)) return null;
  // Like the edit (cut-plan.mjs), words timed over a pause are fitted to their sound first: a cut inside the 1.7 s
  // the main transcript gave to "I" takes none of the word.
  if (envelope?.db?.length) { words = fitWordsToSound(words, envelope).words; reference = fitWordsToSound(reference, envelope).words; }
  const cutsOf = (w) => {
    const p = plan(w, duration, cuts);
    return (envelope?.db?.length ? guard(p, envelope, duration).cuts : p).removed;
  };
  const overlap = (a, b) => Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const today = cutsOf(reference);
  const out = [];
  for (const c of cutsOf(words)) {
    if (!/silence|dead-air/.test(c.reason)) continue;
    for (const w of reference) {
      if (overlap(c, w) > 0.04 && !today.some((d) => overlap(d, w) > 0.04)) out.push({ at: Math.round(w.start * 100) / 100, word: w.text });
    }
  }
  return { count: out.length, words: out.slice(0, 20) };
}

/** Word error rate of b against a, both engines' own words (how far the two local engines agree). */
export function agreement(a, b) {
  const ta = tokens(a), tb = tokens(b);
  const al = ta.length ? alignTokens(ta, tb) : null;
  return al ? Math.round((al.edits / ta.length) * 10000) / 10000 : null;
}

/**
 * Score and record one reel. Never throws: a trial problem is a warning, and the edit carries on unchanged.
 * local / shadow: { engine, words, seconds, meta?, error? }; reference: { engine, words } or null.
 * extra: more to keep on the row, such as `from` (the recording and window a clip was cut from) or `backfill`.
 */
export function recordTrial({ workDir, source, reference, local, shadow, extra = null, log = () => {}, warn = () => {}, env = process.env, now = new Date(), host = os.hostname() }) {
  try {
    const row = {
      schema: 1,
      at: now.toISOString(),
      mac: host,
      workDir,
      source,
      sourceStat: statOf(source),
      ...(extra || {}),
      reference: reference?.words?.length ? reference.engine : null,
      engines: {},
    };
    for (const e of [local, shadow].filter(Boolean)) {
      row.engines[e.engine] = { seconds: e.seconds ?? null, ...(e.error ? { error: e.error } : {}), ...(e.meta ? { meta: e.meta } : {}), ...(e.words && reference?.words?.length ? scoreWords(reference.words, e.words) : { hypWords: e.words?.length ?? 0 }), ...(e.clipped ? { clippedWords: e.clipped } : {}) };
    }
    if (local?.words && shadow?.words) row.agreement = agreement(local.words, shadow.words);
    fs.writeFileSync(path.join(workDir, "engine-trial.json"), JSON.stringify(row, null, 1) + "\n");
    const file = TRIAL_LOG(env);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + "\n");
    log(trialLine(row, local?.engine, shadow?.engine));
    return row;
  } catch (e) {
    warn(`engine trial not recorded: ${String(e.message).split("\n")[0]}`);
    return null;
  }
}

export function trialLine(row, localName = "faster-whisper", shadowName = "whisper-cpp") {
  const a = row.engines[localName] || {}, b = row.engines[shadowName] || {};
  if (b.error) return `engine trial: whisper.cpp failed (${b.error}); ${localName} took ${a.seconds ?? "?"} s`;
  const pct = (x) => (x == null ? "?" : `${(x * 100).toFixed(1)}%`);
  if (a.error) return `engine trial: ${localName} failed (${a.error}); whisper.cpp took ${b.seconds ?? "?"} s`;
  const head = `engine trial: whisper.cpp ${b.seconds ?? "?"} s vs ${localName} ${a.seconds ?? "?"} s`;
  if (!row.reference) return `${head}; the two agree on ${pct(row.agreement == null ? null : 1 - row.agreement)} of words (no main transcript to score against)`;
  const clip = b.clippedWords ? `; clipped words ${b.clippedWords.count} vs ${a.clippedWords?.count ?? "?"}` : "";
  return `${head}; words off ${row.reference}: ${pct(b.wer)} vs ${pct(a.wer)}; cut points ${b.cutPoints?.medianMs ?? "?"} vs ${a.cutPoints?.medianMs ?? "?"} ms; caption starts ${b.captionStarts?.medianMs ?? "?"} vs ${a.captionStarts?.medianMs ?? "?"} ms${clip}`;
}

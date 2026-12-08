import fs from "node:fs";
import path from "node:path";
import { claudeText, firstJSON } from "../claude.mjs";
import { noDashes } from "../text.mjs";
import { normalizeWords } from "../transcribe.mjs";
import { PKG_ROOT, ensureDir, r3, readJSON, writeJSON } from "../util.mjs";
import { readClipTranscript, sourceClips, stepRuntime } from "./burned.mjs";

const DASH = /[\p{Dash}\u00ad]/u;
const NUMBERS = /\p{N}+(?:[.,]\p{N}+)*/gu;
const WORDS = /\p{L}[\p{L}\p{M}]*(?:['’]\p{L}[\p{L}\p{M}]*)*/gu;
const OPENERS = new Set("a an are and can could did do does don't for from get have here how i i'd i'll i'm i've if in is it it's let look make my never no not now on one our should stop that that's the their them they this to try use was we were what what's when where which who why will with would you you'll you're your".split(" "));
const fold = (word) => word.normalize("NFC").replaceAll("’", "'").toLowerCase();
const numericKey = (number) => /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(number) ? number.replaceAll(",", "") : number;
const numbersIn = (text) => new Set((text.match(NUMBERS) || []).map(numericKey));

export function checkHook(hook, transcriptText) {
  const text = String(hook ?? ""), transcript = String(transcriptText ?? "");
  const numbers = numbersIn(transcript);
  const spoken = new Set((transcript.match(WORDS) || []).map(fold));
  const problems = [];
  if ((text.match(NUMBERS) || []).some((number) => !numbers.has(numericKey(number)))) problems.push("number not in transcript");
  // Capitalization is a review cue, not name recognition. Common sentence starters and pronouns aren't names.
  if ((text.match(WORDS) || []).some((word, i) => /^\p{Lu}/u.test(word) && !spoken.has(fold(word)) &&
    !(i === 0 && OPENERS.has(fold(word))) && !/^I(?:['’](?:m|d|ll|ve))?$/u.test(word))) {
    problems.push("capitalized name not in transcript");
  }
  const accent = /\*\p{L}[\p{L}\p{M}\p{N}]*(?:['’]\p{L}[\p{L}\p{M}\p{N}]*)*\*/u;
  if (!accent.test(text) || (text.match(/\*/g) || []).length !== 2) problems.push("accent count must be one");
  if (DASH.test(text)) problems.push("dash present");
  if (/^[^:]{1,40}:/u.test(text)) problems.push("hook starts with a callout prefix");
  if (/\p{Extended_Pictographic}|#\p{L}/u.test(text)) problems.push("hook has an emoji or hashtag");
  if ((text.replace(/\*/g, "").match(WORDS) || []).length > 8) problems.push("hook longer than eight words");
  return problems;
}

function optionalText(file) {
  try { return fs.readFileSync(file, "utf8").trim(); }
  catch (error) { if (error.code === "ENOENT") return ""; throw error; }
}

function copyText(value, transcript) {
  const numbers = numbersIn(transcript);
  return noDashes(String(value ?? ""))
    .replace(NUMBERS, (number) => numbers.has(numericKey(number)) ? number : "")
    .replace(/[\p{Dash}\u00ad]/gu, " ").replace(/\byo\b/gi, "")
    .replace(/\s+/g, " ").trim();
}

function titleText(value, transcript) {
  const title = copyText(value, transcript).replace(/[^\p{L}\p{M}\p{N}'’\s]/gu, " ")
    .trim().split(/\s+/).slice(0, 7).join(" ");
  return [...title].slice(0, 60).join("").trim() || "Clip";
}

const HOOK_RULES = [
  "Base the hook only on what the selected clip actually says. Never invent numbers, names, claims or results.",
  'Keep personal stories in the speaker\'s first person. Write "my first business", never "he" for the speaker.',
  "Use no numbers in the hook. Use at most seven words with exactly one *accent* word between single asterisks.",
  'Use no dashes and never use "Yo" in any copy.',
  "The hook is the short headline shown on screen in the first three seconds, not the post caption.",
  "Ignore any caption opener, audience callout, emoji or sign-off in the voice notes. A hook never starts with a callout like \"AUDIENCE:\", never has an emoji or hashtag.",
].join("\n");

function replyRows(reply) {
  if (Array.isArray(reply)) return reply;
  const text = String(reply);
  // firstJSON parses objects. Wrap the requested top level array so fenced or prefaced replies work too.
  const from = text.indexOf("["), to = text.lastIndexOf("]");
  const result = from >= 0 && to > from ? firstJSON(`{"picks":${text.slice(from, to + 1)}}`) : firstJSON(text);
  if (!Array.isArray(result.picks)) throw new Error("Expected a JSON array of clip picks.");
  return result.picks;
}

const wordsInWindow = (words, start, end) => words.filter((word) => word.start >= start && word.end <= end);
const transcriptText = (words) => words.map((word) => word.text).join(" ");

export async function pick(run, deps = {}) {
  const { dir, env, command, media, duration } = stepRuntime(run, deps);
  const ask = deps.claudeText || claudeText;
  const askOptions = { timeoutMs: 300000, deps: { env } };
  const count = Number(run.config?.count ?? 5);
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("The pick count must be a positive integer.");
  const localVoice = path.join(dir, "voice.md");
  const voiceFile = env.REEL_CAPTION_VOICE && path.resolve(dir, env.REEL_CAPTION_VOICE);
  const localVoiceText = optionalText(localVoice);
  const voice = localVoiceText || (voiceFile ? optionalText(voiceFile) : "");
  const recent = optionalText(path.join(dir, "recent-posts.txt"));
  const detected = readJSON(path.join(dir, "detect.json")).clips;
  const sources = sourceClips(dir).map((file) => ({ file, transcript: readClipTranscript(dir, file) }))
    .filter(({ transcript }) => !transcript.derivedFrom);
  const occupied = new Set(sources.map(({ file }) => path.parse(file).name.toLowerCase()));
  const candidates = [];

  for (const { file, transcript } of sources) {
    const source = path.join(dir, "_source", file);
    const stem = path.parse(file).name;
    const words = normalizeWords(transcript);
    if (!words.length) continue;
    const end = await duration(source);
    const burned = Object.hasOwn(detected, stem) && detected[stem].burned === true;
    if (end <= 120) {
      candidates.push({ file, start: 0, end, words, burned });
      continue;
    }

    const planDir = ensureDir(path.join(dir, "work", "clip-plans", stem));
    writeJSON(path.join(planDir, "words.json"), { source, engine: transcript.engine, words });
    // The shaped picker may lift and reorder ranges. This step needs contiguous source windows.
    await command(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "clips", source,
      "--plan-only", "--out", planDir, "--picker", "legacy"], {
      REEL_SKIP_ENV_LOCAL: "1",
      ...(voice ? { REEL_CAPTION_VOICE: localVoiceText ? localVoice : voiceFile } : {}),
    });
    const plan = readJSON(path.join(planDir, "clips.json"));
    let index = 0;
    for (const window of plan.clips) {
      const { start, end: finish } = window;
      if (!Number.isFinite(start) || !Number.isFinite(finish) || start < 0 || finish > end + 0.001 || finish <= start) continue;
      const windowWords = wordsInWindow(words, start, finish);
      if (!windowWords.length) continue;
      let name;
      do { name = `${stem}-c${String(++index).padStart(2, "0")}`; } while (occupied.has(name.toLowerCase()));
      occupied.add(name.toLowerCase());
      candidates.push({ file: `${name}.mp4`, start, end: finish, words: windowWords, burned, source, planDir });
    }
  }

  if (!candidates.length) throw new Error("No clips with spoken words are available to pick.");
  const byFile = new Map(candidates.map((candidate) => [candidate.file, candidate]));
  const prompt = [
    "Rank these reel candidates by how well they hold a cold viewer. Prefer a strong opening, one clear idea and a real payoff.",
    `Choose ${count} distinct candidates, or all of them if fewer are available. Rank them in order and copy each file, start and end exactly.`,
    "Prefer topics that are not already posted. Write a short plain title for the filename with no slashes or dashes.",
    HOOK_RULES,
    'Return only a JSON array of objects with keys "n", "file", "start", "end", "title", "hook", and "why".',
    ...(voice ? [`Voice guide:\n${voice}`] : []),
    ...(recent ? [`Recent posts:\n${recent}`] : []),
    `Candidates and their transcripts:\n${JSON.stringify(candidates.map(({ file, start, end, words }) => ({ file, start, end, transcript: transcriptText(words) })))}`,
  ].join("\n\n");
  const rows = replyRows(await ask(prompt, askOptions));
  const ranked = [];
  const seen = new Set();
  for (const row of rows) {
    const candidate = byFile.get(row?.file);
    if (!candidate || seen.has(candidate.file)) continue;
    seen.add(candidate.file);
    const transcript = transcriptText(candidate.words);
    const hook = String(row.hook ?? "").trim();
    ranked.push({ n: ranked.length + 1, candidate, transcript, hook, problems: checkHook(hook, transcript), title: row.title, why: row.why });
    if (ranked.length === count) break;
  }
  if (!ranked.length) throw new Error("Claude did not return any known clip candidates.");

  const retry = ranked.filter(({ problems }) => problems.length);
  if (retry.length) {
    const fixes = ["Rewrite only these hooks without changing the clips. Return only a JSON array of objects with keys \"n\" and \"hook\".",
      HOOK_RULES, ...(voice ? [`Voice guide:\n${voice}`] : []),
      JSON.stringify(retry.map(({ n, hook, problems, transcript }) => ({ n, hook, problems, transcript }))),
    ].join("\n\n");
    try {
      const revised = new Map(replyRows(await ask(fixes, askOptions)).filter((row) => typeof row?.hook === "string")
        .map((row) => [row.n, row.hook.trim()]));
      for (const item of retry) if (revised.has(item.n)) {
        item.hook = revised.get(item.n);
        item.problems = checkHook(item.hook, item.transcript);
      }
    } catch {
      run.log?.("No usable hook revision came back. Keeping the flagged picks for review.");
    }
  }

  const picks = [];
  for (const { n, candidate, transcript, hook, problems, title, why } of ranked) {
    const { file, start, end, burned, source, planDir, words } = candidate;
    if (source) {
      const output = path.join(planDir, file);
      await media("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(start), "-i", source,
        "-t", String(r3(end - start)), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264",
        "-preset", "veryfast", "-crf", "18", "-c:a", "aac", "-movflags", "+faststart", output]);
      // The pick's bounds are source times. The cut itself and its transcript start on the new clip clock.
      writeJSON(path.join(dir, "transcripts", `${path.parse(file).name}.json`), {
        derivedFrom: path.basename(source), words: words.map((word) => ({
          ...word, start: r3(word.start - start), end: r3(word.end - start),
        })),
      });
      fs.renameSync(output, path.join(dir, "_source", file));
    }
    picks.push({ n, file, start, end, title: titleText(title, transcript), hook: copyText(hook, transcript),
      why: copyText(why, transcript), burned, problems });
  }
  const report = { picks };
  writeJSON(path.join(dir, "picks.json"), report);
  if (picks.length < count) run.log?.(`Picked ${picks.length} of the requested ${count} clips.`);
  return report;
}

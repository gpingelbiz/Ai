import fs from "node:fs/promises";
import path from "node:path";
import { buildPrompt, parseReply, cleanCaption, formatPostText, findAsks } from "../../scripts/write-caption.mjs";
import { claudeText } from "../claude.mjs";
import { noDashes } from "../text.mjs";
import { writeJSON } from "../util.mjs";
import { checkCopy } from "./copy-check.mjs";

async function readVoice(dir, env) {
  try { return await fs.readFile(path.join(dir, "voice.md"), "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const voiceFile = String(env.REEL_CAPTION_VOICE ?? "").trim();
  return voiceFile
    ? fs.readFile(path.resolve(dir, voiceFile), "utf8")
    : "Use the speaker's words, point of view and natural cadence.";
}

async function readTranscript(dir, pick) {
  const transcriptDir = path.join(dir, "transcripts");
  const source = path.parse(path.basename(pick.source ?? pick.file ?? "")).name;
  const ref = pick.transcriptFile ?? pick.transcriptPath ?? pick.transcript;
  const name = path.basename(typeof ref === "string" && ref ? ref : `${source}.json`);
  let file = path.join(transcriptDir, name);
  let raw;
  try { raw = await fs.readFile(file, "utf8"); }
  catch (error) {
    if (error.code !== "ENOENT" || ref || !source) throw error;
    file = path.join(transcriptDir, `${source}.txt`);
    raw = await fs.readFile(file, "utf8");
  }
  let text = raw;
  if (path.extname(file).toLowerCase() === ".json") {
    const data = JSON.parse(raw);
    const words = Array.isArray(data) ? data : data.words ?? data.segments;
    text = data.text ?? data.transcript ?? words?.map((word) => typeof word === "string" ? word : word.text ?? word.word ?? "").join(" ") ?? "";
  }
  text = String(text).replace(/\s+/g, " ").trim();
  if (!text) throw new Error(`Transcript ${path.basename(file)} is empty`);
  return text;
}

function checkedCaption(reply, transcript, cta) {
  const body = checkCopy(reply.caption, transcript);
  const problems = body.problems.map((problem) => `Caption: ${problem}`);
  const safeLines = body.cleaned.split("\n").filter((line) => {
    if (!cta && findAsks(line).length) {
      problems.push("Caption: Unexpected call to action");
      return false;
    }
    return !checkCopy(line, transcript).problems.some((problem) => problem.startsWith("Number not in transcript"));
  });
  const hashtags = reply.hashtags.flatMap((tag) => {
    const checked = checkCopy(tag, transcript);
    problems.push(...checked.problems.map((problem) => `Caption: ${problem}`));
    return checked.problems.length ? [] : [checked.cleaned];
  });
  let caption = cleanCaption(safeLines.join("\n"), { greg: false });
  if (!caption) {
    const line = transcript.split(/(?<=[.!?])\s+/).find((sentence) => cta || !findAsks(sentence).length);
    caption = cleanCaption(checkCopy(line, transcript).cleaned, { greg: false });
    if (!caption) throw new Error("No usable caption remained after copy checks");
    problems.push("Caption: Used the speaker's words because the draft did not pass copy checks");
  }
  caption = caption.replace(/\*(\S[^*\n]*?)\*/g, "$1").replace(/\*/g, "");
  return { text: formatPostText({ caption, hashtags }), problems: [...new Set(problems)] };
}

export async function write(run, deps = {}) {
  const { dir, brand, env = {} } = run;
  const data = JSON.parse(await fs.readFile(path.join(dir, "picks.json"), "utf8"));
  const picks = Array.isArray(data) ? data : data.picks;
  if (!Array.isArray(picks)) throw new Error("picks.json must contain a picks array");
  const voice = await readVoice(dir, env);
  const cta = noDashes(brand?.cta ?? env.REEL_WATCH_CTA ?? "");
  const ask = deps.claudeText ?? claudeText;
  const captions = [];
  for (const [index, pick] of picks.entries()) {
    const n = Number(pick.n ?? index + 1);
    if (!Number.isSafeInteger(n) || n < 1) throw new Error("Each reel needs a positive whole number");
    const title = noDashes(pick.title) || `Reel ${n}`;
    try {
      const transcript = await readTranscript(dir, pick);
      const hook = checkCopy(typeof pick.hook === "string" ? pick.hook : pick.hook?.text, transcript);
      // The hook's *accent* marks are for the on-screen headline only; the caption never shows them.
      const promptHook = hook.problems.some((problem) => problem.startsWith("Number not in transcript")) ? "" : hook.cleaned.replace(/\*/g, "");
      const prompt = buildPrompt({ transcript, hook: promptHook, voice, cta, greg: false, sandcastles: false, watchlist: false })
        + "\nDo not open with Yo. Keep every number and result faithful to the transcript. Use only the configured call to action, if any, and never invent what the reader gets.";
      const reply = parseReply(await ask(prompt, { deps: { ...deps, env: { ...process.env, ...env } } }));
      const caption = checkedCaption(reply, transcript, cta);
      const problems = [...caption.problems, ...hook.problems.map((problem) => `Hook: ${problem}`)];
      captions.push({ n, title, text: caption.text, problems });
    } catch (error) {
      throw new Error(`Caption for reel ${n} could not be written: ${error.message}`, { cause: error });
    }
  }

  const folder = path.join(dir, "captions");
  await fs.mkdir(folder, { recursive: true });
  // A rerun replaces the whole caption set, so captions from older picks never linger.
  for (const name of await fs.readdir(folder)) if (/\.txt$/i.test(name)) await fs.rm(path.join(folder, name), { force: true });
  for (const { n, title, text } of captions) {
    const safeTitle = title.replace(/[/\\:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim() || `Reel ${n}`;
    await fs.writeFile(path.join(folder, `${String(n).padStart(2, "0")} ${safeTitle}.txt`), text);
  }
  const result = { captions };
  writeJSON(path.join(dir, "captions.json"), result);
  run.log?.(`Wrote captions for ${captions.length} reels`);
  return result;
}

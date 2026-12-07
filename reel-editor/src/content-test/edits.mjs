import fs from "node:fs/promises";
import path from "node:path";
import { noDashes } from "../text.mjs";
import { normalizeWords } from "../transcribe.mjs";
import { slug } from "../util.mjs";
import { readClipTranscript } from "./burned.mjs";
import { loadConfig } from "./config.mjs";
import { checkCopy } from "./copy-check.mjs";
import { review } from "./docs.mjs";
import { checkHook } from "./pick.mjs";
import { pickJobs, runPath } from "./render.mjs";

const nn = (n) => String(n).padStart(2, "0");
const json = (data) => JSON.stringify(data, null, 2) + "\n";
const DASH = /[\p{Dash}\u00ad]/u;
const isNumberProblem = (message) => /^number not in transcript/i.test(message);
const optional = async (read, fallback) => {
  try { return await read(); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
};
const readJSON = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

function transcriptText(dir, pick, n) {
  try {
    const file = pick.src ?? pick.source ?? pick.file;
    const data = readClipTranscript(dir, file);
    const plain = [data?.text, data?.transcript].find((value) => typeof value === "string");
    // Cut transcripts already use the clock of the source clip the pick points to.
    const words = Array.isArray(data) || Array.isArray(data?.words) || !plain ? normalizeWords(data) : [];
    const text = (words.map((word) => word.text).join(" ") || plain || "").trim();
    if (text) return text;
  } catch (cause) {
    throw new Error(`Could not read the transcript for reel ${n}.`, { cause });
  }
  throw new Error(`The transcript for reel ${n} is empty.`);
}

function checkedEdit(raw, field, transcript, addProblem) {
  const flag = (message, blocking = false) => addProblem({ field, message, blocking });
  // Check the original number phrases, then clean remaining inline dashes and recheck the opener.
  const original = checkCopy(raw.replace(/^(\s*)\*yo\*/i, "$1Yo"), transcript);
  const withoutDashes = original.cleaned.split("\n")
    .map((line) => noDashes(line.replace(/[\p{Dash}\u00ad]+/gu, " "))).join("\n");
  const value = checkCopy(withoutDashes, transcript);
  const copyProblems = new Map([...value.problems, ...original.problems]
    .map((message) => [message.replace(/[\p{Dash}\u00ad]+/gu, " "), message]));
  if (DASH.test(raw)) copyProblems.set("Dash punctuation", "Dash punctuation");
  const numberProblem = [...copyProblems.values()].some(isNumberProblem);
  for (const message of copyProblems.values()) flag(message, isNumberProblem(message));

  if (field === "hook") {
    const hookProblems = new Set(checkHook(value.cleaned, transcript));
    if (/\p{RGI_Emoji}|#[\p{N}_]/v.test(value.cleaned)) hookProblems.add("hook has an emoji or hashtag");
    for (const message of hookProblems) {
      if (isNumberProblem(message) && numberProblem) continue;
      flag(message, isNumberProblem(message) || ["accent count must be one", "hook starts with a callout prefix",
        "hook has an emoji or hashtag"].includes(message));
    }
  }
  return value.cleaned;
}

async function moveWork(work, renames) {
  const entries = new Set(await optional(() => fs.readdir(work), []));
  const plan = renames.flatMap(([oldKey, newKey]) => ["", ".log"].map((ext) => ({
    from: oldKey + ext, to: newKey && newKey + ext,
  }))).filter(({ from, to }) => from !== to);
  const moves = plan.filter(({ from }) => entries.has(from));
  const sources = new Set(moves.map(({ from }) => from));
  for (const { to } of plan) {
    if (to && entries.has(to) && !sources.has(to)) throw new Error("A reel already has work at its new location.");
  }
  if (!moves.length) return;

  // Stage every source first so a swap (or a drop followed by a move into its slot) is safe.
  // Leave dropped work in the hidden folder, where it cannot be mistaken for another reel.
  const temp = await fs.mkdtemp(path.join(work, ".review-work-"));
  const staged = [], placed = [];
  try {
    for (const { from } of moves) {
      await fs.rename(path.join(work, from), path.join(temp, from));
      staged.push(from);
    }
    for (const { from, to } of moves) if (to) {
      await fs.rename(path.join(temp, from), path.join(work, to));
      placed.push({ from, to });
    }
  } catch (error) {
    for (const { from, to } of placed.reverse()) await fs.rename(path.join(work, to), path.join(temp, from));
    for (const from of staged.reverse()) await fs.rename(path.join(temp, from), path.join(work, from));
    throw error;
  } finally {
    try { await fs.rmdir(temp); }
    catch (error) { if (error.code !== "ENOTEMPTY") throw error; }
  }
}

async function saveFiles(dir, folder, picksFile, captionsFile, pickData, captionData, captions, move) {
  await fs.mkdir(folder, { recursive: true });
  const temp = await fs.mkdtemp(path.join(dir, ".review-save-"));
  const texts = captions.map(({ n, title, text }) => {
    const safe = title.replace(/[/\\:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").trim() || `Reel ${n}`;
    return [`${nn(n)} ${safe}.txt`, text];
  });
  try {
    const files = [["picks.json", json(pickData), picksFile], ["captions.json", json(captionData), captionsFile],
      ...texts.map(([name, text]) => [name, text, path.join(folder, name)])];
    for (const [name, text] of files) await fs.writeFile(path.join(temp, name), text);
    await move();
    const keep = new Set(texts.map(([name]) => name));
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() && /\.txt$/i.test(entry.name) && !keep.has(entry.name)) await fs.unlink(path.join(folder, entry.name));
    }
    for (const [name, , target] of files) await fs.rename(path.join(temp, name), target);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

async function saveEdits(dir, { order, picks: edits = [] }, deps) {
  dir = path.resolve(dir);
  if (!Array.isArray(edits) || (order != null && !Array.isArray(order))) {
    throw new Error("Provide the reel edits and order as lists.");
  }
  const picksFile = runPath(dir, "picks.json"), captionsFile = runPath(dir, "captions.json");
  const [saved, captionData, brand, config] = await Promise.all([
    readJSON(picksFile), readJSON(captionsFile),
    optional(() => readJSON(runPath(dir, "brand.json")), null),
    loadConfig(deps).catch((cause) => { throw new Error("Could not read the content test settings.", { cause }); }),
  ]);
  const jobs = pickJobs(dir);
  const byNumber = new Map(jobs.map((job, i) => [Number(job.pick.n ?? i + 1), job]));
  const captionsBefore = Array.isArray(captionData) ? captionData : captionData.captions;
  const byCaption = new Map(captionsBefore.map((caption, i) => [Number(caption.n ?? i + 1), caption]));
  const changes = new Map();
  for (const edit of edits) {
    if (!byNumber.has(edit?.n) || changes.has(edit.n)) throw new Error("Each edit must match a different reel.");
    if (edit.drop !== undefined && typeof edit.drop !== "boolean") throw new Error("Choose whether to drop the reel.");
    if (edit.burned !== undefined && edit.burned !== null && typeof edit.burned !== "boolean") {
      throw new Error("Choose yes, no, or leave burned captions unset.");
    }
    changes.set(edit.n, edit);
  }
  const numbers = order ?? [...byNumber.keys()];
  if (new Set(numbers).size !== numbers.length || numbers.some((n) => !byNumber.has(n))) {
    throw new Error("The order must list each reel only once.");
  }
  const kept = numbers.filter((n) => !changes.get(n)?.drop);
  if (!kept.length) throw new Error("At least one reel must remain.");
  if (kept.length !== [...byNumber.keys()].filter((n) => !changes.get(n)?.drop).length) {
    throw new Error("Include every reel you want to keep in the order.");
  }

  const picks = [], captions = [], problems = [];
  const newKeys = new Map();
  for (const [i, old] of kept.entries()) {
    const n = i + 1, { pick: before } = byNumber.get(old), edit = changes.get(old) ?? {};
    const pick = { ...before, n };
    const caption = { ...byCaption.get(old), n };
    const fields = ["hook", "title", "caption"].filter((field) => edit[field] !== undefined);
    const issues = (saved.problems ?? []).filter((problem) => problem.n === old && !fields.includes(problem.field))
      .map((problem) => ({ ...problem, n }));
    if (fields.length) {
      const transcript = transcriptText(dir, pick, old);
      for (const field of fields) {
        if (typeof edit[field] !== "string") throw new Error(`Enter text for the ${field}.`);
        const value = checkedEdit(edit[field], field, transcript, (issue) => issues.push({ n, ...issue }));
        if (field === "caption") caption.text = value;
        else pick[field] = value;
      }
    }
    if (fields.includes("hook")) {
      delete pick.accent;
      delete pick.accentWord;
      const accent = /\*([^*]+)\*/u.exec(pick.hook)?.[1];
      if (accent && !issues.some(({ message }) => message === "accent count must be one")) pick.accentWord = accent;
    }
    if (edit.burned !== undefined) pick.burned = edit.burned;
    const legacy = (before.problems ?? []).filter((problem) => !problem?.field);
    pick.problems = [...(fields.includes("hook") ? [] : legacy), ...issues];
    caption.problems = (caption.problems ?? []).filter((problem) => {
      const isHook = typeof problem === "string" && problem.startsWith("Hook:");
      return isHook ? !fields.includes("hook") : !fields.includes("caption");
    });
    caption.title = pick.title || `Reel ${n}`;
    caption.text ??= "";
    newKeys.set(old, `${nn(n)}-${slug(pick.title ?? "")}`);
    picks.push(pick);
    captions.push(caption);
    problems.push(...issues);
  }

  const result = { picks, captions, problems };
  const renames = [...byNumber].map(([old, { key }]) => [key, newKeys.get(old)]);
  await saveFiles(dir, runPath(dir, "captions"), picksFile, captionsFile,
    { ...(Array.isArray(saved) ? {} : saved), picks, problems },
    { ...(Array.isArray(captionData) ? {} : captionData), captions }, captions,
    () => moveWork(runPath(dir, "work"), renames));
  await review({ dir, brand, config, log: deps.log }, deps);
  return result;
}

export async function applyEdits(dir, changes, deps = {}) {
  try { return await saveEdits(dir, changes, deps); }
  catch (cause) {
    if (cause.code || cause instanceof SyntaxError) throw new Error("Could not save the reel review files.", { cause });
    throw cause;
  }
}

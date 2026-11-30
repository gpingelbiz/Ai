#!/usr/bin/env node
/**
 * The Instagram caption for a finished reel, written from what the reel says (its own transcript) and ready to paste:
 * the caption lines, a blank line, 3 hashtags (none on half of Greg's reels, see hashtagArm), nothing else (Greg 2026-10-29: "make sure we do captions that would
 * represent what we are talking about in the reel"). The same call writes three hook-text options modeled on what
 * Sandcastles shows is winning for the topic; those go to "post notes.txt" in the work folder with the patterns and
 * the trend. Runs Claude Code headless (`claude -p`) with ONE allowed tool family, the Sandcastles hook/format
 * lookups; it cannot read or write files or run commands.
 *
 *   node scripts/write-caption.mjs <work dir> [out.txt]
 *
 * Writes out.txt (default <work dir>/caption.txt), <work dir>/caption.json and <work dir>/post notes.txt.
 * Voice: REEL_CAPTION_VOICE (a .md file), else voice/greg.md for the pingel-brand preset, else voice/default.md.
 * Every caption gets plain punctuation (no dashes, semicolons or ellipses); Greg's also loses a "Yo" opener and any
 * line the Publish folder would hold back (the Ghost P&L, his wife).
 * CTA: REEL_WATCH_CTA. Without one, Greg's captions ask for nothing and end on the reel's last real point (Greg 2026-11-30:
 * the stock send lines are retired, the one ask a day lives on the 10 AM feed post).
 * Needs the Claude Code CLI signed in and the Sandcastles connector added on claude.ai. Exits 0 with a note when
 * either is missing, so a reel is never held up by its caption. REEL_CAPTION_SANDCASTLES=0 (a client without the
 * connector, set by the Content Studio) writes the caption and hooks from the transcript alone, with no tools.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { failedMasterRules, refreshMasterCaption } from "../src/master-check.mjs";
import { bannedInCaption } from "../src/publish-folder.mjs";
import { isClientJob } from "../src/client-mode.mjs";
import { isMain, log } from "../src/util.mjs";
import { addCaptionToFeatures, findAsks } from "../src/features.mjs";

export { findAsks };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOLS = ["mcp__claude_ai_sandcastles__top_hooks", "mcp__claude_ai_sandcastles__top_formats"];
const DENY = ["Bash", "Edit", "Write", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "Task", "NotebookEdit"];

export function voiceFile(plan, env = process.env) {
  const ownVoice = env.REEL_CAPTION_VOICE;
  if (ownVoice && fs.existsSync(ownVoice) && !(isClientJob(env) && fs.realpathSync(ownVoice) === path.join(ROOT, "voice/greg.md"))) return ownVoice;
  // Greg's voice for every look of his (pingel-brand, pingel-runway); anyone else's comes from REEL_CAPTION_VOICE.
  return path.join(ROOT, "voice", !isClientJob(env) && /^pingel-/.test(plan?.style?.name || "") ? "greg.md" : "default.md");
}

export function captionAccess(env = process.env) {
  return { sandcastles: !isClientJob(env) && env.REEL_CAPTION_SANDCASTLES !== "0", watchlist: !isClientJob(env) && env.REEL_CAPTION_WATCHLIST !== "0" };
}

/** The prompt Claude gets. Pure, so it can be tested. */
/**
 * A reel proof caption (src/proof.mjs, Greg 2026-11-25): the reel reads real texts that different coaching clients
 * sent at different times. Two captions in a row invented "this week", said "we" and "our first sale" for a client's
 * result and merged two clients, so the writer gets the facts behind each text and the rules that keep it true.
 */
/**
 * A proof reel's post caption is the narration itself (Greg 2026-11-25: "we need to make sure the voice is right to
 * the captions"): the hook, each setup line with the client's words it introduces, and the closer, exactly as the
 * voice says them. The writer still picks the hashtags and hook options; it never rewrites what the voice says.
 */
export function proofCaption(data) {
  const one = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const quote = (q) => `\u201c${one(q).replace(/[\s.,;:!?\u2026]+$/, "")}\u201d`;
  return [one(data.hook), ...(data.items || []).map((it) => `${one(it.setup)} ${quote(it.quote)}`), one(data.close)].filter(Boolean).join("\n");
}

export function proofBlock(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const sameAs = (i) => items.findIndex((x, k) => k < i && x.business && x.business === items[i].business);
  return [
    "This is a proof reel. The speaker reads real texts that coaching clients sent him, each at a different time. Caption rules for it:",
    "- Never say when anything happened (no \"this week\", \"today\", \"yesterday\", \"just\") unless the facts below say it.",
    "- Keep every client separate and in the third person (a coach, a coaching client, the same client). A client's result is theirs: never \"we\" or \"our\" for it, and never merge two clients or split one client into two.",
    "- Say what the speaker built, fixed or coached (I built, I fixed, I coached), then what the client said happened, in the order the reel shows them. Only facts and numbers from the list below, never a dollar amount, and no before state the list does not give (no \"from nothing\", \"from zero\", \"doubled\").",
    "- Sound like the speaker telling a peer what happened: professional and plain, reusing his setup lines from the transcript where you can. Never \"I coached a coach\" or the word coach twice in a line.",
    "- Never join two facts with a cause the list does not state (\"turned into\", \"led to\", \"because of that\").",
    "- A proof post asks for nothing: no send line, no DM, follow, save or comment ask.",
    "",
    "The texts, in the order the reel shows them:",
    ...items.flatMap((it, i) => [
      `Text ${i + 1}${sameAs(i) >= 0 ? ` (the same client as text ${sameAs(i) + 1})` : ""}.`,
      `  What the speaker did: ${it.context || it.setup || "(not given; say only that a coaching client sent it)"}`,
      `  What the client wrote: ${(it.messages || []).filter((m) => m.who !== "greg").map((m) => m.text).join(" / ")}`,
    ]),
    "",
  ];
}

export function buildPrompt({ transcript, hook, voice, cta, greg = false, auto = false, watchlist = true, sandcastles = true, proof = null }) {
  if (!sandcastles) return buildPrompt({ transcript, hook, voice, cta, greg, auto, watchlist, proof })
    .replace(/\n1\. Call the sandcastles[^\n]*\n2\. [^\n]*\n3\. /, "\n")
    .replace(/, each tied to a pattern[^\n]*/g, "")
    .replace(/ Each option models a different winning pattern; never copy another creator's wording\./, " Each option takes a different angle.")
    .replace(/ Options 2 and 3 each model a different winning pattern; never copy another creator's wording\./, " Options 2 and 3 each take a different angle.")
    .replace(/\n- For each hook option, name its pattern[^\n]*/, "")
    .replace(/,"pattern":"\.\.\.","example":"@handle, 2\.4M views, 153x"/, "")
    .replace(/,"trend":"one sentence on what is winning for this topic"/, "");
  return [
    "You write the Instagram post copy for one finished talking-head reel.",
    "",
    "1. Call the sandcastles top_hooks tool with scope \"all\" and a query naming this reel's topic in a few words. " + (watchlist ? "You may also call top_hooks with scope \"watchlist\", and top_formats." : "You may also call top_formats. Never use the \"watchlist\" scope: it is someone else's watchlist.") + " Use at most 3 calls.",
    "2. From the results, find the hook patterns (spoken_hook_category + madlib) winning for this topic. They shape the hook options only.",
    "3. Write the caption from the transcript alone, in the speaker's voice, reusing their own words wherever you can.",
    "",
    "Rules:",
    "- Caption: what this reel says, so someone who reads it knows what they are about to hear. 2 to 5 short lines in the speaker's own point of view: the reel's main point first, then its key points in the order the speaker makes them. Write it in the language the speaker speaks and address the viewer the way they do (you, du or ihr, tu or vous). No emojis. Nothing the transcript does not say: no invented numbers, results, stories or promises. It is posted exactly as written, so no labels, headers, hook options or notes in it.",
    "- Plain punctuation in the caption: periods, commas and question marks. No dashes of any kind (no em dash, no en dash, no hyphen used as a pause), no semicolons, no ellipses.",
    "- When the speaker quotes someone else or acts out a message, call or line (\"text me: hey, I messed up\"), never present those words as the speaker's own.",
    greg
      ? "- Search words (Greg 2026-11-11, captions research): the caption's first line names the problem this reel solves in the plain words a coach would type into Instagram search (price objection, sales calls, setter handoff, sales follow up, booked calls, no-shows, coaching offer, sales pipeline, closer), still in the speaker's voice. One main phrase, at most two supporting ones, never a keyword list. Write to the coach who owns the offer, never to a rep or salesperson (Greg 2026-11-26: all content is for coaches): when it fits, say it plainly (\"If you sell a coaching offer...\"). Do not force sales words into a personal or family reel.\n- Hashtags: exactly 3 that describe THIS reel's specific topic (for example #ObjectionHandling #SalesCalls #CoachingBusiness). Never broad or mood tags (#businessowner, #salesleadership, #motivation, #mindset, #consistency) and never #ai or #aiautomation."
      : "- Hashtags: exactly 3, matching what the reel is about, in the reel's language.",
    greg
      ? cta
        ? `- End the caption with ONE DM offer built around this call to action: ${cta}. Make clear what the reader gets. This is the only ask. No send line and no save, share, comment, follow or link asks. Never use AI as the ask or keyword.`
        : proof?.length
        ? "- No ask of any kind: a proof post (Brand Guide v11) ends on what happened, with no send line and no save, share, comment, DM, follow or link asks."
        : "- No ask of any kind (Greg 2026-11-30: the stock sign-offs are retired). End the caption on the reel's last real point, the takeaway or rule in the speaker's own words, or one question the reader answers from their own work. Never a send, save, share, comment, DM, follow or link line, never \"Send this to the...\", \"Save this for...\" or \"One word: X or Y\". Never use AI as the ask or keyword."
      : cta
      ? `- End the caption with an offer built around this call to action: ${cta}. Phrase it as something the reader gets ("Want the exact words? ${cta} and I'll send them."), never as a bare instruction on its own: Instagram does not recommend posts that only ask people to comment a word.`
      : "- No call to action of any kind (no comment/DM/follow/share/save asks).",
    auto
      ? "- Hook options: 3, each 4 to 8 words, true to what the speaker says, strongest first: option 1 goes on the finished reel as its on-screen hook, so it must stop the scroll on its own and never be a greeting. Each option models a different winning pattern; never copy another creator's wording."
      : "- Hook options: 3, each 4 to 8 words, true to what the speaker says. Option 1 is the hook already in the reel, exactly as given. Options 2 and 3 each model a different winning pattern; never copy another creator's wording.",
    auto
      ? "- For each hook option, name its pattern and cite one Sandcastles example as @handle, views, and outlier score (e.g. 153x)."
      : "- For each hook option, name its pattern and cite one Sandcastles example as @handle, views, and outlier score (e.g. 153x). Option 1 may cite none.",
    "",
    "Voice:",
    voice.trim(),
    "",
    auto ? `The reel has no written hook yet; it opens on the speaker's first words: ${hook}` : `Hook in the reel: ${hook || "(none)"}`,
    "",
    ...proofBlock(proof),
    "Transcript of the finished reel:",
    transcript,
    "",
    'Reply with JSON only, no prose and no code fence: {"topic":"...","caption":"line 1\\nline 2","hashtags":["#a","#b","#c"],"hooks":[{"text":"...","pattern":"...","example":"@handle, 2.4M views, 153x"}],"trend":"one sentence on what is winning for this topic"}',
  ].join("\n");
}

/**
 * Greg's hashtag test (2026-11-11 captions research: no study settles tags vs none): half his reels post with no
 * hashtags, picked by a stable hash of the reel's folder name so a re-run lands in the same arm. REEL_HASHTAG_ARM=0|3
 * forces one. Returns the number of hashtags to keep.
 */
export function hashtagArm(name, env = process.env) {
  if (env.REEL_HASHTAG_ARM === "0" || env.REEL_HASHTAG_ARM === "3") return Number(env.REEL_HASHTAG_ARM);
  let h = 0;
  for (const c of String(name || "")) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return h % 2 ? 3 : 0;
}

/** Pull the first JSON object out of Claude's reply and check its shape. */
export function parseReply(text) {
  const s = String(text);
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON in the reply");
  const j = JSON.parse(s.slice(start, end + 1));
  if (!j.caption || !Array.isArray(j.hashtags) || !Array.isArray(j.hooks) || !j.hooks.length) throw new Error("reply is missing caption, hashtags or hooks");
  j.hashtags = j.hashtags.slice(0, 3).map((h) => (String(h).startsWith("#") ? String(h) : `#${h}`).replace(/\s+/g, ""));
  j.hooks = j.hooks.slice(0, 3);
  return j;
}

/**
 * Greg's caption asks for nothing unless a CTA is set (2026-11-30): every ask line goes. With a CTA, keep the final
 * single DM line as the ending. Never write a recipient or an offer on the speaker's behalf.
 */
export function oneAsk(caption, { greg = true, cta = "" } = {}) {
  if (!greg) return caption;
  if (!cta) {
    const plainLines = String(caption || "").split(/\r?\n/);
    return plainLines.filter((line) => !findAsks(line).length).join("\n");
  }
  let last = -1;
  const lines = String(caption || "").split(/\r?\n/);
  const asks = lines.map(findAsks);
  for (let i = 0; i < lines.length; i++) {
    // A stacked line or an AI keyword cannot be kept as the one ask. Only the CTA's DM line stays.
    if (asks[i].length === 1 && !/\bAI\b/i.test(lines[i]) && asks[i][0] === "dm") last = i;
  }
  const kept = lines.filter((line, i) => !asks[i].length || i === last);
  // The ask is the caption ending even if the model placed more body copy after it.
  if (last >= 0) {
    const at = kept.indexOf(lines[last]);
    kept.splice(at, 1);
    const hashtagsAt = kept.findIndex((line) => line.trim().startsWith("#"));
    kept.splice(hashtagsAt < 0 ? kept.length : hashtagsAt, 0, lines[last]);
  }
  return kept.join("\n");
}

/**
 * Plain punctuation on a caption: dashes used as a pause become commas, semicolons and ellipses become periods, a
 * list dash or bullet at the start of a line goes. Hyphenated words ("9-to-5", "one-on-one") stay. For Greg's own
 * reels (`greg`) a "Yo" opener goes too, and so does any line the Publish folder would hold back (bannedInCaption).
 */
export function cleanCaption(text, { greg = false } = {}) {
  const CAP = "\u0001"; // marks a spot where a new sentence now starts
  const lines = String(text || "").replace(/\r/g, "").split("\n").map((line) => {
    let l = line.trim()
      .replace(/^[-–—•*]+\s+/, CAP)
      .replace(/\s*[—–―‒]+\s*/g, ", ")
      .replace(/\s+-{1,2}\s+/g, ", ")
      .replace(/\s*(?:…|\.{3,})\s*/g, `.${CAP} `)
      .replace(/\s*;\s*/g, `.${CAP} `);
    if (greg) l = l.replace(/^\u0001?\s*yo\b[\s,.!]*/i, CAP);
    return l
      .replace(/,(\s*,)+/g, ",").replace(/\s+([,.?!])/g, "$1").replace(/,\s*([.?!])/g, "$1")
      .replace(/^[\s,\u0001]*(?=\S)/, (m) => (m.includes(CAP) ? CAP : ""))
      .replace(/[\s,]+$/, "").replace(/\.(\u0001?\s*)$/, ".")
      .replace(/\u0001(\s*)(\p{Ll})/gu, (m, sp, c) => sp + c.toUpperCase()).replace(/\u0001/g, "")
      .replace(/\.{2,}/g, ".").replace(/ {2,}/g, " ").trim();
  });
  return lines.filter((l) => l && !(greg && bannedInCaption(l))).join("\n");
}

/** The caption file as it posts: the caption lines, a blank line, the hashtags. */
export function formatPostText(j) {
  const caption = String(j.caption || "").split(/\n+/).map((l) => l.trim()).filter(Boolean).join("\n");
  return [caption, (j.hashtags || []).join(" ")].filter(Boolean).join("\n\n") + "\n";
}

/** The work folder's "post notes.txt": the caption again, the hook options with their patterns, the trend. */
export function formatCaptionFile(j, { title, cta, date = new Date().toISOString().slice(0, 10), sandcastles = true }) {
  const lines = [
    String(title || "Reel").toUpperCase(),
    `Post notes (${date}). The caption that posts is caption.txt; ${sandcastles ? "the hook options come from what is winning on Sandcastles" : "the hook options come from your transcript"}.`,
    "",
    "CAPTION",
    ...String(j.caption).split(/\n+/).map((l) => l.trim()).filter(Boolean),
    "",
    "HASHTAGS",
    j.hashtags.join(" ") || "(none: this reel is in the no-hashtag half of the test)",
    "",
    "HOOK TEXT (on screen, first 3 seconds) - pick one",
  ];
  j.hooks.forEach((h, i) => {
    lines.push(`${i + 1}. ${h.text}`);
    const why = [h.pattern, h.example].filter(Boolean).join("; ");
    if (why) lines.push(`   (${i === 0 ? "in the reel now; " : ""}${why.replace(/[()]/g, "")})`);
  });
  if (j.trend) lines.push("", `WHAT'S WINNING: ${j.trend}`);
  lines.push("", cta ? `CTA: ${cta}` : "NO CTA.");
  return lines.join("\n") + "\n";
}

function runClaude(prompt, { timeoutMs = 240000, sandcastles = true } = {}) {
  return new Promise((resolve, reject) => {
    const args = sandcastles
      ? ["-p", prompt, "--allowedTools", TOOLS.join(","), "--disallowedTools", DENY.join(","), "--output-format", "text"]
      : ["-p", prompt, "--tools", "", "--strict-mcp-config", "--output-format", "text"];
    const child = spawn(process.env.REEL_CLAUDE_BIN || "claude", args, { stdio: ["ignore", "pipe", "pipe"], cwd: process.env.TMPDIR || "/tmp" });
    let out = "", err = "";
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error(`timed out after ${timeoutMs / 1000}s`)); }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err.slice(-300)}`)); });
  });
}

async function main() {
  const [workDir, outArg] = process.argv.slice(2);
  if (!workDir) { console.error("usage: write-caption.mjs <work dir> [out.txt]"); process.exit(2); }
  const plan = JSON.parse(fs.readFileSync(path.join(workDir, "plan.json"), "utf8"));
  const transcript = (plan.captions || []).map((c) => c.text).join(" ").replace(/\s+/g, " ").trim();
  if (!transcript) { console.log("caption: no transcript in this reel, skipped"); return; }
  const cta = process.env.REEL_WATCH_CTA || "";
  const hook = plan.hook?.text || "";
  const auto = !!(hook && plan.hook?.auto);
  const out = outArg || path.join(workDir, "caption.txt");
  const voicePath = voiceFile(plan);
  const greg = !isClientJob() && fs.realpathSync(voicePath) === fs.realpathSync(path.join(ROOT, "voice/greg.md"));
  const { sandcastles, watchlist } = captionAccess();
  const proof = plan.proofReel && plan.proofData?.items?.length ? plan.proofData.items : null;
  const prompt = buildPrompt({ transcript, hook, voice: fs.readFileSync(voicePath, "utf8"), cta: proof ? "" : cta, greg, auto, watchlist, sandcastles, proof });
  let reply;
  try {
    reply = await runClaude(prompt, { sandcastles });
  } catch (e) {
    console.log(`caption: skipped (${String(e.message).split("\n")[0]})`);
    return;
  }
  let j;
  try {
    j = parseReply(reply);
  } catch (e) {
    console.log(`caption: skipped, unusable reply (${e.message})`);
    fs.writeFileSync(path.join(workDir, "caption-raw.txt"), reply);
    return;
  }
  if (auto) {
    // The strongest written option becomes the reel's hook (the watcher re-edits with it); the opening words are not an option.
    j.hooks = j.hooks.filter((h) => h.text && h.text.trim().toLowerCase() !== hook.trim().toLowerCase()).slice(0, 3);
    j.best = j.hooks[0]?.text || "";
    j.bestIsWritten = !!j.best;
  } else if (hook && j.hooks[0]?.text !== hook) j.hooks = [{ text: hook, pattern: "the hook in the reel" }, ...j.hooks.filter((h) => h.text !== hook)].slice(0, 3);
  if (greg) {
    j.hashtagArm = hashtagArm(path.basename(path.resolve(workDir)));
    if (!j.hashtagArm) j.hashtags = [];
  }
  if (proof) j.caption = proofCaption(plan.proofData);
  // A proof caption is the narration in order and asks for nothing, so no line is moved as "the ask" (11-26: Blake's
  // "comment and DM automations" setup was read as a DM ask and moved under the closer).
  else j.caption = oneAsk(j.caption, { greg, cta });
  j.caption = cleanCaption(j.caption, { greg: path.basename(voicePath) === "greg.md" });
  fs.writeFileSync(path.join(workDir, "caption.json"), JSON.stringify(j, null, 2) + "\n");
  fs.writeFileSync(path.join(workDir, "post notes.txt"), formatCaptionFile(j, { title: (auto && j.best) || hook || plan.name, cta, sandcastles }));
  if (!j.caption) { console.log("caption: nothing left after the voice rules, skipped (see post notes.txt)"); return; }
  const text = formatPostText(j);
  fs.writeFileSync(out, text);
  const master = refreshMasterCaption(workDir, out);
  if (master?.status === "fail") log(`MASTER CHECK FAILED: ${failedMasterRules(master).map((rule) => rule.id).join(", ")}`);
  addCaptionToFeatures(workDir, text);
  console.log(`caption: ${out}`);
}

if (isMain(import.meta.url)) main();

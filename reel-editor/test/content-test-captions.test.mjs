import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { write } from "../src/content-test/captions.mjs";
import { checkCopy } from "../src/content-test/copy-check.mjs";

test("copy checks flag and clean dashes and a Yo opener without joining lines", () => {
  const text = '\n  • “Yo,” start here — keep going – stay steady - use a follow-up.\n\nThen listen.';
  assert.deepEqual(checkCopy(text, ""), {
    cleaned: "Start here, keep going, stay steady, use a follow-up.\n\nThen listen.",
    problems: ["Dash punctuation", 'Opens with "Yo"'],
  });
  assert.deepEqual(checkCopy("The word Yo is inside this sentence.", "").problems, []);
});

test("copy checks flag invented numbers and allow spoken equivalents, not substrings", () => {
  const transcript = "There are 15 calls, five reviews and 1,200 notes. We used two and six as labels.";
  assert.deepEqual(checkCopy("5 reviews and twelve hundred notes. Labels 2 and 6.", transcript).problems, []);
  assert.deepEqual(checkCopy("15 calls, 150 meetings, 2.5 reviews and thirty-five notes.", transcript).problems, [
    "Number not in transcript: 150", "Number not in transcript: 2.5", "Number not in transcript: thirty-five",
  ]);
});

async function fixture(t, pick = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "content-test-captions-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, "transcripts"));
  await fs.writeFile(path.join(dir, "transcripts", "source.json"), JSON.stringify({ words: [
    { text: "Review" }, { text: "five" }, { text: "calls." },
  ] }));
  await fs.writeFile(path.join(dir, "picks.json"), JSON.stringify({ picks: [
    { n: 1, title: "Review Calls", source: "_source/source.mov", hook: "Review 5 calls", ...pick },
  ] }));
  return { dir, config: {}, brand: null, env: {}, log() {} };
}

const reply = (caption, hashtags = []) => JSON.stringify({ caption, hashtags, hooks: [{ text: "Review calls" }] });

test("write uses local voice and brand CTA, with no research tools or default brand voice", async (t) => {
  const run = await fixture(t, { hook: { text: "Yo, review 50 calls — today" } });
  run.brand = { cta: "DM me REVIEW" };
  run.env = { REEL_CAPTION_VOICE: "fallback.md", REEL_WATCH_CTA: "DM me FALLBACK" };
  await fs.writeFile(path.join(run.dir, "voice.md"), "Your prospect's matter of fact voice.");
  const calls = [];
  const result = await write(run, { claudeText: async (prompt) => {
    calls.push(prompt);
    return reply("Yo, review 5 calls — carefully.\nYou will book 500 calls.\nDM me REVIEW for my notes.", ["CallReview", "#500Calls"]);
  } });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /matter of fact voice/);
  assert.match(calls[0], /Transcript of the finished reel:\nReview five calls\./);
  assert.match(calls[0], /call to action: DM me REVIEW/);
  assert.doesNotMatch(calls[0], /sandcastles|watchlist|Greg|FALLBACK/i);
  assert.doesNotMatch(calls[0], /review 50 calls/i);
  const text = "Review 5 calls, carefully.\nDM me REVIEW for my notes.\n\n#CallReview\n";
  assert.deepEqual(result, { captions: [{ n: 1, title: "Review Calls", text, problems: [
    "Caption: Dash punctuation", 'Caption: Opens with "Yo"', "Caption: Number not in transcript: 500",
    "Hook: Dash punctuation", 'Hook: Opens with "Yo"', "Hook: Number not in transcript: 50",
  ] }] });
  assert.equal(await fs.readFile(path.join(run.dir, "captions", "01 Review Calls.txt"), "utf8"), text);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(run.dir, "captions.json"), "utf8")), result);
});

test("write falls back to the configured voice and CTA, but an explicit empty brand CTA wins", async (t) => {
  const run = await fixture(t, { source: undefined, transcriptFile: "transcripts/clip.txt" });
  await fs.writeFile(path.join(run.dir, "transcripts", "clip.txt"), "Review five calls.");
  const voiceFile = path.join(run.dir, "fallback.md");
  await fs.writeFile(voiceFile, "Use short sentences.");
  run.env = { REEL_CAPTION_VOICE: voiceFile, REEL_WATCH_CTA: "Comment REVIEW" };
  const calls = [];
  const deps = { claudeText: async (prompt) => {
    calls.push(prompt);
    return reply("Review 5 calls.\nComment REVIEW.");
  } };
  const withCTA = await write(run, deps);
  assert.match(calls[0], /Use short sentences\./);
  assert.match(calls[0], /call to action: Comment REVIEW/);
  assert.match(withCTA.captions[0].text, /Comment REVIEW\./);
  run.brand = { cta: "" };
  const withoutCTA = await write(run, deps);
  assert.match(calls[1], /No call to action of any kind/);
  assert.doesNotMatch(calls[1], /Comment REVIEW/);
  assert.equal(withoutCTA.captions[0].text, "Review 5 calls.\n");
  assert.deepEqual(withoutCTA.captions[0].problems, ["Caption: Unexpected call to action"]);
});

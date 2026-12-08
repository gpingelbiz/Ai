import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildCaptionsDoc, buildExplainer, buildReview, review } from "../src/content-test/docs.mjs";

const picks = [
  { n: 1, title: "Listen First", hook: "Listen before you speak", accentWord: "before", why: "A specific takeaway", burned: true },
  { n: 2, title: "Practice <Listening>", hook: { text: "Practice listening", emphasis: 0 }, why: "A practical habit", burned: false },
];
const captions = [
  { n: 1, title: picks[0].title, text: "Listen first.\nGive them space.\n\n#Listening\n", problems: ["Caption: Dash punctuation", "Hook: Number not in transcript: 25"] },
  { n: 2, title: picks[1].title, text: "A habit worth practicing.\n", problems: [] },
];

test("captions HTML uses actual reel count, preformatted breaks and escaped text", () => {
  const html = buildCaptionsDoc(captions);
  assert.match(html, /<h1>Captions for the 2 Reels<\/h1>/);
  assert.equal((html.match(/<section>/g) ?? []).length, 2);
  assert.match(html, /<h2>Practice &lt;Listening&gt;<\/h2>/);
  assert.match(html, /<pre[^>]*>Listen first\.\nGive them space\.\n\n#Listening<\/pre>/);
});

test("explainer substitutes prospect fields and omits an empty byline without leaving template tokens", () => {
  const html = buildExplainer({
    name: "Alex Rivera", firstName: "Alex", business: "Mind & Body", audience: "teachers",
    terms: ["Method A", "Method B"], topics: ["Practice", "Listening"], look: "navy and cream",
    picks, byline: "   ",
  });
  assert.match(html, /For Alex Rivera, Mind &amp; Body<\/strong><\/p>/);
  for (const value of ["Alex, we'd", "teachers", "Method A, Method B", "Practice, Listening", "navy and cream", "full set of 2"]) {
    assert.ok(html.includes(value), value);
  }
  assert.doesNotMatch(html, /Greg|Pingel|Paul|Melella|{{|Built and run by/);
  const signed = buildExplainer({ name: "Alex", picks, byline: "Studio <Team> {{draft}}" });
  assert.match(signed, /<br>Built and run by Studio &lt;Team&gt;/);
  assert.doesNotMatch(signed, /{{/);
});

test("explainer describes only the caption paths present in the batch", () => {
  const mixed = buildExplainer({ picks });
  const kept = /we kept those captions/;
  const added = /we added captions in your brand/;
  assert.match(mixed, kept);
  assert.match(mixed, added);
  const alreadyEdited = buildExplainer({ picks: [picks[0]] });
  assert.match(alreadyEdited, kept);
  assert.doesNotMatch(alreadyEdited, added);
  const raw = buildExplainer({ picks: [picks[1]] });
  assert.doesNotMatch(raw, kept);
  assert.match(raw, added);
});

test("review builds one card per pick with accent, rationale, burned verdict and red problems", () => {
  const html = buildReview(picks, captions, { accent: "#156778" });
  assert.equal((html.match(/<article>/g) ?? []).length, 2);
  assert.match(html, /Listen <mark>before<\/mark> you speak/);
  assert.match(html, /<mark>Practice<\/mark> listening/);
  assert.match(html, /Why<\/strong> A specific takeaway/);
  assert.match(html, /Burned captions<\/strong> Yes\. Existing captions kept\./);
  assert.match(html, /Burned captions<\/strong> No\. Brand captions added\./);
  assert.match(html, /<ul class="problem"><li>Caption: Dash punctuation<\/li><li>Hook: Number not in transcript: 25<\/li>/);
  assert.match(html, /\.problem \{ color: #a31515/);
});

test("review stages both delivery documents and reads HELD and hold from render gates", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "content-test-docs-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const work1 = path.join(dir, "work", "01-listen-first");
  const work2 = path.join(dir, "work", "02-practice-listening");
  await fs.mkdir(work1, { recursive: true });
  await fs.mkdir(work2, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(work1, "gate.json"), JSON.stringify({ verdict: "HELD", problems: [{ message: "Hook overlaps captions" }] })),
    fs.writeFile(path.join(work2, "gate.json"), JSON.stringify({ verdict: "hold" })),
    fs.writeFile(path.join(dir, "picks.json"), JSON.stringify({ picks })),
    fs.writeFile(path.join(dir, "captions.json"), JSON.stringify({ captions })),
  ]);
  await review({ dir, config: { byline: "Studio Team" }, brand: { name: "Alex Rivera" }, log() {} });
  const html = await fs.readFile(path.join(dir, "REVIEW.html"), "utf8");
  assert.equal((html.match(/<p class="problem"><strong>Render gate<\/strong> HELD<\/p>/g) ?? []).length, 2);
  assert.match(html, /<li>Hook overlaps captions<\/li>/);
  const staging = path.join(dir, "captions");
  assert.match(await fs.readFile(path.join(staging, "Captions.html"), "utf8"), /Captions for the 2 Reels/);
  const explainer = await fs.readFile(path.join(staging, "How the content system works.html"), "utf8");
  assert.match(explainer, /For Alex Rivera/);
  assert.match(explainer, /Built and run by Studio Team/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeStructure, structurePrompt, endScreenPlan, parseNextLesson, PACKAGE_JOBS } from "../src/chapters.mjs";
import {
  lintCopy, lintPairs, pairsFromStructure, overlayWindows, problemCard, chooseFrames, fitWords, thumbLayout, thumbHTML, phoneCheck,
  wordsRead, otherText, visibleText, dHash, hamming, alikePairs, parseCritique, critiquePrompt, pairStatus, packagingText, makePackaging, problemRedactions, CRAFT_LABEL, MIN_CAP_PHONE,
} from "../src/packaging.mjs";
import { packageYouTube } from "../src/youtube.mjs";
import { resolveBrandTokens } from "../src/brandtokens.mjs";
import { loadPreset } from "../src/presets.mjs";

const sentences = Array.from({ length: 60 }, (_, i) => ({ i, start: i * 10, text: `sentence ${i}.` }));
const greg = () => loadPreset("youtube").brand || resolveBrandTokens({ preset: loadPreset("youtube") });

test("structure: three pairs in job order, thumbnail words three max, the opening line (2026-11-29)", () => {
  const s = normalizeStructure({
    chapters: [{ sentence: 0, title: "A" }, { sentence: 10, title: "B" }, { sentence: 20, title: "C" }],
    packages: [
      { job: "now", title: "Fix Your Follow Up Before Your Next Call", why: "w3", proof: 30, thumb: { words: "ASK THIS FIRST", gold: "first", sentence: 31 } },
      { job: "answer", title: "How to Follow Up After a Coaching Sales Call", why: "w1", proof: 4, thumb: { words: "who follows up", short: "follow up", gold: "who", sentence: 5 } },
      { title: "Your Coaching Calls End With No Decision", why: "w2", proof: 12, thumb: { words: "they need to think about it", short: "no decision", gold: "decision", sentence: 12 } },
    ],
    opening: 1, titles: ["old"],
  }, sentences, 598);
  assert.deepEqual(s.packages.map((p) => p.job), ["answer", "problem", "now"], "the reply's order does not matter; a pair with no job fills the missing one");
  assert.deepEqual(s.packages.map((p) => p.concept), ["answer", "problem", "fix"]);
  assert.deepEqual(s.titles, s.packages.map((p) => p.title), "titles follow the pairs");
  assert.deepEqual(s.packages[0].thumb, { words: ["who", "follows", "up"], short: ["follow", "up"], gold: "who", at: 50 });
  assert.deepEqual(s.packages[1].thumb.words, ["no", "decision"], "six words fall back to the short form");
  assert.equal(s.packages[2].thumb.gold, "FIRST");
  assert.equal(s.packages[0].proof, 40);
  assert.equal(s.packages[0].proofText, "sentence 4.", "the backing line is the sentence Claude cited");
  assert.equal(s.opening, 10);
  assert.deepEqual(normalizeStructure({ titles: ["A", "B"] }, sentences, 598).packages, [], "an old reply with titles only has no pairs");
  const prompt = structurePrompt({ sentences: sentences.slice(0, 3), duration: 600, handle: "@officialgregpingel" });
  for (const job of PACKAGE_JOBS) assert.match(prompt, new RegExp(`job "${job.job}"`));
  assert.match(prompt, /Never use the word AI in a title or a thumbnail/);
  assert.match(prompt, /opening: the index of the sentence in the first 30 seconds/);
  assert.doesNotMatch(structurePrompt({ sentences: sentences.slice(0, 3), duration: 600, handle: "@someclient" }), /word AI/, "a client's brand keeps its own rules");
});

test("copy checks: YouTube's limits, income claims, and Greg's kill list, dashes and AI", () => {
  const msgs = (t, o) => lintCopy(t, o).map((l) => `${l.level}: ${l.msg}`);
  assert.deepEqual(msgs("How to Follow Up After a Coaching Sales Call", { greg: true }), []);
  assert.match(msgs("Make $10k a month from your calls", { greg: false }).join("|"), /error: "\$1" reads as an income claim/);
  assert.match(msgs("Follow up — the right way", { greg: true }).join("|"), /error: has a dash/);
  assert.match(msgs("The AI setter that books calls", { greg: true }).join("|"), /the word AI/);
  assert.match(msgs("Unlock your sales calls", { greg: true }).join("|"), /kill list/);
  assert.deepEqual(msgs("Follow up — the right way", { greg: false }), [], "a client's own brand may use dashes");
  assert.match(msgs("x".repeat(101)).join("|"), /error: 101 characters/);
  assert.match(msgs("y".repeat(80)).join("|"), /warn: 80 characters: phones may cut it/);
  assert.match(msgs("Calls <that> close").join("|"), /< or >/);
  assert.match(msgs("ONE TWO THREE FOUR", { kind: "thumb" }).join("|"), /4 words \(three max\)/);
  assert.deepEqual(msgs("follow-up that books", { greg: true }), [], "a hyphenated word is not a dash");
  const notes = lintPairs([
    { title: "How to follow up after a sales call", thumb: { words: ["follow", "up"] } },
    { title: "How to follow up after the sales call", thumb: { words: ["no", "decision"] } },
    { title: "What to send", thumb: { words: ["no", "decision"] } },
  ]).map((n) => n.msg);
  assert.ok(notes.includes("pair 1: the thumbnail words repeat the title (let the picture add something)"));
  assert.ok(notes.includes("titles 1 and 2 say nearly the same thing (the test learns less)"));
  assert.ok(notes.includes("thumbnails 2 and 3 use the same words"));
});

test("older structures with titles only become draft pairs; no titles means no pairs", () => {
  const drafts = pairsFromStructure({ titles: ["T1", "T2", "T3"], promise: "Own it *first*" });
  assert.deepEqual(drafts.map((p) => [p.job, p.draft, p.thumb.words.join(" ")]), [["answer", true, "Own it first"], ["problem", true, ""], ["now", true, ""]]);
  assert.deepEqual(pairsFromStructure({ titles: [] }), []);
  assert.deepEqual(pairsFromStructure(null), []);
});

test("frames: answer and fix from clean moments far apart, the problem from the card that names it", () => {
  const plan = {
    hook: { text: "x", start: 0, duration: 3 },
    graphics: [{ type: "chapter", text: "No decision", start: 40, duration: 3.5 }, { type: "list", text: "They say they need to think", items: [{ text: "no decision" }], start: 60, duration: 6 }],
    broll: [{ start: 100, duration: 4 }], slams: [], evidence: [],
  };
  const w = overlayWindows(plan);
  assert.deepEqual(w.map((x) => x.kind), ["hook", "card", "card", "b-roll"]);
  const pairs = pairsFromStructure({ packages: [
    { job: "answer", concept: "answer", title: "How to follow up", thumb: { words: ["who", "follows", "up"], at: 100 } },
    { job: "problem", concept: "problem", title: "Your calls end with no decision", thumb: { words: ["no", "decision"], at: 58 } },
    { job: "now", concept: "fix", title: "Fix it before your next call", thumb: { words: ["ask", "this"], at: 104 } },
  ] });
  const card = problemCard(plan, pairs[1]);
  assert.equal(card.type, "list", "a chapter title card never counts as the problem on screen");
  assert.ok(card.t > 60 && card.t < 66, "taken once the card is built");
  const scored = Array.from({ length: 140 }, (_, i) => ({ t: i + 1, score: (i % 7) / 7, face: { x: 0.55, y: 0.2, w: 0.15, h: 0.27 } }));
  const frames = chooseFrames(pairs, scored, { duration: 150, windows: w, card });
  assert.equal(frames[1].source, "card", "the problem frame is the card");
  assert.equal(frames[1].t, card.t);
  for (const f of [frames[0], frames[2]]) assert.ok(!w.some((x) => f.t >= x.start && f.t <= x.end), `frame ${f.t} has nothing drawn over the speaker`);
  assert.ok(Math.abs(frames[0].t - frames[2].t) >= 15, "answer and fix are at least 15 s apart");
});

test("layouts: the three looks, the words fitted in the brand font, crushed text refused (TEXT DID NOT FIT)", () => {
  const tokens = greg();
  const faceRight = { x: 0.55, y: 0.18, w: 0.16, h: 0.3 };
  const a = thumbLayout("answer", { face: faceRight, words: ["who", "follows", "up"], gold: "who", tokens });
  assert.equal(a.panel.x, 0, "face on the right: the panel goes left");
  assert.ok(a.face.x > a.panel.w, "the face sits in the photo area");
  assert.ok(a.text.fits && a.text.cap >= a.minCap, `cap ${a.text.cap} >= ${a.minCap}`);
  assert.deepEqual(a.text.words, ["WHO", "FOLLOWS", "UP"], "Greg's display case is upper");
  const left = thumbLayout("answer", { face: { ...faceRight, x: 0.25 }, words: ["who"], gold: "who", tokens });
  assert.equal(left.panel.x, 1920 - left.panel.w, "face on the left: the panel goes right");
  assert.ok(left.text.y + left.text.h <= left.badge.y, "a right panel keeps its words above the time badge");
  const c = thumbLayout("fix", { face: faceRight, words: ["ask", "this", "first"], gold: "first", tokens });
  assert.equal(c.panel.y + c.panel.h, 1080, "the band sits on the bottom");
  assert.ok(c.face.y + c.face.h <= c.panel.y, "the face stays above the band");
  assert.equal(c.text.fill.toUpperCase(), tokens.colors.paper.toUpperCase(), "the fix band is the light field");
  const tight = thumbLayout("answer", { face: faceRight, words: ["who"], gold: "who", tokens, boost: 1.3 });
  assert.ok(tight.face.y >= tight.face.h * 0.25, "a tighter crop keeps room above the face for the forehead and hair");
  const headless = { ...a, face: { ...a.face, y: 10 } };
  assert.equal(phoneCheck(headless, { read: [{ text: "WHO FOLLOWS UP" }] }).checks.find((c) => c.name === "face whole").value, "the top of the head is cut off");
  const b = thumbLayout("problem", { face: faceRight, words: ["no", "decision"], gold: "decision", tokens, wholeFrame: true, screenBox: { x: 1075, y: 216, w: 768, h: 500 } });
  assert.equal(b.photo.s, 1, "the whole frame, so the card stays in view");
  assert.ok(b.panel.x + b.panel.w <= b.badge.x, "the chip stays left of the time badge");
  const long = fitWords(["unbelievablyoverlongword", "another"], { w: 600, h: 300, canvasW: 1920 }, { maxLines: 2, minCap: 126, maxCap: 216, lineHeight: 0.95 });
  assert.equal(long.fits, false);
  assert.match(long.reason, /^TEXT DID NOT FIT: "unbelievablyoverlongword another" needs \d+ px capitals \([\d.]+ px at phone size, the floor is 11\)\. Use fewer words\.$/);
  const html = thumbHTML(a, { frame: "assets/frame-1.png", tokens });
  assert.match(html, /<span class="k">WHO<\/span>/, "one gold word");
  assert.match(html, /data-composition-id="cover"/);
  assert.doesNotMatch(html, /blur|box-shadow/, "flat: no glows, no blur panels");
});

test("phone check: every rule measured at 168 x 94, words read back from the small image", () => {
  const tokens = greg();
  const lay = thumbLayout("answer", { face: { x: 0.55, y: 0.18, w: 0.16, h: 0.3 }, words: ["who", "follows", "up"], gold: "who", tokens });
  const ok = phoneCheck(lay, { read: [{ text: "WHO" }, { text: "FOLLOWS" }, { text: "UP" }] });
  assert.equal(ok.pass, true, JSON.stringify(ok.checks.filter((c) => !c.ok)));
  assert.deepEqual(ok.checks.map((c) => c.name), ["words", "text size", "contrast", "clear of the time badge", "words clear of the face", "face", "face whole", "reads at phone size"]);
  assert.ok(parseFloat(ok.checks[1].value) >= MIN_CAP_PHONE);
  const missed = phoneCheck(lay, { read: [{ text: "WHO" }, { text: "FOLLOW5" }] });
  assert.equal(missed.pass, false);
  assert.equal(missed.checks.at(-1).value, 'could not read "UP"', "a one-letter slip on a long word is fine; a missing word is not");
  assert.equal(phoneCheck(lay, {}).checks.at(-1).note, "the picture text reader is not on this machine");
  const noFace = phoneCheck(thumbLayout("answer", { face: null, words: ["who"], gold: "who", tokens }), { read: [{ text: "WHO" }] });
  assert.equal(noFace.pass, false);
  assert.equal(noFace.checks.find((c) => c.name === "face").value, "no face found");
  const tiny = { ...lay, text: { ...lay.text, cap: 80, fits: true } };
  assert.equal(phoneCheck(tiny, { read: [{ text: "WHO FOLLOWS UP" }] }).checks[1].ok, false, "capitals under 11 px at phone size fail");
  const lowContrast = { ...lay, text: { ...lay.text, color: "#222222", fill: "#0B0B0D" } };
  assert.equal(phoneCheck(lowContrast, { read: [{ text: "WHO FOLLOWS UP" }] }).checks.find((c) => c.name === "contrast").ok, false);
  assert.deepEqual(wordsRead(["Decision", "no"], [{ text: "NO DECISI0N" }]).map((w) => w.ok), [true, true]);
});

test("too alike at phone size, Claude's notes are craft notes only, statuses and order", () => {
  const g = (f) => Buffer.from(Array.from({ length: 72 }, (_, i) => f(i)));
  const a = dHash(g((i) => i * 3)), b = dHash(g((i) => i * 3 + (i === 5 ? 200 : 0))), c = dHash(g((i) => (i % 2 ? 250 : 0)));
  assert.ok(hamming(a, b) <= 10);
  assert.deepEqual(alikePairs([a, b, c]).map((x) => [x.a, x.b]), [[1, 2]]);
  const note = parseCritique({ X: { reads: "WHO FOLLOWS UP", sees: "a man — talking", scores: { relevance: 2, promise: 5, legibility: -1, crop: 1 }, flags: ["tiny text", "made up"], biggest: "This will get more clicks than Y.", edit: "Crop tighter." } }, "X");
  assert.deepEqual(note.scores, { relevance: 2, promise: 2, legibility: 0, crop: 1 });
  assert.deepEqual(note.flags, ["tiny text"]);
  assert.equal(note.sees, "a man, talking", "no dashes");
  assert.equal(note.biggest, "(left out: it read as a click prediction)");
  assert.match(critiquePrompt([{ label: "X", title: "t", backed: "0:05" }]), /give no click or CTR estimate/);
  const base = { lint: [], phone: { pass: true }, file: "x.jpg" };
  assert.equal(pairStatus(base), "ready");
  assert.equal(pairStatus({ ...base, personCheck: "look" }), "check");
  assert.equal(pairStatus({ ...base, critique: { flags: [], scores: { crop: 0 } } }), "check");
  assert.equal(pairStatus({ ...base, phone: { pass: false } }), "fix");
  assert.equal(pairStatus({ ...base, lint: [{ level: "error" }] }), "fix");
});

test("end screen: none under 25 s; the next lesson when there is one, else Best for viewer (2026-11-29)", () => {
  assert.deepEqual(parseNextLesson("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3"), { id: "dQw4w9WgXcQ", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
  assert.deepEqual(parseNextLesson("https://youtu.be/dQw4w9WgXcQ"), { id: "dQw4w9WgXcQ", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
  assert.deepEqual(parseNextLesson("What to send after the call"), { title: "What to send after the call" });
  assert.equal(parseNextLesson("https://example.com/x"), null, "a link to another site is not a lesson");
  assert.equal(parseNextLesson(""), null);
  assert.equal(endScreenPlan(24, { next: { title: "x" } }).start, null);
  assert.equal(endScreenPlan(24.9).elements.length, 0);
  const none = endScreenPlan(300);
  assert.equal(none.elements[0].source, "best_for_viewer");
  assert.match(none.note, /no next lesson named; give one with --next/);
  const next = endScreenPlan(300, { next: parseNextLesson("dQw4w9WgXcQ") });
  assert.deepEqual(next.elements[0], { type: "video", source: "specific", videoId: "dQw4w9WgXcQ", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", position: "right" });
  assert.equal(next.start, 280);
  assert.match(endScreenPlan(300, { next: { title: "Part 2" } }).note, /Choose specific video: "Part 2" \(pick it once it is up\)/);
});

test("problem frames: numbers, emails and other faces blacked out, the speaker's face kept", () => {
  const ocr = { width: 1920, height: 1080, lines: [{ text: "Call Jo at 555-201-7788", confidence: 1, box: { x: 0.6, y: 0.3, w: 0.3, h: 0.04 }, spans: [] }, { text: "3 no-shows cost $4,800", confidence: 1, box: { x: 0.6, y: 0.4, w: 0.2, h: 0.04 }, spans: [] }], faces: [{ confidence: 1, box: { x: 0.2, y: 0.2, w: 0.15, h: 0.27 } }, { confidence: 1, box: { x: 0.8, y: 0.6, w: 0.03, h: 0.05 } }] };
  const boxes = problemRedactions(ocr, { mainFace: { x: 0.21, y: 0.21, w: 0.15, h: 0.27 } });
  assert.deepEqual(boxes.map((b) => b.what).sort(), ["face", "money", "phone"], "the phone, the dollar figure and the small face; not the speaker, and a small count stays (the evidence rule)");
  const money = boxes.find((b) => b.what === "money").box;
  assert.ok(money.x > 0.6 + 0.2 * 0.6 && money.x + money.w <= 0.81, "only the amount, not the whole line");
});

function stubs({ readAll = true, reply = null, other = [] } = {}) {
  const calls = { render: 0, redact: [], look: [] };
  let n = 0;
  return {
    calls,
    deps: {
      score: async (video, times) => times.map((t) => ({ t, score: 1 + Math.sin(t), face: { x: 0.5, y: 0.18, w: 0.15, h: 0.28 } })),
      extract: async (video, t, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, `frame ${t}`); },
      render: async (project, out) => { calls.render++; fs.writeFileSync(out, fs.readFileSync(path.join(project, "index.html"))); },
      toJpg: async (png, jpg) => fs.copyFileSync(png, jpg),
      scale: async (src, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.copyFileSync(src, out); },
      gray9x8: () => Buffer.from(Array.from({ length: 72 }, (_, i) => ((i * (++n % 5 + 1) * 37) % 256))),
      ocr: async (file) => {
        if (/\.jpg$/.test(file)) return { width: 1920, height: 1080, lines: [], faces: [] };
        if (/phone-x4/.test(file)) {
          const html = fs.readFileSync(file, "utf8");
          const words = [...html.matchAll(/<div class="line">(.*?)<\/div>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
          return { width: 672, height: 376, lines: (readAll ? words : words.slice(1)).map((text) => ({ text, confidence: 1, box: { x: 0.1, y: 0.1, w: 0.3, h: 0.1 }, spans: [] })), faces: [] };
        }
        const t = Number(String(fs.readFileSync(file, "utf8")).replace("frame ", ""));
        const shirt = other.map((text) => ({ text, confidence: 0.9, box: { x: 0.52, y: 0.62, w: 0.12, h: 0.05 }, spans: [] }));
        if (t >= 60 && t <= 66) return { width: 1920, height: 1080, lines: [{ text: "Lead lost $4,800 since 9 am", confidence: 1, box: { x: 0.6, y: 0.25, w: 0.3, h: 0.05 }, spans: [] }, ...shirt], faces: [{ confidence: 1, box: { x: 0.5, y: 0.18, w: 0.15, h: 0.28 } }] };
        return { width: 1920, height: 1080, lines: shirt, faces: [{ confidence: 1, box: { x: 0.5, y: 0.18, w: 0.15, h: 0.28 } }] };
      },
      redact: async (file, boxes, out) => { calls.redact.push(boxes.length); },
      look: async (prompt, opts) => { calls.look.push(prompt); return reply ?? JSON.stringify({ X: { reads: "WHO FOLLOWS UP", sees: "Greg mid answer", scores: { relevance: 2, promise: 2, legibility: 2, crop: 2, expression: 2, together: 2 }, flags: [], biggest: "", edit: "" }, Y: { reads: "NO DECISION", sees: "a card", scores: { relevance: 2, promise: 2, legibility: 2, crop: 2, expression: 2, together: 2 }, flags: [], biggest: "", edit: "" }, Z: { reads: "ASK THIS", sees: "Greg", scores: { relevance: 2, promise: 2, legibility: 2, crop: 2, expression: 2, together: 2 }, flags: [], biggest: "", edit: "" } }); },
      hasClaude: () => true,
      thumbnailFrames: async () => { throw new Error("should not be needed"); },
    },
  };
}

function longPlan() {
  const words = Array.from({ length: 300 }, (_, i) => ({ text: i % 12 === 11 ? "end." : `w${i}`, start: i * 0.5, end: i * 0.5 + 0.4 }));
  return {
    name: "lesson", source: "/x/long.mov", video: { duration: 150, fps: 30 }, canvas: { width: 1920, height: 1080 },
    style: loadPreset("youtube"), hook: { text: "Own it first", start: 0, duration: 3 }, words, lines: [], captions: [],
    graphics: [{ type: "list", text: "Lead lost $4,800 since 9 am", items: [{ text: "no decision" }], start: 60, duration: 6 }], evidence: [], broll: [], slams: [], zooms: [],
    structure: {
      promise: "Own it *first*", chapters: [{ start: 0, title: "A" }, { start: 50, title: "B" }, { start: 100, title: "C" }], rehooks: [], description: "d", hashtags: [], pinned: "", opening: 6,
      packages: [
        { job: "answer", concept: "answer", title: "How to Follow Up After a Coaching Sales Call", why: "the question every coach asks", proof: 10, thumb: { words: ["who", "follows", "up"], short: ["follow", "up"], gold: "who", at: 10 } },
        { job: "problem", concept: "problem", title: "Your Coaching Calls End With No Decision", why: "they see their own calls", proof: 58, thumb: { words: ["no", "decision"], short: ["no", "decision"], gold: "decision", at: 58 } },
        { job: "now", concept: "fix", title: "What to Send Before Your Next Call", why: "a fix for this week", proof: 110, thumb: { words: ["ask", "this", "first"], short: ["ask", "first"], gold: "first", at: 110 } },
      ],
      titles: [],
    },
  };
}

test("packaging end to end: three pairs, phone checked, the problem redacted and marked for a person, the Studio handoff", async () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), "ytp-"));
  const yt = path.join(wd, "youtube");
  const { deps, calls } = stubs();
  const plan = longPlan();
  plan.structure.titles = plan.structure.packages.map((p) => p.title);
  const r = await makePackaging(yt, plan, path.join(wd, "out.mp4"), { deps, endscreen: endScreenPlan(150, { next: { title: "Part 2" } }) });
  assert.deepEqual(r.files.map((f) => path.basename(f)), ["Pair 1 answer.jpg", "Pair 2 now.jpg", "Pair 3 problem.jpg"], "named in delivered order");
  for (const f of r.files) assert.ok(fs.existsSync(f), f);
  assert.equal(calls.render, 4, "three thumbnails and the phone sheet");
  assert.equal(calls.redact.length, 1, "the card frame is redacted");
  assert.ok(calls.redact[0] >= 1, "the dollar figure on the card");
  assert.equal(calls.look.length, 1, "one craft-notes call");
  assert.match(calls.look[0], /look\/X-phone\.png, look\/Y-phone\.png, look\/Z-phone\.png/, "phone size first, labels only");
  const m = r.manifest;
  assert.deepEqual(m.pairs.map((p) => [p.job, p.status]), [["answer", "ready"], ["now", "ready"], ["problem", "check"]], "the pair a person must look at goes after the ready ones");
  assert.equal(m.pairs[2].frame.source, "card");
  assert.match(m.pairs[2].personCheck, /Look at it full size: no client name, number, face or message may be readable\./);
  assert.ok(m.pairs.every((p) => p.phone.pass), JSON.stringify(m.pairs.map((p) => p.phone.checks.filter((c) => !c.ok))));
  assert.ok(Math.abs(m.pairs[0].frame.t - m.pairs[1].frame.t) >= 15, "answer and fix frames far apart");
  assert.equal(m.craftNotes, CRAFT_LABEL);
  const text = fs.readFileSync(r.text, "utf8");
  assert.match(text, /A\/B testing \(next to Title\) > Title and thumbnail > add the pairs in this order\. Pair 1 is what YouTube keeps if the test finds no clear winner\./);
  assert.match(text, /Pair 1 · answers a question a coach has · READY\n  Title: How to Follow Up After a Coaching Sales Call \(44 characters\)\n  Thumbnail: Pair 1 answer\.jpg · the speaker answering it/);
  assert.match(text, /Pair 3 · names a problem a coach recognizes · CHECK\n/);
  assert.match(text, /CHECK AT FULL SIZE: this frame shows the card on screen/);
  assert.match(text, /Phone check \(168 x 94\): PASS · words: 3 · text size: [\d.]+ px capitals at phone size/);
  assert.match(text, /Craft notes from Claude \(not a click-through prediction\): relevance 2/);
  assert.match(text, /End screen: from 2:10 to 2:30; points to the next lesson: Part 2/);
  assert.match(text, /Opening: the titles are confirmed at 0:06\./);
  assert.doesNotMatch(text, /[‒-―]/, "no dashes in what Greg reads");
  assert.ok(fs.existsSync(path.join(yt, "packaging", "phone-check.png")));
  assert.ok(!fs.existsSync(path.join(yt, "packaging", "render")), "the render work is cleaned up");
  assert.ok(!fs.existsSync(path.join(yt, "packaging", "look")));
  fs.writeFileSync(path.join(yt, "packaging", "Pair 2 problem.jpg"), "old");
  const again = await makePackaging(yt, plan, path.join(wd, "out.mp4"), { deps });
  assert.deepEqual(fs.readdirSync(path.join(yt, "packaging")).filter((f) => f.endsWith(".jpg")).sort(), again.files.map((f) => path.basename(f)).sort(), "a re-run leaves no stale pair behind");
  fs.rmSync(wd, { recursive: true, force: true });
});

test("packaging: a word the small image can't show is retried short, then marked FIX and moved last", async () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), "ytp-"));
  const { deps } = stubs({ readAll: false, reply: "no json" });
  const plan = longPlan();
  const r = await makePackaging(path.join(wd, "youtube"), plan, path.join(wd, "out.mp4"), { deps });
  const m = r.manifest;
  assert.ok(m.pairs.every((p) => p.status === "fix"), "every pair failed the read-back");
  assert.match(m.pairs[0].notes.join(" "), /phone check: could not read "WHO"; tried "follow up"/);
  assert.deepEqual(m.pairs[0].words, ["follow", "up"]);
  assert.equal(m.craftNotes, "skipped", "a reply with no JSON skips the notes, nothing breaks");
  assert.match(fs.readFileSync(r.text, "utf8"), /Craft notes from Claude \(not a click-through prediction\): skipped/);
  fs.rmSync(wd, { recursive: true, force: true });
});

test("packageYouTube: the summary points to the pairs, titles in pair order, the upload is in Studio", async () => {
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), "ytp-"));
  fs.writeFileSync(path.join(wd, "cuts.json"), JSON.stringify({ segments: [{ start: 0, end: 150 }] }));
  const { deps } = stubs();
  const pkg = await packageYouTube(wd, longPlan(), path.join(wd, "out.mp4"), { deps, next: "https://youtu.be/dQw4w9WgXcQ" });
  const read = (f) => fs.readFileSync(f, "utf8");
  assert.equal(read(pkg.files.titles), "1. How to Follow Up After a Coaching Sales Call\n2. What to Send Before Your Next Call\n3. Your Coaching Calls End With No Decision\n");
  assert.match(read(pkg.files.summary), /Packaging: 3 title \+ thumbnail pairs in packaging\/packaging\.txt \(1 answer ready, 2 now ready, 3 problem CHECK\); phone check \(168 x 94\) 3 of 3 passed, see packaging\/phone-check\.png/);
  assert.match(read(pkg.files.summary), /End screen: last 20 s kept clean \(set it in Studio from 2:10\), pointing to the next lesson: https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ/);
  assert.match(read(pkg.files.summary), /Post it: drop this folder in Desktop\/Reels\/Publish\. .*A\/B testing > Title and thumbnail with the three pairs/);
  assert.doesNotMatch(read(pkg.files.summary), /one of thumbnails\//, "no more picking a title and a frame separately");
  assert.equal(JSON.parse(read(pkg.files.endscreen)).elements[0].videoId, "dQw4w9WgXcQ");
  assert.equal(pkg.files.thumbnails, undefined, "no plain frames when the pairs are made");
  fs.rmSync(wd, { recursive: true, force: true });
});

test("packaging text: an opening that confirms nothing in 30 s and thumbnails too alike are called out", () => {
  const text = packagingText({ pairs: [], alike: [{ a: 1, b: 2, distance: 6 }], pairNotes: [], duration: 300, opening: 45, endscreen: endScreenPlan(300), critique: "done" });
  assert.match(text, /Opening: CHECK: the line that confirms the titles comes at 0:45, after the first 30 s\./);
  assert.match(text, /CHECK: thumbnails 1 and 2 look alike at phone size \(distance 6 of 64\)/);
  assert.match(text, /no next lesson named yet, so Best for viewer \(add one with --next\)/);
  assert.match(packagingText({ pairs: [], duration: 300, opening: null }), /Opening: CHECK: no line in the first 30 s confirms the titles/);
});

test("other words in the picture (a shirt logo): cropped out when a tighter crop can, else Elliott's brand is called out for Greg", async () => {
  assert.deepEqual(otherText([{ text: "WHO FOLLOWS", confidence: 1 }, { text: "UP" }, { text: "ELLIOTT\u2605ARMY", confidence: 0.9 }, { text: "ii", confidence: 1 }, { text: "blur", confidence: 0.2 }], ["WHO", "FOLLOWS", "UP"]), ["ELLIOTT\u2605ARMY"]);
  const tokens = greg();
  const face = { x: 0.5, y: 0.18, w: 0.15, h: 0.28 }, shirt = [{ text: "ELLIOTT ARMY", box: { x: 0.52, y: 0.62, w: 0.12, h: 0.05 } }];
  const visible = (concept, boost) => visibleText(thumbLayout(concept, { face, words: ["who"], gold: "who", tokens, boost }), shirt);
  assert.deepEqual(visible("answer", 1), ["ELLIOTT ARMY"], "the chest shows under a normal tight crop");
  assert.deepEqual(visible("answer", 1.3), [], "a tighter crop pushes it off the bottom");
  assert.deepEqual(visible("fix", 1), [], "the light band covers the chest");
  const wd = fs.mkdtempSync(path.join(os.tmpdir(), "ytp-"));
  const { deps, calls } = stubs({ other: ["ELLIOTT ARMY"] });
  const r = await makePackaging(path.join(wd, "youtube"), longPlan(), path.join(wd, "out.mp4"), { deps });
  const by = (job) => r.manifest.pairs.find((p) => p.job === job);
  assert.match(by("answer").notes.join(" "), /cropped tighter to keep "ELLIOTT ARMY" out of the picture/);
  assert.deepEqual([by("answer").otherText, by("now").otherText], [[], []]);
  assert.equal(by("answer").status, "ready");
  assert.match(by("problem").brandCheck, /Andy Elliott's brand shows in the picture \("ELLIOTT ARMY"\)\. No Elliott assets on a thumbnail/, "the whole card frame can't be cropped, so a person decides");
  assert.equal(calls.render, 4, "decided by geometry: one render per thumbnail and the sheet");
  assert.match(fs.readFileSync(r.text, "utf8"), /CHECK: Andy Elliott's brand shows in the picture/);
  fs.rmSync(wd, { recursive: true, force: true });
});

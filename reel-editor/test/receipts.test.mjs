import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RECEIPTS, alignTokens, cover, lineTimings, openingQuote, receiptsHTML, receiptsTimeline, splitSentences, statSlam, threadFont, threadMarkup, threadNeeds, tokenSpans } from "../src/receipts.mjs";
import { DEFAULT_CLOSE, loadList, loadSpecs, pickCards, pickFromList, proofData, runProof, specText, specsFile, validateScript, wallSpecs } from "../src/proof.mjs";
import { GATE_SAFE, rootLayers } from "../src/gate.mjs";
import { projectHTML } from "../src/compose.mjs";
import { layoutChecks } from "../src/preflight.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "receipts-test-"));
// A stand-in for the transcriber: it "hears" each spoken line exactly (lines in file order: 01-hook, 02-setup...).
const heardBack = (said) => async () => [...said.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, t], i) => String(t).split(/\s+/).map((w, k) => ({ text: w, start: i * 3 + k * 0.2, end: i * 3 + k * 0.2 + 0.15 })));

const touch = (file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, "x"); return file; };

// Reel 1 (2026-11-25): the script and the voice as the editor heard it (reel time, after the pause cuts).
const DATA = {
  version: 1, name: "proof-test", label: "Real text",
  hook: "Salespeople send me messages like this every week.",
  close: "These aren't my wins. They're theirs. I gave them the plays. They put in the reps.",
  items: [
    { setup: "A client sent me this months after we first talked.", quote: "my sales percentage went from 8% to a little over 35%",
      messages: [{ who: "them", text: "Just thank you a thousand times. In the time since I bought this, my sales percentage went from 8% to a little over 35% I just found out." }], redact: [] },
    { setup: "Another client sent me this one.", quote: "I just led the company in gross for the first time",
      messages: [{ who: "them", text: "I just led the company in gross for the first time! That's because of you and Andy!" }, { who: "them", text: "But my gratitude is to you and Andy. I deeply appreciate both of you and I mean that!" }], redact: ["Andy"] },
    { setup: "Someone I coach sent this out of nowhere one day.", quote: "I really want to come out and meet you guys and maybe tell an audience how much you changed my life",
      messages: [{ who: "them", text: "Man, I really want to come out and meet you guys and maybe tell an audience how much you changed my life Greg." }], redact: [] },
  ],
  wall: [{ label: "Sales coaching", messages: [{ who: "them", text: "Thanks Andy, best week yet" }, { who: "greg", text: "Proud of you" }], redact: ["Andy"] }],
};
const HEARD_TEXT = "Salespeople@0.127 send@0.667 me@0.827 messages@0.947 like@1.387 this@1.567 every@1.807 week.@2.067 A@2.833 client@2.953 sent@3.353 me@3.553 this@3.713 months@4.253 after@4.593 we@4.813 first@4.973 talked.@5.233 My@5.553 sales@6.553 percentage@6.853 went@7.413 from@7.593 8%@7.933 to@8.593 a@8.733 little@8.853 over@9.173 35%.@9.873 Another@11.519 client@11.879 sent@12.179 me@12.339 this@12.479 one.@12.719 I@12.879 just@13.959 led@14.219 the@14.379 company@14.539 in@14.899 gross@15.058 for@15.419 the@15.539 first@15.679 time.@15.939 Someone@16.373 I@16.653 coached@16.773 sent@17.113 this@17.333 out@17.513 of@17.633 nowhere@17.753 one@18.353 day.@18.533 I@19.133 really@19.373 want@19.653 to@19.753 come@19.893 out@20.073 and@20.213 meet@20.393 you@20.593 guys@20.733 and@21.133 maybe@21.313 tell@21.613 an@21.773 audience@21.993 how@22.773 much@22.933 you@23.113 changed@23.253 my@23.553 life.@23.713 These@24.253 aren't@24.573 my@24.813 wins.@25.033 They're@25.893 theirs.@26.113 I@27.253 gave@27.373 them@27.553 the@27.693 plays.@27.813 They@28.273 put@28.493 in@28.673 the@28.773 reps.@28.913";
const HEARD = HEARD_TEXT.split(" ").map((x) => { const [text, t] = x.split("@"); return { text, start: Number(t), end: Number(t) + 0.2 }; });

test("script words take the times the voice said them, through a misheard word and a dropped one", () => {
  const at = alignTokens(["a", "rep", "i", "coach", "sent", "this"], [
    { text: "A", start: 1, end: 1.1 }, { text: "rep", start: 1.2, end: 1.4 }, { text: "I", start: 1.5, end: 1.6 },
    { text: "coached", start: 1.7, end: 2 }, { text: "this", start: 2.4, end: 2.6 },
  ]);
  assert.deepEqual(at.map((x) => x.start), [1, 1.2, 1.5, 1.7, at[4].start, 2.4]);
  assert.ok(at[4].start > 2 && at[4].start < 2.4, "the word the transcript dropped sits between its neighbours");
  const lines = lineTimings([{ kind: "hook", text: DATA.hook }, { kind: "setup", text: DATA.items[0].setup }], HEARD);
  assert.equal(lines[0].start, 0.127);
  assert.equal(lines[1].start, 2.833);
  assert.equal(lines[1].words.at(-1).text, "talked.");
  assert.deepEqual(tokenSpans("Don't, 35%!").map((t) => t.text), ["don't", "35"]);
});

test("the number slam uses only the two numbers the quote says, never money and never a drop", () => {
  assert.deepEqual(statSlam("my sales percentage went from 8% to a little over 35%"), { label: "SALES PERCENTAGE", from: "8%", to: "35%", toIndex: 10 });
  assert.equal(statSlam("my close rate went from 20% to 40% in a month").label, "CLOSE RATE");
  assert.equal(statSlam("went from $5,000 to $10,000 a month"), null);
  assert.equal(statSlam("from 30% to 20%"), null);
  assert.equal(statSlam("from 8% to 35"), null, "a percent never slams against a plain number");
  assert.equal(statSlam("I just led the company in gross"), null);
  assert.deepEqual(statSlam("from 3 to 12 deals a week"), { label: "", from: "3", to: "12", toIndex: 3 });
});

test("a thread marks each quoted word for the marker and covers names with pills", () => {
  const { bubbles, marked } = threadMarkup(DATA.items[1].messages, DATA.items[1].quote, ["Andy"], "t1");
  assert.equal(marked, 11);
  assert.match(bubbles[0].html, /^<span class="qw" id="t1-q0">I<span class="ink" aria-hidden="true">I<\/span><\/span> <span class="qw" id="t1-q1">/);
  assert.match(bubbles[0].html, /id="t1-q10">time<span class="ink" aria-hidden="true">time<\/span><\/span>! That/);
  assert.doesNotMatch(bubbles.map((b) => b.html).join(""), /Andy/);
  assert.equal((bubbles[1].html.match(/class="red"/g) || []).length, 1);
  // A quote that runs from one bubble into the next is marked in both.
  const two = threadMarkup([{ who: "them", text: "Best week ever." }, { who: "them", text: "Closed three deals today." }], "best week ever closed three deals", [], "x");
  assert.equal(two.marked, 6);
  assert.match(two.bubbles[1].html, /id="x-q3">Closed<span class="ink"/);
  assert.equal(cover("ANDY and andyman", ["Andy"]), '<span class="red"></span> and andyman');
  assert.deepEqual(splitSentences("These aren't my wins. They're theirs.").map((s) => s.first), [0, 4]);
});

test("receipts timing: one thing on screen at a time, hook gone before the first text, text gone under the number card", () => {
  const T = receiptsTimeline(DATA, HEARD, 29.4);
  const [a, b, c] = T.threads;
  assert.ok(T.hook.end <= a.into + 0.01, "the hook is gone before the first text arrives");
  assert.ok(a.slam && a.slam.at >= 9.873 && a.slam.at < 10.1, "the slam lands as 35% is said");
  assert.equal(a.gone, Math.round((a.slam.at + 0.2) * 1000) / 1000, "the text is put away under the number card");
  assert.ok(b.into >= a.out + 0.2 && c.into >= b.out + 0.2, "a text leaves before the next one rises");
  assert.ok(b.gone <= c.into + 0.001);
  assert.ok(c.gone < T.close.start - 0.1, "the last text is gone before the closer");
  assert.ok(b.pops.at(-1) <= b.qa - 0.2, "every bubble is up before its quote is read");
  assert.equal(b.typing, null, "a short setup gets the text straight away");
  assert.ok(a.typing != null && c.typing != null);
  // Never an empty text on screen: dots or the first bubble arrive with the text itself.
  T.threads.forEach((t, i) => assert.ok((t.typing ?? t.pops[0]) - t.into <= 0.06, `text ${i + 1} rises with something in it`));
  assert.ok(a.pops[0] - a.typing >= 0.75, "the dots get their moment before the text");
  assert.deepEqual(T.close.sentences.map((s) => s.at), [24.253, 25.893, 27.253, 28.273]);
  T.setups.forEach((s, i) => assert.ok(s.show >= T.threads[i].into, `setup ${i + 1} shows once its text is in`));
  assert.equal(T.threads[1].quote.length, 11);
});

test("receipts page: no dates, wall marked as a backdrop, layers inside the Instagram safe zone", () => {
  const html = receiptsHTML({ data: DATA, heard: HEARD, duration: 29.4, footageMarkup: '<video id="footage" src="assets/footage.mp4" data-start="0" data-duration="29.4" data-track-index="0" data-has-audio="true"></video>' });
  const shown = html.slice(0, html.indexOf("<script>", html.indexOf("<body>")));
  const date = shown.match(/\b20\d\d\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d/);
  assert.equal(date, null, `no dates on screen (found ${date?.[0]})`);
  assert.ok(!/Andy/.test(html), "covered names never reach the page");
  // One span per hook word (each flashes gold as it is said); the last two sit in the gold block, no sentence period.
  const hookWords = [...html.slice(html.indexOf('id="hook"'), html.indexOf('id="open"')).matchAll(/<span class="hw" id="h(\d+)">([^<]+)<\/span>/g)].map((m) => m[2]);
  assert.deepEqual(hookWords, ["Salespeople", "send", "me", "messages", "like", "this", "every", "week"]);
  assert.ok(html.includes('<span class="g"><span class="hw" id="h6">every</span> <span class="hw" id="h7">week</span></span>'), "the last two hook words go gold");
  const layers = rootLayers(html);
  assert.equal(layers.find((l) => l.id === "wall").backdrop, true);
  assert.ok(layers.filter((l) => l.text && !l.backdrop).every((l) => l.duration > 0), "every text layer is timed for the gate");
  const R = RECEIPTS, W = 1080, H = 1920;
  const grow = (R.threadWidth * (R.push - 1)) / 2;
  assert.ok(R.threadLeft - grow >= GATE_SAFE.left && R.threadLeft + R.threadWidth + grow <= GATE_SAFE.iconRight, "a pushed-in text stays clear of the buttons");
  assert.ok(R.capLeft >= GATE_SAFE.left && R.capLeft + R.capWidth <= GATE_SAFE.iconRight);
  assert.ok(R.textLeft >= GATE_SAFE.left && R.textLeft + R.textWidth <= GATE_SAFE.iconRight);
  assert.ok(R.capTop + 2 * 60 * 1.18 <= GATE_SAFE.bottom * H && R.threadTop >= GATE_SAFE.top * H && W === 1080);
  // The photo footage only carries the voice.
  assert.match(html, /id="t0-b0" style="font-size:62px"/, "a two-line text reads bigger than a long one");
  assert.match(html, /id="t2-b0" style="font-size:62px"/);
  const short = receiptsHTML({ data: { ...DATA, items: [{ ...DATA.items[0], messages: [{ who: "them", text: "Yes finally working" }], quote: "Yes finally working" }, DATA.items[1], DATA.items[2]] }, heard: HEARD, duration: 29.4, footageMarkup: "" });
  assert.match(short, /id="t0-b0" style="font-size:72px"/);
  assert.ok(html.includes("#video-wrap{position:absolute;inset:0;opacity:0}") && html.includes('data-has-audio="true"'), "the footage is hidden and carries the voice");
});

test("compose draws the receipts look only for a proof plan that carries proof data", () => {
  const plan = { proofReel: true, proofData: DATA, words: HEARD, video: { duration: 29.4, hasAudio: true }, audio: { tracks: [{ id: "music", src: "assets/music.m4a", start: 0, duration: 29.4, volume: 0.1 }] }, style: { render: { fps: 30 } } };
  const html = projectHTML(plan, "assets/footage.mp4");
  assert.match(html, /id="wall"/);
  assert.match(html, /<audio id="music" src="assets\/music\.m4a"/);
  assert.match(html, /data-fx-chain=/);
  assert.match(html, /<video id="footage" src="assets\/footage\.mp4"/);
  // Preflight's plan layout checks are about the photo's face, which this look hides.
  const facePlan = { ...plan, captions: [{ start: 0, end: 1, words: [] }], hook: { text: "Salespeople send me texts" }, head: { top: 0.08, bottom: 0.88 }, canvas: { width: 1080, height: 1920 }, style: { captions: { position: 0.65, fontSizeFrac: 0.04 }, hook: { position: 0.5 } } };
  assert.deepEqual(layoutChecks(facePlan), []);
  assert.ok(layoutChecks({ ...facePlan, proofData: null }).some((x) => x.code === "captions-face"));
});

test("card specs: names become [name], quotes never run over one, the wall skips held and split cards", () => {
  const dir = tmp();
  const specsPath = path.join(dir, "Social", "lib-specs.json");
  touch(specsPath);
  const spec = (rel, text, redact = []) => ({ out: `/x/Testimonials/Cards.new/${rel}`, label: "Sales coaching", date: "2025-10-01", redact, messages: [{ who: "them", text }] });
  fs.writeFileSync(specsPath, JSON.stringify([
    spec("1-strongest/005-sam-s5.png", "I just led the company in gross for the first time! That's because of you and Andy!", ["Andy"]),
    spec("1-strongest/007-x-p1.png", "split card"),
    spec("1-strongest/not-using/008-y.png", "held"),
    spec("2-strong/with-dollar-amounts/009-z.png", "$4k commission"),
    spec("2-strong/010-w.png", "Best month yet"),
  ]));
  assert.equal(specsFile({ from: path.join(dir, "Cards"), env: {} }), specsPath);
  assert.equal(specsFile({ from: "/a/Cards", env: { REEL_PROOF_SPECS: specsPath } }), specsPath);
  const specs = loadSpecs(specsPath);
  assert.equal(specs.size, 5);
  assert.equal(specText(specs.get("1-strongest/005-sam-s5.png")), "I just led the company in gross for the first time! That's because of you and [name]!");
  assert.deepEqual(wallSpecs(specs).map((w) => w.messages[0].text), ["I just led the company in gross for the first time! That's because of you and Andy!", "Best month yet"]);
  const card = { file: "/c/5.png", text: specText(specs.get("1-strongest/005-sam-s5.png")) };
  const script = (quote) => ({ hook: "Your coaching offer sells. Here's a text I got.", items: [{ card: 1, setup: "A coaching client sent me this one.", quote }], close: DEFAULT_CLOSE });
  assert.deepEqual(validateScript(script("I just led the company in gross for the first time"), [card]), []);
  assert.match(validateScript(script("That's because of you and name"), [card]).join(" "), /runs over a covered name/);
  assert.match(validateScript(script("because of you and [name]"), [card]).join(" "), /covered name/);
  // Picking: only cards the library knows when specs are loaded.
  const from = path.join(dir, "Cards");
  touch(path.join(from, "1-strongest", "005-sam-s5.png"));
  touch(path.join(from, "1-strongest", "006-unknown.png"));
  assert.deepEqual(pickCards({ from, count: 3, specs }).map((f) => path.basename(f)), ["005-sam-s5.png"]);
});

test("runProof picks from the coach list: notes reach the writer, one card per fix, the wall is coach texts", async () => {
  const home = tmp();
  const from = path.join(home, "Testimonials", "Cards");
  const katt = touch(path.join(from, "2-strong", "540-katt-s4.png"));
  touch(path.join(from, "2-strong", "539-john-s4.png"));
  const julee = touch(path.join(from, "2-strong", "542-julee-s4.png"));
  touch(path.join(from, "1-strongest", "004-jason-s5.png"));
  const photo = touch(path.join(home, "photos", "p.jpg"));
  fs.mkdirSync(path.join(home, "Testimonials", "Social"), { recursive: true });
  const spec = (rel, label, messages, redact = []) => ({ out: `/old/Testimonials/Cards.new/${rel}`, label, date: "2025-10-01", redact, messages });
  fs.writeFileSync(path.join(home, "Testimonials", "Social", "lib-specs.json"), JSON.stringify([
    spec("1-strongest/004-jason-s5.png", "Sales coaching", [{ who: "them", text: "my sales percentage went from 8% to a little over 35%" }]),
    spec("2-strong/540-katt-s4.png", "Build feedback", [{ who: "them", text: "Freaking insane. Thank you!!!" }, { who: "greg", text: "odd reply" }]),
    spec("2-strong/539-john-s4.png", "Build feedback", [{ who: "them", text: "Yes finally working" }]),
    spec("2-strong/542-julee-s4.png", "Build feedback", [{ who: "them", text: "The confirmation emails ended up in my main inbox, thanks Julee" }], ["Julee"]),
  ]));
  const proofHome = path.join(home, "Reels", "proof");
  fs.mkdirSync(proofHome, { recursive: true });
  fs.writeFileSync(path.join(proofHome, "coach-cards.json"), JSON.stringify({ cards: [
    { card: "2-strong/540-katt-s4.png", event: "C7", drop_greg: true, context: "A coaching client's free download sent nothing. Greg fixed it." },
    { card: "2-strong/539-john-s4.png", event: "C7", context: "Same fix, the owner's text." },
    { card: "2-strong/542-julee-s4.png", event: "emails", context: "Greg set up a coaching client's launch emails." },
  ] }));
  const ocrCalls = [], said = new Map();
  const deps = {
    env: { HOME: home, REEL_PROOF_CARDS: from, REEL_PROOF_PHOTOS: path.join(home, "photos") },
    now: () => new Date("2026-11-25T17:00:00Z"),
    ocrBinary: async () => "ocr",
    run: async (cmd, args) => {
      if (cmd === "ocr") { ocrCalls.push(args[0]); return { out: JSON.stringify({ width: 2362, height: 1329, lines: [], faces: [] }) }; }
      if (cmd === "ffmpeg") touch(args.at(-1));
      return { out: "" };
    },
    probe: async () => ({ duration: 2 }),
    speak: async ({ out, text }) => { said.set(path.basename(out), text); touch(out); return out; },
    transcribe: heardBack(said),
    claudeText: async (prompt) => {
      assert.match(prompt, /Card 1 note \(what was built or fixed\): A coaching client's free download sent nothing\. Greg fixed it\./);
      assert.match(prompt, /Card 2 note \(what was built or fixed\): Greg set up a coaching client's launch emails\./);
      assert.match(prompt, /ended up in my main inbox, thanks \[name\]/);
      assert.doesNotMatch(prompt, /odd reply|8%/);
      return JSON.stringify({ hook: "Your coaching offer sells. Here's what fixed looks like.", items: [
        { card: 1, setup: "A coaching client's free download sent nothing. We fixed it.", quote: "Freaking insane. Thank you" },
        { card: 2, setup: "Another set up her launch emails with us.", quote: "The confirmation emails ended up in my main inbox" },
      ] });
    },
  };
  const dropDir = path.join(home, "drop");
  const r = await runProof({ drop: dropDir }, deps);
  assert.equal(r.receipts, true);
  assert.deepEqual(r.script.cards, [katt, julee], "the list's order, and only one card for the same fix (C7)");
  assert.deepEqual(ocrCalls, [photo], "cards come from the library; only the photo goes through OCR (for the face)");
  assert.deepEqual(fs.readdirSync(dropDir).filter((f) => !f.startsWith(".")), [path.basename(r.dropped)], "only the clip is dropped");
  const data = JSON.parse(fs.readFileSync(path.join(proofHome, r.stem, "proof.json"), "utf8"));
  assert.equal(data.close, DEFAULT_CLOSE);
  assert.deepEqual(data.items[0].messages, [{ who: "them", text: "Freaking insane. Thank you!!!" }], "drop_greg leaves Greg's reply off");
  assert.equal(data.items[0].context, "A coaching client's free download sent nothing. Greg fixed it.", "the note goes along for the caption writer");
  assert.deepEqual(data.items[1].redact, ["Julee"]);
  assert.equal(data.wall.length, 3, "the wall is the coach list's texts");
  assert.doesNotMatch(JSON.stringify(data), /8%|2025-10-01|"date"/, "no sales rep texts and no dates travel to the reel");
  // Next reel: the other C7 text is still there; with the rest used, the list runs out with a clear message.
  const next = await runProof({ drop: dropDir, dryRun: true, name: "next" }, { ...deps, claudeText: async () => JSON.stringify({ hook: "Your coaching offer sells. Here's what fixed looks like.", items: [{ card: 1, setup: "The owner sent this when it worked.", quote: "Yes finally working" }] }) });
  assert.match(next.script.cards[0], /539-john-s4\.png$/);
  const ledgerPath = path.join(proofHome, "used.json");
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
  ledger.cards["2-strong/539-john-s4.png"] = { at: "x" };
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger));
  await assert.rejects(runProof({ drop: dropDir, dryRun: true }, deps), /no unused cards left on the coach list/);
  // No list at all: the run stops rather than fall back to sales rep cards.
  fs.rmSync(path.join(proofHome, "coach-cards.json"));
  await assert.rejects(runProof({ drop: dropDir, dryRun: true }, deps), /no coach card list/);
});

test("the coach list can carry a verified text itself, and a reel spreads across clients", async () => {
  const home = tmp();
  const from = path.join(home, "Testimonials", "Cards");
  touch(path.join(from, "3-solid", "547-julee-s3.png"));
  touch(path.join(home, "photos", "p.jpg"));
  fs.mkdirSync(path.join(home, "Testimonials", "Social"), { recursive: true });
  fs.writeFileSync(path.join(home, "Testimonials", "Social", "lib-specs.json"), JSON.stringify([
    { out: "/x/Testimonials/Cards.new/3-solid/547-julee-s3.png", label: "Build feedback", redact: [], messages: [{ who: "them", text: "Got my first DM from it" }] },
  ]));
  const proofHome = path.join(home, "Reels", "proof");
  fs.mkdirSync(proofHome, { recursive: true });
  fs.writeFileSync(path.join(proofHome, "coach-cards.json"), JSON.stringify({ cards: [
    { id: "john-month", client: "john", event: "A", messages: [{ who: "them", text: "I've shortened my content creation time down by 30 percent" }], context: "Greg built a content system." },
    { id: "john-post", client: "john", event: "B", messages: [{ who: "them", text: "One simple post, with your model and help" }], context: "A post model." },
    { id: "katt-sale", client: "katt", event: "C9", messages: [{ who: "them", text: "Might of just had our first sale..?" }, { who: "them", text: "From you making DisciplinedDads.com live" }], redact: ["DisciplinedDads.com"], context: "Their first sale came in before they promoted." },
    { card: "3-solid/547-julee-s3.png", client: "julee", event: "D", context: "One reel took off." },
  ] }));
  const list = loadList(path.join(proofHome, "coach-cards.json"), { from, specs: loadSpecs(path.join(home, "Testimonials", "Social", "lib-specs.json")) });
  const said = new Map();
  assert.deepEqual(pickFromList({ list, count: 3 }).map((e) => e.rel), ["list:john-month", "list:katt-sale", "3-solid/547-julee-s3.png"], "a different client each time while the list allows it");
  assert.deepEqual(pickFromList({ list, count: 4 }).map((e) => e.rel), ["list:john-month", "list:john-post", "list:katt-sale", "3-solid/547-julee-s3.png"], "then the rest, in list order");
  const deps = {
    env: { HOME: home, REEL_PROOF_CARDS: from, REEL_PROOF_PHOTOS: path.join(home, "photos") },
    now: () => new Date("2026-11-25T17:00:00Z"),
    ocrBinary: async () => "ocr",
    run: async (cmd, args) => { if (cmd === "ocr") return { out: JSON.stringify({ width: 100, height: 100, lines: [], faces: [] }) }; if (cmd === "ffmpeg") touch(args.at(-1)); return { out: "" }; },
    probe: async () => ({ duration: 2 }),
    speak: async ({ out, text }) => { said.set(path.basename(out), text); touch(out); return out; },
    transcribe: heardBack(said),
    claudeText: async (prompt) => {
      assert.match(prompt, /From you making \[name\] live/);
      return JSON.stringify({ hook: "Your coaching offer sells. Here's what changed.", items: [
        { card: 1, setup: "I built a coaching client a content system.", quote: "I've shortened my content creation time down by 30 percent" },
        { card: 2, setup: "I rebuilt another coaching client's site.", quote: "Might of just had our first sale" },
        { card: 3, setup: "One of her reels took off.", quote: "Got my first DM from it" },
      ] });
    },
  };
  const r = await runProof({ drop: path.join(home, "drop") }, deps);
  assert.deepEqual(r.script.cards.slice(0, 2), ["list:john-month", "list:katt-sale"]);
  const data = JSON.parse(fs.readFileSync(path.join(proofHome, r.stem, "proof.json"), "utf8"));
  assert.deepEqual(data.items[1].redact, ["DisciplinedDads.com"]);
  assert.ok(data.wall.length === 4);
  const ledger = JSON.parse(fs.readFileSync(path.join(proofHome, "used.json"), "utf8"));
  assert.deepEqual(Object.keys(ledger.cards).sort(), ["3-solid/547-julee-s3.png", "list:john-month", "list:katt-sale"]);
  // A reused script still finds a list text by its id; one taken off the list stops the run with a clear message.
  const again = await runProof({ drop: path.join(home, "drop"), script: path.join(proofHome, r.stem, "script.json"), name: "again" }, deps);
  assert.equal(again.receipts, true);
  const j = JSON.parse(fs.readFileSync(path.join(proofHome, "coach-cards.json"), "utf8"));
  j.cards = j.cards.filter((c) => c.id !== "katt-sale");
  fs.writeFileSync(path.join(proofHome, "coach-cards.json"), JSON.stringify(j));
  await assert.rejects(runProof({ drop: path.join(home, "drop"), script: path.join(proofHome, r.stem, "script.json"), name: "gone", dryRun: true }, deps), /list:katt-sale is not on the coach list any more/);
});

test("proof reels keep the narration as recorded: no silence cuts, no phone-mic cleanup, one voice seed for every line", async () => {
  const { loadPreset, mergeOverrides } = await import("../src/presets.mjs");
  const p = mergeOverrides(loadPreset("pingel-pro"), { proofReel: true });
  assert.equal(p.cuts.silence, "off");
  assert.equal(p.cuts.badTakes, false);
  assert.equal(p.cuts.fillers, false);
  assert.equal(p.audio.cleanAudio, false);
  const plain = mergeOverrides(loadPreset("pingel-pro"), {});
  assert.notEqual(plain.cuts.silence, "off", "other reels still cut silences");
  const { speak, DEFAULT_SEED } = await import("../src/voicestudio.mjs");
  const home = tmp();
  const calls = [];
  const run = async (cmd, args) => { calls.push(args); const out = cmd === "ffmpeg" ? args.at(-1) : args[args.indexOf("-o") + 1]; fs.writeFileSync(out, Buffer.alloc(2000)); return { out: "" }; };
  const env = { HOME: home, REEL_VOICE_CACHE: path.join(home, "cache") };
  await speak({ text: "One line.", voice: "vs:Greg", out: path.join(home, "a.wav"), env, deps: { run, ensure: async () => {} } });
  assert.ok(calls[0].join(" ").includes(`--seed ${DEFAULT_SEED}`));
  await speak({ text: "One line.", voice: "vs:Greg", out: path.join(home, "b.wav"), env: { ...env, REEL_VOICE_SEED: "random" }, deps: { run, ensure: async () => {} } });
  assert.ok(!calls[1].includes("--seed"), "a random seed is a different cached take");
});

test("text checks skip the plan's captions and hook in the receipts look (it draws its own)", async () => {
  const { textSamples } = await import("../src/textcheck.mjs");
  const base = { video: { duration: 20 }, hook: { text: "Your offer sells", start: 0, duration: 2 }, captions: [{ text: "closing", start: 2.4, end: 2.54 }] };
  assert.equal(textSamples(base).filter((x) => x.kind === "caption" || x.kind === "hook").length, 2);
  assert.equal(textSamples({ ...base, proofReel: true, proofData: { items: [{}] } }).filter((x) => x.kind === "caption" || x.kind === "hook").length, 0);
});

test("the voice is heard back: a line that drops or swaps a word is re-recorded with a new seed, and a line still wrong stops the run", async () => {
  const { renderNarration } = await import("../src/proof.mjs");
  const dir = tmp();
  const script = { hook: "Your offer sells.", items: [{ setup: "We worked on her close.", quote: "We got 41 lives committed" }], close: "I build the sales system under the offer you already have." };
  const said = new Map(), seeds = [];
  let round = 0;
  const deps = {
    run: async (cmd, args) => { if (cmd === "ffmpeg") touch(args.at(-1)); return { out: "" }; },
    probe: async () => ({ duration: 1.5 }),
    speak: async ({ out, text, seed }) => { said.set(path.basename(out), text); seeds.push([path.basename(out), seed]); touch(out); return out; },
    transcribe: async () => { round++; const words = await heardBack(said)(); return round === 1 ? words.map((w) => (w.text === "lives" ? { ...w, text: "lies" } : w)) : words; },
  };
  const r = await renderNarration(script, { voice: "vs:Greg", dir, deps, env: {} });
  assert.equal(round, 2);
  const quoteTakes = seeds.filter(([f]) => f === "03-quote.wav").map(([, s]) => s);
  assert.equal(quoteTakes.length, 2, "only the wrong line is recorded again");
  assert.notEqual(quoteTakes[0], quoteTakes[1], "with another seed");
  assert.equal(seeds.filter(([f]) => f === "01-hook.wav").length, 1);
  const vc = JSON.parse(fs.readFileSync(path.join(dir, "voicecheck.json"), "utf8"));
  assert.equal(vc.round, 2);
  assert.ok(vc.lines.every((l) => l.ok));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "narration.json"), "utf8")).voiceCheck.ok, true);
  assert.ok(r.total > 0);
  const always = { ...deps, transcribe: async () => (await heardBack(said)()).filter((w) => w.text !== "close.") };
  await assert.rejects(renderNarration(script, { voice: "vs:Greg", dir: tmp(), deps: always, env: {}, tries: 2 }), /the voice still does not say the script after 2 takes: setup "We worked on her close\." \(dropped "close"\)/);
  const skip = await renderNarration(script, { voice: "vs:Greg", dir: tmp(), deps: { ...always }, env: {}, check: false });
  assert.ok(skip.total > 0, "--no-voice-check records without hearing it back");
});

test("a proof reel's post caption is the narration word for word", async () => {
  const { proofCaption } = await import("../scripts/write-caption.mjs");
  const cap = proofCaption({ hook: "Your offer sells.", items: [{ setup: "We worked on her close.", quote: "We got 41 lives committed to the offer" }, { setup: "That night, this.", quote: "Alright, call booked." }], close: "I build the sales system under the offer you already have." });
  assert.equal(cap, "Your offer sells.\nWe worked on her close. \u201cWe got 41 lives committed to the offer\u201d\nThat night, this. \u201cAlright, call booked\u201d\nI build the sales system under the offer you already have.");
});

test("an added word is blamed on the line that was playing when it was heard", async () => {
  const { checkLines } = await import("../src/voicecheck.mjs");
  const lines = [{ kind: "setup", text: "That night, this.", start: 0, duration: 1 }, { kind: "quote", text: "Alright, call booked", start: 1.6, duration: 1.2 }];
  const heard = [{ text: "That", start: 0 }, { text: "night,", start: 0.2 }, { text: "this.", start: 0.5 }, { text: "All", start: 1.6 }, { text: "Alright,", start: 1.8 }, { text: "call", start: 2.2 }, { text: "booked.", start: 2.4 }];
  const r = checkLines(lines, heard);
  assert.equal(r[0].ok, true);
  assert.deepEqual(r[1].problems, ['added "all"']);
  assert.equal(checkLines(lines, heard.filter((w) => w.text !== "All")).every((x) => x.ok), true);
  assert.equal(checkLines(lines, [...heard.slice(0, 3), { text: "All", start: 1.7 }, { text: "right,", start: 1.9 }, ...heard.slice(5)].filter((w) => w.text !== "All" || w.start === 1.7)).every((x) => x.ok), true, "'all right' is how a transcriber writes 'alright'");
});

test("the listen-back reads a transcriber's 30% as the 30 percent the voice said", async () => {
  const { checkLines, speechTokens } = await import("../src/voicecheck.mjs");
  assert.deepEqual(speechTokens("down by 30%."), ["down", "by", "30", "percent"]);
  assert.deepEqual(speechTokens("thirty percent"), ["30", "percent"]);
  const lines = [{ kind: "quote", text: "I\u2019ve shortened my content creation time down by 30 percent", start: 0, duration: 3 }];
  const heard = "I've shortened my content creation time down by 30%.".split(" ").map((text, i) => ({ text, start: i * 0.3 }));
  assert.equal(checkLines(lines, heard)[0].ok, true);
  const dropped = heard.slice(0, -1).concat([{ text: "30.", start: 2.7 }]);
  assert.deepEqual(checkLines(lines, dropped)[0].problems, ['dropped "percent"'], "a real drop still counts");
});

test("the transcriber watchdog takes a written result from a process that never exits, and stops one that takes too long", async () => {
  const { runWatched } = await import("../src/transcribe.mjs");
  const dir = tmp();
  const out = path.join(dir, "heard.json");
  const t0 = Date.now();
  const r = await runWatched("/bin/bash", ["-c", `echo '{"words":[]}' > '${out}'; sleep 60`], { out, settleMs: 300, timeoutMs: 20000 });
  assert.equal(r.watched, true);
  assert.ok(Date.now() - t0 < 10000, "it did not wait for the process to exit");
  await assert.rejects(runWatched("/bin/bash", ["-c", "sleep 60"], { out: path.join(dir, "never.json"), timeoutMs: 800 }), /took over 1 s and was stopped/);
  const ok = await runWatched("/bin/bash", ["-c", `echo '{}' > '${path.join(dir, "fast.json")}'`], { out: path.join(dir, "fast.json"), settleMs: 5000 });
  assert.equal(ok.code, 0, "a normal exit resolves as before");
});

test("receipts: no typing dots when the thread opens on Greg's own message, and it still never rises empty", () => {
  const items = DATA.items.map((it, i) => (i === 0 ? { ...it, messages: [{ who: "greg", text: "I'll build you a book a call funnel" }, ...it.messages] } : it));
  const T = receiptsTimeline({ ...DATA, items }, HEARD, 29.4);
  assert.equal(T.threads[0].typing, null, "nobody sees their own typing dots");
  assert.ok(T.threads[0].pops[0] - T.threads[0].into <= 0.06);
  assert.ok(T.threads[0].pops.at(-1) <= T.threads[0].qa - 0.2, "every bubble is still up before the quote");
});


test("a long text steps its font down until label, typing dots and bubbles fit the thread box (remake #33)", () => {
  // 353 characters: the old character rule gave 52 px, a thread about 1250 px tall in a 1020 px box with the dots
  // showing, so the centred thread put the "Real text" label at y 114, above the safe zone.
  const long = [{ who: "them", text: "Thank you! Over the past month we are now averaging 3-5M views, 15%+ engagement, adding 5K+ followers, daily. We have the momentum and I’ve shortened my content creation time down by 30 percent (just getting more efficient)! Now it’s all about sales, DM responses and massive action on that side of the house! I’m excited to have you in our corner Greg." }];
  assert.ok(threadNeeds(long, 52, true) > RECEIPTS.threadHeight, "52 px is too tall for the box");
  const font = threadFont(long, true);
  assert.ok(font < 52 && threadNeeds(long, font, true) <= RECEIPTS.threadHeight, `fits at ${font} px`);
  assert.ok(threadFont(long, false) >= font, "without the dots it never needs a smaller font");
  // Short texts keep their size.
  assert.equal(threadFont([{ who: "them", text: "Yes finally working" }], true), 72);
  assert.equal(threadFont([{ who: "them", text: "Closed two more this week off the follow up script, thank you" }], true), 62);
});


// The opening (2026-11-29): the first two proof reels held the hook still over a wall dimmed to 7% and kept 6 to 8% of
// viewers past 3 s. Frame one now holds the first text's quote on a bright card that is already arriving.
test("the opening quote is the text's own words, with a mark where the text is cut", () => {
  const first = openingQuote(DATA.items[0]);
  assert.deepEqual(first.words, ["my", "sales", "percentage", "went", "from", "8%", "to", "a", "little", "over", "35%"]);
  assert.deepEqual([first.before, first.after], [true, true], "the text has words on both sides of the quote");
  const whole = openingQuote({ quote: "works book and the first 3 bonuses look perfect", messages: [{ who: "them", text: "Works! Book and the first 3 bonuses look perfect" }] });
  assert.deepEqual(whole.words, ["Works!", "Book", "and", "the", "first", "3", "bonuses", "look", "perfect"], "capitals and punctuation as written");
  assert.deepEqual([whole.before, whole.after], [false, false]);
  const second = openingQuote({ quote: "Alright, call booked", messages: [{ who: "greg", text: "I’ll build you a funnel" }, { who: "them", text: "Alright, call booked" }, { who: "them", text: "Let’s gooooooo" }] });
  assert.deepEqual(second.words, ["Alright,", "call", "booked"]);
  assert.deepEqual([second.before, second.after], [false, false], "other messages in the thread are not a cut in this one");
  assert.equal(openingQuote({ quote: "never said", messages: [{ who: "them", text: "Something else" }] }), null);
});

test("the opening: the card is on screen from frame one, marked by half a second, and gone with the hook", () => {
  const T = receiptsTimeline(DATA, HEARD, 29.4);
  assert.equal(T.open.words.length, 11);
  assert.equal(T.open.marks.length, 11);
  assert.ok(T.open.marks[0] <= 0.15, "the marker starts at once");
  assert.ok(T.open.marks.at(-1) + T.open.per <= 0.75, `an 11-word quote is marked by ${T.open.marks.at(-1) + T.open.per} s`);
  assert.equal(T.open.out, T.dive);
  assert.ok(T.dive + 0.23 <= T.threads[0].into + 0.03, "the card has left before the first text rises");

  const html = receiptsHTML({ data: DATA, heard: HEARD, duration: 29.4, footageMarkup: "" });
  const layers = rootLayers(html);
  const opening = layers.find((l) => l.id === "opening");
  assert.ok(opening && opening.start === 0 && Math.abs(opening.duration - T.hook.end) < 0.002, "one layer holds the hook and the card, from 0 to the hook's end");
  assert.ok(!layers.some((l) => l.id === "hook" || l.id === "open"), "the hook and the card are stacked inside it, so neither can sit on the other");
  assert.match(html, /<div id="opening"[^>]*><div id="hook" style="font-size:104px">/);
  assert.match(html, /<div id="open"><div class="ol"><i><\/i>Real text<\/div><div class="oq" style="font-size:64px">/);
  assert.ok(html.includes('<span class="nb">…&nbsp;<span class="ow" id="o0">my<span class="hl"></span></span></span>'), "a cut mark stays on the line of its word");
  assert.ok(html.includes('<span class="nb"><span class="ow" id="o10">35%<span class="hl"></span></span>&nbsp;…</span>'));
  assert.equal((html.match(/class="ow"/g) || []).length, 11);
  // The stack fits the safe zone.
  const R = RECEIPTS;
  assert.ok(R.openTop >= GATE_SAFE.top * 1920 && R.openTop + R.openHeight <= GATE_SAFE.bottom * 1920, "the opening box is inside the safe rows");
  // The card's slow push keeps it clear of the side strip and the buttons (a 750 px card pushed 3.5% reached x 138 and
  // 914, and the gate held the first rebuild).
  const pushed = R.openCard * R.openPush, mid = R.textLeft + R.textWidth / 2;
  assert.ok(mid - pushed / 2 >= GATE_SAFE.left && mid + pushed / 2 <= GATE_SAFE.iconRight, `pushed card spans ${mid - pushed / 2} to ${mid + pushed / 2}`);
  assert.match(html, /"openPush":1\.03/);
  // The wall is lit for the opening and dimmed for the closer; the hook and the card start visible, not from nothing.
  assert.match(html, /<div id="dim"><\/div><div id="lit"><\/div>/);
  assert.match(html, /tl\.fromTo\("#lit", \{ opacity: 1 \}/);
  assert.match(html, /tl\.to\("#dim", \{ opacity: 1, duration: 0\.4 \}, P\.dive\)/);
  assert.match(html, /tl\.fromTo\("#hook", \{ scale: 1\.07, opacity: 0\.7 \}/);
  assert.match(html, /tl\.fromTo\("#open", \{ y: 150, opacity: 0\.9 \}/);
  assert.match(html, /"hookWords":\[0\.127,0\.667,0\.827,0\.947,1\.387,1\.567,1\.807,2\.067\],"goldFrom":6/);
});

test("the opening: a long hook and a long quote step down in size, and a quote that is not in the text leaves the hook alone", () => {
  const long = { ...DATA, hook: "Your coaching offer already sells every single month. Everything around it still runs through you and only you.", items: [{ ...DATA.items[0], quote: "Just thank you a thousand times. In the time since I bought this, my sales percentage went from 8% to a little over 35% I just found out" }, ...DATA.items.slice(1)] };
  const html = receiptsHTML({ data: long, heard: HEARD, duration: 29.4, footageMarkup: "" });
  assert.match(html, /<div id="hook" style="font-size:82px">/);
  assert.match(html, /<div class="oq" style="font-size:48px">/);
  const none = receiptsHTML({ data: { ...DATA, items: [{ ...DATA.items[0], quote: "words the text never says" }, ...DATA.items.slice(1)] }, heard: HEARD, duration: 29.4, footageMarkup: "" });
  assert.ok(!none.includes('id="open"') && none.includes('id="hook"'));
  assert.match(none, /"open":null/);
});

test("a proof-first opener still goes in ahead of the opening", () => {
  const plan = { proofReel: true, proofData: DATA, words: HEARD, video: { duration: 29.4, hasAudio: true }, style: { render: { fps: 30 } }, opener: { src: "assets/proof-opener.png", kind: "image", duration: 2.5 } };
  const html = projectHTML(plan, "assets/footage.mp4");
  assert.ok(html.indexOf("proof-opener") > 0 && html.indexOf("proof-opener") < html.indexOf('<div id="opening"'));
});

test("the frame reviewer knows the opening: the hook over the card is the design, never a collision", async () => {
  const { watchPrompt } = await import("../src/watch.mjs");
  const base = { sheets: [{ file: "a.jpg", times: [0.5] }], exp: { plan: [], said: [] }, name: "proof" };
  const prompt = watchPrompt({ ...base, proof: true, receipts: true });
  assert.match(prompt, /the first text's quote on a light card under the hook/);
  assert.match(prompt, /the hook above and the card below are the opening as designed, never a collision/);
  assert.match(prompt, /each closer sentence ends on a gold word from the moment it appears/);
  assert.ok(!/light card under the hook/.test(watchPrompt(base)));
});

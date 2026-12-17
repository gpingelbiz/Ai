import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { makeCarousel, normalizeSlides, markGold, titleSize, carouselHTML, carouselText, slidesPrompt } from "../src/carousel.mjs";

const stills = [{ scene: "a laptop with a falling chart" }, { scene: "a fist on a desk" }];

test("slides: stills used once, close has no image, no scene means a text card", () => {
  const s = normalizeSlides(
    [
      { title: "The *10 minutes* after a bad number", body: "", reuse: 1, scene: "" },
      { title: "Own it *first*", body: "Say it was on you.", reuse: 1, scene: "" },
      { title: "Ask *what happened*", body: "Then listen.", reuse: 0, scene: "" },
      { title: "Give the *next step*", body: "One clear move.", reuse: 2, scene: "" },
      { title: "They remember *this*", body: "", reuse: 2, scene: "a door" },
    ],
    { count: 6, stills },
  );
  assert.equal(s.length, 5);
  assert.equal(s[0].reuse, 1);
  assert.deepEqual([s[1].reuse, s[1].scene], [0, ""]);
  assert.deepEqual([s[2].reuse, s[2].scene], [0, ""]);
  assert.equal(s[3].reuse, 2);
  assert.deepEqual([s[4].reuse, s[4].scene], [0, ""]);
});

test("slides: too few is an error, extra are cut", () => {
  assert.throws(() => normalizeSlides([{ title: "a" }, { title: "" }], { count: 6 }));
  const many = Array.from({ length: 9 }, (_, i) => ({ title: `t${i}`, body: "", reuse: 0, scene: "x" }));
  assert.equal(normalizeSlides(many, { count: 6 }).length, 6);
});

test("gold marking and escaping", () => {
  assert.equal(markGold("Own the *bad number* <first>"), 'Own the <span class="k">bad number</span> &lt;first&gt;');
  assert.equal(markGold("stray * star"), "stray  star");
  assert.ok(titleSize("Short", "cover") > titleSize("A much longer cover title that keeps going", "cover"));
});

test("html: one 1-second scene per slide, counters, handle, no image on the close", () => {
  const html = carouselHTML(
    [{ title: "Cover *hook*", body: "", img: "assets/img/slide-1.png" }, { title: "Point", body: "Body", img: "assets/img/slide-2.png" }, { title: "Close", body: "", img: null }],
    { colors: { accent: "#C8A24B" }, handle: "@me" },
  );
  assert.match(html, /id="s0" class="slide clip cover has-img" data-start="0" data-duration="1"/);
  assert.match(html, /id="s2" class="slide clip close" data-start="2"/);
  assert.match(html, /<div class="count">2\/3<\/div>/);
  assert.match(html, /<div class="num">01<\/div>/);
  assert.equal((html.match(/class="handle"/g) || []).length, 3);
  assert.match(html, /data-duration="3"/);
});

test("prompt: no CTA unless given; text file lists every slide", () => {
  const p = slidesPrompt({ transcript: "t", hook: "h", voice: "v", count: 6, cta: "", stills, maxNew: 2 });
  assert.match(p, /No call to action anywhere/);
  assert.match(p, /at most 2 new images/);
  assert.match(p, /slide-<slide number>\.png/);
  assert.match(p, /^1: a laptop with a falling chart$/m);
  assert.match(slidesPrompt({ transcript: "t", hook: "h", voice: "v", count: 6, cta: "Comment GHOST", stills: [] }), /word for word: Comment GHOST/);
  const txt = carouselText([{ title: "A *b*", body: "c" }, { title: "D", body: "" }], { hook: "" });
  assert.match(txt, /SLIDE 1\nA b\nc\n/);
  assert.match(txt, /SLIDE 2\nD\n/);
});

test("slides: at most maxNew fresh images, cover first; the rest become text cards", () => {
  const raw = Array.from({ length: 6 }, (_, i) => ({ title: `t${i}`, body: "", reuse: 0, scene: `scene ${i}` }));
  const s = normalizeSlides(raw, { count: 6, stills: [], maxNew: 2 });
  assert.deepEqual(s.map((x) => !!x.scene), [true, true, false, false, false, false]);
});

function carouselFixture(t) {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".test-carousel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const clean = path.join(dir, "clean.mp4");
  const finished = path.join(dir, "finished.mp4");
  const captions = Array.from({ length: 6 }, (_, i) => ({ text: `Caption ${i + 1}.`, start: i, end: i + 0.5 }));
  const plan = { name: "example", video: { src: clean, duration: 6 }, masterOutput: finished, captions };
  fs.writeFileSync(clean, "clean");
  fs.writeFileSync(finished, "finished");
  return { dir, clean, plan };
}

test("carousel defaults to subtitle stills from the pre-caption footage", async (t) => {
  const { dir, clean, plan } = carouselFixture(t);
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
  const sources = [];
  const files = await makeCarousel(dir, {}, {
    claude: async () => JSON.stringify({ lines: plan.captions.map((group) => group.text) }),
    run: async (_, args) => {
      sources.push(args[args.indexOf("-i") + 1]);
      fs.writeFileSync(args.at(-1), "frame");
    },
    renderSlides: async ({ slides }, { outDir }) => slides.map((slide, i) => {
      assert.equal(slide.kind, "stills");
      assert.ok(slide.images.every(({ image }) => fs.existsSync(image)));
      const file = path.join(outDir, `${i + 1}.png`);
      fs.writeFileSync(file, "slide");
      return file;
    }),
  });
  assert.deepEqual(sources, Array(6).fill(clean));
  assert.deepEqual(files.map((file) => path.basename(file)), ["Slide 1.png", "Slide 2.png", "Slide 3.png"]);
  assert.match(fs.readFileSync(path.join(path.dirname(files[0]), "carousel.txt"), "utf8"), /SLIDE 1\nCaption 1\nCaption 2\n/);
  const deck = JSON.parse(fs.readFileSync(path.join(dir, "carousel", "slides.json"), "utf8"));
  assert.equal(deck.slides.length, 3);
  assert.equal(deck.slides[0].kind, "stills");
});

test("the cards preset and a missing clean cut both use the existing carousel path", async (t) => {
  const { dir, clean, plan } = carouselFixture(t);
  const preset = path.join(dir, "preset.json");
  fs.writeFileSync(preset, JSON.stringify({ name: "example", carousel: { look: "cards" } }));
  const cardSlides = [{ title: "Cover" }, { title: "Point" }, { title: "Close" }];
  const cache = path.join(dir, "carousel");
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, "slides.json"), JSON.stringify({ transcript: plan.captions.map((group) => group.text).join(" "), slides: cardSlides }));
  const oldBin = process.env.REEL_CODEX_BIN;
  process.env.REEL_CODEX_BIN = process.execPath;
  t.after(() => { if (oldBin === undefined) delete process.env.REEL_CODEX_BIN; else process.env.REEL_CODEX_BIN = oldBin; });
  const deps = {
    claude: async () => assert.fail("The card layout should skip subtitle selection"),
    run: async () => assert.fail("The card layout should skip frame extraction"),
    snapshotSlides: async (project, count, out) => {
      assert.equal(count, 3);
      assert.match(fs.readFileSync(path.join(project, "index.html"), "utf8"), /class="slide clip cover"/);
      fs.mkdirSync(out, { recursive: true });
      return cardSlides.map(({ title }) => title);
    },
  };
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ ...plan, style: { name: preset } }));
  assert.deepEqual(await makeCarousel(dir, {}, deps), ["Cover", "Point", "Close"]);
  fs.unlinkSync(clean);
  fs.writeFileSync(path.join(dir, "plan.json"), JSON.stringify(plan));
  assert.deepEqual(await makeCarousel(dir, {}, deps), ["Cover", "Point", "Close"]);
});

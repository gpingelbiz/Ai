import { test } from "node:test";
import assert from "node:assert/strict";
import { pickStaticFamily } from "../src/mix.mjs";
import { buildSpec, copyPrompt, parseCopy, photoPlan, pickCarouselFormat } from "../src/studio-copy.mjs";

const reply = (slides) => JSON.stringify({ slides, caption: "Try this at your next practice." });
const formats = ["photo-captions", "photo-dump", "thread", "article"];

test("carousel format rotation respects available photos and proof", () => {
  for (const carouselFormat of formats) {
    const history = [{ format: "carousel", carouselFormat }];
    assert.equal(pickCarouselFormat(history, { photos: 3, proof: 0, prefer: formats }), "article");
    assert.ok(["thread", "article"].includes(pickCarouselFormat(history, { photos: 3, proof: 1, prefer: formats })));
    const next = pickCarouselFormat(history, { photos: 4, proof: 0, prefer: ["thread"] });
    assert.ok(["photo-captions", "photo-dump", "article"].includes(next));
    assert.notEqual(next, carouselFormat);
  }
  assert.equal(pickCarouselFormat([], { photos: 4, proof: 1, prefer: ["thread"] }), "thread");
  assert.equal(pickCarouselFormat([{ carouselFormat: "photo-captions" }], { photos: 4, proof: 1 }), "photo-dump");
});

test("a boxes deck keeps its format and assigns one photo to every slide", () => {
  const options = { format: "carousel", carouselFormat: "photo-captions", job: "Teach", slides: [5, 8] };
  const slides = ["Start small", "Pause and check", "Repeat the drill", "Keep a note"].map((line) => ({
    role: "boxes", lines: [line],
  }));
  assert.match(copyPrompt(options), /"role":"boxes","lines"/);
  const copy = parseCopy(reply(slides), options);
  const photos = slides.map((_, i) => ({ file: `photo-${i + 1}.jpg` }));
  assert.deepEqual(photoPlan(copy, photos.length), [0, 1, 2, 3]);
  assert.deepEqual(buildSpec(copy, photos, options).slides, slides.map(({ lines }, i) => ({
    kind: "boxes", lines, photo: photos[i].file,
  })));
});

test("thread slides use only supplied proof", () => {
  const options = { format: "carousel", carouselFormat: "thread", slides: [1, 1], evidenceFiles: ["proof/example.png"] };
  const slide = { role: "thread", step: 1, headline: "Check the first entry", proofFile: "example.png" };
  const copy = parseCopy(reply([slide]), options);
  assert.deepEqual(buildSpec(copy, [], options).slides, [{
    kind: "thread", step: 1, headline: slide.headline, screenshot: "proof/example.png",
  }]);
  assert.throws(() => parseCopy(reply([{ ...slide, proofFile: "other.png" }]), options), /supplied proof screenshot/);
});

test("article bodies and optional dump caption chips use their own budgets", () => {
  const article = { role: "article", headline: "Read the practice notes", body: "Read the notes after practice. ".repeat(8).trim() };
  const options = { format: "carousel", carouselFormat: "article", slides: [1, 1] };
  const copy = parseCopy(reply([article]), options);
  assert.deepEqual(buildSpec(copy, [], options).slides, [{ kind: "article", headline: article.headline, body: article.body }]);
  assert.throws(() => parseCopy(reply([{ ...article, body: "Read the notes." }]), options), /40 to 90 words/);

  const dumpOptions = { format: "carousel", carouselFormat: "photo-dump" };
  const dump = [{ role: "dump" }, { role: "dump", caption: "The last practice round" }, { role: "dump" }, { role: "dump" }];
  const photos = dump.map((_, i) => ({ file: `photo-${i + 1}.jpg` }));
  const dumpCopy = parseCopy(reply(dump), dumpOptions);
  assert.deepEqual(photoPlan(dumpCopy, photos.length), [0, 1, 2, 3]);
  assert.deepEqual(buildSpec(dumpCopy, photos, dumpOptions).slides[0], { kind: "dump", photo: photos[0].file });
  dump[1].caption = "This caption has more than six words";
  assert.throws(() => parseCopy(reply(dump), dumpOptions), /1 to 6 words/);
});

test("photo-caption starts the static rotation and renders as boxes", () => {
  const staticFamily = pickStaticFamily();
  assert.equal(staticFamily, "photo-caption");
  const options = { format: "static", staticFamily };
  const lines = ["Check your notes"];
  const copy = parseCopy(reply([{ role: "boxes", lines }]), options);
  assert.equal(copy.slides[0].role, staticFamily);
  assert.deepEqual(photoPlan(copy, 1), [0]);
  assert.deepEqual(buildSpec(copy, [{ file: "practice.jpg" }], options).slides, [{ kind: "boxes", lines, photo: "practice.jpg" }]);
  assert.equal(pickStaticFamily([{ format: "static", staticFamily }]), "verdict");
});

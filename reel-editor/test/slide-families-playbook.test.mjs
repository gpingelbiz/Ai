import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { normalizeSlideSpec, renderSlides } from "../src/slides.mjs";

function image(dir, name, color) {
  const png = new PNG({ width: 48, height: 64 });
  for (let offset = 0; offset < png.data.length; offset += 4) png.data.set(color, offset);
  const file = path.join(dir, name);
  fs.writeFileSync(file, PNG.sync.write(png));
  return file;
}

test("playbook families render at feed size and boxes render at story size", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slide-families-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const photo = image(dir, "first.png", [38, 92, 112, 255]);
  const second = image(dir, "second.png", [110, 72, 48, 255]);
  const boxes = { kind: "boxes", photo, lines: ["Start small", "Write the next step", "Leave room to revise", "Check back tomorrow"] };
  const slides = [
    boxes,
    { kind: "dump", photo, caption: "On the workbench" },
    { kind: "thread", screenshot: second, step: 2, headline: "Review the first draft" },
    {
      kind: "article",
      headline: "Leave space for a second draft",
      body: "Before you set aside a draft, write down the one thing you still want it to say. When you return, read that note first. Then read the draft out loud and mark the sentence where the point finally comes through. Start your next draft there.",
    },
    { kind: "stills", images: [{ image: photo, caption: "The first draft" }, { image: second, caption: "One pass later" }] },
  ];
  const brand = { name: "Example Studio", handle: "@example.coach" };
  for (const [height, entries] of [[1350, slides], [1920, [boxes]]]) {
    const files = await renderSlides({ height, slides: entries }, { brand, outDir: path.join(dir, String(height)), warnings: false });
    assert.equal(files.length, entries.length);
    for (const [index, file] of files.entries()) {
      const png = PNG.sync.read(fs.readFileSync(file));
      assert.deepEqual([png.width, png.height], [1080, height], entries[index].kind);
    }
  }
});

test("thread requires an image file and boxes require one to four lines", () => {
  assert.throws(() => normalizeSlideSpec({ slides: [{ kind: "thread", headline: "Review the draft" }] }), /needs a real image or screenshot file/);
  for (const count of [0, 5]) {
    const lines = Array.from({ length: count }, (_, index) => `Line ${index + 1}`);
    assert.throws(() => normalizeSlideSpec({ slides: [{ kind: "boxes", photo: "example.png", lines }] }), /needs 1 to 4 lines/);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { aiLabel, aiShot, shotOrigin, brollCredits, creditText } from "../src/ai-label.mjs";

test("AI label: AI-made B-roll or an AI voice, never real stock or the owner's own clips", () => {
  assert.equal(aiLabel({}), false, "no B-roll, no AI voice");
  assert.equal(aiLabel({ broll: [] }), false);
  assert.equal(aiLabel({ broll: [], aiVoice: true }), true, "the cloned voice alone earns the label");
  for (const shot of [{ stillSource: "codex" }, { stillSource: "runway", source: "runway", licence: { provider: "runway" } }, { source: "localgen", licence: { provider: "localgen" } }, { source: "library", licence: { provider: "runway" } }]) {
    assert.equal(aiShot(shot), true, JSON.stringify(shot));
    assert.equal(aiLabel({ broll: [shot] }), true);
  }
  for (const shot of [{ source: "pixabay", licence: { provider: "pixabay" } }, { source: "pexels" }, { source: "wikimedia" }, { source: "own", licence: { provider: "own" } }, { source: "library", licence: { provider: "Pixabay" } }]) {
    assert.equal(aiShot(shot), false, JSON.stringify(shot));
  }
  assert.equal(aiLabel({ broll: [{ source: "pixabay" }, { source: "library", licence: { provider: "own" } }] }), false, "stock plus own clips: no label");
  assert.equal(aiLabel({ broll: [{ source: "pixabay" }, { stillSource: "codex" }] }), true, "one AI shot is enough");
});

test("AI label: a shot with no source on record (older plans) keeps the label", () => {
  assert.equal(shotOrigin({ file: "broll/broll-1.png" }), null);
  assert.equal(aiLabel({ broll: [{ file: "broll/broll-1.png" }] }), true);
  assert.equal(aiLabel({ broll: [{ kind: "action", imageModel: "nano_banana_2.1", videoModel: "gen4.5" }] }), true);
});

test("AI label: a flat graphic drawn from code is not realistic AI video, so it never earns the label", () => {
  const graphic = { source: "motion-graphic", kind: "graphic", file: "broll/motion-1-6/graphic.mp4", graphic: { ok: true } };
  assert.equal(shotOrigin(graphic), "motion-graphic");
  assert.equal(aiShot(graphic), false);
  assert.equal(aiLabel({ broll: [graphic] }), false, "a reel whose only b-roll is graphics gets no label");
  assert.equal(aiLabel({ broll: [graphic, { source: "pexels" }] }), false);
  assert.equal(aiLabel({ broll: [graphic, { stillSource: "codex" }] }), true, "an AI picture beside it still earns the label");
  assert.equal(aiLabel({ broll: [graphic], aiVoice: true }), true);
});

test("B-roll credits carry required attribution once, including library clips", () => {
  const licence = { provider: "wikimedia", creator: "Ann Lee", licenseShortName: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0", pageUrl: "https://commons.wikimedia.org/wiki/File:A.webm" };
  const shot = { source: "wikimedia", licence };
  const line = "B-roll credit: Ann Lee, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0), https://commons.wikimedia.org/wiki/File:A.webm. Cropped, trimmed and muted.";
  assert.deepEqual(brollCredits([shot, shot, { source: "library", licence },
    { source: "wikimedia", licence: { licenseShortName: "CC0" } }, { source: "pexels" }, { source: "runway" }]), { lines: [line], missing: 0 });
  assert.deepEqual(brollCredits([{ ...shot, licence: { ...licence, creator: "" } }]), { lines: [], missing: 1 });
  const text = creditText("Caption.", [line]);
  assert.equal(text, `Caption.\n\n${line}`);
  assert.equal(creditText(text, [line]), text);
  assert.equal(creditText(text), text);
});

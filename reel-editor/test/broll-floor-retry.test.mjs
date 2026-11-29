import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkPick, makeBroll, STILL_PICKS_SCHEMA } from "../src/broll.mjs";
import { loadPreset } from "../src/presets.mjs";
import { run } from "../src/util.mjs";

// IMG_4766 N6 (Nov 29): its one B-roll pick, a hockey stick, was refused for "blade", and the pro reel failed the
// master check's B-roll floor twice.

const workFolder = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-floor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const group = (start, ...texts) => ({
  start, end: start + texts.length * 0.4, text: texts.join(" "),
  words: texts.map((text, i) => ({ text, start: start + i * 0.4, end: start + (i + 1) * 0.4 })),
});
const ref = (groups, line, wordIndex) => ({ line, wordIndex, text: groups[line].words[wordIndex].text });
const groups = [
  group(2.1, "Most", "people", "quit", "too", "early"),
  group(5.1, "like", "a", "hockey", "stick", "flattening"),
  group(8.1, "The", "flat", "part", "is", "normal"),
  group(11.1, "Then", "it", "shoots", "straight", "up"),
  group(14.1, "Keep", "your", "phone", "calls", "going"),
  group(17.1, "Every", "single", "day", "this", "week"),
  group(20.1, "That", "is", "the", "whole", "game"),
  group(23.1, "See", "you"),
];
const pick = (line, word, extra = {}) => ({
  line, anchor: { line, word }, camera: "detail-48mm", shows: groups[line].words[word].text,
  visibleSubject: groups[line].words[word].text, scene: `Close ${groups[line].words[word].text} on a matte desk edge`,
  action: "Resting still in the light", light: "Broad window at camera left",
  signsOfUse: ["worn edge"], need: "Shows the spoken thing.",
  endsAt: ref(groups, line, 4), endsBefore: ref(groups, line + 1, 0), ...extra,
});

test("a hockey stick or skate blade is not a weapon; a knife still is", () => {
  const c = { i: 1, ...groups[1] };
  const hockey = pick(1, 2, { scene: "A worn hockey stick blade resting flat on scuffed ice", visibleSubject: "hockey stick" });
  assert.equal(checkPick(hockey, c, groups), null);
  assert.match(checkPick({ ...hockey, scene: "A blade on a dark table" , visibleSubject: "blade"}, c, groups) || "", /weapon stays on the speaker: blade/);
  assert.match(checkPick({ ...hockey, scene: "A hockey stick next to a knife" }, c, groups) || "", /weapon stays on the speaker: knife/);
});

test("when every pick is refused on a reel that needs an insert, Codex picks once more from the other lines", async (t) => {
  const workDir = workFolder(t);
  const settings = loadPreset("pingel-pro").broll;
  const footage = path.join(workDir, "speaker.mp4");
  const source = path.join(workDir, "drawn.png");
  const ffmpeg = (...args) => run("ffmpeg", ["-v", "error", "-nostdin", "-y", "-filter_threads", "1", ...args], { capture: true });
  await ffmpeg("-f", "lavfi", "-i", "color=c=0x888179:s=108x192:r=25:d=26", "-c:v", "mpeg4", footage);
  await ffmpeg("-f", "lavfi", "-i", "color=c=0x564d45:s=640x480", "-frames:v", "1", "-update", "1", source);
  const asked = [];
  const deps = {
    hasCodex: () => true, codexPausedUntil: () => 0,
    codexExec: async (prompt, options) => {
      if (options.schema) {
        assert.equal(options.schema, STILL_PICKS_SCHEMA);
        asked.push(prompt);
        // First answer: one pick, refused (a gun). Second answer: a phone on line 4.
        return JSON.stringify({ picks: asked.length === 1 ? [pick(1, 2, { scene: "A gun beside a hockey stick", visibleSubject: "hockey stick" })] : [pick(4, 2)] });
      }
      for (const image of options.images || []) fs.copyFileSync(source, path.join(options.cwd, path.basename(image).replace("-reference.png", ".png")));
      return "Saved";
    },
  };
  const shots = await makeBroll({ workDir, groups, footage, duration: 26, hook: { start: 0, duration: 2.4 }, busy: [], settings, deps });
  assert.equal(asked.length, 2, "asked twice");
  assert.match(asked[0], /at least one insert/);
  assert.equal(shots.length, 1);
  assert.equal(shots[0].pick.line, 4, "the insert comes from the second pick");
  const plan = JSON.parse(fs.readFileSync(path.join(workDir, "broll", "broll.json"), "utf8"));
  assert.ok(plan.picks.some((p) => p.line === 1 && p.outcome === "rejected" && /weapon/.test(p.reason)), "the refused pick stays on the record");
  assert.ok(plan.picks.some((p) => p.line === 4 && p.outcome === "placed"));
});

test("a short reel that needs no insert does not ask again", async (t) => {
  const workDir = workFolder(t);
  const asked = [];
  const deps = {
    hasCodex: () => true, codexPausedUntil: () => 0,
    codexExec: async (prompt, options) => { asked.push(prompt); return JSON.stringify({ picks: [pick(1, 2, { scene: "A gun on a desk" })] }); },
  };
  const shots = await makeBroll({ workDir, groups, duration: 18, hook: { start: 0, duration: 2.4 }, busy: [], settings: loadPreset("pingel-pro").broll, deps });
  assert.deepEqual(shots, []);
  assert.equal(asked.length, 1);
});

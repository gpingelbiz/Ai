import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { audioExtrasStep } from "../src/edit/audio-extras.mjs";
import { EDIT_SERVICES } from "../src/pipeline.mjs";
import { loadPreset } from "../src/presets.mjs";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-audio-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const runs = [];
  const svc = { ...EDIT_SERVICES, run: async (cmd, args) => { runs.push([cmd, ...args]); return { out: "", err: "" }; }, chooseMoods: async () => ({ moods: [] }) };
  const run = (audio, opts = {}) => {
    const preset = loadPreset("clean");
    preset.audio = { ...preset.audio, music: null, musicDir: null, sounds: false, sfx: false, duck: "words" in audio ? undefined : false, ...audio };
    return audioExtrasStep({ workDir: dir, projectDir: path.join(dir, "project"), preset, opts, duration: 6, hook: null, zooms: [], words: [{ text: "hi", start: 0.2, end: 0.5 }], cues: { graphics: [] } }, svc);
  };
  return { run, runs, dir };
}

test("audio extras: no music and no sounds adds no tracks and runs nothing", async (t) => {
  const { run, runs } = setup(t);
  const audio = await run({});
  assert.deepEqual(audio.tracks, []);
  assert.deepEqual(runs, []);
});

test("audio extras: a given music file is trimmed to the reel, ducked under the words and noted in music.txt", async (t) => {
  const { run, runs, dir } = setup(t);
  const song = path.join(dir, "Lo-fi - Song.mp3");
  fs.writeFileSync(song, "not really audio");
  const audio = await run({ music: song, duck: true, duckFrom: "words" });
  assert.equal(runs.length, 1);
  assert.equal(runs[0][0], "ffmpeg");
  assert.ok(runs[0].includes(song));
  const bed = audio.tracks.find((tr) => tr.id === "music");
  assert.ok(bed && bed.lane?.length, "the bed has a ducking lane");
  assert.equal(bed.start, 0.5);
  assert.match(fs.readFileSync(path.join(dir, "music.txt"), "utf8"), /Lo-fi - Song\.mp3/);
});

test("audio extras: a missing music file stops the edit with a clear message", async (t) => {
  const { run } = setup(t);
  await assert.rejects(run({ music: "/nowhere/song.mp3" }), /music file not found/);
});

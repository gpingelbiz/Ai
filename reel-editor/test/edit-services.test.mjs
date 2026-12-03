import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runEdit, EDIT_SERVICES, editServices } from "../src/pipeline.mjs";

// A whole edit with stand-ins for every outside service: no recording (the input is a text file), no ffmpeg, no
// Claude, no Codex. The real tools are replaced on PATH by stubs that record any call, so a service the edit still
// reaches directly fails this test by name.
function blockTools(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edit-services-")), bin = path.join(dir, "bin"), calls = path.join(dir, "calls.txt");
  fs.mkdirSync(bin);
  for (const tool of ["ffmpeg", "ffprobe", "claude", "codex", "curl", "python3", "python", "uv", "whisperx", "rembg"])
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${calls}"\nexit 1\n`, { mode: 0o755 });
  const saved = {};
  const set = (k, v) => { saved[k] = process.env[k]; process.env[k] = v; };
  set("PATH", `${bin}:/usr/bin:/bin`);
  for (const k of ["REEL_CLAUDE_BIN", "REEL_CODEX_BIN"]) set(k, path.join(bin, k === "REEL_CLAUDE_BIN" ? "claude" : "codex"));
  for (const k of ["ELEVENLABS_API_KEY", "RUNWAY_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) set(k, "");
  set("REEL_CACHE", path.join(dir, "cache"));
  set("REEL_BROLL_RECENT", path.join(dir, "cache", "broll-recent.json"));
  set("REEL_MUSIC_HISTORY", path.join(dir, "cache", "music-history.json"));
  set("REEL_USAGE_FILE", path.join(dir, "usage.json"));
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = async (url) => { fs.appendFileSync(calls, `fetch ${url}\n`); throw new Error(`network blocked: ${url}`); };
  t.after(() => {
    globalThis.fetch = fetchBefore;
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, calls: () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : []) };
}

const SPOKEN = "Most coaches set their win bar way too high. So they never feel the win. Pick one number you can hit this week and hit it.";

function standIns(used) {
  const mark = (name, fn) => async (...args) => { used.add(name); return fn(...args); };
  const words = SPOKEN.split(" ").map((text, i) => ({ text, start: 0.5 + i * 0.32, end: 0.5 + i * 0.32 + 0.26, prob: 0.99 }));
  const meta = { duration: 9, width: 1080, height: 1920, fps: 30, hasAudio: true, rotation: 0, hdr: false, codec: "h264" };
  const face = (times) => ({ frames: times.map((t) => ({ t, faces: [{ x: 0.35, y: 0.18, w: 0.3, h: 0.2, score: 0.99 }] })) });
  return {
    probe: mark("probe", async () => meta),
    transcribe: mark("transcribe", async (input, { out }) => { fs.writeFileSync(out, JSON.stringify({ engine: "elevenlabs", words })); return words; }),
    audioEnvelope: mark("audioEnvelope", async () => ({ step: 0.02, db: [] })),
    fixWords: mark("fixWords", async ({ words: w }) => ({ words: w, edits: [] })),
    hasAlignment: () => { used.add("hasAlignment"); return false; },
    realignWords: mark("realignWords", async (input, w) => ({ words: w })),
    toneMapToSdr: mark("toneMapToSdr", async () => false),
    studioVoice: mark("studioVoice", async () => null),
    applyCuts: mark("applyCuts", async () => {}),
    detectMirrored: mark("detectMirrored", async () => false),
    detectFaces: mark("detectFaces", async (video, times) => face(times)),
    makeCutout: mark("makeCutout", async () => null),
    makeCutoutBroll: mark("makeCutoutBroll", async ({ broll }) => broll),
    makePopoutSlams: mark("makePopoutSlams", async () => []),
    makePremise: mark("makePremise", async () => null),
    makeTimeLabels: mark("makeTimeLabels", async () => []),
    makeStructure: mark("makeStructure", async () => null),
    makeProGraphics: mark("makeProGraphics", async () => []),
    makeGraphics: mark("makeGraphics", async () => []),
    makeEvidence: mark("makeEvidence", async () => []),
    makeBroll: mark("makeBroll", async () => []),
    askHook: mark("askHook", async () => ({ hook: "Your win bar is set too high" })),
    restyleBold: mark("restyleBold", async (plan) => ({ plan })),
    composeProject: (plan, dir) => { used.add("composeProject"); fs.mkdirSync(dir, { recursive: true }); },
    chooseMoods: mark("chooseMoods", async () => ({ moods: [], none: true })),
    measureProLoudness: mark("measureProLoudness", async () => ({ input_i: "-16" })),
    measureSfxFile: () => { used.add("measureSfxFile"); return { peak: 0, transient: 0 }; },
    run: mark("run", async () => ({ out: "", err: "" })),
    whisperCpp: mark("whisperCpp", async () => ({ words, meta: { engine: "whisper-cpp", seconds: 0.1 } })),
    hearWindows: mark("hearWindows", async () => ({ words: [], packed: [], duration: 0, engine: "faster-whisper", seconds: 0 })),
  };
}

for (const preset of ["pingel-pro", "clean"]) {
  test(`an edit runs end to end on stand-ins, with no recording, ffmpeg, Claude or Codex (${preset})`, async (t) => {
    const { dir, calls } = blockTools(t);
    const input = path.join(dir, "not-a-recording.mp4");
    fs.writeFileSync(input, "this is not a video");
    const used = new Set();
    const { plan } = await runEdit(input, { preset, out: path.join(dir, "work"), noRender: true, title: "stand-ins" }, standIns(used));
    assert.deepEqual(calls(), [], "no real tool or network call");
    assert.ok(plan.captions.length > 0, "captions were planned from the stand-in words");
    assert.equal(plan.duration ?? plan.video?.duration, 9);
    for (const name of ["probe", "transcribe", "detectFaces", "composeProject"]) assert.ok(used.has(name), `${name} stand-in was used`);
    assert.ok(fs.existsSync(path.join(dir, "work", "plan.json")));
  });
}

test("the edit's services default to the real ones and take stand-ins by name", () => {
  const services = editServices({ probe: "stand-in" });
  assert.equal(services.probe, "stand-in");
  assert.equal(services.transcribe, EDIT_SERVICES.transcribe);
  assert.ok(Object.isFrozen(EDIT_SERVICES));
  for (const [name, fn] of Object.entries(EDIT_SERVICES)) assert.ok(typeof fn === "function" || typeof fn === "object", name);
});

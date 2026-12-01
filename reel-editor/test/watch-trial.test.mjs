import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";
import { WHISPER_CPP } from "../src/whisper-cpp.mjs";
import { summarize } from "../scripts/engine-trial-report.mjs";

// The whisper.cpp week through the drop folders, not only the unit. On 2026-11-30 a 44 minute call went through
// "Raw - Clips from Long Video" and made 15 reels, and the week's log stayed empty: each clip's edit is handed its
// words, and only an edit that transcribes started the trial. The unit tests covered the edit that transcribes.
// Here the real watch-folder.sh, watch-reel.sh and bin/reel.mjs run; only the media tools and the two speech
// engines are stand-ins, and nothing is rendered (REEL_WATCH_ARGS, the way the scripts pass extra flags).

const NODE = process.execPath;
const SENTENCE = "Most coaches guess their numbers every month.".split(" ");
/** `n` sentences from t0: a word every 0.4 s, a 0.6 s pause after each full stop. */
const talk = (t0, n) => Array.from({ length: n }, (_, s) => SENTENCE.map((text, i) => ({ text, start: +(t0 + s * 3.4 + i * 0.4).toFixed(2), end: +(t0 + s * 3.4 + i * 0.4 + 0.3).toFixed(2) }))).flat();

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "watch-trial-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  // watch-reel.sh puts ~/.local/bin first on PATH, so the stand-ins live there and nothing real can be reached.
  const bin = path.join(home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const executable = (name, source) => {
    const file = path.join(bin, name);
    fs.writeFileSync(file, `#!${NODE}\n${source}\n`, { mode: 0o755 });
    return file;
  };
  executable("ffprobe", `console.log(JSON.stringify({ streams:[{ codec_type:"video",width:1080,height:1920,r_frame_rate:"30/1",color_transfer:"bt709" },{ codec_type:"audio",codec_name:"aac" }],format:{duration:"80"} }));`);
  executable("ffmpeg", `import fs from 'node:fs'; const out = process.argv.at(-1); if (out !== '-') fs.writeFileSync(out,'fixture footage');`);
  const faceTool = `#!${NODE}\nconsole.log(JSON.stringify({ frames:process.argv.slice(3).map(Number).map(t=>({t,faces:[{x:.3,y:.65,w:.2,h:.1}],bodies:[]})) }));\n`;
  executable("swiftc", `import fs from 'node:fs'; const args=process.argv.slice(2); fs.writeFileSync(args[args.indexOf('-o')+1],${JSON.stringify(faceTool)},{mode:0o755});`);
  executable("osascript", "");
  executable("codex", "process.exit(1);");
  const claude = executable("claude", `console.log(JSON.stringify({overlays:[]}));`);
  // faster-whisper: scripts/transcribe_words.py writes its words to the file after -o.
  const python = executable("python3", `import fs from 'node:fs'; const a = process.argv.slice(2), o = a.indexOf('-o'); if (o >= 0) fs.writeFileSync(a[o + 1], JSON.stringify({ words: ${JSON.stringify(talk(1.4, 2))} }));`);
  // whisper-cli: the version line, then one word a segment with a DTW token time, and the init log the adapter checks.
  const cli = executable("whisper-cli", `import fs from 'node:fs'; const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('whisper.cpp version: ${WHISPER_CPP.version}'); process.exit(0); }
const words = ${JSON.stringify(talk(1.02, 2))};
fs.writeFileSync(a[a.indexOf('-of') + 1] + '.json', JSON.stringify({ transcription: words.map((w) => ({ text: ' ' + w.text, offsets: { from: Math.round(w.start * 1000), to: Math.round(w.end * 1000) }, tokens: [{ text: ' ' + w.text, t_dtw: Math.round(w.start * 100) + 10, p: 0.9 }] })) }));
console.error('whisper_init: use gpu    = 1\\nwhisper_init: flash attn = 0\\nwhisper_init: dtw        = 1');`);
  // The adapter runs only the pinned model. A sparse file of the pinned size with its checksum stamp stands in for
  // the 1.6 GB file; it takes no room on disk and the stand-in whisper-cli never opens it.
  const model = path.join(home, WHISPER_CPP.model.file);
  fs.writeFileSync(model, ""); fs.truncateSync(model, WHISPER_CPP.model.size);
  const st = fs.statSync(model);
  fs.writeFileSync(`${model}.sha256`, `${st.size} ${Math.round(st.mtimeMs)} ${WHISPER_CPP.model.sha256}\n`);
  const platform = path.join(home, "platform.mjs");
  fs.writeFileSync(platform, 'Object.defineProperty(process,"platform",{value:"darwin"});\n');
  fs.writeFileSync(path.join(bin, "reel"), `#!/bin/bash\nexec "${NODE}" --import "${platform}" "${path.join(PKG_ROOT, "bin/reel.mjs")}" "$@"\n`, { mode: 0o755 });
  const reels = path.join(home, "Reels"), log = path.join(home, "trial.jsonl");
  const env = {
    HOME: home, PATH: `${bin}:${path.dirname(NODE)}:/usr/bin:/bin`, TMPDIR: home,
    REEL_WATCH_ROOT: reels, REEL_WATCH_DONE: path.join(home, "done"), REEL_WATCH_FAST: "1", REEL_WATCH_PRUNE_DAYS: "0", REEL_WATCH_CAPTION: "0",
    // Greg's own watcher: the pro look, his preset. No kit, no client.
    REEL_PRESET: "pingel-pro", REEL_CLIENT: "", REEL_CLIENT_MODE: "0",
    REEL_SKIP_ENV_LOCAL: "1", REEL_CACHE: path.join(home, "cache"), REEL_CLAUDE_BIN: claude, REEL_NATIVE_HELPERS: "off", REEL_GATE: "0",
    REEL_PYTHON: python, REEL_WHISPER_CLI: cli, REEL_WHISPER_CPP_MODEL: model,
    // Inside the test runner the week is off unless asked for, and its log is this folder's, never Greg's.
    NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT || "child-v8", REEL_ENGINE_TRIAL: "1", REEL_ENGINE_TRIAL_LOG: log,
  };
  const rows = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const watchLog = () => (fs.existsSync(path.join(reels, "watch.log")) ? fs.readFileSync(path.join(reels, "watch.log"), "utf8") : "");
  return { home, reels, env, rows, watchLog };
}

test("a long video dropped in the clips folder records one scored trial row for every clip, through the real watcher", (t) => {
  const f = setup(t);
  const raw = path.join(f.reels, "raw-long"), recording = path.join(raw, "Team talk.mp4"), work = path.join(f.reels, "videos", "team-talk-clips");
  fs.mkdirSync(raw, { recursive: true }); fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(recording, "a long recording");
  // What the first two steps of `reel clips` leave in the work folder (Scribe's transcript, Claude's windows), so the
  // run needs neither a key nor Claude: it starts at step 3, cutting and editing each clip.
  const words = [...talk(1, 8), ...talk(41, 8)];
  fs.writeFileSync(path.join(work, "words.json"), JSON.stringify({ source: recording, engine: "elevenlabs", words }));
  fs.writeFileSync(path.join(work, "clips.json"), JSON.stringify({ source: recording, clips: [{ start: 0.75, end: 28.3, hook: "Most coaches *guess*", why: "the claim", score: 90 }, { start: 40.75, end: 68.3, hook: "Guessing costs you", why: "the cost", score: 80 }] }));
  const env = { ...f.env, REEL_WATCH_RAW_LONG: raw, REEL_WATCH_ARGS: "--no-render --no-hook --no-cuts --no-zooms --no-layout" };
  const scan = () => spawnSync("/bin/bash", [path.join(PKG_ROOT, "scripts/watch-folder.sh")], { env, encoding: "utf8", timeout: 240000 });
  const r = scan();
  const said = f.watchLog();
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}\n${said}`);
  assert.match(said, /start Team talk\.mp4 \(long\) -> .*team-talk-clips .*--preset pingel-pro/, "the watcher's own command for Greg's long videos");
  assert.match(said, / done {2}.*Clips 1 \(0 clips\)/, `the watcher finished its run (nothing rendered here)\n${said}`);
  const rows = f.rows();
  assert.equal(rows.length, 2, `one row a clip\n${said}`);
  rows.forEach((row, i) => {
    const edit = path.join(work, `clip-${i + 1}`, "edit");
    assert.equal(row.workDir, edit);
    assert.equal(row.source, path.join(work, `clip-${i + 1}`, "source.mp4"), "the engines heard the clip's own footage");
    assert.equal(row.reference, "elevenlabs", "scored against the words the clip was cut with");
    assert.equal(row.from.recording, recording, "the row says which recording it was cut from");
    assert.equal(row.transcript, "given");
    for (const engine of ["whisper-cpp", "faster-whisper"]) {
      assert.equal(row.engines[engine].error, undefined, `${engine}: ${row.engines[engine].error}`);
      assert.equal(typeof row.engines[engine].wer, "number", `${engine} is scored`);
      assert.equal(row.engines[engine].refWords, 56, "against all eight sentences of the clip");
      assert.equal(typeof row.engines[engine].clippedWords.count, "number");
    }
    assert.equal(row.engines["whisper-cpp"].meta.dtw, 1, "the real adapter ran, in word-timing mode");
    assert.equal(JSON.parse(fs.readFileSync(path.join(work, `clip-${i + 1}`, "transcript.json"), "utf8")).engine, "elevenlabs", "each clip's words name the engine that made them");
    for (const file of ["engine-trial.json", "words-whisper-cpp.json", "words-faster-whisper.json", "plan.json"]) assert.ok(fs.existsSync(path.join(edit, file)), file);
  });
  assert.equal((said.match(/engine trial: whisper\.cpp [\d.?]+ s vs faster-whisper [\d.?]+ s; words off elevenlabs/g) || []).length, 2, "and watch.log says so for each clip");
  const week = summarize(rows);
  assert.equal(week.scored, 2); assert.equal(week.recordings, 1, "two reels of one recording");
  assert.equal(week.failed.length, 0);
  // The same drop is never edited twice, so nothing is recorded twice.
  assert.equal(scan().status, 0);
  assert.equal(f.rows().length, 2);
});

test("an ordinary reel through the real CLI, the way the watcher first runs it, records a row", (t) => {
  const f = setup(t);
  const clip = path.join(f.home, "IMG_0001.mov"), work = path.join(f.reels, "videos", "img-0001");
  fs.writeFileSync(clip, "a talking head");
  // No Scribe key in a test, so faster-whisper is the main engine here and whisper.cpp hears it alongside: the row
  // has no yardstick, but it is written. With the key (Greg's MacBook) the same step scores both against Scribe.
  const r = spawnSync("/bin/bash", ["-c", 'reel edit "$1" --out "$2" --title img-0001 --preset pingel-pro --graphics --no-render --no-hook --no-cuts --no-zooms', "reel", clip, work], { env: f.env, encoding: "utf8", timeout: 120000 });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const [row] = f.rows();
  assert.equal(f.rows().length, 1, `${r.stdout}\n${r.stderr}`);
  assert.equal(row.workDir, work);
  assert.equal(row.reference, null);
  assert.equal(row.transcript, undefined, "this edit made its own transcript");
  assert.equal(row.engines["whisper-cpp"].error, undefined);
  assert.equal(row.engines["whisper-cpp"].hypWords, 14);
  assert.equal(row.engines["faster-whisper"].hypWords, 14);
  assert.equal(row.agreement, 0, "the two engines' words agree");
  assert.match(r.stdout, /engine trial: whisper\.cpp hears it too, recorded only/);
  // The watcher's second pass edits the same file again with the words it kept: nothing more is recorded.
  const again = spawnSync("/bin/bash", ["-c", 'reel edit "$1" --out "$2" --title img-0001 --preset pingel-pro --graphics --no-render --no-hook --no-cuts --no-zooms', "reel", clip, work], { env: f.env, encoding: "utf8", timeout: 120000 });
  assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
  assert.match(again.stdout, /reusing .*words\.json/);
  assert.equal(f.rows().length, 1);
});

test("the watcher runs the editor beside it when `reel` is not on its PATH (the Mac Mini's watcher)", (t) => {
  const f = setup(t);
  // The Mini: ~/.reel/env.sh exists, so the job keeps the PATH launchd gave it, and `reel` is linked somewhere else.
  fs.mkdirSync(path.join(f.home, ".reel"), { recursive: true });
  fs.writeFileSync(path.join(f.home, ".reel", "env.sh"), "");
  fs.rmSync(path.join(f.home, ".local", "bin", "reel"));
  const raw = path.join(f.reels, "raw-long"), recording = path.join(raw, "Team talk.mp4"), work = path.join(f.reels, "videos", "team-talk-clips");
  fs.mkdirSync(raw, { recursive: true }); fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(recording, "a long recording");
  fs.writeFileSync(path.join(work, "words.json"), JSON.stringify({ source: recording, engine: "elevenlabs", words: talk(1, 8) }));
  fs.writeFileSync(path.join(work, "clips.json"), JSON.stringify({ source: recording, clips: [{ start: 0.75, end: 28.3, hook: "Most coaches *guess*", why: "the claim", score: 90 }] }));
  const env = { ...f.env, REEL_WATCH_RAW_LONG: raw, REEL_WATCH_ARGS: "--no-render --no-hook --no-cuts --no-zooms --no-layout" };
  const r = spawnSync("/bin/bash", [path.join(PKG_ROOT, "scripts/watch-folder.sh")], { env, encoding: "utf8", timeout: 240000 });
  const said = f.watchLog();
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}\n${said}`);
  assert.doesNotMatch(said, /command not found/, "before this, the job stopped here and the clip got a failure note");
  assert.match(said, / done {2}.*Clips 1 \(0 clips\)/, said);
  assert.ok(!fs.existsSync(`${recording} - why it failed.txt`));
  assert.equal(f.rows().length, 1, "and the clip is recorded for the whisper.cpp week");
});

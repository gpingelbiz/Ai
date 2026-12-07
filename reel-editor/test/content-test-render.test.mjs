import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { editArgs, render } from "../src/content-test/render.mjs";
import { packageRun } from "../src/content-test/package.mjs";
import { PKG_ROOT } from "../src/util.mjs";

function fixture(t, picks, config = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "content-test-render-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "picks.json"), JSON.stringify({ picks }));
  return { dir, config, progress: {}, brand: null, env: {}, log() {} };
}

function fakeEditOutput(args, data = "finished video", name = "render.mp4") {
  const output = path.join(args[args.indexOf("--out") + 1], "renders", name);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, data);
  return output;
}

function gate(run, key) {
  return JSON.parse(fs.readFileSync(path.join(run.dir, "work", key, "gate.json"), "utf8"));
}

test("burned edit disables layered edits and places its supplied hook", () => {
  const pick = { src: "source.mp4", dir: "work/01-sample", hook: "Keep going — it matters", burned: true };
  assert.deepEqual(editArgs(pick, { hookPosition: 0.08, broll: true }), [
    "edit", "source.mp4", "--out", "work/01-sample", "--no-captions", "--no-cuts", "--no-broll", "--no-graphics",
    "--no-premise", "--no-slams", "--hook-position", "0.08", "--hook", "Keep going, it matters",
  ]);
  assert.equal(editArgs(pick).at(-3), "0.05");
});

test("clean edit keeps captions on and requires an opt in for B roll", () => {
  const pick = { src: "source.mp4", dir: "work/01-sample", hook: "Keep going", burned: false };
  const base = ["edit", pick.src, "--out", pick.dir, "--hook", pick.hook];
  assert.deepEqual(editArgs(pick), [...base, "--no-broll"]);
  assert.deepEqual(editArgs(pick, { broll: true }), base);
});

test("render logs a held master gate even when preflight passes and copies the untrimmed result", async (t) => {
  const run = fixture(t, [{ src: "_source/one clip.mp4", title: "Stay Curious", hook: "Ask again", burned: true }]);
  run.env = { REEL_PRESET: "sample-preset", REEL_CLIENT_MODE: "1" };
  const logs = "[reel] warning: master gate: HELD (hook covers the face (top third); captions are outside the safe area), fixed: moved title (opening shot)\n[reel] preflight: ok\n";
  await render(run, { exec: async (cmd, args, options) => {
    assert.equal(cmd, process.execPath);
    assert.deepEqual(args.slice(0, 3), [path.join(PKG_ROOT, "bin", "reel.mjs"), "edit", path.join(run.dir, "_source", "one clip.mp4")]);
    assert.equal(options.cwd, run.dir);
    assert.deepEqual(options.env, { ...process.env, ...run.env });
    assert.equal(options.stdio[0], "ignore");
    assert.equal(options.stdio[1], options.stdio[2]);
    fs.writeSync(options.stdio[2], logs);
    fakeEditOutput(args);
    return { code: 0 };
  } });
  assert.equal(fs.readFileSync(path.join(run.dir, "work", "01-stay-curious.log"), "utf8"), logs);
  assert.equal(fs.readFileSync(path.join(run.dir, "work", "01-stay-curious", "final.mp4"), "utf8"), "finished video");
  assert.deepEqual(gate(run, "01-stay-curious"), { verdict: "HELD", reasons: ["hook covers the face (top third)", "captions are outside the safe area"] });
});

test("end-at advice triggers a trim with the configured runtime and the edit's actual render", async (t) => {
  const run = fixture(t, [{ src: "a sample.mov", title: "Stay Curious", hook: "Ask again" }]);
  run.env.REEL_RUNTIME = path.join(run.dir, "test runtime");
  let calls = 0, input;
  const final = path.join(run.dir, "work", "01-stay-curious", "final.mp4");
  await render(run, { exec: async (cmd, args, options) => {
    calls++;
    assert.equal(options.stdio[0], "ignore");
    if (calls === 1) {
      assert.equal(args[2], path.join(run.dir, "_source", "a sample.mov"));
      fakeEditOutput(args, "other", "aaa.mp4");
      input = fakeEditOutput(args, "selected", "a-sample.mp4");
      return { code: 0, out: "[reel] master gate: ok, fixed: repaired text\n[reel] preflight: 1 warning: trim with reel edit --end-at 19.25" };
    }
    assert.equal(cmd, path.join(run.env.REEL_RUNTIME, "bin", "ffmpeg"));
    assert.deepEqual(args, ["-v", "error", "-y", "-i", input, "-t", "19.25", "-c:v", "libx264", "-crf", "18",
      "-preset", "medium", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", final]);
    fs.writeFileSync(final, "trimmed");
    return { code: 0 };
  } });
  assert.equal(calls, 2);
  assert.equal(fs.readFileSync(final, "utf8"), "trimmed");
  assert.equal(gate(run, "01-stay-curious").verdict, "PASS");
});

test("a failed edit is recorded and skipped without hiding preflight failures on another reel", async (t) => {
  const pick = { src: "input.mp4", title: "Input", hook: "Ask again" };
  const run = fixture(t, [pick, { ...pick, title: "Another Thought" }]);
  const stale = path.join(run.dir, "work", "01-input", "final.mp4");
  fs.mkdirSync(path.dirname(stale), { recursive: true });
  fs.writeFileSync(stale, "stale clip");
  let calls = 0;
  await render(run, { exec: async (cmd, args) => {
    if (++calls === 1) return { status: 1, stderr: "[reel] error: edit stopped" };
    fakeEditOutput(args);
    return { out: "[reel] master gate: ok\n", err: "[reel] warning: preflight: 1 fail, 1 warning: audio clipped; static open" };
  } });
  assert.equal(calls, 2);
  assert.equal(fs.existsSync(stale), false);
  assert.deepEqual(gate(run, "01-input"), { verdict: "HELD", reasons: ["Edit exited with 1"] });
  assert.deepEqual(gate(run, "02-another-thought"), { verdict: "HELD", reasons: ["audio clipped", "static open"] });
  await assert.rejects(render(run, { exec: async () => ({ code: 2 }) }), /No reels rendered/);
  assert.deepEqual(gate(run, "02-another-thought"), { verdict: "HELD", reasons: ["Edit exited with 2"] });
});

test("a pick cannot send the editor to a source outside the run", async (t) => {
  const run = fixture(t, [{ src: "../outside.mp4", title: "Outside", hook: "Ask again" }]);
  await assert.rejects(render(run, { exec: () => assert.fail("must not run an edit outside the run") }), /No reels rendered/);
  assert.deepEqual(gate(run, "01-outside"), { verdict: "HELD", reasons: ["Path is outside the run folder"] });
});

test("package copies completed media and both docs with exact byte counts, hashes and routes", async (t) => {
  const limit = 10 * 1024 * 1024;
  const run = fixture(t, [
    { title: "Stay Curious" }, { title: "Look Again" }, { title: "Think Clearly" }, { title: "Missing Clip" },
  ]);
  const assets = [
    ["work/01-stay-curious/final.mp4", "01 Stay Curious.mp4", Buffer.alloc(12 * 1024 * 1024, 1), "browser"],
    ["work/01-stay-curious/cover.png", "01 Stay Curious cover.png", Buffer.alloc(limit, 2), "connector"],
    ["work/02-look-again/final.mp4", "02 Look Again.mp4", "small mp4", "browser"],
    ["work/02-look-again/cover.png", "02 Look Again cover.png", Buffer.alloc(limit + 1, 3), "browser"],
    ["work/03-think-clearly/final.mp4", "03 Think Clearly.mp4", "mp4 with no cover", "browser"],
    ["captions/Captions.html", "Captions.html", "<p>Captions</p>", "connector"],
    ["captions/How the content system works.html", "How the content system works.html", "<p>Explainer</p>", "connector"],
  ];
  for (const [source, , data] of [...assets, ["work/04-missing-clip/cover.png", null, "orphaned cover"]]) {
    const file = path.join(run.dir, source);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  const manifest = await packageRun(run);
  assert.deepEqual(manifest, JSON.parse(fs.readFileSync(path.join(run.dir, "upload-manifest.json"), "utf8")));
  assert.deepEqual(fs.readdirSync(path.join(run.dir, "deliver")).sort(), assets.map(([, name]) => name).sort());
  assert.deepEqual(manifest.files, assets.map(([, name, data, route]) => ({
    name, route, bytes: fs.statSync(path.join(run.dir, "deliver", name)).size,
    md5: createHash("md5").update(data).digest("hex"),
  })));
});

test("render accepts the picker's file field for a linked source clip", async () => {
  const { render } = await import("../src/content-test/render.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ct-file-"));
  const dir = path.join(root, "run"), outside = path.join(root, "orig.mp4");
  fs.mkdirSync(path.join(dir, "_source"), { recursive: true }); fs.mkdirSync(path.join(dir, "work"));
  fs.writeFileSync(outside, "v"); fs.symlinkSync(outside, path.join(dir, "_source", "a.mp4"));
  fs.writeFileSync(path.join(dir, "picks.json"), JSON.stringify({ picks: [{ n: 1, file: "a.mp4", title: "A", hook: "Hi *there*", burned: true }] }));
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push(args);
    const i = args.indexOf("--out");
    if (i > 0) { fs.mkdirSync(path.join(args[i + 1], "renders"), { recursive: true }); fs.writeFileSync(path.join(args[i + 1], "renders", "a.mp4"), "x"); }
    return { code: 0 };
  };
  await render({ dir, env: {}, config: { hookPosition: 0.05 } }, { exec });
  assert.ok(calls[0].includes(path.join(dir, "_source", "a.mp4")));
  assert.ok(fs.statSync(path.join(dir, "work", "01-a", "final.mp4")).size > 0);
});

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

function status(run, key) {
  return JSON.parse(fs.readFileSync(path.join(run.dir, "work", key, "status.json"), "utf8"));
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
  assert.deepEqual(editArgs({ ...pick, burned: null, mode: "burned" }), [...base, "--no-broll"]);
  assert.ok(editArgs({ ...pick, burned: undefined, mode: "burned" }).includes("--no-captions"));
});

test("unchanged reels are cached and changing one hook clears only that reel's work folder", async (t) => {
  const picks = [
    { file: "first.mp4", start: 0, end: 10, title: "First", hook: "Look again", burned: null },
    { file: "second.mp4", start: 1, end: 20, title: "Second", hook: "Ask again", burned: true },
  ];
  const run = fixture(t, picks, { hookPosition: 0.08, broll: true });
  const calls = [];
  const first = path.join(run.dir, "work", "01-first");
  const second = path.join(run.dir, "work", "02-second");
  const deps = { exec: async (_cmd, args) => {
    calls.push(path.basename(args[2]));
    if (calls.length > 2) {
      assert.equal(fs.existsSync(path.join(second, "stale.txt")), false);
      assert.equal(fs.existsSync(path.join(second, "final.mp4")), false);
      assert.equal(fs.existsSync(path.join(second, "renders")), false);
    }
    fakeEditOutput(args);
  } };
  await render(run, deps);
  const hash = createHash("sha1").update(JSON.stringify({
    file: "first.mp4", start: 0, end: 10, hook: "Look again", title: "First", burned: null, hookPosition: 0.08, broll: true,
  })).digest("hex");
  const savedFirst = status(run, "01-first");
  const savedSecond = status(run, "02-second");
  assert.equal(savedFirst.hash, hash);
  fs.writeFileSync(path.join(first, "keep.txt"), "untouched");
  fs.writeFileSync(path.join(second, "stale.txt"), "from earlier edit");
  await render(run, deps);
  assert.deepEqual(calls, ["first.mp4", "second.mp4"]);
  assert.deepEqual(status(run, "02-second"), savedSecond);
  picks[1].hook = "Ask a different question";
  fs.writeFileSync(path.join(run.dir, "picks.json"), JSON.stringify({ picks }));
  await render(run, deps);
  assert.deepEqual(calls, ["first.mp4", "second.mp4", "second.mp4"]);
  assert.deepEqual(status(run, "01-first"), savedFirst);
  assert.notEqual(status(run, "02-second").hash, savedSecond.hash);
  assert.equal(fs.readFileSync(path.join(first, "keep.txt"), "utf8"), "untouched");
  fs.unlinkSync(path.join(second, "final.mp4"));
  await render(run, deps);
  assert.deepEqual(calls, ["first.mp4", "second.mp4", "second.mp4", "second.mp4"]);
});

test("render writes queued, rendering and terminal job states with the same hash", async (t) => {
  const run = fixture(t, [
    { file: "first.mp4", title: "First", hook: "Look again", burned: false },
    { file: "second.mp4", title: "Second", hook: "Ask again", burned: true },
  ]);
  const keys = ["01-first", "02-second"];
  const seen = [];
  const times = Array.from({ length: 4 }, (_, i) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)));
  let reads = 0;
  await render(run, {
    now: () => {
      const snapshot = status(run, keys[Math.floor(reads / 2)]);
      assert.equal(snapshot.state, reads % 2 === 0 ? "queued" : "rendering");
      assert.equal(snapshot.finishedAt, null);
      assert.equal(snapshot.error, null);
      if (reads % 2 === 0) assert.equal(snapshot.startedAt, null);
      seen.push(snapshot.hash);
      return times[reads++];
    },
    exec: async (_cmd, args) => {
      if (path.basename(args[2]) === "first.mp4") {
        assert.equal(status(run, keys[0]).state, "rendering");
        assert.equal(status(run, keys[1]).state, "queued");
        fakeEditOutput(args);
      } else {
        assert.equal(status(run, keys[0]).state, "done");
        assert.equal(status(run, keys[1]).state, "rendering");
        return { code: 2 };
      }
    },
  });
  assert.equal(reads, 4);
  for (const [i, key] of keys.entries()) {
    assert.match(seen[i * 2], /^[0-9a-f]{40}$/);
    assert.equal(seen[i * 2], seen[i * 2 + 1]);
    assert.deepEqual(status(run, key), {
      state: i === 0 ? "done" : "failed", hash: seen[i * 2],
      startedAt: times[i * 2].toISOString(), finishedAt: times[i * 2 + 1].toISOString(),
      error: i === 0 ? null : "Edit exited with 2",
    });
  }
});

test("forced render clears its work files without following their links", async (t) => {
  const run = fixture(t, [{ file: "first.mp4", title: "First", hook: "Look again" }]);
  const deps = { exec: async (_cmd, args) => { fakeEditOutput(args); } };
  await render(run, deps);
  const out = path.join(run.dir, "work", "01-first");
  const keeper = path.join(run.dir, "keeper.txt");
  fs.writeFileSync(keeper, "keep this");
  fs.symlinkSync(keeper, path.join(out, "old.txt"));
  await render(run, { ...deps, only: 1 });
  assert.equal(fs.existsSync(path.join(out, "old.txt")), false);
  assert.equal(fs.readFileSync(keeper, "utf8"), "keep this");
  await assert.rejects(render(run, { ...deps, only: 2 }), /no reel with that number/);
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
  await assert.rejects(render(run, { only: 2, exec: async () => ({ code: 2 }) }), /No reels rendered/);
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

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkHook, pick } from "../src/content-test/pick.mjs";

test("hook numbers have to occur as whole numbers in the transcript", () => {
  assert.deepEqual(checkHook("I made 50 *calls*", "I made 500 calls"), ["number not in transcript"]);
  assert.deepEqual(checkHook("I made 50 *calls*", "I made 50 calls"), []);
});

test("a hook requires one accented word, with no invented capitalized names or dashes", () => {
  assert.deepEqual(checkHook("My first business", "my first business"), ["accent count must be one"]);
  assert.deepEqual(checkHook("My *first* *business*", "my first business"), ["accent count must be one"]);
  assert.deepEqual(checkHook("My *first business*", "my first business"), ["accent count must be one"]);
  assert.deepEqual(checkHook("My *first* business", "my first business"), []);
  assert.deepEqual(checkHook("Alice told *me*", "A friend told me"), ["capitalized name not in transcript"]);
  assert.deepEqual(checkHook("I asked *Alice*", "I asked Alice"), []);
  assert.deepEqual(checkHook("My *first* choice—ever", "my first choice ever"), ["dash present"]);
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "content-test-pick-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "_source"));
  fs.mkdirSync(path.join(dir, "transcripts"));
  const write = (name, data) => fs.writeFileSync(path.join(dir, name), data);
  const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  const add = (file, text, start) => {
    write(`_source/${file}`, "source video");
    write(`transcripts/${path.parse(file).name}.json`, JSON.stringify({ engine: "test", words: [
      { word: text, start, end: start + 0.4 },
    ] }));
  };
  return { dir, write, read, add };
}

test("pick ranks whole clips and planned windows, retries bad hooks together and cuts only selected windows", async (t) => {
  const { dir, write, read, add } = fixture(t);
  const runtime = path.join(dir, "runtime");
  add("short.mov", "I took the first step", 1);
  add("long.mov", "My first business felt uncertain", 42);
  write("detect.json", JSON.stringify({ clips: { short: { burned: false }, long: { burned: true } } }));
  write("voice.md", "Sound like a kind neighbor.");
  write("client-voice.md", "A different style.");
  write("recent-posts.txt", "Morning habits already covered.");
  let plans = 0, cuts = 0, asks = 0;
  const run = { dir, config: { count: 2 }, env: { REEL_RUNTIME: runtime, REEL_CAPTION_VOICE: "client-voice.md" } };
  const deps = {
    probe: async (file) => ({ duration: path.basename(file) === "short.mov" ? 120 : 210 }),
    run: async (command, args, { cwd, env }) => {
      assert.equal(cwd, dir);
      if (command === process.execPath) {
        plans++;
        assert.match(args[0], /bin\/reel\.mjs$/);
        assert.deepEqual(args.slice(1, 4), ["clips", path.join(dir, "_source", "long.mov"), "--plan-only"]);
        const planDir = args[args.indexOf("--out") + 1];
        assert.ok(planDir.startsWith(`${dir}${path.sep}`));
        assert.equal(env.REEL_CAPTION_VOICE, path.join(dir, "voice.md"));
        assert.deepEqual(read(path.relative(dir, path.join(planDir, "words.json"))).words, [
          { text: "My first business felt uncertain", start: 42, end: 42.4 },
        ]);
        fs.writeFileSync(path.join(planDir, "clips.json"), JSON.stringify({ clips: [
          { start: 38, end: 79 }, { start: 41, end: 91 },
        ] }));
        return {};
      }
      cuts++;
      assert.equal(asks % 2, 0, "cut only after ranking and revising");
      assert.equal(command, path.join(runtime, "bin", "ffmpeg"));
      assert.equal(args[args.indexOf("-ss") + 1], "41");
      assert.equal(args[args.indexOf("-t") + 1], "50");
      assert.equal(path.basename(args.at(-1)), "long-c02.mp4");
      fs.writeFileSync(args.at(-1), "cut video");
      return {};
    },
    claudeText: async (prompt) => {
      if (++asks % 2) {
        assert.match(prompt, /Choose 2 distinct candidates/);
        assert.match(prompt, /Sound like a kind neighbor/);
        assert.doesNotMatch(prompt, /A different style/);
        assert.match(prompt, /Morning habits already covered/);
        assert.match(prompt, /long-c01\.mp4/);
        assert.match(prompt, /My first business felt uncertain/);
        return `\`\`\`json\n${JSON.stringify([
          { n: 1, file: "long-c02.mp4", start: 41, end: 91, title: "First/Business—Story", hook: "My first business", why: "A personal story" },
          { n: 2, file: "short.mov", start: 0, end: 120, title: "First step", hook: "I took *99* steps", why: "A clear lesson" },
        ])}\n\`\`\``;
      }
      assert.match(prompt, /accent count must be one/);
      assert.match(prompt, /number not in transcript/);
      return JSON.stringify([{ n: 1, hook: "My *first* business" }, { n: 2, hook: "I took 99 steps" }]);
    },
  };
  const picked = await pick(run, deps);
  assert.equal(plans, 1);
  assert.equal(asks, 2);
  assert.equal(cuts, 1);
  assert.deepEqual(read("picks.json"), picked);
  assert.deepEqual(picked.picks, [
    { n: 1, file: "long-c02.mp4", start: 41, end: 91, title: "First Business Story", hook: "My *first* business", why: "A personal story", burned: true, problems: [] },
    { n: 2, file: "short.mov", start: 0, end: 120, title: "First step", hook: "I took steps", why: "A clear lesson", burned: false, problems: ["number not in transcript", "accent count must be one"] },
  ]);
  assert.equal(fs.readFileSync(path.join(dir, "_source", "long-c02.mp4"), "utf8"), "cut video");
  assert.ok(!fs.existsSync(path.join(dir, "_source", "long-c01.mp4")));
  assert.deepEqual(read("transcripts/long-c02.json"), { derivedFrom: "long.mov", words: [{ text: "My first business felt uncertain", start: 1, end: 1.4 }] });
  assert.deepEqual(await pick(run, deps), picked, "the materialized window is not a new raw candidate on rerun");
  assert.equal(plans, 2);
  assert.equal(asks, 4);
  assert.equal(cuts, 2);
});

test("pick uses the client voice and default count, with no reask for a valid hook", async (t) => {
  const { dir, write, add } = fixture(t);
  add("short.mp4", "I took the first step", 1);
  write("detect.json", '{"clips":{"short":{"burned":true}}}');
  write("client-voice.md", "Keep the speaker's warmth.");
  let asks = 0;
  const { picks } = await pick({ dir, config: {}, env: { REEL_CAPTION_VOICE: "client-voice.md" } }, {
    probe: async () => ({ duration: 30 }),
    run: async () => assert.fail("a short clip needs no planning or cutting"),
    claudeText: async (prompt) => {
      asks++;
      assert.match(prompt, /Choose 5 distinct candidates/);
      assert.match(prompt, /Keep the speaker's warmth/);
      return JSON.stringify([{ n: 1, file: "short.mp4", start: 0, end: 30, title: "First step", hook: "I took the *first* step", why: "A single idea" }]);
    },
  });
  assert.equal(asks, 1);
  assert.equal(picks[0].burned, true);
  assert.deepEqual(picks[0].problems, []);
});

test("checkHook flags a caption callout prefix, emoji and long hooks", async () => {
  const { checkHook } = await import("../src/content-test/pick.mjs");
  const said = "everybody gets knocked down and some stay down";
  assert.ok(checkHook("FINANCIAL ADVISORS: everybody gets *knocked* down 🥋", said).includes("hook starts with a callout prefix"));
  assert.ok(checkHook("Everybody gets *knocked* down 🥋", said).includes("hook has an emoji or hashtag"));
  assert.deepEqual(checkHook("Everybody gets *knocked* down", said), []);
});

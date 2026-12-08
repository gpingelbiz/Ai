import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { applyEdits } from "../src/content-test/edits.mjs";
import { pickJobs } from "../src/content-test/render.mjs";

async function fixture(t, titles = ["Listen First", "Start Small", "Build Trust"]) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "content-test-edits-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = (...parts) => path.join(dir, ...parts);
  const read = (...parts) => fs.readFile(file(...parts), "utf8");
  const write = (parts, text) => fs.writeFile(file(...parts), text);
  const save = (parts, data) => write(parts, JSON.stringify(data));
  const load = async (...parts) => JSON.parse(await read(...parts));
  const picks = titles.map((title, i) => ({
    n: i + 1, title, file: `clip${i}.mov`, hook: "Listen *first*", why: "A practical habit", burned: false, problems: [],
  }));
  const captions = titles.map((title, i) => ({ n: i + 1, title, text: `Original caption ${i + 1}.`, problems: [] }));
  await Promise.all(["work", "captions", "transcripts"].map((name) => fs.mkdir(file(name))));
  await Promise.all([
    save(["picks.json"], { picks }), save(["captions.json"], { captions }),
    save(["brand.json"], { identity: { name: "Alex Rivera" }, colors: { accent: "#156778" } }),
    save(["settings.json"], { byline: "Studio Team" }),
    write(["REVIEW.html"], "Old review"), write(["captions", "Captions.html"], "Old captions"),
    write(["captions", "How the content system works.html"], "Old explainer"),
    write(["captions", "stale.txt"], "Old caption text"), write(["captions", "notes.md"], "Keep this"),
    ...picks.map(({ file: clip }, i) => {
      const line = i === 0 ? "Listen first and make five calls" : "Listen first and make 99 calls";
      const words = line.split(" ").map((word, j) => ({ word, start: j, end: j + 0.5 }));
      return save(["transcripts", `${path.parse(clip).name}.json`], i === 1 ? words : { words });
    }),
  ]);
  for (const [i, { key }] of pickJobs(dir).entries()) {
    await fs.mkdir(file("work", key));
    await Promise.all([
      write(["work", key, "final.mp4"], `Video ${i + 1}`),
      save(["work", key, "status.json"], { state: "done", hash: `hash${i + 1}` }),
      save(["work", key, "gate.json"], { verdict: i === 0 ? "HELD" : "PASS" }),
      write(["work", `${key}.log`], `Log ${i + 1}`),
      write(["captions", `${String(i + 1).padStart(2, "0")} ${titles[i]}.txt`], captions[i].text),
    ]);
  }
  const noProcess = () => assert.fail("Saving review edits must not run a process or call Claude");
  const deps = { exec: noProcess, run: noProcess, claude: noProcess, claudeText: noProcess, now: noProcess,
    env: { REEL_CONTENT_TEST_CONFIG: file("settings.json") }, home: dir };
  return { file, read, load, apply: (edits) => applyEdits(dir, edits, deps) };
}

test("reordering and renaming swaps occupied work folders and logs without losing renders", async (t) => {
  const { file, read, load, apply } = await fixture(t);
  const result = await apply({ order: [2, 1, 3], picks: [
    { n: 2, title: "Listen First", burned: true }, { n: 1, title: "Start Small", burned: null },
    { n: 3, title: "Earn Trust" },
  ] });
  assert.deepEqual(result.picks.map(({ n, file: clip, burned }) => [n, clip, burned]), [
    [1, "clip1.mov", true], [2, "clip0.mov", null], [3, "clip2.mov", false],
  ]);
  assert.deepEqual(result.captions.map(({ n, title, text }) => [n, title, text]), [
    [1, "Listen First", "Original caption 2."], [2, "Start Small", "Original caption 1."], [3, "Earn Trust", "Original caption 3."],
  ]);
  assert.deepEqual((await load("picks.json")).picks, result.picks);
  assert.deepEqual((await load("captions.json")).captions, result.captions);
  for (const [key, old] of [["01-listen-first", 2], ["02-start-small", 1], ["03-earn-trust", 3]]) {
    assert.equal(await read("work", key, "final.mp4"), `Video ${old}`);
    assert.deepEqual(await load("work", key, "status.json"), { state: "done", hash: `hash${old}` });
    assert.equal(await read("work", `${key}.log`), `Log ${old}`);
  }
  assert.deepEqual((await fs.readdir(file("work"))).sort(), [
    "01-listen-first", "01-listen-first.log", "02-start-small", "02-start-small.log", "03-earn-trust", "03-earn-trust.log",
  ]);
  assert.equal(await read("captions", "01 Listen First.txt"), result.captions[0].text);
  assert.equal(await read("captions", "03 Earn Trust.txt"), result.captions[2].text);
  assert.match(await read("REVIEW.html"), /<h2>Listen First<\/h2>[\s\S]*?<strong>Render gate<\/strong> PASS/);
});

test("dropping removes the pick, caption and old text files without inheriting the dropped reel's gate", async (t) => {
  const { file, read, load, apply } = await fixture(t, ["Listen First", "Listen First"]);
  const result = await apply({ order: [2], picks: [{ n: 1, drop: true }] });
  assert.deepEqual(result.picks.map(({ n, file: clip }) => [n, clip]), [[1, "clip1.mov"]]);
  assert.deepEqual((await load("captions.json")).captions.map(({ n, text }) => [n, text]), [[1, "Original caption 2."]]);
  const entries = await fs.readdir(file("captions"));
  assert.deepEqual(entries.filter((name) => name.endsWith(".txt")), ["01 Listen First.txt"]);
  assert.equal(await read("captions", "notes.md"), "Keep this");
  assert.equal(await read("captions", "01 Listen First.txt"), "Original caption 2.");
  assert.equal(await read("work", "01-listen-first", "final.mp4"), "Video 2");
  assert.match(await read("REVIEW.html"), /Render gate<\/strong> PASS/);
  assert.doesNotMatch(await read("REVIEW.html"), /HELD|Original caption 1/);
  assert.match(await read("captions", "Captions.html"), /Captions for the 1 Reel<\/h1>/);
  const saved = await read("picks.json");
  await assert.rejects(apply({ picks: [{ n: 1, drop: true }] }), /at least one reel/i);
  assert.equal(await read("picks.json"), saved);
});

test("blocking issues save the copy, follow the reel after reordering and clear when fixed", async (t) => {
  const { file, read, load, apply } = await fixture(t);
  const hook = "Coaches: make 99 calls 🧪 #Practice";
  const caption = "Make 99 calls and expect five reviews.";
  const saved = await apply({ picks: [{ n: 1, hook, caption, title: "99 Calls" }] });
  assert.deepEqual(saved.problems.filter(({ blocking }) => blocking).map(({ field, message }) => [field, message]), [
    ["hook", "Number not in transcript: 99"], ["hook", "accent count must be one"],
    ["hook", "hook starts with a callout prefix"], ["hook", "hook has an emoji or hashtag"],
    ["title", "Number not in transcript: 99"], ["caption", "Number not in transcript: 99"],
  ]);
  assert.equal(saved.picks[0].hook, hook);
  assert.equal(saved.captions[0].text, caption);
  assert.equal(await read("captions", "01 99 Calls.txt"), caption);
  assert.deepEqual((await load("picks.json")).problems, saved.problems);
  assert.match(await read("REVIEW.html"), /<li>Number not in transcript: 99<\/li>/);

  const reordered = await apply({ order: [2, 1, 3] });
  assert.deepEqual(reordered.problems, saved.problems.map((problem) => ({ ...problem, n: 2 })));
  const fixed = await apply({ picks: [{ n: 2, hook: "Listen *first*", caption: "Make 5 calls.", title: "Listen First" }] });
  assert.deepEqual(fixed.problems, []);
  assert.deepEqual((await load("picks.json")).problems, []);
  assert.equal(await read("captions", "02 Listen First.txt"), "Make 5 calls.");
  assert.ok(!(await fs.readdir(file("captions"))).includes("02 99 Calls.txt"));
  assert.doesNotMatch(await read("REVIEW.html"), /Number not in transcript/);
});

test("save cleans dashes and Yo and rebuilds review, captions and brand explainer without a process", async (t) => {
  const { file, read, apply } = await fixture(t);
  const { picks, captions, problems } = await apply({ picks: [{
    n: 1, title: "Yo, listen — first", hook: "Yo, listen — *first*", burned: true,
    caption: "Yo, listen — first. Follow-up helps.\n\nMake 5 calls.",
  }] });
  assert.equal(picks[0].title, "Listen, first");
  assert.equal(picks[0].hook, "Listen, *first*");
  assert.equal(picks[0].accentWord, "first");
  assert.equal(captions[0].text, "Listen, first. Follow up helps.\n\nMake 5 calls.");
  assert.equal(await read("captions", "01 Listen, first.txt"), captions[0].text);
  assert.ok(problems.some(({ message }) => message === 'Opens with "Yo"'));
  assert.ok(problems.some(({ message }) => message === "Dash punctuation"));
  assert.ok(problems.every(({ blocking }) => !blocking));
  const review = await read("REVIEW.html");
  assert.match(review, /Listen, <mark>\*first\*<\/mark>/);
  assert.match(review, /Yes\. Existing captions kept/);
  assert.match(review, /#156778/);
  const captionsDoc = await read("captions", "Captions.html");
  assert.ok(captionsDoc.includes(captions[0].text));
  const explainer = await read("captions", "How the content system works.html");
  assert.match(explainer, /For Alex Rivera/);
  assert.match(explainer, /Built and run by Studio Team/);
  assert.ok((await fs.readdir(file())).every((name) => !name.startsWith(".review-save-")));
});

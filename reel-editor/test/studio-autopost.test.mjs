import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { autoPostFolder, autoPostReminder, rawKey } from "../src/studio-autopost.mjs";
import { studioPaths, initStudio } from "../src/content-studio.mjs";
import { readItem, AUTO_POST_MARKER, CLIENT_REEL_NOTE } from "../src/publish-folder.mjs";

// Nothing here touches a real home folder, Desktop, LaunchAgents or Metricool: a temp home, a temp studio, and a
// notify stub in place of osascript.

function setup(t, autoPost = "draft") {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "autopost-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, "Content Studio");
  const paths = initStudio(root, { config: { client: "Test Client", autoPost, publish: { mode: "schedule" }, metricool: { brand: "Test", blogId: "123", networks: ["instagram"] } } });
  const done = path.join(home, "Reels", "done");
  fs.mkdirSync(done, { recursive: true });
  const notes = [];
  const env = { REEL_CLIENT_MODE: "1", REEL_STUDIO: root, HOME: home };
  const reel = (name, { video = "My reel.mp4", bytes = "finished reel" } = {}) => {
    const dir = path.join(done, name); fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, video), bytes);
    fs.writeFileSync(path.join(dir, "caption.txt"), "A safe caption.");
    fs.writeFileSync(path.join(dir, ".reel.json"), JSON.stringify({ isAiGenerated: false, preflight: "ok" }));
    return dir;
  };
  const raw = (name, bytes = "raw footage of one take") => { const file = path.join(home, "Reels", "raw", name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; };
  const run = (opts) => autoPostFolder({ env, notify: (title, message) => notes.push({ title, message }), ...opts });
  const status = () => fs.readFileSync(path.join(root, "STATUS.txt"), "utf8");
  return { home, root, paths, done, env, notes, reel, raw, run, status, publish: () => fs.readdirSync(paths.publish).filter((n) => !n.startsWith(".") && n !== "ledger") };
}

test("client mode with Drafts moves the whole reel folder into Publish with the auto post marker", (t) => {
  const f = setup(t), dir = f.reel("2026-12-11 Reel 1");
  const r = f.run({ folder: dir, raw: f.raw("take.mov"), mode: "reel" });
  assert.equal(r.moved.length, 1);
  assert.equal(fs.existsSync(dir), false);
  const dest = path.join(f.paths.publish, "2026-12-11 Reel 1");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dest, AUTO_POST_MARKER), "utf8")).mode, "draft");
  assert.ok(fs.existsSync(path.join(dest, "My reel.mp4")));
  assert.equal(f.notes.length, 1);
});

test("off, posting off, a missing studio and a non client run never move anything", (t) => {
  const f = setup(t, "off"), dir = f.reel("Reel 1"), raw = f.raw("a.mov");
  assert.match(f.run({ folder: dir, raw, mode: "reel" }).skipped[0].reason, /auto post is off/);
  const cfg = JSON.parse(fs.readFileSync(f.paths.config, "utf8"));
  fs.writeFileSync(f.paths.config, JSON.stringify({ ...cfg, autoPost: "on", publish: { mode: "off" } }));
  assert.match(f.run({ folder: dir, raw, mode: "reel" }).skipped[0].reason, /posting is off/);
  fs.writeFileSync(f.paths.config, JSON.stringify({ ...cfg, autoPost: "on" }));
  assert.match(f.run({ folder: dir, raw, mode: "reel", env: { ...f.env, REEL_CLIENT_MODE: "0" } }).skipped[0].reason, /not a client kit/);
  assert.match(f.run({ folder: dir, raw, mode: "vsl" }).skipped[0].reason, /does not move/);
  assert.match(f.run({ folder: dir, raw, mode: "reel", studio: path.join(f.home, "nowhere") }).skipped[0].reason, /no studio.json/);
  assert.ok(fs.existsSync(dir));
});

test("a second delivery of the same raw content, also after a rename, is not moved", (t) => {
  const f = setup(t), first = f.reel("Reel 1", { video: "First.mp4", bytes: "one" });
  assert.equal(f.run({ folder: first, raw: f.raw("take.mov"), mode: "reel" }).moved.length, 1);
  const again = f.reel("Reel 2", { video: "Second.mp4", bytes: "two, a re-render" });
  const renamed = f.raw("take renamed (copy).mov");
  const r = f.run({ folder: again, raw: renamed, mode: "reel" });
  assert.equal(r.moved.length, 0);
  assert.match(r.skipped[0].reason, /already moved once/);
  assert.ok(fs.existsSync(again), "the re-render stays on the Desktop for a manual drag");
  assert.equal(rawKey(renamed), rawKey(path.join(f.home, "Reels", "raw", "take.mov")));
});

test("an existing name and size in Publish, Scheduled, Not posted or Made blocks the move", (t) => {
  for (const where of [["Publish"], ["Publish", "Scheduled", "x"], ["Publish", "Not posted", "x"], ["Made"]]) {
    const f = setup(t), dir = f.reel("Reel 1", { video: "Same.mp4", bytes: "same bytes" });
    const there = path.join(f.root, ...where); fs.mkdirSync(there, { recursive: true });
    fs.writeFileSync(path.join(there, "Same.mp4"), "same bytes");
    const r = f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel" });
    assert.equal(r.moved.length, 0, where.join("/"));
    assert.match(r.skipped[0].reason, /already in Publish or Made/);
    assert.ok(fs.existsSync(dir));
  }
  // The same name with other bytes is a different video.
  const f = setup(t), dir = f.reel("Reel 1", { video: "Same.mp4", bytes: "new bytes here" });
  fs.writeFileSync(path.join(f.paths.publish, "Same.mp4"), "old");
  assert.equal(f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel" }).moved.length, 1);
});

test("a posting claim that names the video blocks the move", (t) => {
  const f = setup(t), dir = f.reel("Reel 1", { video: "Claimed.mp4" });
  const ledger = path.join(f.paths.publish, "ledger"); fs.mkdirSync(ledger, { recursive: true });
  const id = "a".repeat(32);
  fs.writeFileSync(path.join(ledger, `${id}.claim.json`), JSON.stringify({ id, owner: "run", entry: "Other", video: "Claimed.mp4", state: "awaiting-receipt" }));
  const r = f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel" });
  assert.equal(r.moved.length, 0);
  assert.match(r.skipped[0].reason, /claim/);
});

test("a clips folder becomes one Publish folder per clip, each with its own files", (t) => {
  const f = setup(t), dir = path.join(f.done, "2026-12-11 Clips 1"); fs.mkdirSync(dir);
  for (const k of [1, 2, 10]) {
    fs.writeFileSync(path.join(dir, `Clip ${k} - Hook ${k}.mp4`), `clip ${k}`);
    fs.writeFileSync(path.join(dir, `Clip ${k} - caption.txt`), `Caption ${k}`);
    fs.writeFileSync(path.join(dir, `.Clip ${k}.reel.json`), JSON.stringify({ preflight: "ok" }));
  }
  fs.writeFileSync(path.join(dir, "clips.txt"), "notes");
  const r = f.run({ folder: dir, raw: f.raw("long.mp4", "a long recording"), mode: "long" });
  assert.equal(r.moved.length, 3);
  assert.deepEqual(f.publish().sort(), ["2026-12-11 Clips 1 - Clip 1", "2026-12-11 Clips 1 - Clip 10", "2026-12-11 Clips 1 - Clip 2"]);
  const one = path.join(f.paths.publish, "2026-12-11 Clips 1 - Clip 1");
  assert.deepEqual(fs.readdirSync(one).sort(), [".Clip 1.reel.json", AUTO_POST_MARKER, "Clip 1 - Hook 1.mp4", "Clip 1 - caption.txt"].sort());
  assert.deepEqual(fs.readdirSync(dir), ["clips.txt"]);
  const item = readItem("2026-12-11 Clips 1 - Clip 10", { root: f.paths.publish, client: true, now: Date.now() + 3600e3 });
  assert.equal(item.draft, true);
  assert.match(item.why, /auto post/);
  // Delivering the same long recording again moves nothing.
  const again = path.join(f.done, "2026-12-11 Clips 2"); fs.mkdirSync(again);
  fs.writeFileSync(path.join(again, "Clip 1 - Hook 1.mp4"), "different render");
  assert.equal(f.run({ folder: again, raw: f.raw("long copy.mp4", "a long recording"), mode: "long" }).moved.length, 0);
});

test("a forced rename failure leaves the reel in place and writes a STATUS line", (t) => {
  const f = setup(t), dir = f.reel("Reel 1");
  const r = f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel", rename: () => { throw Object.assign(new Error("denied"), { code: "EPERM" }); } });
  assert.equal(r.failed.length, 1);
  assert.ok(fs.existsSync(path.join(dir, "My reel.mp4")));
  assert.equal(fs.existsSync(path.join(dir, AUTO_POST_MARKER)), false, "no marker is left behind");
  assert.equal(f.publish().length, 0);
  assert.match(f.status(), /Auto post could not move Reel 1\. Drag its folder into Publish yourself\./);
  assert.match(f.notes.at(-1).message, /Drag Reel 1 into Publish/);
  const status = JSON.parse(fs.readFileSync(path.join(f.paths.state, "status", "posting.json"), "utf8"));
  assert.equal(status.autopost.action, "Drag the reel folder into Publish.");
});

test("a forced rename failure on a clip puts every file back", (t) => {
  const f = setup(t), dir = path.join(f.done, "Clips 1"); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "Clip 1 - Hook.mp4"), "c"); fs.writeFileSync(path.join(dir, "Clip 1 - caption.txt"), "cap");
  let calls = 0;
  const rename = (a, b) => { if (++calls === 3) throw new Error("denied"); return fs.renameSync(a, b); };
  const r = f.run({ folder: dir, raw: f.raw("t.mov"), mode: "long", rename });
  assert.equal(r.failed.length, 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["Clip 1 - Hook.mp4", "Clip 1 - caption.txt"]);
  assert.deepEqual(fs.readdirSync(path.join(f.paths.publish, ".autopost-staging")), []);
});

test("another disk: the reel is copied into a hidden staging folder, then renamed into place", (t) => {
  const f = setup(t), dir = f.reel("Reel 1");
  const seen = [];
  const rename = (a, b) => { seen.push(a); if (a === dir) throw Object.assign(new Error("cross"), { code: "EXDEV" }); return fs.renameSync(a, b); };
  const r = f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel", rename });
  assert.equal(r.moved.length, 1);
  assert.equal(fs.existsSync(dir), false);
  assert.ok(seen.some((p) => p.includes(`${path.sep}.autopost-staging${path.sep}`)), "the second rename starts from the staging folder");
  assert.ok(fs.existsSync(path.join(f.paths.publish, "Reel 1", AUTO_POST_MARKER)));
});

test("the queued STATUS line is not needs-action, in Drafts or On", (t) => {
  for (const mode of ["draft", "on"]) {
    const f = setup(t, mode);
    f.run({ folder: f.reel("Reel 1"), raw: f.raw("t.mov"), mode: "reel" });
    assert.match(f.status(), /autopost: Queued for Metricool: Reel 1\./);
    const status = JSON.parse(fs.readFileSync(path.join(f.paths.state, "status", "posting.json"), "utf8"));
    assert.equal(status.autopost.action, "All good");
    // A clean reel in On says nothing about drafts; in Drafts it says it will be saved as one.
    if (mode === "on") assert.doesNotMatch(status.autopost.message, /draft|check|wait|fail|needs|held|hold/i);
    else assert.match(status.autopost.message, /will be saved as a draft for you to look at/);
  }
});

test("a CLIENT REEL folder and a #hold clip never move", (t) => {
  const f = setup(t), noted = f.reel("Reel 1");
  fs.writeFileSync(path.join(noted, CLIENT_REEL_NOTE), "Greg is still working on this one.");
  assert.match(f.run({ folder: noted, raw: f.raw("t.mov"), mode: "reel" }).skipped[0].reason, /not to post/);
  const held = f.reel("Reel 2", { video: "Other.mp4", bytes: "other" });
  assert.match(f.run({ folder: held, raw: f.raw("take #hold.mov"), mode: "reel" }).skipped[0].reason, /#hold/);
  assert.ok(fs.existsSync(noted) && fs.existsSync(held));
  assert.equal(f.publish().length, 0);
});

test("a folder already inside the studio (the old Raw Reels path) is left alone", (t) => {
  const f = setup(t), dir = path.join(f.paths.rawReels, "Reel 1"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "a.mp4"), "x");
  assert.match(f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel" }).skipped[0].reason, /already in the studio/);
});

test("day 14 of Drafts adds a reminder line, once a day, and never switches the setting", (t) => {
  const f = setup(t), first = f.reel("Reel 1");
  const day0 = new Date("2026-12-01T12:00:00Z");
  f.run({ folder: first, raw: f.raw("a.mov"), mode: "reel", now: day0 });
  assert.doesNotMatch(f.status(), /14 days/);
  const config = JSON.parse(fs.readFileSync(f.paths.config, "utf8"));
  assert.equal(autoPostReminder(f.paths, config, new Date("2026-12-14T12:00:00Z")), false);
  assert.equal(autoPostReminder(f.paths, config, new Date("2026-12-15T12:00:01Z")), true);
  assert.match(f.status(), /Auto post has sent Drafts for 14 days\. When you like what you see, choose On/);
  assert.equal(autoPostReminder(f.paths, config, new Date("2026-12-15T18:00:00Z")), false);
  assert.equal(autoPostReminder(f.paths, config, new Date("2026-12-16T13:00:00Z")), true);
  assert.equal(autoPostReminder(f.paths, { ...config, autoPost: "on" }, new Date("2027-01-30T00:00:00Z")), false);
  assert.equal(JSON.parse(fs.readFileSync(f.paths.config, "utf8")).autoPost, "draft");
});

const setConfig = (f, change) => fs.writeFileSync(f.paths.config, JSON.stringify({ ...JSON.parse(fs.readFileSync(f.paths.config, "utf8")), ...change }));
const lastStatus = (f, job) => JSON.parse(fs.readFileSync(path.join(f.paths.state, "status", "posting.json"), "utf8"))[job];

test("without a Metricool brand nothing moves; one status line and one notification say to finish setup", (t) => {
  const f = setup(t), dir = f.reel("Reel 1");
  setConfig(f, { metricool: { brand: "", blogId: "", networks: ["instagram"] } });
  const r = f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel" });
  assert.equal(r.moved.length, 0);
  assert.ok(fs.existsSync(dir));
  assert.equal(f.publish().length, 0);
  assert.equal(f.notes.length, 1);
  assert.match(f.notes[0].message, /Auto post is waiting for Metricool setup\. Open the setup page to finish it\./);
  assert.match(f.status(), /Auto post is waiting for Metricool setup/);
  assert.equal(fs.existsSync(path.join(f.paths.state, "autopost")), false, "no ledger is written, so the reel moves once setup is done");
  setConfig(f, { metricool: { brand: "T", blogId: "9", networks: ["instagram"] } });
  assert.equal(f.run({ folder: dir, raw: f.raw("t.mov"), mode: "reel" }).moved.length, 1);
});

test("every skip except #hold and the CLIENT REEL note tells the client in plain words", (t) => {
  // already sent once
  let f = setup(t);
  f.run({ folder: f.reel("Reel 1", { bytes: "one" }), raw: f.raw("t.mov"), mode: "reel" });
  f.notes.length = 0;
  const again = f.reel("Reel 2", { video: "Other.mp4", bytes: "two" });
  f.run({ folder: again, raw: f.raw("t copy.mov"), mode: "reel" });
  assert.equal(f.notes.length, 1);
  assert.match(f.notes[0].message, /already sent once, so it stayed on your Desktop\. Drag it into Publish if you want it posted again\./);
  assert.match(f.status(), /already sent once/);
  assert.doesNotMatch(f.notes[0].message, /\bYo\b| - /);
  // same video already in Publish
  f = setup(t);
  fs.writeFileSync(path.join(f.paths.publish, "Same.mp4"), "same");
  f.run({ folder: f.reel("Reel 1", { video: "Same.mp4", bytes: "same" }), raw: f.raw("t.mov"), mode: "reel" });
  assert.match(f.notes[0].message, /already in Publish or Made, so it stayed on your Desktop/);
  // a claim
  f = setup(t);
  const ledger = path.join(f.paths.publish, "ledger"); fs.mkdirSync(ledger, { recursive: true });
  const id = "b".repeat(32);
  fs.writeFileSync(path.join(ledger, `${id}.claim.json`), JSON.stringify({ id, owner: "run", entry: "Other", video: "My reel.mp4", state: "awaiting-receipt" }));
  f.run({ folder: f.reel("Reel 1"), raw: f.raw("t.mov"), mode: "reel" });
  assert.match(f.notes[0].message, /being posted right now/);
  // intended skips stay quiet
  f = setup(t);
  f.run({ folder: f.reel("Reel 1"), raw: f.raw("take #hold.mov"), mode: "reel" });
  assert.equal(f.notes.length, 0);
});

test("a move left in 'moving' for more than ten minutes gets its own line; a fresh one does not", (t) => {
  const f = setup(t), dir = f.reel("Reel 1"), raw = f.raw("t.mov");
  const ledger = path.join(f.paths.state, "autopost"); fs.mkdirSync(ledger, { recursive: true });
  const file = path.join(ledger, `${rawKey(raw)}.json`);
  fs.writeFileSync(file, JSON.stringify({ state: "moving" }));
  const old = new Date(Date.now() - 30 * 60000); fs.utimesSync(file, old, old);
  const r = f.run({ folder: dir, raw, mode: "reel" });
  assert.equal(r.moved.length, 0);
  assert.match(f.notes[0].message, /stopped part way through this reel.*Drag it into Publish yourself\./);
  assert.match(f.status(), /stopped part way/);
  fs.writeFileSync(file, JSON.stringify({ state: "failed" })); f.notes.length = 0;
  f.run({ folder: dir, raw, mode: "reel" });
  assert.match(f.notes[0].message, /could not move this reel last time/);
});

test("a held, check failed or text check hold reel is described as a draft, even in On", (t) => {
  const f = setup(t, "on");
  const clean = f.reel("Reel 1", { video: "Clean.mp4", bytes: "clean" });
  f.run({ folder: clean, raw: f.raw("a.mov", "raw a"), mode: "reel" });
  assert.match(f.notes.at(-1).message, /Reel 1 goes out on its own\./);
  assert.doesNotMatch(f.status(), /draft/);
  const failed = f.reel("Reel 2", { video: "CHECK FAILED - Bad.mp4", bytes: "bad" });
  f.run({ folder: failed, raw: f.raw("b.mov", "raw b"), mode: "reel" });
  assert.match(f.notes.at(-1).message, /Reel 2 will be saved as a draft for you to look at\./);
  assert.doesNotMatch(f.notes.at(-1).message, /on its own/);
  assert.match(f.status(), /Reel 2 will be saved as a draft/);
  assert.equal(lastStatus(f, "autopost").action, "All good");
  const held = f.reel("Reel 3", { video: "Held.mp4", bytes: "held" });
  fs.writeFileSync(path.join(held, ".reel.json"), JSON.stringify({ preflight: "ok", textcheck: { verdict: "hold", notes: ["gate-air: a pause"] } }));
  fs.writeFileSync(path.join(held, "Why it's held.txt"), "a long pause");
  f.run({ folder: held, raw: f.raw("c.mov", "raw c"), mode: "reel" });
  assert.match(f.notes.at(-1).message, /Reel 3 will be saved as a draft/);
});

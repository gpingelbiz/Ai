import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
// The delivered-reels lookup must never read the real ~/Desktop/Reels (an iCloud folder can stall the whole run):
// point it at an empty folder before the module reads REEL_WATCH_DONE.
process.env.REEL_WATCH_DONE = fs.mkdtempSync(path.join(os.tmpdir(), "reel-desk-"));
const { parseCaption, postText, readItem, scan, fileItem, pickSlot, coverMilliseconds, bannedInCaption, trialReel, publicReel, wantsTrialCopy, reelProviders, tiktokData } = await import("../src/publish-folder.mjs");
const { buildPost } = await import("../scripts/publish.mjs");

const CAPTION_TXT = `HOOK
Post copy from what is winning on Sandcastles (2026-10-22).

CAPTION
Your business can only go as fast as your weakest link.
Figure out your biggest constraint and only focus on that.

HASHTAGS
#businessowner #scalingabusiness #smallbusiness

HOOK TEXT (on screen, first 3 seconds) - pick one
1. I paid Hormozi a ton for this

NO CTA.
`;

test("caption: the CAPTION and HASHTAGS sections of the editor's caption.txt, or a plain file as it is", () => {
  const c = parseCaption(CAPTION_TXT);
  assert.equal(c.caption, "Your business can only go as fast as your weakest link.\nFigure out your biggest constraint and only focus on that.");
  assert.deepEqual(c.hashtags, ["#businessowner", "#scalingabusiness", "#smallbusiness"]);
  assert.equal(postText(c), `${c.caption}\n\n#businessowner #scalingabusiness #smallbusiness`);
  assert.equal(parseCaption("Own the number.\n\nThen fix it. #sales").caption, "Own the number.\n\nThen fix it. #sales");
  assert.equal(parseCaption("").source, "none");
});

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), "reel-publish-")); }
const old = (f) => { const t = new Date(Date.now() - 3600e3); fs.utimesSync(f, t, t); };

test("publish post takes the scored cover time from plan.json", () => {
  const work = tmp();
  fs.writeFileSync(path.join(work, "plan.json"), JSON.stringify({ name: "t", hook: { text: "Own it", start: 0 }, cover: { frameTimeMs: 1733 }, broll: [] }));
  assert.equal(buildPost(work).coverMs, 1733);
  assert.equal(coverMilliseconds({ coverMs: 1733.4 }), 1733);
});

test("publish post: the AI label follows the B-roll's source and the AI voice", () => {
  const work = tmp(), post = (plan) => { fs.writeFileSync(path.join(work, "plan.json"), JSON.stringify({ name: "t", hook: { text: "Own it" }, broll: [], ...plan })); return buildPost(work); };
  assert.equal(post({ broll: [{ source: "pixabay", licence: { provider: "pixabay" } }] }).isAiGenerated, false, "stock B-roll is real footage");
  assert.equal(post({ broll: [{ source: "own" }] }).isAiGenerated, false, "the owner's own clips are real footage");
  assert.equal(post({ broll: [{ stillSource: "codex" }] }).isAiGenerated, true);
  const voice = post({ aiVoice: true });
  assert.equal(voice.isAiGenerated, true, "an AI voice earns the label");
  assert.match(voice.aiNote, /AI voice/);
});

test("items: a reel folder, a loose video with its caption, the check-note gate, and a file still copying", () => {
  const root = tmp();
  const a = path.join(root, "2026-10-22 Reel 8 with Runway");
  fs.mkdirSync(a);
  for (const f of ["I paid Hormozi.mp4", "B-roll 1.mp4"]) { fs.writeFileSync(path.join(a, f), "x"); old(path.join(a, f)); }
  fs.writeFileSync(path.join(a, "caption.txt"), CAPTION_TXT);
  const ia = readItem(path.basename(a), { root });
  assert.equal(path.basename(ia.video), "I paid Hormozi.mp4", "the reel, not a b-roll clip");
  assert.equal(ia.isAiGenerated, true, "b-roll files mean the AI label");
  assert.equal(ia.draft, false);
  fs.writeFileSync(path.join(a, "check this reel.txt"), "Preflight: FAILED\n\nFAIL  loudness -20 LUFS\n");
  assert.equal(readItem(path.basename(a), { root }).draft, true, "a failed check posts as a draft");
  fs.writeFileSync(path.join(a, "check this reel.txt"), "Preflight: check these\n\nwarn  Claude saw at 0:01 (collision): caption on the shirt\n");
  fs.writeFileSync(path.join(a, ".reel.json"), JSON.stringify({ isAiGenerated: true, preflight: "warn", obvious: "caption on the shirt" }));
  const noted = readItem(path.basename(a), { root });
  assert.equal(noted.draft, false, "a reviewer note alone does not hold a dropped reel back");
  assert.deepEqual(noted.notes, ["caption on the shirt"]);
  fs.writeFileSync(path.join(root, "quick.mp4"), "x"); old(path.join(root, "quick.mp4"));
  fs.writeFileSync(path.join(root, "quick.txt"), "Plain caption.");
  const ib = readItem("quick.mp4", { root });
  assert.equal(ib.text, "Plain caption.");
  assert.equal(ib.isAiGenerated, false);
  fs.writeFileSync(path.join(root, "copying.mp4"), "x");
  assert.equal(readItem("copying.mp4", { root }).waiting, true);
  assert.equal(readItem("nocap.mp4", { root }), null);
  fs.writeFileSync(path.join(root, "nocap.mp4"), "x"); old(path.join(root, "nocap.mp4"));
  assert.equal(readItem("nocap.mp4", { root }).draft, true, "no caption: a draft, never a captionless post");
  assert.ok(scan({ root }).length >= 4);
});

test("publish gate: a textcheck hold always makes the reel a draft and carries its note", () => {
  const root = tmp(), folder = path.join(root, "Reel text hold");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "held.mp4"), "x"); old(path.join(folder, "held.mp4"));
  fs.writeFileSync(path.join(folder, "caption.txt"), "A safe caption.");
  fs.writeFileSync(path.join(folder, "textcheck.json"), JSON.stringify({ verdict: "hold", notes: ["text-face at 1.20s: hook overlaps a face"] }));
  const item = readItem(path.basename(folder), { root });
  assert.equal(item.draft, true);
  assert.match(item.why, /text check is on hold.*text-face/);
  fs.writeFileSync(path.join(folder, "textcheck.json"), "not json");
  assert.match(readItem(path.basename(folder), { root }).why, /textcheck\.json could not be read/);
});

test("trial detection accepts caption/meta flags, #trial names and a Trial publish subfolder", () => {
  assert.equal(trialReel({ captionRaw: "trial: true", root: "/tmp", video: "/tmp/a.mp4" }), true);
  assert.equal(trialReel({ meta: { trial: true }, root: "/tmp", video: "/tmp/a.mp4" }), true);
  assert.equal(trialReel({ entry: "A #trial reel", root: "/tmp", video: "/tmp/a.mp4" }), true);
  assert.equal(trialReel({ entry: "ordinary", root: "/tmp", video: "/tmp/a.mp4" }), false);
  const root = tmp(), folder = path.join(root, "Trial", "Reel 4");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "test.mp4"), "x"); old(path.join(folder, "test.mp4"));
  fs.writeFileSync(path.join(folder, "caption.txt"), "Test this look.");
  const item = scan({ root }).find((candidate) => candidate.video);
  assert.equal(item.trial, true);
  assert.equal(item.instagramType, "TRIAL_REEL");
  assert.equal(item.entry, path.join("Trial", "Reel 4"));
});

test("filing: a reel folder moves to Scheduled with a receipt; one clip leaves a Clips folder, the rest wait", () => {
  const root = tmp();
  const a = path.join(root, "Reel 1");
  fs.mkdirSync(a);
  fs.writeFileSync(path.join(a, "r.mp4"), "x"); old(path.join(a, "r.mp4"));
  fs.writeFileSync(path.join(a, "caption.txt"), "Cap.");
  const dest = fileItem(readItem("Reel 1", { root }), { status: "scheduled", receipt: "ok" });
  assert.ok(fs.existsSync(path.join(dest, "Scheduled.txt")) && !fs.existsSync(a));
  const c = path.join(root, "2026-10-22 Clips 1");
  fs.mkdirSync(c);
  for (const k of [1, 2]) {
    fs.writeFileSync(path.join(c, `Clip ${k} - hook ${k}.mp4`), "x"); old(path.join(c, `Clip ${k} - hook ${k}.mp4`));
    fs.writeFileSync(path.join(c, `Clip ${k} - caption.txt`), `Caption ${k}.`);
  }
  const first = readItem("2026-10-22 Clips 1", { root });
  assert.equal(first.text, "Caption 1.");
  fileItem(first, { status: "scheduled", receipt: "ok" });
  const second = readItem("2026-10-22 Clips 1", { root });
  assert.equal(second.text, "Caption 2.", "clip 2 is next");
  fileItem(second, { status: "failed", receipt: "no" });
  assert.ok(fs.existsSync(path.join(root, "Not posted")));
});

test("slot: one reel a day, today only with two hours to spare, best hour first", () => {
  const now = new Date("2026-10-22T17:30:00-07:00");
  assert.deepEqual(pickSlot({ now, bestByDay: { "2026-10-22": [18, 20], "2026-10-23": [9] } }), { day: "2026-10-22", hour: 20 });
  assert.deepEqual(pickSlot({ now, taken: ["2026-10-22"], bestByDay: { "2026-10-23": [9, 12] } }), { day: "2026-10-23", hour: 9 });
  assert.deepEqual(pickSlot({ now, taken: ["2026-10-22", "2026-10-23"] }), { day: "2026-10-24", hour: 18 });
  // Never within two hours of another post that day: the 10 AM carousel pushes the reel to noon.
  assert.deepEqual(pickSlot({ now, taken: ["2026-10-22"], bestByDay: { "2026-10-23": [10, 11, 12] }, busy: { "2026-10-23": [10, 18] } }), { day: "2026-10-23", hour: 12 });
  // No best hour is clear: the clear hour nearest the best one.
  assert.deepEqual(pickSlot({ now, taken: ["2026-10-22"], bestByDay: { "2026-10-23": [10, 11] }, busy: { "2026-10-23": [9, 11, 18] } }), { day: "2026-10-23", hour: 13 });
});

test("a clip dragged in on its own takes its caption from the delivered Clips folder it came from", () => {
  const desk = tmp(), root = tmp();
  const clips = path.join(desk, "2026-10-22 Clips 2");
  fs.mkdirSync(clips);
  fs.writeFileSync(path.join(clips, "Clip 3 - Then we talk.mp4"), "video-bytes");
  fs.writeFileSync(path.join(clips, "Clip 3 - caption.txt"), "CAPTION\nThen we talk.\n\nHASHTAGS\n#sales\n");
  fs.writeFileSync(path.join(root, "Clip 3 - Then we talk.mp4"), "video-bytes"); old(path.join(root, "Clip 3 - Then we talk.mp4"));
  const it = readItem("Clip 3 - Then we talk.mp4", { root, sourceRoots: [desk] });
  assert.equal(it.text, "Then we talk.\n\n#sales");
  assert.equal(it.draft, false);
  fs.writeFileSync(path.join(root, "Other.mp4"), "different"); old(path.join(root, "Other.mp4"));
  assert.equal(readItem("Other.mp4", { root, sourceRoots: [desk] }).why, "there is no caption");
});

test("caption rules: Ghost P&L, the GHOST keyword and any mention of his wife are policy hits, but a reel still posts with a warning", () => {
  assert.equal(bannedInCaption("Your Ghost P&L is bigger than your real one."), "it mentions the Ghost P&L");
  assert.equal(bannedInCaption("ghost pnl"), "it mentions the Ghost P&L");
  assert.equal(bannedInCaption("Comment GHOST and I'll send it."), "it mentions the Ghost P&L");
  assert.equal(bannedInCaption("My wife sent me the photo."), "it mentions his wife");
  assert.equal(bannedInCaption("Maria and the kids at the park."), "it mentions his wife");
  assert.equal(bannedInCaption("He said yes, then ghosted me. Your wife needs to see this."), "", "a prospect ghosting or someone else's wife is fine");
  assert.equal(bannedInCaption("Never send the PDF and hope."), "");
  assert.equal(bannedInCaption("This is the Closer Line most owners miss."), "it uses a retired v9 framework name");
  assert.equal(bannedInCaption("Which of the Five Rooms is on fire?"), "it uses a retired v9 framework name");
  assert.equal(bannedInCaption("Comment FREEDOM and I'll send it."), "it asks for a retired keyword (GHOST, SCALE, LEAKS or FREEDOM)");
  assert.equal(bannedInCaption('DM me "SCALE" to start.'), "it asks for a retired keyword (GHOST, SCALE, LEAKS or FREEDOM)");
  assert.equal(bannedInCaption("Grow the offer before you scale the ads. Freedom is the point."), "", "plain scale and freedom are fine");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "reel-gate-"));
  fs.writeFileSync(path.join(root, "banned.mp4"), "x"); fs.writeFileSync(path.join(root, "banned.txt"), "Comment GHOST for the map.");
  const old = (f) => { const d = new Date(Date.now() - 600000); fs.utimesSync(f, d, d); };
  old(path.join(root, "banned.mp4")); old(path.join(root, "banned.txt"));
  const it = readItem("banned.mp4", { root });
  assert.equal(it.draft, false);
  assert.equal(it.why, "");
  // "Comment GHOST" also asks for a retired keyword: every rule the caption breaks rides along in the warning.
  assert.equal(it.warning, "it mentions the Ghost P&L; it asks for a retired keyword (GHOST, SCALE, LEAKS or FREEDOM)");
  assert.equal(it.trialCopy, true);
});

test("a failed preflight still drafts the reel, and its income-claim caption rides along as a warning, not the reason", () => {
  const root = tmp();
  const folder = path.join(root, "Income reel 1");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "r.mp4"), "x"); old(path.join(folder, "r.mp4"));
  fs.writeFileSync(path.join(folder, "caption.txt"), "She made $40,000 last month.");
  fs.writeFileSync(path.join(folder, ".reel.json"), JSON.stringify({ preflight: "fail" }));
  const item = readItem("Income reel 1", { root });
  assert.equal(item.draft, true);
  assert.equal(item.why, "its preflight failed");
  assert.match(item.warning, /income claim/);
  assert.equal(item.trialCopy, false);
});

test("every reel gets a separate trial copy, except drafts, reels already marked #trial, and #public / #notrial", () => {
  assert.equal(wantsTrialCopy({}), true);
  assert.equal(wantsTrialCopy({ draft: true }), false);
  assert.equal(wantsTrialCopy({ trial: true }), false);
  assert.equal(wantsTrialCopy({ skip: true }), false);
  assert.equal(publicReel({ entry: "Reel 3 #public" }), true);
  assert.equal(publicReel({ meta: { trial: false } }), true);
  assert.equal(publicReel({ entry: "Reel 3" }), false);
  const root = tmp();
  for (const name of ["Reel 9", "Reel 10 #notrial", "Reel 11 #trial"]) {
    const folder = path.join(root, name);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "r.mp4"), "x"); old(path.join(folder, "r.mp4"));
    fs.writeFileSync(path.join(folder, "caption.txt"), "Cap.");
  }
  const got = Object.fromEntries(scan({ root }).filter((i) => i.video).map((i) => [i.entry, [i.instagramType, i.trialCopy]]));
  assert.deepEqual(got["Reel 9"], ["REEL", true], "a regular reel plus its trial copy");
  assert.deepEqual(got["Reel 10 #notrial"], ["REEL", false]);
  assert.deepEqual(got["Reel 11 #trial"], ["TRIAL_REEL", false], "already a trial: no second copy");
});

test("slot: a trial copy lands on its reel's day, 2 h from the reel, or later", () => {
  const now = new Date("2026-11-02T07:00:00-07:00");
  assert.deepEqual(pickSlot({ now, notBefore: "2026-11-03", busy: { "2026-11-03": [12] }, bestByDay: { "2026-11-03": [12, 13, 18] } }), { day: "2026-11-03", hour: 18 });
  assert.deepEqual(pickSlot({ now, notBefore: "2026-11-03", busy: { "2026-11-03": [8, 10, 12, 14, 16, 18, 20] }, bestByDay: { "2026-11-04": [9] } }), { day: "2026-11-04", hour: 9 });
});

test("reels also go to TikTok unless marked #igonly or the caption is too long; AI b-roll sets TikTok's AI label", () => {
  assert.deepEqual(reelProviders({ text: "Short.", crossPost: ["tiktok"] }), ["instagram", "tiktok"]);
  assert.deepEqual(reelProviders({ text: "Short.", names: ["Reel 2 #igonly"], crossPost: ["tiktok"] }), ["instagram"]);
  assert.deepEqual(reelProviders({ text: "x".repeat(2201), crossPost: ["tiktok"] }), ["instagram"]);
  assert.deepEqual(reelProviders({ text: "Short.", crossPost: [] }), ["instagram"]);
  assert.deepEqual(reelProviders({ text: "Short.", crossPost: ["tiktok", "linkedin"] }), ["instagram", "tiktok", "linkedin"], "Greg 2026-12-08: regular reels also go to LinkedIn");
  assert.deepEqual(reelProviders({ text: "Short.", names: ["Reel 2 #igonly"], crossPost: ["tiktok", "linkedin"] }), ["instagram"], "#igonly keeps LinkedIn off too");
  assert.equal(tiktokData({ isAiGenerated: true }).isAigc, true);
  assert.equal(tiktokData({}).privacyOption, "PUBLIC_TO_EVERYONE");
});

test("caption gate: retired keywords in any ask, the hiring portal, income claims and dashes make a draft", () => {
  const { bannedInCaption: b } = { bannedInCaption };
  for (const t of ["DM GHOST for the breakdown", "Type GHOST below", "comment the word SCALE", "Apply through my hiring portal", "I hit seven figures in 6 months", "She made $40,000 last month", "That's $10k a month", "This is it — the close", "Sell it - then deliver"]) assert.ok(b(t), t);
  for (const t of ["Our ticket is $3,000 a client.", "A 20% close rate and 15 calls a week.", "Follow-up wins. Ten-year-old habits die hard.", "Comment AI if you want it."]) assert.equal(b(t), "", t);
});

test("the Metricool poster refuses failed JSON and forwarded notes, leaves them in place, and picks a passing sibling clip", (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (dir, file, content) => {
    const p = path.join(root, dir, file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    old(p);
    return p;
  };
  const failed = { status: "fail", rules: [{ id: "banned-words", ok: false, severity: "block" }] };
  const failedVideo = put("Failed", "reel.mp4", "failed video");
  put("Failed", "caption.txt", "A clean caption.");
  put("Failed", "master-check.json", JSON.stringify(failed));
  put("Forwarded", "reel.mp4", "forwarded video");
  put("Forwarded", "caption.txt", "Another caption.");
  put("Forwarded", "check this reel.txt", "Master check FAILED\n\nThe first frame flashes.\n");
  put("Clips", "CHECK FAILED - Clip 1 - Rejected.mp4", "a failed clip");
  put("Clips", "Clip 1 - master-check.json", JSON.stringify(failed));
  const passing = put("Clips", "Clip 2 - Cleared.mp4", "a fixed clip");
  put("Clips", "Clip 2 - caption.txt", "A passing caption.");
  put("Clips", "Clip 2 - master-check.json", JSON.stringify({ status: "fixed", rules: [] }));
  const poster = (...args) => spawnSync(process.execPath, ["scripts/publish-folder.mjs", ...args], {
    env: { ...process.env, REEL_PUBLISH_DIR: root }, encoding: "utf8",
  });
  const scan = poster("scan");
  assert.equal(scan.status, 0, scan.stderr);
  const result = JSON.parse(scan.stdout);
  assert.deepEqual(result.ready.map((item) => item.video), [passing]);
  assert.match(scan.stderr, /Failed.*master check failed \(banned-words\)/);
  assert.match(scan.stderr, /Forwarded.*records a failed check/);
  for (const command of [["done", "Failed"], ["fail", "Failed"], ["serve", failedVideo]]) {
    const refused = poster(...command);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /master check failed/);
  }
  assert.ok(fs.existsSync(failedVideo));
  assert.equal(fs.existsSync(path.join(root, "Scheduled")), false);
  assert.equal(fs.existsSync(path.join(root, "Not posted")), false);
});

test("CLI end to end: an income claim warns but still posts, with the warning in Scheduled.txt", (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "Income reel");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "r.mp4"), "x"); old(path.join(folder, "r.mp4"));
  fs.writeFileSync(path.join(folder, "caption.txt"), "She made $40,000 last month.");
  // Minimal env: no REEL_PUBLISH_CROSSPOST so a Short check never calls ffprobe on this fake video, and no PATH
  // beyond node itself so `notify`'s osascript call quietly fails instead of popping a real notification.
  const env = { REEL_PUBLISH_DIR: root, REEL_PUBLISH_CROSSPOST: "", PATH: path.dirname(process.execPath) };
  const poster = (...args) => spawnSync(process.execPath, ["scripts/publish-folder.mjs", ...args], { env, encoding: "utf8" });
  const scan = poster("scan");
  assert.equal(scan.status, 0, scan.stderr);
  const result = JSON.parse(scan.stdout);
  assert.equal(result.ready[0].draft, false);
  assert.equal(result.ready[0].trialCopy, true);
  assert.match(scan.stderr, /Publish warning "Income reel": it makes an income claim/);
  const done = poster("done", "Income reel", "--planner", "https://x", "--date", "2026-12-09T13:00:00-07:00");
  assert.equal(done.status, 0, done.stderr);
  const receipt = fs.readFileSync(path.join(root, "Scheduled", "Income reel", "Scheduled.txt"), "utf8");
  assert.match(receipt, /^Scheduled to post on Instagram/);
  assert.match(receipt, /Posted with a warning: it makes an income claim/);
});

test("filing: the story clip made in a reel's folder goes with the reel and is never offered as a reel", () => {
  // Nov 30: after each forwarded clip was scheduled, its folder stayed in Publish holding story-clip.mp4, the
  // caption and the sidecars, and the next scan listed the story clip as a reel ready to post.
  const root = tmp();
  const entry = "Clip 4 - Urgency is not a function of importance";
  const dir = path.join(root, entry);
  fs.mkdirSync(dir);
  for (const f of [`${entry}.mp4`, "story-clip.mp4"]) { fs.writeFileSync(path.join(dir, f), "x"); old(path.join(dir, f)); }
  fs.writeFileSync(path.join(dir, "caption.txt"), "Cap.");
  fs.writeFileSync(path.join(dir, ".reel.json"), "{}");
  const item = readItem(entry, { root });
  assert.equal(path.basename(item.video), `${entry}.mp4`, "the reel is the video, not its story clip");
  const dest = fileItem(item, { status: "scheduled", receipt: "ok" });
  assert.equal(fs.existsSync(dir), false, "nothing of the reel stays in Publish");
  assert.deepEqual(fs.readdirSync(dest).sort(), [".reel.json", `${entry}.mp4`, "Scheduled.txt", "caption.txt", "story-clip.mp4"].sort());
  assert.deepEqual(scan({ root }).filter((i) => i.video), [], "and nothing is left to post");
  // A folder that holds only a story clip (left over from before this fix) is not a reel either.
  const left = path.join(root, "Clip 5 - leftover");
  fs.mkdirSync(left);
  fs.writeFileSync(path.join(left, "story-clip.mp4"), "x"); old(path.join(left, "story-clip.mp4"));
  fs.writeFileSync(path.join(left, "caption.txt"), "Cap.");
  assert.deepEqual(scan({ root }).filter((i) => i.video), []);
});

// ---- Auto post (client kits): the marker the auto mover leaves, and the CLIENT REEL note ----

function autoFolder({ marker = { mode: "draft" }, meta = { isAiGenerated: false, preflight: "ok" }, name = "Reel auto" } = {}) {
  const root = tmp(), folder = path.join(root, name);
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "My reel.mp4"), "x"); old(path.join(folder, "My reel.mp4"));
  fs.writeFileSync(path.join(folder, "caption.txt"), "A safe caption.");
  if (meta) fs.writeFileSync(path.join(folder, ".reel.json"), JSON.stringify(meta));
  if (marker) fs.writeFileSync(path.join(folder, ".auto-post.json"), JSON.stringify(marker));
  return { root, folder, entry: name };
}

test("auto post: a client reel with the Drafts marker is a draft with an auto post reason; On posts like any clean reel", () => {
  const f = autoFolder();
  const draft = readItem(f.entry, { root: f.root, client: true });
  assert.equal(draft.draft, true);
  assert.match(draft.why, /auto post is set to Drafts/);
  fs.writeFileSync(path.join(f.folder, ".auto-post.json"), JSON.stringify({ mode: "on" }));
  const on = readItem(f.entry, { root: f.root, client: true });
  assert.equal(on.draft, false);
  assert.equal(on.why, "");
});

test("auto post: the marker is ignored off client studios, and a client reel without a marker is unchanged", () => {
  const f = autoFolder();
  const plain = autoFolder({ marker: null, name: "Reel plain" });
  assert.equal(readItem(f.entry, { root: f.root }).draft, false, "Greg's Publish folder never reads the marker");
  assert.equal(readItem(plain.entry, { root: plain.root, client: true }).draft, false);
  const a = readItem(plain.entry, { root: plain.root }), b = readItem(plain.entry, { root: plain.root, client: false });
  assert.deepEqual(a, b);
  assert.equal(a.problem, undefined);
});

test("auto post: a missing .reel.json forces a draft even in On mode", () => {
  const f = autoFolder({ marker: { mode: "on" }, meta: null });
  const item = readItem(f.entry, { root: f.root, client: true });
  assert.equal(item.draft, true);
  assert.match(item.why, /check file is missing/);
});

test("auto post: a gate hold, a failed preflight and a failed master check each draft an On reel", () => {
  const hold = autoFolder({ marker: { mode: "on" }, meta: { preflight: "ok", textcheck: { verdict: "hold", notes: ["gate-air: a long pause"] } } });
  assert.equal(readItem(hold.entry, { root: hold.root, client: true }).draft, true);
  const preflight = autoFolder({ marker: { mode: "on" }, meta: { preflight: "fail" } });
  assert.equal(readItem(preflight.entry, { root: preflight.root, client: true }).draft, true);
  const master = autoFolder({ marker: { mode: "on" } });
  fs.writeFileSync(path.join(master.folder, "master-check.json"), JSON.stringify({ status: "fail", rules: [{ id: "loudness", ok: false, severity: "block" }] }));
  const item = readItem(master.entry, { root: master.root, client: true });
  assert.equal(item.draft, true);
  assert.match(item.why, /master check failed/);
});

test("a CLIENT REEL - DO NOT POST note makes a folder a problem, for client and non client", () => {
  const f = autoFolder({ marker: null });
  fs.writeFileSync(path.join(f.folder, "CLIENT REEL - DO NOT POST.txt"), "Still working on it.");
  for (const client of [true, false]) {
    const item = readItem(f.entry, { root: f.root, client });
    assert.match(item.problem, /CLIENT REEL - DO NOT POST/);
    assert.equal(item.draft, undefined);
  }
});

test("a loose video whose delivered folder has the CLIENT REEL note is a problem too", () => {
  const root = tmp(), desk = tmp(), folder = path.join(desk, "2026-12-11 Reel 1");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "Dragged.mp4"), "same bytes"); fs.writeFileSync(path.join(folder, "caption.txt"), "A safe caption.");
  fs.writeFileSync(path.join(root, "Dragged.mp4"), "same bytes"); old(path.join(root, "Dragged.mp4"));
  assert.equal(readItem("Dragged.mp4", { root, sourceRoots: [desk], client: true }).draft, false);
  fs.writeFileSync(path.join(folder, "CLIENT REEL - DO NOT POST.txt"), "Still working on it.");
  for (const client of [true, false]) assert.match(readItem("Dragged.mp4", { root, sourceRoots: [desk], client }).problem, /CLIENT REEL/);
});

test("a YouTube folder with the CLIENT REEL note is a problem too, never a post", () => {
  const root = tmp(), folder = path.join(root, "YouTube 1");
  fs.mkdirSync(folder);
  for (const f of ["Long video.mp4", "description.txt", "titles.txt"]) fs.writeFileSync(path.join(folder, f), "x");
  old(path.join(folder, "Long video.mp4"));
  fs.writeFileSync(path.join(folder, "CLIENT REEL - DO NOT POST.txt"), "Still working on it.");
  for (const client of [true, false]) {
    const item = readItem("YouTube 1", { root, client });
    assert.match(item.problem, /CLIENT REEL - DO NOT POST/);
    assert.equal(item.kind, undefined);
    assert.equal(item.draft, undefined);
  }
});

test("items: B-roll credits reach reel captions and YouTube descriptions", (t) => {
  const root = tmp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = "2026-12-14 Reel 1";
  const dir = path.join(root, entry);
  const line = "B-roll credit: Ann Lee, CC BY 4.0";
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "Own it.mp4"), "x");
  fs.writeFileSync(path.join(dir, "caption.txt"), "Own the number.\n");
  old(path.join(dir, "Own it.mp4"));
  const item = (meta) => {
    fs.writeFileSync(path.join(dir, ".reel.json"), JSON.stringify(meta));
    return readItem(entry, { root, settle: 0 });
  };
  const credited = item({ credits: [line], creditsMissing: 0 });
  assert.equal(credited.text, `Own the number.\n\n${line}`);
  assert.equal(credited.draft, false);
  const missing = item({ credits: [], creditsMissing: 1 });
  assert.equal(missing.draft, true);
  assert.match(missing.why, /a B-roll clip needs a credit/);
  const legacy = item({});
  assert.equal(legacy.text, "Own the number.");
  assert.equal(legacy.draft, false);

  fs.writeFileSync(path.join(dir, "description.txt"), "Own the number.");
  fs.writeFileSync(path.join(dir, "titles.txt"), "1. Own it");
  const youtube = item({ credits: [line] });
  assert.equal(youtube.kind, "youtube");
  assert.ok(youtube.text.endsWith(`\n\n${line}`));
  assert.equal(youtube.caption.caption, youtube.text);
});

test("publish post carries required B-roll credits from the plan", (t) => {
  const work = tmp();
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const licence = { provider: "wikimedia", creator: "Ann Lee", licenseShortName: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0" };
  fs.writeFileSync(path.join(work, "plan.json"), JSON.stringify({ name: "t", broll: [{ source: "wikimedia", licence }] }));
  fs.writeFileSync(path.join(work, "caption.json"), JSON.stringify({ caption: "Own the number.", hashtags: [] }));
  assert.equal(buildPost(work).text, "Own the number.\n\nB-roll credit: Ann Lee, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0). Cropped, trimmed and muted.");
});

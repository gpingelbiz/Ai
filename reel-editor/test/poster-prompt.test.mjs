import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { initStudio, loadStudio } from "../src/content-studio.mjs";
import { PKG_ROOT } from "../src/util.mjs";
import { kitTarget, gregTarget } from "../src/poster-target.mjs";
import { PROFILES } from "../src/poster.mjs";
import { posterPrompt, routinePrompt, publishPrefix, publishRoutineCommand } from "../src/studio-routine.mjs";
import { LAUNCHER_SCRIPT } from "../src/launcher.mjs";

const REEL = path.join(PKG_ROOT, "bin", "reel.mjs");
const tmp = (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "poster-prompt-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
};
function kit(t, poster) {
  const home = tmp(t);
  const root = path.join(home, "Content Studio");
  initStudio(root, { brandFrom: path.join(PKG_ROOT, "examples/content-studio/brand"), config: { client: "Example", timezone: "UTC", metricool: { blogId: "42", connector: "Test" }, daily: { publisher: "claude" }, reels: { publisher: "claude", trial: "both" }, ...(poster ? { poster } : {}) } });
  return { home, studio: loadStudio(root) };
}
const GREG = /Greg|Pingel|Phoenix|officialgregpingel|Ghost P&L|GHOST|wife|publish-folder|7372287|iMessage/;
/** The lines Claude runs: they start with the command prefix. */
const commandLines = (text, prefix) => text.split("\n").filter((l) => l.startsWith(prefix));

test("poster prompt: a kit prompt has no Greg words, with a grid or without", (t) => {
  for (const poster of [undefined, { reelHours: ["13:00", "15:00"], reelsPerDay: 2, trialHours: ["08:00"], trialsPerDay: 1, storyClip: true }]) {
    const { home, studio } = kit(t, poster);
    const text = routinePrompt(studio, { home });
    assert.doesNotMatch(text, GREG);
    assert.match(text, /blogId 42, timezone UTC/);
    assert.match(text, /studio heartbeat start reel-publish/);
    assert.match(text, /CHECK RUN[\s\S]*END CHECK RUN/);
    assert.equal(text, posterPrompt(kitTarget(studio), { home }));
  }
});

test("poster prompt: no command line has &&, a pipe, a redirect or cd, and every placeholder is uppercase", (t) => {
  const { home, studio } = kit(t, { reelHours: ["13:00"], reelsPerDay: 1, trialHours: ["08:00"], storyClip: true });
  const folder = path.join(home, "pub");
  const cases = [
    [routinePrompt(studio, { home }), `${process.execPath} `],
    [routinePrompt(studio, { launcher: "/home/x/.local/bin/reel" }), "/home/x/.local/bin/reel "],
    [posterPrompt(gregTarget({ home, folder }), { home, folder }), "node "],
  ];
  for (const [text, prefix] of cases) {
    const lines = commandLines(text, prefix);
    assert.ok(lines.length >= 8, `${lines.length} command lines`);
    for (const line of lines) {
      assert.doesNotMatch(line, /&&|\|\||[|<>]|\bcd\b|;/, line);
      for (const [, value] of line.matchAll(/'([^']*)'/g)) if (/[A-Za-z]/.test(value) && !value.startsWith("{") && !/^[a-z0-9 ]+$/.test(value) && !value.includes("/")) assert.match(value, /^[A-Z_,. ]*$/, `${value} in ${line}`);
    }
  }
});

test("poster prompt: the grid sentence is there only when a grid is set", (t) => {
  const plain = kit(t, { storyClip: false });
  const none = routinePrompt(plain.studio, { home: plain.home });
  assert.doesNotMatch(none, /Do not call getBestTimeToPostByNetwork\./);
  assert.match(none, /Call getBestTimeToPostByNetwork once/);
  assert.match(none, /bestByDay/);
  assert.match(none, /One regular reel per day/);
  const grid = kit(t, { reelHours: ["13:00", "15:00", "11:00", "09:00"], reelsPerDay: 4, neverHours: [10] });
  const text = routinePrompt(grid.studio, { home: grid.home });
  assert.match(text, /Do not call getBestTimeToPostByNetwork\./);
  assert.match(text, /13:00, 15:00, 11:00, 09:00, up to 4 a day/);
  assert.match(text, /Never put a reel at 10:00\./);
  assert.doesNotMatch(text, /Call getBestTimeToPostByNetwork once/);
  assert.doesNotMatch(text, /\bbestByDay\b/);
  const greg = posterPrompt(gregTarget({ home: grid.home }), { home: grid.home });
  assert.match(greg, /Do not call getBestTimeToPostByNetwork\./);
  // The story and trial parts follow the poster block too.
  assert.doesNotMatch(none, /also gets a short story clip|g\. The story clip/);
  assert.doesNotMatch(text, /trial grid|Trial copies post only at/);
});

test("poster prompt: the print command writes nothing and prints Greg's prompt", (t) => {
  const home = tmp(t);
  const env = { PATH: process.env.PATH, HOME: home };
  const r = spawnSync(process.execPath, [REEL, "publish", "routine", "--profile", "greg", "--print"], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(home), []);
  assert.equal(r.stdout, posterPrompt(gregTarget({ home }), { home }));
  assert.equal(r.stdout.split("\n")[1], "name: reel-publish");
  const bad = spawnSync(process.execPath, [REEL, "publish", "routine", "--profile", "greg"], { encoding: "utf8", env });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Only --print is supported\. The Mini's task is changed by hand\./);
  assert.throws(() => publishRoutineCommand(["routine", "--print"]), /--profile greg/);
  assert.deepEqual(fs.readdirSync(home), []);
});

test("poster prompt: Greg's prompt carries the Mini's rules, drives the greg profile and has no check run", (t) => {
  const home = tmp(t), p = PROFILES.greg;
  const text = posterPrompt(gregTarget({ home }), { home });
  assert.doesNotMatch(text, /heartbeat/i);
  assert.ok(text.split("--profile greg").length - 1 >= 8);
  for (const line of commandLines(text, "node ")) {
    if (line.includes("scripts/publish-folder.mjs")) continue;
    assert.ok(line.startsWith(`node ${path.join(home, "Ai", "reel-editor", "bin", "reel.mjs")} studio publish `), line);
    assert.ok(line.endsWith(" --profile greg"), line);
  }
  for (const word of ["scan", "fit", "serve", "done", "fail", "stop"]) assert.ok(text.includes(`publish-folder.mjs ${word}`), word);
  assert.match(text, /slot '\{"youtube":true,"scheduled":SCHEDULED_JSON\}' --profile greg/);
  assert.match(text, /4Y\. LONG YOUTUBE VIDEOS/);
  assert.ok(text.includes(p.reelHours.join(", ")));
  assert.ok(text.includes(p.trialHours.join(", ")));
  assert.ok(text.includes(`blogId ${p.blogId}, timezone ${p.timezone}`));
  for (const rule of [/at most 5 a day/, /from the next day/, /Never put a reel at 10:00/, /30 minutes after it/, /Never post the full reel as a story/, /LinkedIn is only ever on the regular post/,
    /#igonly/, /Facebook uses the same title as TikTok/, /https:\/\/static\.metricool\.com/, /Never retry a create call with an uncertain result/, /run neither done nor fail/, /ONCE/,
    /at most one long video a day/, /14:00/, /requested time ignored, reel grid/, /outside ~\/Reels\/publish and ~\/Ai\/reel-editor/, /character for character/]) assert.match(text, rule);
  // createScheduledPostForReview is named once, in the Never line.
  assert.equal(text.split("createScheduledPostForReview").length - 1, 1);
  assert.match(text.split("\n").find((l) => l.includes("createScheduledPostForReview")), /^Never: /);
  // A folder can be named.
  const folder = path.join(home, "pub");
  assert.ok(posterPrompt(gregTarget({ home, folder }), { home, folder }).includes(`--profile greg --folder ${folder}`));
});

test("poster prompt: every flag the prompts use is one the publish command accepts", (t) => {
  const { home, studio } = kit(t, { reelHours: ["13:00"], reelsPerDay: 1, trialHours: ["08:00"], storyClip: true });
  const flags = new Set();
  // Every flag named anywhere in the prompts (the appended ones sit in prose) except the YouTube script's own.
  for (const text of [routinePrompt(studio, { home }), posterPrompt(gregTarget({ home }), { home })])
    for (const [, flag] of text.matchAll(/ (--[a-z-]+)/g)) if (!["--thumb", "--draft"].includes(flag)) flags.add(flag);
  for (const flag of ["--trial-copy", "--trial-planner", "--trial-id", "--trial-copy-failed", "--trial-date", "--story-clip", "--story-id", "--story-planner", "--story-clip-failed", "--story-facebook-failed", "--tiktok-failed", "--facebook-failed", "--youtube-failed", "--linkedin-failed", "--networks", "--part", "--media", "--error", "--dropped", "--owner", "--date"]) assert.ok(flags.has(flag), flag);
  // Strict argument parsing rejects any flag the command does not know, before it looks at the action.
  const r = spawnSync(process.execPath, [REEL, "studio", "publish", "nothing", ...[...flags].filter((f) => f !== "--studio" && f !== "--profile").flatMap((f) => [f, "x"]), "--profile", "greg", "--folder", path.join(home, "pub")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } });
  assert.doesNotMatch(r.stderr, /Unknown option|ERR_PARSE_ARGS/);
  assert.match(r.stderr, /publish scan\|slot/);
});

test("poster prompt: the launcher is preferred when it is named or found, and only then", (t) => {
  const home = tmp(t);
  const launcher = path.join(home, ".local", "bin", "reel");
  assert.equal(publishPrefix({ home }), publishPrefix({}));
  assert.match(publishPrefix({ home }), /bin\/reel\.mjs studio publish$/);
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, LAUNCHER_SCRIPT, { mode: 0o755 });
  assert.equal(publishPrefix({ home }), `${launcher} studio publish`);
  assert.equal(publishPrefix({ launcher: "/x/reel", home }), "/x/reel studio publish");
  assert.equal(publishPrefix({ node: "/a/node", bin: "/b/reel.mjs", home }), "/a/node /b/reel.mjs studio publish");
  // Without a home named, the launcher is not looked for.
  assert.match(publishPrefix({}), /reel\.mjs studio publish$/);
  fs.rmSync(launcher);
  fs.symlinkSync(path.join(home, "npm-reel"), launcher);
  assert.match(publishPrefix({ home }), /reel\.mjs studio publish$/);
});

test("poster prompt: free text sits in single quotes, the one-line rule is there, and reels are named by their id", (t) => {
  const { home, studio } = kit(t, { reelHours: ["13:00", "15:00"], reelsPerDay: 2, trialHours: ["08:00"], storyClip: true });
  const plain = kit(t, { storyClip: false });
  const cases = [
    [routinePrompt(studio, { home }), `${process.execPath} `],
    [routinePrompt(plain.studio, { home: plain.home }), `${process.execPath} `],
    [posterPrompt(gregTarget({ home }), { home }), "node "],
  ];
  for (const [text, prefix] of cases) {
    assert.match(text, /Free text placeholders \(ERROR_REASON[^)]*\): write one line under 200 characters that starts with 'Metricool: ' \(or 'Story: ' or 'Trial: ' where that fits\), keep the name of the network the error is about \(TikTok, Facebook, LinkedIn, YouTube\) in it, replace every ' with ’ and never use double quotes, \$ or backticks\./);
    let seen = 0;
    for (const line of commandLines(text, prefix)) {
      for (const m of line.matchAll(/\b(ERROR_REASON|WHY)\b/g)) { seen++; assert.equal(line[m.index - 1], "'", line); assert.equal(line[m.index + m[0].length], "'", line); }
      assert.doesNotMatch(line, /REEL_ENTRY/);
    }
    assert.ok(seen >= 2);
    assert.doesNotMatch(text, /REEL_ENTRY/);
    assert.match(text, /REEL_ID/);
    assert.doesNotMatch(text, /--(trial-copy-failed|story-clip-failed) '[a-z]/);
  }
});

test("poster prompt: a refused done is rerun, a null slot ends only the reel loop, stop follows every failed serve and story", (t) => {
  const { home, studio } = kit(t, { reelHours: ["13:00", "15:00"], reelsPerDay: 2, trialHours: ["08:00"], storyClip: true });
  const greg = posterPrompt(gregTarget({ home }), { home });
  const kitText = routinePrompt(studio, { home });
  for (const text of [greg, kitText]) {
    assert.match(text, /If done is refused, read its message, add the missing flag or fix the value, and run done again\. Never run fail after a confirmed post and never create the post again\./);
    assert.match(text, /end only this reel loop/);
    assert.match(text, /run the stop command in e, then the fail command in h/);
    assert.match(text, /run the stop command above first, post no story/);
    assert.match(text, /MEDIA_URL is that link without the quotes/);
    assert.match(text, /response that confirmed the regular post \(after a retry the first response has none\)/);
    assert.match(text, /pass only the REEL, TRIAL_REEL/);
  }
  assert.match(greg, /go on to 4Y, then to the reply in step 5/);
  assert.match(greg, /pass only the REEL, TRIAL_REEL and YOUTUBE rows/);
  assert.match(greg, /with "draft": true when that item is a draft/);
  assert.match(kitText, /then write the final heartbeat/);
  assert.doesNotMatch(kitText, /YOUTUBE/);
  // A kit with no grid keeps every row.
  const none = kit(t, { storyClip: false });
  assert.doesNotMatch(routinePrompt(none.studio, { home: none.home }), /pass only the REEL/);
});

test("poster prompt: REEL_ID is defined, free text keeps the network name, and the row filter needs both a reel grid and a trial grid", (t) => {
  const both = kit(t, { reelHours: ["13:00", "15:00"], reelsPerDay: 2, trialHours: ["08:00"] });
  const reelsOnly = kit(t, { reelHours: ["13:00", "15:00"], reelsPerDay: 2 });
  const greg = posterPrompt(gregTarget({ home: both.home }), { home: both.home });
  for (const text of [routinePrompt(both.studio, { home: both.home }), routinePrompt(reelsOnly.studio, { home: reelsOnly.home }), greg]) {
    assert.match(text, /REEL_ID is the 32-character id field of each ready item in scan\./);
    assert.match(text, /keep the name of the network the error is about \(TikTok, Facebook, LinkedIn, YouTube\) in it/);
  }
  assert.match(greg, /WHY is the item's why: keep it as one line with the same quote rules, but no prefix\./);
  assert.doesNotMatch(routinePrompt(both.studio, { home: both.home }), /WHY is the item's why/);
  assert.match(routinePrompt(both.studio, { home: both.home }), /pass only the REEL, TRIAL_REEL rows/);
  assert.match(greg, /pass only the REEL, TRIAL_REEL and YOUTUBE rows/);
  assert.doesNotMatch(routinePrompt(reelsOnly.studio, { home: reelsOnly.home }), /pass only the REEL|keeping only its/);
});

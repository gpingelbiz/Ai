import test from "node:test";
import assert from "node:assert/strict";
import { posterConfig, checkPoster, PROFILES, wallTime, reelGridSlot, trialGridSlot, youtubeSlot, postPlan, tiktokTitle, dropNetwork, instagramOnly, postInfo, POSTER_DEFAULTS } from "../src/poster.mjs";
import { reelSlot, trialSlotFor } from "../src/studio-reels.mjs";

const greg = posterConfig({ poster: { profile: "greg" } });
const NOW = new Date("2026-12-14T10:00:00Z"); // 03:00 in Phoenix
const reel = (day, hour, extra = {}) => ({ day, hour, minute: 0, type: "REEL", draft: false, ...extra });

test("poster: Greg's grid fills 13, 15, 11, 9 in order and a day with four non-draft reels is taken", () => {
  const seen = [];
  let scheduled = [];
  for (let i = 0; i < 5; i++) {
    const s = reelGridSlot({ now: NOW, scheduled, cfg: greg });
    seen.push(`${s.day} ${s.hour}`);
    scheduled = [...scheduled, reel(s.day, s.hour)];
  }
  assert.deepEqual(seen, ["2026-12-14 13", "2026-12-14 15", "2026-12-14 11", "2026-12-14 9", "2026-12-15 13"]);
});

test("poster: a draft REEL holds its hour but does not count toward the day", () => {
  const scheduled = [reel("2026-12-14", 13, { draft: true })];
  const s = reelGridSlot({ now: NOW, scheduled, cfg: greg });
  assert.equal(`${s.day} ${s.hour}`, "2026-12-14 15");
  const three = [13, 15, 11].map((h) => reel("2026-12-14", h));
  assert.equal(reelGridSlot({ now: NOW, scheduled: [...three, reel("2026-12-14", 9, { draft: true })], cfg: greg }).day, "2026-12-15", "drafts hold the hour: nothing left today");
});

test("poster: trial copies, stories, feed posts and YouTube never hold a reel hour", () => {
  const scheduled = ["TRIAL_REEL", "STORY", "POST", "YOUTUBE"].map((type) => ({ day: "2026-12-14", hour: 13, minute: 0, type, draft: false }));
  const s = reelGridSlot({ now: NOW, scheduled, cfg: greg });
  assert.equal(`${s.day} ${s.hour}`, "2026-12-14 13");
});

test("poster: 10:00 is never returned for Greg, even with the grid emptied around it", () => {
  const odd = { ...greg, reelHours: ["10:00", "13:00"], reelsPerDay: 2 };
  const s = reelGridSlot({ now: NOW, scheduled: [], cfg: odd });
  assert.equal(s.hour, 13);
  const all = [];
  let scheduled = [];
  for (let i = 0; i < 40; i++) { const x = reelGridSlot({ now: NOW, scheduled, cfg: greg }); if (!x) break; all.push(x.hour); scheduled.push(reel(x.day, x.hour)); }
  assert.ok(all.length > 0 && !all.includes(10));
});

test("poster: a slot is at least 2 hours from now", () => {
  const late = new Date("2026-12-14T21:30:00Z"); // 14:30 Phoenix: 15:00 is too close
  const s = reelGridSlot({ now: late, scheduled: [], cfg: greg });
  assert.equal(`${s.day} ${s.hour}`, "2026-12-15 13");
});

test("poster: the trial grid gives at most 5 a day and starts the next day", () => {
  let scheduled = [];
  const got = [];
  for (let i = 0; i < 6; i++) {
    const s = trialGridSlot({ now: NOW, scheduled, from: "2026-12-14", cfg: greg });
    got.push(`${s.day} ${String(s.hour).padStart(2, "0")}:${String(s.minute).padStart(2, "0")}`);
    scheduled = [...scheduled, { day: s.day, hour: s.hour, minute: s.minute, type: "TRIAL_REEL", draft: false }];
  }
  assert.deepEqual(got, ["2026-12-15 07:00", "2026-12-15 08:30", "2026-12-15 11:45", "2026-12-15 16:30", "2026-12-15 21:00", "2026-12-16 07:00"]);
});

test("poster: the story is the reel plus 30 minutes, a :30 reel gets the next hour, midnight rolls the day", () => {
  const s = reelGridSlot({ now: NOW, scheduled: [], cfg: greg });
  assert.deepEqual([s.storyAt.day, s.storyAt.hour, s.storyAt.minute], ["2026-12-14", 13, 30]);
  assert.equal(s.storyAt.date, "2026-12-14T13:30:00-07:00");
  const half = reelGridSlot({ now: NOW, scheduled: [], cfg: { ...greg, reelHours: ["13:30"] } });
  assert.deepEqual([half.storyAt.hour, half.storyAt.minute], [14, 0]);
  const late = reelGridSlot({ now: NOW, scheduled: [], cfg: { ...greg, reelHours: ["23:30"] } });
  assert.deepEqual([late.storyAt.day, late.storyAt.hour, late.storyAt.minute], ["2026-12-15", 0, 0]);
  assert.equal(reelGridSlot({ now: NOW, scheduled: [], cfg: { ...greg, storyClip: false } }).storyAt, null);
});

test("poster: long YouTube is 14:00, one a day", () => {
  const first = youtubeSlot({ now: NOW, scheduled: [], cfg: greg });
  assert.equal(first.date, "2026-12-14T14:00:00-07:00");
  const next = youtubeSlot({ now: NOW, scheduled: [{ day: "2026-12-14", hour: 14, minute: 0, type: "YOUTUBE", draft: false }], cfg: greg });
  assert.equal(next.day, "2026-12-15");
  const draftOnly = youtubeSlot({ now: NOW, scheduled: [{ day: "2026-12-14", hour: 14, minute: 0, type: "YOUTUBE", draft: true }], cfg: greg });
  assert.equal(draftOnly.day, "2026-12-14");
  assert.equal(youtubeSlot({ now: NOW, scheduled: [], cfg: posterConfig({}) }), null, "kits have no long YouTube");
});

test("poster: the date carries the right offset: Phoenix is -07:00 all year, Chicago follows daylight saving", () => {
  assert.equal(wallTime("America/Phoenix", "2026-07-01", 13).date, "2026-07-01T13:00:00-07:00");
  assert.equal(wallTime("America/Phoenix", "2026-12-14", 13).offset, "-07:00");
  assert.equal(wallTime("America/Chicago", "2026-07-01", 13).date, "2026-07-01T13:00:00-05:00");
  assert.equal(wallTime("America/Chicago", "2026-12-14", 13).date, "2026-12-14T13:00:00-06:00");
  // the day the clocks change (2027-03-14, 2:00 -> 3:00 in Chicago): noon is already -05:00, 01:00 is still -06:00
  assert.equal(wallTime("America/Chicago", "2027-03-14", 12).offset, "-05:00");
  assert.equal(wallTime("America/Chicago", "2027-03-14", 1).offset, "-06:00");
  assert.equal(wallTime("America/Chicago", "2026-11-01", 12).offset, "-06:00");
  assert.equal(wallTime("America/Chicago", "2026-11-01", 0, 30).offset, "-05:00");
  const chi = { ...greg, timezone: "America/Chicago" };
  const s = reelGridSlot({ now: new Date("2026-07-01T12:00:00Z"), tz: "America/Chicago", scheduled: [], cfg: chi });
  assert.equal(s.date, "2026-07-01T13:00:00-05:00");
  assert.equal(s.dateTime, "2026-07-01T13:00:00");
});

test("poster: with no grid the slots are today's reelSlot and trialSlotFor", () => {
  const cfg = posterConfig({ timezone: "America/Phoenix", reels: { trial: "both" } });
  assert.deepEqual(cfg.reelHours, []);
  const now = new Date("2026-11-01T14:00:00Z");
  const scheduled = [{ day: "2026-11-01", hour: 12, minute: 0, type: "REEL" }, { day: "2026-11-02", hour: 10, minute: 0, type: "POST" }];
  const best = { "2026-11-02": [11, 13, 9] };
  const reels = { earliest: 8, latest: 20, gapHours: 2 };
  const today = reelSlot({ now, tz: "America/Phoenix", scheduled, posts: [], best, reels });
  const slot = reelGridSlot({ now, tz: "America/Phoenix", scheduled, posts: [], best, reels, cfg });
  assert.deepEqual([slot.day, slot.hour], [today.day, today.hour]);
  assert.equal(slot.date, `${today.day}T${String(today.hour).padStart(2, "0")}:00:00-07:00`);
  assert.equal(slot.storyAt, null);
  const t = trialSlotFor({ now, tz: "America/Phoenix", scheduled, posts: [], reels, from: today.day });
  const trial = trialGridSlot({ now, tz: "America/Phoenix", scheduled, posts: [], reels, from: today.day, cfg });
  assert.deepEqual([trial.day, trial.hour], [t.day, t.hour]);
  // and a second fixture with a client time zone and busy posts
  const sched2 = [{ day: "2026-11-03", hour: 11, minute: 0, type: "TRIAL_REEL" }, { day: "2026-11-03", hour: 18, minute: 0, type: "POST" }];
  const a = reelSlot({ now, tz: "America/Chicago", scheduled: sched2, posts: [{ day: "2026-11-01", time: "12:00", format: "reel" }], best: {}, reels: {} });
  const b = reelGridSlot({ now, tz: "America/Chicago", scheduled: sched2, posts: [{ day: "2026-11-01", time: "12:00", format: "reel" }], best: {}, reels: {}, cfg: posterConfig({ timezone: "America/Chicago" }) });
  assert.deepEqual([b.day, b.hour], [a.day, a.hour]);
});

test("poster: posterConfig defaults, the greg profile and checkPoster", () => {
  const kit = posterConfig({ timezone: "America/Chicago", metricool: { blogId: "5", networks: ["instagram", "tiktok"] } });
  assert.equal(kit.reelsPerDay, 1);
  assert.equal(kit.timezone, "America/Chicago");
  assert.deepEqual(kit.networks, ["instagram", "tiktok"]);
  assert.equal(kit.trialCopy, false);
  assert.deepEqual(checkPoster({ timezone: "America/Chicago" }), []);
  assert.equal(PROFILES.greg.blogId, "7372287");
  assert.equal(greg.timezone, "America/Phoenix");
  assert.deepEqual(greg.reelHours, ["13:00", "15:00", "11:00", "09:00"]);
  assert.deepEqual(greg.neverHours, [10]);
  assert.equal(greg.daysAhead, 21);
  assert.deepEqual(checkPoster({ poster: { profile: "greg" } }), []);
  const bad = checkPoster({ timezone: "America/Chicago", poster: { reelsPerDay: 5, reelHours: ["13:00", "10:00", "x"], neverHours: [10], storyMinutesAfter: 500 } });
  assert.ok(bad.some((m) => /reelsPerDay/.test(m)) && bad.some((m) => /"x"/.test(m)) && bad.some((m) => /neverHours/.test(m)) && bad.some((m) => /storyMinutesAfter/.test(m)), bad.join("|"));
  assert.deepEqual(POSTER_DEFAULTS.reelHours, []);
});

const item = (extra = {}) => ({ entry: "Clip 1 - Two years later", video: "/p/Clip 1 - Two years later.mp4", text: "A caption.", draft: false, coverMs: 1200, isAiGenerated: false, ...extra });

test("poster: Greg's plan sends TikTok with a title, a Facebook REEL, LinkedIn and a Short", () => {
  const plan = postPlan(item({ youtube: { title: "T", type: "short" } }), greg);
  assert.deepEqual(plan.regular.providers.map((p) => p.network), ["instagram", "tiktok", "facebook", "youtube", "linkedin"]);
  assert.equal(plan.regular.tiktokData.title, "Clip 1 - Two years later");
  assert.deepEqual(plan.regular.facebookData, { type: "REEL", title: "Clip 1 - Two years later" });
  assert.deepEqual(plan.regular.linkedinData, { previewIncluded: true, type: "POST" });
  assert.deepEqual(plan.regular.youtubeData, { title: "T", type: "short" });
  assert.equal(plan.regular.instagramData.type, "REEL");
});

test("poster: the TikTok title is the file name, 90 characters at most, and one already given is kept", () => {
  assert.equal(tiktokTitle("/a/b/My reel.mp4"), "My reel");
  assert.equal(tiktokTitle(`/a/${"x".repeat(120)}.mp4`).length, 90);
  const long = postPlan(item({ video: `/a/${"y".repeat(120)}.mp4` }), greg);
  assert.equal(long.regular.tiktokData.title.length, 90);
  assert.equal(long.regular.facebookData.title.length, 90);
  const given = postPlan(item({ tiktok: { privacyOption: "PUBLIC_TO_EVERYONE", isAigc: true, title: "Mine" } }), greg);
  assert.equal(given.regular.tiktokData.title, "Mine");
  assert.equal(given.regular.tiktokData.isAigc, true);
  assert.deepEqual(given.regular.facebookData, { type: "REEL", title: "Mine" }, "Facebook keeps the same title as TikTok");
  const kit = postPlan(item(), posterConfig({ metricool: { networks: ["instagram", "tiktok"] } }));
  assert.equal(kit.regular.tiktokData.title, "Clip 1 - Two years later", "a kit's TikTok gets the title too");
  assert.equal(postPlan(item({ text: "x".repeat(2201) }), greg).regular.tiktokData, undefined);
});

test("poster: LinkedIn never goes on the trial copy or the story clip", () => {
  const plan = postPlan(item(), greg);
  assert.ok(plan.regular.providers.some((p) => p.network === "linkedin"));
  for (const part of [plan.trial, plan.story]) {
    assert.ok(part);
    assert.ok(!part.providers.some((p) => p.network === "linkedin"));
    assert.equal(part.linkedinData, undefined);
  }
  assert.deepEqual(plan.trial.providers, [{ network: "instagram" }]);
  assert.equal(plan.trial.instagramData.type, "TRIAL_REEL");
  assert.equal(plan.trial.text, "A caption.");
  assert.equal(plan.trial.mediaFrom, "static.metricool.com");
  assert.deepEqual(plan.story.providers, [{ network: "instagram" }, { network: "facebook" }]);
  assert.deepEqual(plan.story.facebookData, { type: "STORY" });
  assert.equal(plan.story.minutesAfter, 30);
  const info = postInfo(plan.story, { media: "https://x/clip.mp4", when: reelGridSlot({ now: NOW, scheduled: [], cfg: greg }).storyAt, tz: "America/Phoenix" });
  assert.equal(info.text, undefined);
  assert.equal(info.tiktokData, undefined);
});

test("poster: #igonly is Instagram only, and still gets a trial copy and a story clip on Instagram", () => {
  const plan = postPlan(item({ entry: "Clip 2 #igonly" }), greg);
  assert.deepEqual(plan.regular.providers, [{ network: "instagram" }]);
  assert.equal(plan.regular.tiktokData, undefined);
  assert.equal(plan.regular.facebookData, undefined);
  assert.equal(plan.regular.linkedinData, undefined);
  assert.ok(plan.trial);
  assert.deepEqual(plan.story.providers, [{ network: "instagram" }]);
  assert.equal(plan.story.facebookData, undefined);
});

test("poster: a Short only when the reel is eligible and not marked #noyoutube", () => {
  const has = (p) => p.regular.providers.some((x) => x.network === "youtube");
  assert.equal(has(postPlan(item(), greg)), false, "no youtube object: never invented");
  assert.equal(has(postPlan(item({ youtube: { title: "T", type: "short" } }), greg)), true);
  assert.equal(has(postPlan(item({ youtube: { title: "T", type: "short" }, entry: "Clip #noyoutube" }), greg)), false);
  assert.equal(has(postPlan(item({ short: true }), greg)), true);
  const shorts = postPlan(item({ short: true }), greg).regular.youtubeData;
  assert.equal(shorts.type, "short");
  assert.equal(has(postPlan(item({ short: true }), { ...greg, youtubeShorts: false })), false);
});

test("poster: #trial still gets a regular REEL plus a trial copy; a draft gets neither copy nor story", () => {
  const t = postPlan(item({ trial: true, entry: "Clip #trial", instagramType: "TRIAL_REEL" }), greg);
  assert.equal(t.regular.instagramData.type, "REEL");
  assert.equal(t.trial.instagramData.type, "TRIAL_REEL");
  const d = postPlan(item({ draft: true }), greg);
  assert.equal(d.trial, null);
  assert.equal(d.story, null);
  assert.equal(d.regular.draft, true);
  assert.equal(postPlan(item({ entry: "Clip #notrial" }), greg).trial, null);
  const kit = postPlan(item(), posterConfig({}));
  assert.equal(kit.trial, null);
  assert.equal(kit.story, null);
  assert.deepEqual(kit.regular.providers, [{ network: "instagram" }]);
});

test("poster: a rejection drops only the network it names, once; anything else falls to Instagram only", () => {
  const plan = postPlan(item({ youtube: { title: "T", type: "short" } }), greg);
  const a = dropNetwork(plan.regular, new Error("TikTok title is required"));
  assert.equal(a.dropped, "tiktok");
  assert.ok(!a.part.providers.some((p) => p.network === "tiktok") && a.part.tiktokData === undefined);
  assert.ok(a.part.providers.some((p) => p.network === "facebook"));
  assert.equal(dropNetwork(a.part, "TikTok again", ["tiktok"]), null);
  assert.equal(dropNetwork(plan.regular, "something odd"), null);
  assert.equal(dropNetwork(plan.regular, "YouTube category invalid").dropped, "youtube");
  const ig = instagramOnly(plan.regular);
  assert.deepEqual(ig.providers, [{ network: "instagram" }]);
  assert.equal(ig.tiktokData, undefined);
  assert.equal(plan.regular.tiktokData.title.length > 0, true, "the plan itself is not changed");
  assert.deepEqual(plan.dropOrder, ["youtube", "tiktok", "facebook", "linkedin"]);
});

test("poster: postInfo builds the createScheduledPost body", () => {
  const plan = postPlan(item(), greg);
  const when = reelGridSlot({ now: NOW, scheduled: [], cfg: greg });
  const info = postInfo(plan.regular, { media: "https://static.metricool.com/a.mp4", when, tz: "America/Phoenix" });
  assert.equal(info.publicationDate.dateTime, "2026-12-14T13:00:00");
  assert.equal(info.publicationDate.timezone, "America/Phoenix");
  assert.equal(info.text, "A caption.");
  assert.equal(info.videoCoverMilliseconds, 1200);
  assert.equal(info.draft, false);
  assert.equal(info.tiktokData.title, "Clip 1 - Two years later");
});

test("poster: a rejection about a short title drops TikTok, not YouTube; two names drop the first named", () => {
  const plan = postPlan(item({ youtube: { title: "T", type: "short" } }), greg);
  assert.equal(dropNetwork(plan.regular, "TikTok title is too short").dropped, "tiktok");
  assert.equal(dropNetwork(plan.regular, "Shorts are not allowed here"), null, "a bare 'short' names no network");
  assert.equal(dropNetwork(plan.regular, "LinkedIn and TikTok rejected the video").dropped, "linkedin");
  assert.equal(dropNetwork(plan.regular, "TikTok and LinkedIn rejected the video").dropped, "tiktok");
  assert.equal(dropNetwork(plan.regular, "YT category invalid").dropped, "youtube");
});

test("poster: threads is allowed in the studio's networks and rides along on the regular post with no data block", () => {
  const conf = { client: "x", metricool: { networks: ["instagram", "threads"] } };
  assert.deepEqual(checkPoster(conf), []);
  const plan = postPlan(item(), posterConfig(conf));
  assert.deepEqual(plan.regular.providers, [{ network: "instagram" }, { network: "threads" }]);
  assert.equal(plan.regular.threadsData, undefined);
  assert.deepEqual(plan.dropOrder, ["threads"]);
  assert.deepEqual(postPlan(item({ entry: "a #igonly" }), posterConfig(conf)).regular.providers, [{ network: "instagram" }]);
  assert.equal(dropNetwork(plan.regular, "Threads is not connected").dropped, "threads");
});

test("poster: titles are cut on whole characters, never through an emoji", () => {
  const hook = "h".repeat(89);
  assert.equal(tiktokTitle(`/a/${hook}😀tail.mp4`), `${hook}😀`);
  const plan = postPlan(item({ video: `/a/${hook}😀tail.mp4` }), greg);
  assert.equal(plan.regular.tiktokData.title, `${hook}😀`);
  assert.equal(plan.regular.facebookData.title, `${hook}😀`);
  assert.equal(postPlan(item({ tiktok: { title: `${hook}😀😀` } }), greg).regular.tiktokData.title, `${hook}😀`);
});

test("poster: daysAhead is exactly that many days", () => {
  const cfg = { ...greg, daysAhead: 2, reelsPerDay: 1, reelHours: ["13:00"] };
  const full = [reel("2026-12-14", 13), reel("2026-12-15", 13)];
  assert.equal(reelGridSlot({ now: NOW, scheduled: full, cfg }), null, "2 days checked, both full");
  assert.equal(reelGridSlot({ now: NOW, scheduled: [full[0]], cfg }).day, "2026-12-15");
  const tr = { ...greg, daysAhead: 2, trialHours: ["07:00"], trialsPerDay: 1 };
  const t = trialGridSlot({ now: NOW, scheduled: [{ day: "2026-12-15", hour: 7, minute: 0, type: "TRIAL_REEL" }, { day: "2026-12-16", hour: 7, minute: 0, type: "TRIAL_REEL" }], from: "2026-12-14", cfg: tr });
  assert.deepEqual([t.day, t.full], ["2026-12-17", true], "window is 15th and 16th; the day after it is 17th");
  const yt = youtubeSlot({ now: NOW, scheduled: [{ day: "2026-12-14", hour: 14, minute: 0, type: "YOUTUBE" }, { day: "2026-12-15", hour: 14, minute: 0, type: "YOUTUBE" }], cfg: { ...greg, daysAhead: 2 } });
  assert.equal(yt, null);
  assert.equal(greg.daysAhead, 21);
});

test("poster: a time inside the spring-forward gap moves to the first valid time after it", () => {
  const w = wallTime("America/Chicago", "2027-03-14", 2, 30);
  assert.deepEqual([w.day, w.hour, w.minute, w.offset], ["2027-03-14", 3, 0, "-05:00"]);
  assert.equal(w.date, "2027-03-14T03:00:00-05:00");
  assert.equal(w.utc, Date.parse("2027-03-14T08:00:00Z"));
  assert.equal(wallTime("America/Chicago", "2027-03-14", 3, 0).date, "2027-03-14T03:00:00-05:00");
  assert.equal(wallTime("America/Chicago", "2027-03-14", 1, 59).date, "2027-03-14T01:59:00-06:00");
  assert.equal(wallTime("America/Phoenix", "2027-03-14", 2, 30).date, "2027-03-14T02:30:00-07:00");
});

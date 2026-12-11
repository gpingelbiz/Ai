import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { PKG_ROOT, writeJSON } from "./util.mjs";
import { photosDir, studioPaths, loadStudio } from "./content-studio.mjs";
import { kitTarget, gregTarget } from "./poster-target.mjs";
import { clientStatus } from "./client-status.mjs";
import { launcherPath, ensureLauncher } from "./launcher.mjs";
import { ROUTINE_TASKS, routineSetupFile, checkHeartbeats } from "./heartbeat.mjs";
import { isClientMode } from "./client-mode.mjs";

const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`);
/** Every routine command starts with this, so one allow rule covers them all. */
export const publishPrefix = ({ launcher, node, bin, home } = {}) => {
  // Order: a named launcher, a named node and bin, the launcher found in this home (only when a home is named), then this release.
  const found = launcher || (node || bin || !home ? null : launcherPath({ home }));
  if (found) return `${quote(found)} studio publish`;
  return `${quote(node ?? process.execPath)} ${quote(bin ?? path.join(PKG_ROOT, "bin", "reel.mjs"))} studio publish`;
};
const studioPrefix = (options) => publishPrefix(options).replace(/ publish$/, "");
const heartbeatLine = (studio, options, action, task) => `${studioPrefix(options)} heartbeat ${action} ${task} --studio ${quote(studio.paths.root)}`;
const heartbeatStart = (studio, options, task) => `First run this single Bash command, before any other work:
${heartbeatLine(studio, options, "start", task)}
This command checks ${quote(path.join(studio.paths.root, ".check-run"))} to choose a check run.
Read its JSON result. If checkRun is true, follow ONLY the CHECK RUN steps below and then STOP. If this command fails or its result is unclear, STOP without making or posting anything.

CHECK RUN
Use ToolSearch to find the Metricool tools ${task === "reel-publish" ? "getScheduledPosts, getBestTimeToPostByNetwork and createScheduledPost" : "getScheduledPosts and createScheduledPost"}. Find the tools only; do not call them. If discovery is unavailable, fail this check with a short reason and STOP.
Run this command to read this client's brand and scan the photo, Publish and Made folders:
${heartbeatLine(studio, options, "discover", task)}
If it fails, fail this check and STOP. Do not run any normal steps. Do not create, make, render, serve, upload, schedule or post anything. Do not call Metricool, Runway or ElevenLabs, even for a draft. After successful discovery run:
${heartbeatLine(studio, options, "done", task)}
Reply "Check complete" and STOP. Never continue from a check run into the normal steps.
END CHECK RUN

NORMAL RUN
On every exit, even when nothing is ready, run the final heartbeat command below. If any step fails, use heartbeat fail instead of done with a short plain reason such as 'Posting needs attention'. Never include keys or raw tool responses in the reason. Never retry a write with an unknown outcome; hold it for a person.
`;
const heartbeatEnd = (studio, options, task) => `Always finish the run, including when there is nothing to post, with:
${heartbeatLine(studio, options, "done", task)}
If any step failed, use this instead, replacing only SHORT_REASON with a short reason:
${heartbeatLine(studio, options, "fail", `${task} 'SHORT_REASON'`)}
`;

/** Allow only the routine's own commands, so an unattended run never stops on them. Everything else in the file stays. */
export function allowPublishCommands({ home = os.homedir(), ...options } = {}) {
  const file = path.join(home, ".claude", "settings.json");
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { if (e.code !== "ENOENT") return false; }
  const rule = `Bash(${publishPrefix({ ...options, home })} *)`;
  const allow = settings.permissions?.allow || [];
  if (!allow.includes(rule)) {
    settings.permissions = { ...settings.permissions, allow: [...allow, rule] };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(settings, null, 2));
    fs.renameSync(`${file}.tmp`, file);
  }
  return true;
}

const clock = (list) => list.join(", ");
const hourList = (hours) => hours.map((h) => `${String(h).padStart(2, "0")}:00`).join(", ");

/**
 * The one publish prompt, for a client's studio ("kit") and for Greg's Mini ("greg"). `target` comes from
 * poster-target.mjs. The numbers (hours, days, caps) come from target.poster; the post bodies come from the
 * `info` command, so Claude never builds a data block by hand. A kit also carries the heartbeat check; Greg's does not.
 */
export function posterPrompt(target, options = {}) {
  const greg = target.profile === "greg";
  const c = target.config, p = target.poster;
  const home = options.home || os.homedir();
  const studio = target.studio;
  const prefix = greg ? `node ${quote(path.join(home, "Ai", "reel-editor", "bin", "reel.mjs"))} studio publish` : publishPrefix(options);
  const suffix = greg ? `--profile greg${options.folder ? ` --folder ${quote(path.resolve(options.folder))}` : ""}` : `--studio ${quote(studio.paths.root)}`;
  const command = (action, args = "") => `${prefix} ${action}${args ? ` ${args}` : ""} ${suffix}`;
  const youtube = (action, args = "") => `node ${quote(path.join(home, "Ai", "reel-editor", "scripts", "publish-folder.mjs"))} ${action}${args ? ` ${args}` : ""}`;
  const grid = p.reelHours.length > 0, trialGrid = p.trialHours.length > 0;
  const trials = p.trialCopy || trialGrid;
  const days = greg ? p.daysAhead : 21;
  const stopLine = greg ? "and STOP" : "write the final heartbeat and STOP";
  let n = 0;
  const step = (text) => `${++n}. ${text}`;

  const facts = [
    `Fixed facts: blogId ${c.metricool.blogId}, timezone ${c.timezone}.${greg ? " Metricool brand officialgregpingel. America/Phoenix is UTC-07:00 all year, no daylight saving." : ""}`,
    greg
      ? "Networks: Instagram, plus the networks the info command lists for each post (TikTok, Facebook, LinkedIn and, for a vertical reel under 2:55, YouTube Shorts). A reel marked #igonly goes to Instagram only. Facebook uses the same title as TikTok. A failure on any network goes into the Scheduled.txt note."
      : "The networks, caption, cover and AI flag of every post come from the info command. Never add, remove or change one yourself.",
    "LinkedIn is only ever on the regular post, never on a trial copy or a story clip.",
    grid
      ? `Regular reels post only at ${clock(p.reelHours)}, up to ${p.reelsPerDay} a day, and a day fills in that order.${p.neverHours.length ? ` Never put a reel at ${hourList(p.neverHours)}.` : ""} Do not call getBestTimeToPostByNetwork.${greg ? ` Ignore any @ time in a folder name and say "requested time ignored, reel grid" in your reply.` : ""}`
      : `${p.reelsPerDay === 1 ? "One regular reel per day" : `Up to ${p.reelsPerDay} regular reels per day`} and at least two hours from every other post. Trial copies never take a regular reel day.`,
    trialGrid ? `Trial copies post only at ${clock(p.trialHours)}${p.trialsPerDay ? `, at most ${p.trialsPerDay} a day` : ""}${p.trialNextDay ? ", from the next day after the regular reel" : ""}. The slot command picks the time.` : "",
    p.storyClip ? `Every reel that is not a draft also gets a short story clip ${p.storyMinutesAfter} minutes after it, on Instagram and Facebook. Never post the full reel as a story.` : "",
    greg ? "A reel with a failed check or no caption comes back from scan with draft true: schedule it as a draft, with no trial copy and no story clip." : "A draft stays a draft: no trial copy and no story clip.",
  ].filter(Boolean).join("\n");

  const placeholders = `SLOT_JSON, TRIAL_SLOT_JSON, ${greg ? "SCHEDULED_JSON, YOUTUBE_ENTRY, UPLOAD, UPLOAD_THUMB, YOUTUBE_DATE, WHY, " : ""}REEL_ID, LOCAL_DATE, TRIAL_DATE, OWNER, MEDIA_URL, STATIC_URL, STORY_URL, STORY_DATE, ERROR_REASON, DROPPED, PLANNER_URL, POST_ID, NETWORKS, TRIAL_PLANNER_URL, TRIAL_POST_ID, STORY_PLANNER_URL, STORY_POST_ID`;
  const shapes = `Each scheduled entry is {"day":"YYYY-MM-DD","hour":H,"minute":M,"type":TYPE,"draft":true or false}. SLOT_JSON is {"scheduled":[...]}${grid ? "" : ` plus "taken" and "bestByDay"`}. TRIAL_SLOT_JSON is the same plus "trialCopy":true and "notBefore" set to the regular reel's day.`;

  const lines = [];
  lines.push(`---
name: reel-publish
description: ${greg ? "Hourly at :45, 7 AM to 8 PM Phoenix. Schedules every reel waiting in the Publish folder through Metricool." : "Schedule approved reels hourly at :45 from 7 AM to 8 PM."}
---
`);
  if (greg) {
    lines.push(`You are Greg Pingel's reel publish desk on the Mac Mini. Greg drops finished reels he wants posted into Desktop/Reels/Publish (the folder ~/Reels/publish). Dropping a reel there is his approval to post it. Your job each run: schedule ALL waiting reels through the Metricool connector in this one run${grid ? `, up to ${p.reelsPerDay} a day at ${clock(p.reelHours)} on the next free days` : ""}, schedule every waiting YouTube folder as a long YouTube video (step 4Y), and file each one. Do nothing else.`);
  } else {
    lines.push(heartbeatStart(studio, options, "reel-publish"));
    lines.push("Dropping a finished reel into Desktop/Reels/Publish is approval to post it. Schedule ALL ready reels through the Metricool connector in this run. Do nothing else.");
  }
  lines.push(facts);
  lines.push(`
Use each command below as one verbatim Bash command, substituting only the uppercase argument placeholders (${placeholders}). ${shapes} Quote substituted arguments safely as single shell arguments. Never use cd, pipes, redirects, && or compound commands. REEL_ID is the 32-character id field of each ready item in scan. Free text placeholders (ERROR_REASON${greg ? ", WHY" : ""}): write one line under 200 characters that starts with 'Metricool: ' (or 'Story: ' or 'Trial: ' where that fits), keep the name of the network the error is about (TikTok, Facebook, LinkedIn, YouTube) in it, replace every ' with ’ and never use double quotes, $ or backticks.${greg ? " WHY is the item's why: keep it as one line with the same quote rules, but no prefix." : ""} Never write a post body or a data block yourself: the info command returns the exact date and info for every create.
`);
  lines.push(step(`Run:
${command("scan")}
If ready is empty${greg ? " and youtube is empty" : ""}, reply "Nothing to publish", mention problems briefly, ${stopLine}. Make no connector calls. Anything in held waits for a person: never touch it.`));
  lines.push(step(`Call Metricool getScheduledPosts once for brandId ${c.metricool.blogId}, timezone ${c.timezone}, fromDate now through ${days} days from now. Build scheduled as objects {day,hour,minute,type,draft} in that timezone. Include EVERY network and drafts. Use REEL only for a regular Instagram reel, TRIAL_REEL for a trial, STORY for an Instagram story, ${greg ? "YOUTUBE for a long YouTube video (a post on youtube only whose youtubeData type is video; a Short is not), " : ""}and POST for everything else. Set draft true for a draft.${grid ? ` Keep draft reels as REEL with draft true. ${trialGrid ? ` In every slot command pass only the REEL, TRIAL_REEL${greg ? " and YOUTUBE" : ""} rows (the grid ignores the rest), to keep the command small.` : ""}` : ` Stories do not block feed slots. Build taken from non draft regular Instagram reel dates, or trial dates too when scan says trial true. Exclude draft reels from taken; represent them as POST in scheduled so their time still blocks.`}`));
  lines.push(step(grid
    ? "No best time lookup is needed: the reel grid sets the hours."
    : `Call getBestTimeToPostByNetwork once for brandId ${c.metricool.blogId}, socialNetwork instagram, timezone ${c.timezone}, the same dates. Build bestByDay with dates and hours ranked best first.`));
  const reel = [];
  reel.push(`a. Run:
${command("slot", "'SLOT_JSON'")}
The command also accounts for the local posts log, open claims and daily photo post times. If it returns null, report that there is no clear time and end only this reel loop: ${greg ? "go on to 4Y, then to the reply in step 5" : "go on to the reply in the last step, then write the final heartbeat"}. LOCAL_DATE is the dateTime it returns.
b. Claim the reel for this run BEFORE anything is posted:
${command("claim", "'REEL_ID' --date 'LOCAL_DATE'")}
It returns an owner: use it as OWNER in every command below for this reel. If claim says the reel may already be scheduled, or that it is held, skip this reel, say so in your reply and continue with the next one. Never work around a claim.
Then run:
${command("serve", "'REEL_ID' --owner 'OWNER'")}
It prints a temporary https video link as a JSON string: MEDIA_URL is that link without the quotes. It may take two minutes. If it fails, run the stop command in e, then the fail command in h, and go on to the next reel.
c. Run:
${command("info", "'REEL_ID' --part regular --media 'MEDIA_URL'")}
It returns date, info, networks and dropped.
d. Call createScheduledPost with blogId ${c.metricool.blogId}, the date from c and the info from c exactly as returned. Do not change the caption, the data blocks or the networks, and do not add a call to action. Never retry a create call with an uncertain result. Only count success when the response media URL starts with https://static.metricool.com.
If Metricool rejects the post with a clear error, run:
${command("info", "'REEL_ID' --part regular --media 'MEDIA_URL' --error 'ERROR_REASON' --dropped 'DROPPED'")}
DROPPED is the dropped list from the last info answer, comma separated, or empty the first time. If the answer says retry is true, call createScheduledPost once more with its date and info, and repeat this while retry is true. If retry is false, the post failed: go to h.
e. Always run this, including after a failure:
${command("stop")}`);
  if (trials) reel.push(`f. The trial copy. Only when reel.trialCopy is true, reel.draft is false, reel.post.trial is not null and the post from d was created on https://static.metricool.com:
First run:
${command("slot", "'TRIAL_SLOT_JSON'")}
If it returns null, skip the trial copy and record --trial-copy-failed 'Trial: no open trial time' in h. Otherwise TRIAL_DATE is its dateTime${trialGrid ? "; if it says full is true, say that the trial grid is full in your reply" : ""}. Then run:
${command("trial", "'REEL_ID' --owner 'OWNER' --date 'TRIAL_DATE'")}
Then run:
${command("info", "'REEL_ID' --part trial --media 'STATIC_URL'")}
STATIC_URL is the media URL from the createScheduledPost response that confirmed the regular post (after a retry the first response has none); it must start with https://static.metricool.com/ or the trial command refuses it. Call createScheduledPost ONCE with its date and info exactly. Never retry it and never create a second trial copy. Add its time to scheduled as TRIAL_REEL, never to taken. If it fails or the result is unclear, keep the regular post and record the reason in h.`);
  if (p.storyClip) reel.push(`g. The story clip. Only when reel.post.story is not null, reel.draft is false and the post from d was created on https://static.metricool.com:
Run:
${command("story", "'REEL_ID' --owner 'OWNER'")}
It cuts a short clip from the reel and prints a temporary link STORY_URL (a JSON string; use it without the quotes), a date STORY_DATE and dateTime. It may take two minutes. Then run:
${command("info", "'REEL_ID' --part story --media 'STORY_URL'")}
Call createScheduledPost ONCE with its date and info exactly. If Metricool rejects it and the error names Facebook, run the same info command with --error 'ERROR_REASON' --dropped '' added and, when retry is true, call createScheduledPost once more. Never post the full reel as a story and never retry an unclear result. Then ALWAYS run:
${command("stop")}
If the story command fails, run the stop command above first, post no story and record --story-clip-failed with the reason in h.`);
  reel.push(`h. Record the result. If the post from d was created on https://static.metricool.com, run this one command:
${command("done", "'REEL_ID' --owner 'OWNER' --date 'LOCAL_DATE' --planner 'PLANNER_URL' --id 'POST_ID' --networks 'NETWORKS'")}
NETWORKS is the networks list of the info answer that was created, comma separated. For every network the first info listed that is missing from NETWORKS, append --tiktok-failed, --facebook-failed, --youtube-failed or --linkedin-failed with 'ERROR_REASON', the error that dropped it.${trials ? ` When the trial copy was created append --trial-copy 'TRIAL_DATE' --trial-planner 'TRIAL_PLANNER_URL' --trial-id 'TRIAL_POST_ID'. When it failed or was unclear append --trial-copy-failed 'ERROR_REASON' --trial-date 'TRIAL_DATE' (leave --trial-date out when there was no date).` : ""}${p.storyClip ? ` When the story clip was created append --story-clip 'STORY_DATE' --story-id 'STORY_POST_ID' --story-planner 'STORY_PLANNER_URL', and --story-facebook-failed 'ERROR_REASON' when Facebook was dropped from it. When the story failed, was unclear, or was left out because the story command failed or was skipped, append --story-clip-failed 'ERROR_REASON'. Whenever reel.post.story is not null, done needs one story result.` : ""} These are arguments to that same single command. Draft status comes from scan and is preserved by done.
If done is refused, read its message, add the missing flag or fix the value, and run done again. Never run fail after a confirmed post and never create the post again.
If the first post failed, or its media was not confirmed on static.metricool.com, run:
${command("fail", "'REEL_ID' --owner 'OWNER' --why 'ERROR_REASON'")}
Continue to the next reel: after fail, serve, trial and story are refused for that reel, so run none of them again. Never call done on an unconfirmed post. If you cannot tell whether a create worked, run neither done nor fail: the claim keeps the reel held for a person to check, which is what we want. Never run publish release; only a person does that.
After a confirmed post add its slot to scheduled (REEL, with draft as in scan) so the next reel sees it.`);
  lines.push(step(`For EACH ready reel in order, one after another:\n${reel.join("\n")}`));
  if (greg) {
    lines.push(`\n4Y. LONG YOUTUBE VIDEOS. Only when the youtube list from step 1 has items. The scan lists them without their text, so first run:
${youtube("scan")}
Use only its items with "kind":"youtube" whose entry is in the youtube list; read their text, youtube, firstComment, upload and uploadThumb from it. Ignore its other items. For EACH one, in order:
a. Run:
${command("slot", `'{"youtube":true,"scheduled":SCHEDULED_JSON}'`)}
SCHEDULED_JSON is the scheduled list from step 2, plus the long videos this run already scheduled as type YOUTUBE (with \"draft\": true when that item is a draft), ${trialGrid ? "keeping only its REEL, TRIAL_REEL and YOUTUBE rows." : ""} It returns the next day at ${p.youtubeHour} (at most one long video a day); its date is the date for the create. If it returns null, report that there is no open day and stop 4Y.
b. When the item has "needsFit": true, run this with the Bash timeout set to 600000:
${youtube("fit", "'YOUTUBE_ENTRY'")}
It prints "upload" and "uploadThumb"; use those two instead of the scan's. If it fails, run the fail command in e.
c. Run:
${youtube("serve", "'UPLOAD' --thumb 'UPLOAD_THUMB'")}
It prints JSON {"video":"LINK","thumbnail":"LINK"} (up to two minutes). When uploadThumb is null run this instead and leave videoThumbnailUrl out in d:
${youtube("serve", "'UPLOAD'")}
d. Call createScheduledPost once with blogId ${c.metricool.blogId}, the slot date, and info {"autoPublish":true,"draft":<item.draft>,"descendants":[],"firstCommentText":<item.firstComment exactly>,"hasNotReadNotes":false,"media":["<video link>"],"mediaAltText":[],"videoThumbnailUrl":"<thumbnail link>","providers":[{"network":"youtube"}],"publicationDate":{"dateTime":"<slot dateTime>","timezone":"${c.timezone}"},"shortener":false,"smartLinkData":{"ids":[]},"text":<item.text exactly>,"youtubeData":<item.youtube exactly>}. The text and the title in youtubeData are the item's, character for character. Never post a YouTube item to Instagram, TikTok, Facebook or LinkedIn. If it is rejected and the error names the thumbnail, call it ONCE more without videoThumbnailUrl and remember "thumbnail not set: <error>; set it in Studio". If it is rejected and the error names the first comment, call it ONCE more with "firstCommentText":"" and remember "first comment not posted: <error>". Anything else: no retry, and never retry an unclear result.
e. Always run:
${youtube("stop")}
If the response's media URL starts with https://static.metricool.com, run:
${youtube("done", "'YOUTUBE_ENTRY' --planner 'PLANNER_URL' --date 'YOUTUBE_DATE' --networks youtube")}
(only when item.draft is true append --draft --why 'WHY'). YOUTUBE_DATE is the slot date. Otherwise run:
${youtube("fail", "'YOUTUBE_ENTRY' --why 'ERROR_REASON'")}
A long YouTube video never gets a trial copy, a story clip or a reel slot.`);
  }
  lines.push(`${greg ? "5" : n + 1}. ${greg
    ? `Reply with one line per reel and per YouTube video: what was scheduled (or saved as a draft) and when, the networks, when its trial copy and story clip go out (or why not), or what failed, including any "TikTok failed", "Facebook failed", "YouTube failed", "LinkedIn failed", "thumbnail not set" or "requested time ignored, reel grid" note.`
    : `Reply with one short line per reel: scheduled or draft, day and time, networks, trial result, story result or failure.`}`);
  lines.push(greg
    ? `
Never: post anything that did not come from scan; schedule a regular reel at any time other than ${clock(p.reelHours)}, or a trial copy off the trial grid; make more than one trial copy per reel; post the full reel as a story; put LinkedIn on a trial copy, a story clip or a long YouTube video; edit a caption; use createScheduledPostForReview; post to any network other than Instagram, TikTok, Facebook, YouTube and LinkedIn; put two long YouTube videos on the same day or at any time but ${p.youtubeHour}; touch any other Metricool post; open, read or change anything outside ~/Reels/publish and ~/Ai/reel-editor; send messages to anyone. iMessage and the GHL desks are not yours.
`
    : `
Never post anything absent from scan, change other posts, create more than one trial copy, post the full reel as a story, put LinkedIn on a trial copy or a story clip, edit a caption, use createScheduledPostForReview, send messages, or use networks absent from scan. Keep this Mac on and the Claude app open.
${heartbeatEnd(studio, options, "reel-publish")}`);
  return lines.join("\n");
}

export function routinePrompt(studio, options = {}) {
  return posterPrompt(kitTarget(studio), options);
}

export function dailyPostsPrompt(studio, options = {}) {
  const c = studio.config;
  const command = (action, args = "") => `${publishPrefix(options).replace(/ publish$/, " posts")} ${action}${args ? ` ${args}` : ""} --studio ${quote(studio.paths.root)}`;
  return `---
name: daily-posts
description: Make and schedule carousels and static posts at 6 AM and noon.
---
${heartbeatStart(studio, options, "daily-posts")}
Make and schedule only the posts returned by ready. Fixed facts: blogId ${c.metricool.blogId}, timezone ${c.timezone}, daysAhead ${c.daysAhead}. Keep this Mac on and the Claude app open.
Use each command below verbatim as one Bash command. Substitute only SCHEDULED_JSON, POST_ID, LOCAL_DATE, PLANNER_URL, METRICOOL_ID, ERROR_REASON. Quote each safely as a single shell argument. Never use cd, pipes, redirects or compound commands.
1. Run:
${command("scan")}
If work is false write the final heartbeat and STOP with no connector calls.
2. Call Metricool getScheduledPosts once for brandId ${c.metricool.blogId}, timezone ${c.timezone}, fromDate today through daysAhead days from today. Include EVERY network and drafts. Map to {day,hour,minute,type} in that timezone. REEL means only regular Instagram reels, TRIAL_REEL means trials, STORY means Instagram stories, POST means everything else. Draft reels are POST. Include id and plannerUrl when available, and no post text. SCHEDULED_JSON is this complete array.
3. Run:
${command("make", "'SCHEDULED_JSON'")}
4. Run:
${command("wait")}
Repeat wait while running is true; each wait returns within two minutes. Making posts can take many minutes. Never start another make while one is running. If making failed, still process ready and finish.
5. Run:
${command("ready")}
6. For each ready post, oldest first, run this with the Bash timeout set to 600000:
${command("serve", "'POST_ID'")}
Call Metricool createScheduledPost once with blogId, date and info returned by ready, filling only info.media with the https URLs from serve in slide order. Keep mediaAltText, text, draft, AI flag, networks and all other info exactly. date includes the correct UTC offset for ${c.timezone} on that day. No best time lookup is needed. Never retry an uncertain create. Only success when the response media URL starts with https://static.metricool.com.
Always run this after a create, including a failure:
${command("stop")}
After a confirmed success run this, with LOCAL_DATE set to the date returned by ready:
${command("done", "'POST_ID' --date 'LOCAL_DATE' --planner 'PLANNER_URL' --id 'METRICOOL_ID'")}
If serve failed, so createScheduledPost was never called, run:
${command("fail", "'POST_ID' --why 'ERROR_REASON' --not-sent")}
If createScheduledPost failed or its media was unconfirmed run:
${command("fail", "'POST_ID' --why 'ERROR_REASON'")}
Never call done on an unconfirmed post. Continue to the next ready post. Never retry that post in this run.
7. Always run last, including after errors:
${command("finish")}
Reply with one short line per post: scheduled or draft, day and time, or failure.
Never touch other posts, use createScheduledPostForReview, send messages, or change the supplied copy. In normal runs only use Bash and the Metricool tools getScheduledPosts and createScheduledPost.
${heartbeatEnd(studio, options, "daily-posts")}
`;
}

export function allowPostsCommands({ home = os.homedir(), ...options } = {}) {
  const file = path.join(home, ".claude", "settings.json");
  let settings;
  try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") return false; settings = {}; }
  const rule = `Bash(${publishPrefix({ ...options, home }).replace(/ publish$/, " posts")} *)`;
  const allow = settings.permissions?.allow || [];
  if (!allow.includes(rule)) {
    settings.permissions = { ...settings.permissions, allow: [...allow, rule] };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(settings, null, 2)); fs.renameSync(`${file}.tmp`, file);
  }
  return true;
}

const setupProblem = "Open Claude, then Code, and paste the setup request again.";
const readRecord = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const runProblem = (id) => `Open Claude, then Code, then Scheduled, and press Run now on ${id}`;
const conflictProblem = (id) => `${id} already uses another folder. Open Claude, then Code, then Scheduled, and check that task before setting up this client.`;

/** Unknown task folders are left alone, including old tasks with no ownership record. */
function checkTaskFolder(skill, root, id) {
  const dir = path.dirname(skill);
  try {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(conflictProblem(id));
  } catch (e) { if (e.code === "ENOENT") return; throw e; }
  for (const file of [skill, path.join(dir, "reel-owner.json")]) {
    try { if (fs.lstatSync(file).isSymbolicLink()) throw new Error(conflictProblem(id)); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  const owner = readRecord(path.join(dir, "reel-owner.json"));
  if (owner) {
    if (owner.folder === root) return;
    throw new Error(conflictProblem(id));
  }
  // Older Reel tasks already name their folder on every command line.
  let text = "";
  try { text = fs.readFileSync(skill, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  const commands = text.split("\n").filter((line) => / studio (publish|posts) /.test(line));
  if (commands.length && commands.every((line) => line.endsWith(` --studio ${quote(root)}`))) return;
  throw new Error(conflictProblem(id));
}

export function writeRoutine(studio, { home = os.homedir(), now = new Date(), ...rest } = {}) {
  const options = { ...rest, home };
  const root = path.resolve(studio.paths.root);
  const tasks = ROUTINE_TASKS.filter((t) => t.id === "reel-publish" || studio.config.daily.publisher === "claude" || isClientMode());
  const outputs = tasks.map(({ id }) => ({
    id,
    file: path.join(studio.paths.state, `${id}-routine.md`),
    skill: path.join(home, ".claude", "scheduled-tasks", id, "SKILL.md"),
  }));
  // Check every task before writing either copy or changing the previous setup nonce.
  for (const out of outputs) checkTaskFolder(out.skill, root, out.id);
  const nonce = randomUUID();
  for (const out of outputs) {
    const prompt = out.id === "reel-publish" ? routinePrompt(studio, options) : dailyPostsPrompt(studio, options);
    for (const target of [out.file, out.skill]) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, prompt);
    }
    writeJSON(path.join(path.dirname(out.skill), "reel-owner.json"), { folder: root });
  }
  writeJSON(routineSetupFile(root), { nonce, at: now.toISOString(), folder: root, tasks });
  // The first scheduled run is safe even if it starts before the person presses Run now.
  checkHeartbeats(root, { now });
  const [publish, daily = null] = outputs;
  const receipt = `${studioPrefix(options)} routine-receipt --nonce ${quote(nonce)} --tasks 'TASKS_JSON' --studio ${quote(root)}`;
  const setup = `First list scheduled tasks before creating or updating anything. Discover the scheduled task tools if needed. Never touch other tasks. Only this client's tasks ${tasks.map((t) => t.id).join(" and ")} may be changed.
Check the actual working folder of each existing task with either name. If it differs from ${quote(root)}, or you cannot confirm its folder, STOP and report a conflict. Do not change, delete or replace that task or its prompt folder.
For each of this client's tasks, update it if it exists or create it using create_scheduled_task if it does not. Make each an enabled LOCAL task, never a cloud task, with working folder ${quote(root)}:
${tasks.map((t) => `taskId ${t.id}, cron ${t.schedule}, complete prompt from ${quote(outputs.find((out) => out.id === t.id).file)}.`).join("\n")}
Then use ToolSearch to find the Metricool tools getScheduledPosts, getBestTimeToPostByNetwork and createScheduledPost, and add their exact full tool names to permissions.allow in ${quote(path.join(home, ".claude", "settings.json"))}, keeping everything else in that file, so later runs do not stop to ask.
List scheduled tasks again. Read their actual enabled state, cron schedule and working folder from this second list. Confirm ${tasks.length === 2 ? "both tasks run" : "the task runs"} locally. Do not guess these values from the prompt files. If a task is missing, uses a different folder or is not local, STOP and report the problem.
Then run this one Bash command, replacing only TASKS_JSON with the actual JSON array from that list, safely quoted as one shell argument:
${receipt}
Each array entry has exactly {"id": taskId, "enabled": true or false, "schedule": cron string, "folder": absolute working folder}. Include only this client's tasks. Never include keys, prompts or other task data.
Tell me to open Claude, then Code, then Scheduled, and press Run now once on each task. The check only finds tools, reads the brand and scans folders. Posting stays pending until ${tasks.length === 2 ? "both checks finish" : "the check finishes"}. Keep this Mac on and the Claude app open.`;
  return { file: publish.file, skill: publish.skill, daily, nonce, setup };
}

/** The app supplies observed task data, never its prompt or credentials. */
export function writeRoutineReceipt(studioRoot, { nonce, tasks, now = new Date() } = {}) {
  const root = studioPaths(studioRoot).root;
  const setup = readRecord(routineSetupFile(root));
  if (!setup?.nonce || nonce !== setup.nonce || !Array.isArray(setup.tasks) || !setup.tasks.length || setup.tasks.some((t) => !ROUTINE_TASKS.some((expected) => expected.id === t?.id))) throw new Error(setupProblem);
  if (!Array.isArray(tasks) || tasks.length !== setup.tasks.length || setup.tasks.some(({ id }) => tasks.filter((t) => t?.id === id).length !== 1)) throw new Error(setupProblem);
  const clean = tasks.map((t) => {
    if (typeof t.enabled !== "boolean" || typeof t.schedule !== "string" || typeof t.folder !== "string" || !path.isAbsolute(t.folder)) throw new Error(setupProblem);
    return { id: t.id, enabled: t.enabled, schedule: t.schedule, folder: t.folder };
  });
  const receipt = { nonce, at: now.toISOString(), tasks: clean };
  writeJSON(path.join(root, "routines.json"), receipt);
  return receipt;
}

export function routineReceiptCommand(args) {
  const { values, positionals } = parseArgs({ args, options: { nonce: { type: "string" }, tasks: { type: "string" }, studio: { type: "string" } }, allowPositionals: true, strict: true });
  let tasks;
  try { tasks = JSON.parse(values.tasks); } catch { throw new Error(setupProblem); }
  if (positionals.length) throw new Error(setupProblem);
  const receipt = writeRoutineReceipt(values.studio, { nonce: values.nonce, tasks });
  console.log("Routine details saved. Run both checks in Claude.");
  return receipt;
}

export function verifyRoutines(studioRoot) {
  const root = studioPaths(studioRoot).root;
  const setup = readRecord(routineSetupFile(root));
  const receipt = readRecord(path.join(root, "routines.json"));
  const tasks = Array.isArray(receipt?.tasks) ? receipt.tasks : [];
  const result = (problem) => ({ ok: !problem, tasks, problem });
  if (!setup?.nonce || setup.folder !== root || !Array.isArray(setup.tasks) || setup.tasks.some((t) => !ROUTINE_TASKS.some((expected) => expected.id === t?.id)) || receipt?.nonce !== setup.nonce || !Number.isFinite(Date.parse(receipt?.at)) || !Number.isFinite(Date.parse(setup.at)) || Date.parse(receipt.at) < Date.parse(setup.at)) return result(setupProblem);
  const beats = readRecord(path.join(root, "heartbeat.json"));
  const checkFile = path.join(root, ".check-run");
  const check = readRecord(checkFile);
  if (fs.existsSync(checkFile) && (!check?.id || check.nonce !== setup.nonce)) return result(setupProblem);
  // Legacy studios keep their original single task. Client setups always require both.
  const expected = isClientMode() ? ROUTINE_TASKS : ROUTINE_TASKS.filter((t) => setup.tasks?.some((x) => x.id === t.id));
  if (!expected.length || tasks.length !== expected.length) return result(setupProblem);
  for (const { id, schedule } of expected) {
    const matches = tasks.filter((t) => t?.id === id);
    if (matches.length !== 1) return result(setupProblem);
    const task = matches[0];
    if (task.folder !== root) return result(`Open Claude, then Code, then Scheduled, and choose ${root} as the folder for ${id}.`);
    if (task.enabled !== true) return result(`Open Claude, then Code, then Scheduled, and turn on ${id}.`);
    if (task.schedule !== schedule) return result(`Open Claude, then Code, then Scheduled, and paste the setup request again to fix the times for ${id}.`);
    const done = beats?.tasks?.[id]?.checkDone;
    if (done?.nonce !== setup.nonce || !done?.id || (check && done.id !== check.id) || !Number.isFinite(Date.parse(done?.at)) || Date.parse(done.at) < Date.parse(setup.at)) return result(runProblem(id));
  }
  return result(null);
}

export function allowHeartbeatCommands({ home = os.homedir(), ...options } = {}) {
  const file = path.join(home, ".claude", "settings.json");
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") return false; }
  const rule = `Bash(${studioPrefix({ ...options, home })} heartbeat *)`;
  const allow = settings.permissions?.allow || [];
  if (!allow.includes(rule)) {
    settings.permissions = { ...settings.permissions, allow: [...allow, rule] };
    writeJSON(file, settings);
  }
  return true;
}

/** Install preparation only. The desktop app itself must register the task. */
export function openRoutineSetup(studio, { run = spawnSync, home = os.homedir(), appExists, ...options } = {}) {
  const routine = writeRoutine(studio, { home, ...options });
  const notes = [];
  if (!allowPublishCommands({ home, ...options })) notes.push("Could not update your Claude settings file, so Claude may ask before it posts. Answer yes when it does.");
  if (routine.daily && !allowPostsCommands({ home, ...options })) notes.push("Could not update your Claude settings file. Answer yes if Claude asks before making posts.");
  if (!allowHeartbeatCommands({ home, ...options })) notes.push("Answer yes if Claude asks to save a routine check.");
  const app = ["/Applications/Claude.app", path.join(home, "Applications", "Claude.app")].find((file) => fs.existsSync(file));
  const installed = appExists ?? !!app;
  if (!installed) {
    run("open", ["https://claude.com/download"]);
    notes.push("Download Claude from https://claude.com/download and drag Claude into Applications. Then open it and continue with the copied request.");
  }
  const copied = run("pbcopy", [], { input: routine.setup, encoding: "utf8" });
  if (installed) run("open", app ? [app] : ["-a", "Claude"]);
  notes.push(copied.status === 0 ? "The setup request is copied. Open the Code tab in Claude, paste, then press Return." : `Open the Code tab in Claude and paste this request: ${routine.setup}`);
  notes.push("Posting setup is pending. In Claude, open Code, then Scheduled, and press Run now on each task once. The checks do not post anything. Keep your Mac on and Claude open.");
  return notes;
}

export function kitFolders(studio, { home = os.homedir() } = {}) {
  const desk = path.join(home, "Desktop", "Reels");
  fs.mkdirSync(desk, { recursive: true });
  const old = path.join(home, "Desktop", "Content Studio");
  try { if (fs.lstatSync(old).isSymbolicLink()) fs.unlinkSync(old); } catch (e) { if (e.code !== "ENOENT") throw e; }
  const raw = studio.paths.rawReels;
  if (studio.config.reels.rawIntake === false && fs.existsSync(raw)) {
    const target = path.join(home, "Reels", "raw-broll");
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(raw)) {
      const from = path.join(raw, name);
      if (!/\.(mov|mp4|m4v)$/i.test(name) || !fs.statSync(from).isFile()) continue;
      let to = path.join(target, name);
      for (let k = 2; fs.existsSync(to); k++) to = path.join(target, `${path.parse(name).name} (${k})${path.extname(name)}`);
      fs.renameSync(from, to);
    }
    if (!fs.readdirSync(raw).length) fs.rmdirSync(raw);
  }
  const status = path.join(studio.paths.root, "STATUS.txt");
  if (!fs.existsSync(status)) fs.writeFileSync(status, "Ready. Keep your Mac on and the Claude app open.\n");
  fs.mkdirSync(path.join(studio.paths.root, "Filming packs"), { recursive: true });
  for (const [name, target] of [["Brand", studio.paths.brand], ["Filming packs", path.join(studio.paths.root, "Filming packs")], ["Publish", studio.paths.publish], ["Photos", photosDir(studio.config, studio.paths)], ["Made", studio.paths.made], ["STATUS.txt", status]]) {
    const link = path.join(desk, name);
    try { fs.lstatSync(link); } catch (e) { if (e.code !== "ENOENT") throw e; fs.symlinkSync(target, link); }
  }
}

const OLD_RELEASE_RULE = /^Bash\(\S+\/runtime\/[^/ ]+\/bin\/node \S+\/\.local\/share\/reel-editor\/releases\/[^/ ]+\/bin\/reel\.mjs studio (publish|posts|heartbeat) \*\)$/;
const writeIfChanged = (file, text) => {
  let old = null;
  try { old = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (old === text) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return true;
};

/**
 * Point this studio's routines at the launcher, so they keep working after the next update switches releases.
 * Rewrites only the prompt copies (SKILL.md and .studio/<id>-routine.md) of tasks this studio owns (their
 * reel-owner.json names this folder), and only when the text changed. Never touches the setup nonce, routine-setup.json,
 * routines.json or reel-owner.json, so the saved setup check stays valid. Old release-path allow rules are swapped for
 * launcher rules in the settings file. Runs from the NEW release (the weekly job spawns the launcher), so it renders the new text.
 */
export function refreshRoutines({ home, studioRoot, launcher, now = new Date() } = {}) {
  if (!home) throw new Error("refreshRoutines needs the home folder");
  ensureLauncher({ home });
  const found = launcher || launcherPath({ home });
  const studio = loadStudio(studioRoot);
  const root = path.resolve(studio.paths.root);
  const tasks = [], mine = [];
  const dirOf = (id) => path.join(home, ".claude", "scheduled-tasks", id);
  const skillText = (id) => { try { return fs.readFileSync(path.join(dirOf(id), "SKILL.md"), "utf8"); } catch { return ""; } };
  // Which tasks are this studio's: the same rule setup uses (an owner file naming this folder, or an older task whose
  // every studio command line ends with --studio <root>). Anything else is never touched.
  for (const { id } of ROUTINE_TASKS) {
    const dir = dirOf(id), skill = path.join(dir, "SKILL.md");
    try {
      const stat = fs.lstatSync(dir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) { tasks.push({ id, status: "skipped", why: "task folder is a link" }); continue; }
    } catch (e) { if (e.code === "ENOENT") { tasks.push({ id, status: "skipped", why: "no task on this Mac" }); continue; } throw e; }
    try { checkTaskFolder(skill, root, id); } catch { tasks.push({ id, status: "skipped", why: "task belongs to another folder or is unknown" }); continue; }
    if (!found) { tasks.push({ id, status: "skipped", why: "no launcher on this Mac" }); continue; }
    tasks.push({ id, status: "pending" });
    mine.push(id);
  }
  const settingsFile = path.join(home, ".claude", "settings.json");
  let settings = {}, settingsOk = true;
  try { settings = JSON.parse(fs.readFileSync(settingsFile, "utf8")); if (!settings || typeof settings !== "object" || Array.isArray(settings)) settingsOk = false; }
  catch (e) { if (e.code !== "ENOENT") settingsOk = false; }
  const rules = { added: 0, removed: 0 };
  const done = () => ({ launcher: found || null, tasks, rules });
  if (mine.length && !settingsOk) {
    // New commands without an allow rule would make every unattended run stop and ask. Leave the routines as they are.
    for (const task of tasks) if (task.status === "pending") Object.assign(task, { status: "skipped", why: "Claude settings file could not be read" });
    try { clientStatus(studio.paths, "routine", "Posting setup needs a check. Paste the posting setup again in Claude.", now, { home }); } catch {}
    return { ...done(), status: "skipped", why: "Claude settings file could not be read" };
  }
  for (const task of tasks) {
    if (task.status !== "pending") continue;
    const options = { launcher: found, home };
    const prompt = task.id === "reel-publish" ? routinePrompt(studio, options) : dailyPostsPrompt(studio, options);
    const changed = [path.join(studio.paths.state, `${task.id}-routine.md`), path.join(dirOf(task.id), "SKILL.md")].map((file) => writeIfChanged(file, prompt));
    task.status = changed.some(Boolean) ? "updated" : "same";
  }
  if (mine.length) {
    const before = Array.isArray(settings.permissions?.allow) ? settings.permissions.allow : [];
    // An old rule stays while a task this run skipped still runs commands with that prefix.
    const skippedText = tasks.filter((t) => t.status === "skipped").map((t) => skillText(t.id)).join("\n");
    const stillUsed = (rule) => skippedText.includes(`${rule.slice(5).replace(/ studio (publish|posts|heartbeat) \*\)$/, "")} studio `);
    const kept = before.filter((rule) => !(typeof rule === "string" && OLD_RELEASE_RULE.test(rule) && !stillUsed(rule)));
    rules.removed = before.length - kept.length;
    const options = { launcher: found, home };
    const next = [...kept];
    for (const rule of [`Bash(${publishPrefix(options)} *)`, `Bash(${publishPrefix(options).replace(/ publish$/, " posts")} *)`, `Bash(${studioPrefix(options)} heartbeat *)`]) if (!next.includes(rule)) { next.push(rule); rules.added++; }
    if (rules.added || rules.removed) writeJSON(settingsFile, { ...settings, permissions: { ...settings.permissions, allow: next } });
  } else if (!found) {
    // Without a launcher the old routine keeps its release paths, which stop working two updates later.
    const stale = ROUTINE_TASKS.some(({ id }) => [...skillText(id).matchAll(/\S+\/releases\/[^/ ]+\/bin\/reel\.mjs/g)].some((m) => !fs.existsSync(m[0].replace(/^'/, ""))));
    if (stale && tasks.some((t) => t.why === "no launcher on this Mac")) {
      try { clientStatus(studio.paths, "routine", "Posting setup is out of date. Paste the posting setup again.", now, { home }); } catch {}
    }
  }
  return done();
}

/** `reel publish routine --profile greg --print [--home <dir>] [--folder <dir>]`: print the Mini's prompt; nothing is written or changed. */
export function publishRoutineCommand(args) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, strict: true, options: { profile: { type: "string" }, print: { type: "boolean" }, home: { type: "string" }, folder: { type: "string" } } });
  if (positionals[0] !== "routine" || positionals.length !== 1) throw new Error("Use: reel publish routine --profile greg --print");
  if (values.profile !== "greg") throw new Error("Use --profile greg");
  if (!values.print) throw new Error("Only --print is supported. The Mini's task is changed by hand.");
  const home = values.home ? path.resolve(values.home) : os.homedir();
  const prompt = posterPrompt(gregTarget({ home, folder: values.folder }), { home, folder: values.folder });
  process.stdout.write(prompt);
  return prompt;
}

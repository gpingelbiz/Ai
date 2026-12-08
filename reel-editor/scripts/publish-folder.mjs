#!/usr/bin/env node
// The Publish folder's commands, run by the hourly "reel-publish" task (and by hand):
//   node scripts/publish-folder.mjs scan           JSON: the next reel to post, or {"next":null}
//   node scripts/publish-folder.mjs slot '<json>'  JSON: the posting day/hour from {taken:[days], busy:{day:[hours]}, bestByDay:{day:[hours]}, notBefore}
//   node scripts/publish-folder.mjs serve <video>  opens a temporary public link to that one video, prints it
//   node scripts/publish-folder.mjs serve <video> --thumb <image>   one tunnel for both, prints {"video":..,"thumbnail":..}
//   node scripts/publish-folder.mjs fit <entry>    a YouTube folder: make the Metricool copy (under 500 MB, H.264) and
//                                                  thumbnail copy when it needs them, print what will upload
//   node scripts/publish-folder.mjs stop           closes it
//   node scripts/publish-folder.mjs done <entry> --planner <url> --date <iso> [--trial] [--networks instagram,tiktok]
//        [--trial-copy <iso> --trial-planner <url> | --trial-copy-failed <text>] [--draft] [--why <text>]
//   node scripts/publish-folder.mjs fail <entry> --why <text>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scan, readItem, fileItem, serve, servePair, stop, serveChild, pickSlot, publishMasterCheck, findSource, ROOT } from "../src/publish-folder.mjs";
import { fitItem } from "../src/publish-youtube.mjs";

const notify = (title, msg) => { try { spawnSync("osascript", ["-e", `display notification ${JSON.stringify(msg)} with title ${JSON.stringify(title)}`]); } catch {} };

const args = process.argv.slice(2);
const [cmd, a1] = args;
const opt = (k) => { const i = args.indexOf(k); return i > 0 ? args[i + 1] : ""; };
const out = (v) => console.log(JSON.stringify(v, null, 1));

switch (cmd) {
  case "scan": {
    const items = scan();
    const blocked = items.filter((i) => i.masterFailure);
    for (const item of blocked) console.error(`[reel] Publish skipped "${item.entry}": ${item.masterFailure}`);
    const ready = items.filter((i) => i.video && !i.waiting && !i.problem && !i.masterFailure);
    for (const item of ready) if (item.warning) console.error(`[reel] Publish warning "${item.entry}": ${item.warning}`);
    out({ folder: ROOT, next: ready[0] || null, ready, waiting: items.filter((i) => i.waiting).map((i) => i.entry), problems: items.filter((i) => i.problem || i.masterFailure).map((i) => ({ entry: i.entry, problem: i.problem || i.masterFailure })), queued: ready.length });
    break;
  }
  case "slot": {
    const j = JSON.parse(a1 || "{}");
    out(pickSlot({ now: new Date(), taken: j.taken || [], busy: j.busy || {}, bestByDay: j.bestByDay || {}, tz: j.tz || "America/Phoenix", notBefore: j.notBefore || null }));
    break;
  }
  case "serve": {
    const video = path.resolve(a1);
    const source = fs.existsSync(video) ? findSource(path.basename(video), fs.statSync(video).size) : null;
    const { reason } = publishMasterCheck(video, source || {});
    if (reason) {
      console.error(`[reel] Publish skipped "${video}": ${reason}`);
      process.exit(1);
    }
    const thumb = opt("--thumb");
    if (thumb) out(await servePair(video, path.resolve(thumb), { script: fileURLToPath(import.meta.url) }));
    else console.log(await serve(video, { script: fileURLToPath(import.meta.url) }));
    break;
  }
  case "serve-child": await serveChild(args.slice(1).map((f) => path.resolve(f))); break;
  case "fit": {
    const item = readItem(a1, { settle: 0 });
    if (item?.kind !== "youtube" || !item.video) { console.error(`not a YouTube folder in ${ROOT}: ${a1}`); process.exit(1); }
    if (item.problem) { console.error(`[reel] ${a1}: ${item.problem}`); process.exit(1); }
    try {
      const r = fitItem(item);
      if (r.video) console.error(`[reel] Metricool copy: ${Math.round(r.video.bytes / 1048576)} MB at ${r.video.videoKbps} kbps (${item.fitWhy})`);
    } catch (e) { console.error(`[reel] ${a1}: ${e.message}`); process.exit(1); }
    const again = readItem(a1, { settle: 0 });
    out({ entry: a1, upload: again.upload, uploadThumb: again.uploadThumb, needsFit: again.needsFit, bytes: fs.statSync(again.upload).size });
    process.exit(again.needsFit ? 1 : 0);
  }
  case "stop": console.log((await stop()) ? "closed" : "nothing open"); break;
  case "done":
  case "fail": {
    const item = readItem(a1, { settle: 0 });
    if (!item?.video) { console.error(`not found in ${ROOT}: ${a1}`); process.exit(1); }
    if (item.masterFailure) {
      console.error(`[reel] Publish skipped "${a1}": ${item.masterFailure}`);
      process.exit(1);
    }
    const date = opt("--date");
    const nets = opt("--networks").toLowerCase();
    const receipt = item.kind === "youtube" && cmd === "done"
      ? [args.includes("--draft") ? `Saved as a DRAFT in Metricool for you to look at (${opt("--why") || "flagged"}); it will not post until you schedule it there.` : `Scheduled to post on YouTube at ${date}.`,
        ...(item.warning ? [`Posted with a warning: ${item.warning}`] : []),
        `Title: ${item.title}`, `Thumbnail: ${item.thumbnail ? path.basename(item.thumbnail) : "(none)"}${item.pair ? ` (pair ${item.pair.n}, ${item.pair.job})` : ""}`,
        item.upload !== item.video ? `Uploaded the Metricool copy (${Math.round(fs.statSync(item.upload).size / 1048576)} MB, under its 500 MB limit); the full master stays here.` : null,
        `Metricool: ${opt("--planner") || "(no link returned)"}`, "",
        ...(item.studio?.length ? ["Optional, in YouTube Studio after it posts (Metricool can't do these):", ...item.studio.map((x) => `- ${x}`), ""] : []),
        "Description:", item.text, "", ...(item.firstComment ? ["First comment:", item.firstComment, ""] : [])].filter((x) => x != null).join("\n")
      : cmd === "done"
      ? [args.includes("--draft") ? `Saved as a DRAFT in Metricool for you to look at (${opt("--why") || "flagged"}); it will not post until you schedule it there.` : `Scheduled to post on Instagram at ${date}.`, ...(item.warning ? [`Posted with a warning: ${item.warning}`] : []), ...(args.includes("--trial") || item.trial ? ["Trial Reel: yes. Instagram shows it to non-followers first."] : []), ...(opt("--trial-copy") ? [`Trial copy: the same reel also goes out as a Trial Reel (non-followers only) at ${opt("--trial-copy")}. Your followers already get the regular one, so don't share the trial copy to them. Metricool: ${opt("--trial-planner") || "(no link returned)"}`] : []), ...(opt("--trial-copy-failed") ? [`Trial copy not posted: ${opt("--trial-copy-failed")}`] : []), ...(nets.includes("tiktok") ? ["Also posted to TikTok."] : []), ...(nets.includes("linkedin") ? ["Also posted to LinkedIn."] : []), ...(opt("--linkedin-failed") ? [`LinkedIn not posted: ${opt("--linkedin-failed")}`] : []), ...(nets.includes("youtube") ? [`Also posted to YouTube as a Short${item.youtube?.title ? `: "${item.youtube.title}"` : ""}.`] : []), ...(opt("--youtube-failed") ? [`YouTube Short not posted: ${opt("--youtube-failed")}`] : []), `Metricool: ${opt("--planner") || "(no link returned)"}`, "", "Posted text:", item.text, "", ...(item.notes?.length ? ["The render reviewer noted (check it on the reel; it can be wrong):", ...item.notes.map((n) => `- ${n}`), ""] : [])].join("\n")
      : [`Not posted: ${opt("--why") || "unknown error"}`, "Fix it and drop the folder in Publish again.", ""].join("\n");
    const where = fileItem(item, { status: cmd === "done" ? "scheduled" : "failed", receipt });
    const name = item.entry.replace(/\.(mp4|mov|m4v)$/i, "");
    if (cmd === "fail") notify("Reel not posted", `${name}: ${opt("--why") || "error"}`);
    else if (args.includes("--draft")) notify("Reel saved as a draft", `${name}: ${opt("--why") || "flagged"}. Look at it in Metricool.`);
    else if (item.kind === "youtube") notify(item.warning ? "YouTube video scheduled with a warning" : "YouTube video scheduled", `${item.title} posts on YouTube ${date.replace("T", " ").slice(0, 16)}${item.warning ? `: ${item.warning}` : ""}`);
    else notify(item.warning ? "Reel scheduled with a warning" : "Reel scheduled", `${name} posts on Instagram ${date.replace("T", " ").slice(0, 16)}${item.warning ? `: ${item.warning}` : ""}`);
    console.log(where);
    break;
  }
  default:
    console.error("usage: publish-folder.mjs scan | slot <json> | serve <video> [--thumb <image>] | fit <entry> | stop | done <entry> --planner <url> --date <iso> [--trial] [--networks <list>] [--draft] | fail <entry> --why <text>");
    process.exit(2);
}

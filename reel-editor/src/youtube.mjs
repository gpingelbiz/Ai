import fs from "node:fs";
import path from "node:path";
import { runEdit } from "./pipeline.mjs";
import { descriptionText, srtGroups, srtText, srtProblems, validChapters, v3Timeline, thumbnailFrames, endScreenPlan, parseNextLesson, fmt } from "./chapters.mjs";
import { personBinary } from "./cover.mjs";
import { makePackaging } from "./packaging.mjs";
import { log, warn, readJSON, writeJSON, ensureDir, r3 } from "./util.mjs";

// Kept here as the long-form public surface; the scheduler itself is shared with reel credential planning.
export { youtubeReshowStarts } from "./credentials.mjs";

/**
 * A whole video for YouTube: the normal edit with the `youtube` preset (16:9, chapters with title cards, re-hooks,
 * sparse cards and b-roll, 112% punch-ins, no burned-in captions, a clean last 20 s), then the package: the
 * description with the chapter block, three title + thumbnail pairs for YouTube's A/B test (packaging/, each
 * thumbnail checked at phone size), captions.srt, the end-screen plan (the next lesson with --next), a pinned
 * comment, and auto-editor's v3 timeline so a human can finish in Resolve or Premiere. Posting: drop the delivered
 * folder in Desktop/Reels/Publish and Metricool posts it (publish-youtube.mjs).
 */
export async function makeYouTube(input, opts = {}) {
  // REEL_YOUTUBE_PRESET: a brand kit's own YouTube look (its name tag, colors and fonts on the youtube preset).
  const r = await runEdit(input, { ...opts, preset: opts.preset || process.env.REEL_YOUTUBE_PRESET || "youtube" });
  const { workDir, plan, output } = r;
  if (!output) return r;
  const pkg = await packageYouTube(workDir, plan, output, { next: opts.next });
  return { ...r, package: pkg };
}

export async function packageYouTube(workDir, plan, output, { next = null, deps = {} } = {}) {
  const dir = ensureDir(path.join(workDir, "youtube"));
  const duration = plan.video.duration;
  const structure = plan.structure || { promise: "", chapters: [], rehooks: [], titles: [], description: "", hashtags: [], pinned: "" };
  const files = {};
  // Description with the chapter block (0:00 first, >= 3, >= 10 s) and the hashtags.
  files.description = path.join(dir, "description.txt");
  fs.writeFileSync(files.description, descriptionText(structure, { duration, booking: plan.style?.youtube?.booking || "" }));
  const endSafe = plan.style?.youtube?.endSafe || 20;
  const endscreen = endScreenPlan(duration, { seconds: endSafe, next: parseNextLesson(next ?? plan.style?.youtube?.next) });
  // Captions for the CC track from every spoken word of the cut (plan.words). The caption lines (plan.lines) drop
  // lines that repeat the hook, so an SRT built from them lost the opening words (found 2026-11-29). Older plans
  // without words fall back to the lines and say so.
  files.srt = path.join(dir, "captions.srt");
  const fromWords = Array.isArray(plan.words) && plan.words.some((w) => Number.isFinite(w?.start) && String(w?.text ?? "").trim());
  const srt = srtText(fromWords ? srtGroups(plan.words) : (plan.lines || plan.captions || []));
  fs.writeFileSync(files.srt, srt);
  const srtIssues = [...(fromWords ? [] : ["built from caption lines (an older plan): check the opening words are there"]), ...srtProblems(srt, duration)];
  if (srtIssues.length) warn(`youtube: captions.srt ${srtIssues.join("; ")}`);
  const chapterCheck = validChapters(structure.chapters, duration);
  // Pinned comment.
  if (structure.pinned) { files.pinned = path.join(dir, "pinned_comment.txt"); fs.writeFileSync(files.pinned, structure.pinned + "\n"); }
  // End screen plan.
  files.endscreen = path.join(dir, "endscreen.json");
  writeJSON(files.endscreen, endscreen);
  // The cut list, for a human.
  try {
    const cuts = readJSON(path.join(workDir, "cuts.json"));
    files.v3 = path.join(dir, "edit.v3.json");
    writeJSON(files.v3, v3Timeline(cuts.segments || [], { source: plan.source, fps: plan.video.fps || 30, width: plan.canvas.width, height: plan.canvas.height }));
  } catch (e) { warn(`edit.v3.json skipped: ${String(e.message).split("\n")[0]}`); }
  // Three title + thumbnail pairs, each thumbnail checked at phone size (packaging/). Without titles to pair (no
  // Claude), three clean best frames and the hook as the title, picked separately as before.
  let packaging = null;
  try { packaging = await makePackaging(dir, plan, output, { endscreen, deps }); }
  catch (e) { warn(`packaging skipped: ${String(e.message).split("\n")[0]}`); }
  if (packaging) {
    files.packaging = packaging.text;
    files.pairs = packaging.files;
    if (packaging.sheet) files.phoneCheck = packaging.sheet;
  }
  if (!packaging?.files?.length) {
    try {
      files.thumbnails = await (deps.thumbnailFrames || thumbnailFrames)(output, duration, path.join(dir, "thumbnails"), { count: 3, personBinary });
    } catch (e) { warn(`thumbnails skipped: ${String(e.message).split("\n")[0]}`); }
  }
  // Titles in pair order (the A/B test takes them in this order), else the structure's titles, else the hook.
  files.titles = path.join(dir, "titles.txt");
  const titles = packaging?.pairs?.length ? packaging.pairs.map((p) => p.title) : structure.titles.length ? structure.titles : [plan.hook?.text || plan.name];
  fs.writeFileSync(files.titles, titles.map((t, i) => `${i + 1}. ${t}`).join("\n") + "\n");
  const pairs = packaging?.pairs || [];
  const pairLine = pairs.length
    ? `Packaging: ${pairs.length} title + thumbnail pair${pairs.length === 1 ? "" : "s"} in packaging/packaging.txt (${pairs.map((p, i) => `${i + 1} ${p.job} ${p.status === "ready" ? "ready" : p.status === "check" ? "CHECK" : "FIX"}`).join(", ")}); phone check (168 x 94) ${pairs.filter((p) => p.phone?.pass).length} of ${pairs.length} passed${packaging.sheet ? ", see packaging/phone-check.png" : ""}`
    : "Packaging: no pairs (the titles need Claude); thumbnails/ has three plain frames to pick from";
  // A one-page summary.
  files.summary = path.join(dir, "youtube.txt");
  fs.writeFileSync(files.summary, [
    `Length ${fmt(duration)} (${Math.round(duration)} s)`,
    `Hook on screen: ${plan.hook?.text || "(none)"}`,
    chapterCheck.chapters.length ? `Chapters: ${chapterCheck.chapters.length} (${chapterCheck.chapters.map((c) => `${fmt(c.start)} ${c.title}`).join(" | ")})` : `Chapters: none (${structure.chapters.length ? `left out of the description: ${chapterCheck.reason}` : "fewer than 3 real topic changes"})`,
    `Captions: ${srtIssues.length ? `CHECK: ${srtIssues.join("; ")}` : "every spoken word, timed to the finished video"}`,
    `Re-hooks: ${structure.rehooks.length}${structure.rehooks.length ? " at " + structure.rehooks.map((h) => fmt(h.start)).join(", ") : ""}`,
    `Cards: ${(plan.graphics || []).length}, stills: ${(plan.broll || []).length}, callouts: ${(plan.slams || []).length}, punch-ins: ${(plan.zooms || []).filter((z) => z.scale > 1 && !z.cut).length}, jump cuts: ${(plan.zooms || []).filter((z) => z.cut).length}`,
    pairLine,
    endscreen.start != null ? `End screen: last ${endSafe} s kept clean (set it in Studio from ${fmt(endscreen.start)}), ${endscreen.next ? `pointing to the next lesson: ${endscreen.next.url || endscreen.next.title}` : "Best for viewer until a next lesson is named (--next)"}` : "End screen: none (YouTube needs a video of at least 25 s)",
    pairs.length
      ? "Post it: drop this folder in Desktop/Reels/Publish. Metricool posts it on YouTube with the first READY pair's title and thumbnail, description.txt (chapters and the scorecard link inside) and pinned_comment.txt as the first comment. Then in Studio, optional: A/B testing > Title and thumbnail with the three pairs in packaging.txt order, captions.srt as the CC track, the end screen, pin the comment."
      : "Post it: drop this folder in Desktop/Reels/Publish. With no READY pair it goes in as a Metricool draft: pick a title from titles.txt and one of thumbnails/ there, then schedule it. Then in Studio, optional: captions.srt as the CC track, the end screen, pin the comment.",
    "",
  ].join("\n"));
  log(`youtube: package in ${dir} (${Object.keys(files).length} parts)`);
  return { dir, files };
}

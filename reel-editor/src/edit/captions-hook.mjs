import { autoCta, autoHookText, hookSeconds, pickCta, pickHook, planProHook, plaqueLayout, proCaptionsUnderHook, sidePlaqueLayout } from "../hook.mjs";
import { baseFraming, captionsRepeatingHook, faceBox, headExtent, headSpanX, hookBlockHeight, placeCaptions, placeHook } from "../placement.mjs";
import { canvasFor } from "../compose.mjs";
import { claudeText, firstJSON, hasClaude } from "../claude.mjs";
import { describeCutout } from "../behind.mjs";
import { faceCentres, needsReframe, objectPositionLane, planCropPath, sampleTimes, smoothTrack } from "../reframe.mjs";
import { fontFile, log, r3, warn } from "../util.mjs";
import fs from "node:fs";
import { groupFraming, peopleFrom } from "../group.mjs";
import { groupWords, hookWords, markKeywords } from "../captions.mjs";
import { loadProMeasure, markProKeywords, splitProPhrases } from "../pro-captions.mjs";
import { measureSceneFaces } from "../stitch-scenes.mjs";
import path from "node:path";
import { readVoice } from "./shared.mjs";
import { reframeDetection } from "../frame-place.mjs";
import { writeReview } from "../review.mjs";

/**
 * Captions and hook: the caption lines (the timing backbone for cards, stills, punch-ins and chapters), the hook
 * (given, the opening line, or written by Claude and saved in hook-written.json), the CTA, the premise band and
 * time labels, and everything that places them against the face: face detection, base framing (groups of people
 * too), the hook kept off the head (text behind you, plaque layouts), the reframe of a wide source into a tall
 * canvas, and the caption height. Also writes review.txt. Zooms start empty here; they are planned once cards and
 * B-roll are known.
 */
export async function captionsHookStep({ speakerFollowed = false, cleanMeta, cleanScenes, cleanWords, cuts, dict, duration, name, opts, preset, requestedCredits, review, svc, videoSrc, workDir }) {
  // 4. Captions, hook, zooms
  // The caption lines are the timing backbone for everything (cards, stills, punch-ins, callouts, chapters, the
  // srt), so they are always built; whether they show on screen is captions.enabled.
  const protectedPhrases = new Set([...(dict.terms || []), ...(dict.names || []), ...(dict.phrases || [])]);
  const proMeasure = preset.captions.pro || preset.hook.pro ? loadProMeasure(fontFile(preset, "Inter.ttf")) : null;
  const groups = preset.captions.pro
    ? markProKeywords(splitProPhrases(cleanWords, duration, { measure: proMeasure, protectedPhrases }), duration, dict)
    : markKeywords(groupWords(cleanWords, duration, { ...preset.captions, protectedPhrases }), dict, { maxPerLine: preset.captions.maxKeywordsPerLine, auto: !!preset.captions.autoKeywords });
  if (preset.captions.pro) for (const group of groups.filter((g) => g.flags?.includes("short-cue"))) warn(`pro captions: cue under 500 ms at ${group.start}s: ${group.text}`);
  const showCaptions = !!preset.captions.enabled;
  // No hook given (a clip that was already cut, a raw drop): the opening line when it is a complete thought, else a
  // hook written the way `reel clips` writes them. Cutting the first words at a count made "...is, who" (Nov 27).
  let hookText = opts.hook;
  let hookWritten = false; // a hook Claude wrote, not one Greg gave: the long-form promise may replace it (cards.mjs)
  if (preset.hook.enabled && !hookText && !opts.noAutoHook) {
    const auto = await autoHookText(cleanWords, { maxWords: preset.hook.pro ? 12 : preset.hook.maxWords || 8, cache: path.join(workDir, "hook-written.json"), fsx: fs, voice: readVoice({ style: preset }),
      // Tests never reach Claude: they inject deps.askHook, and node --test sets NODE_TEST_CONTEXT.
      ask: svc.askHook || (!process.env.NODE_TEST_CONTEXT && hasClaude() ? async (prompt) => firstJSON(await claudeText(prompt, { timeoutMs: 120000 })) : null) });
    if (auto) { hookText = auto.text; hookWritten = true; log(`hook: ${auto.source}: "${auto.text.replace(/\*/g, "")}"`); }
  }
  let hook = preset.hook.enabled ? (preset.hook.pro
    ? planProHook(cleanWords, { text: hookText, duration: preset.hook.duration, reelDuration: duration, measure: loadProMeasure(fontFile(preset, "Anton-Regular.ttf"), { size: 108, weight: 400, tracking: 0 }) })
    : pickHook(cleanWords, { text: hookText, maxWords: preset.hook.maxWords, duration: hookSeconds(preset.hook.duration, duration) })) : null;
  // pickHook marks only its own opening-line pick as auto; a written hook arrives as given text. Mark it `written` (not
  // `auto`, which also hides captions that repeat the hook) so a YouTube edit's structure promise can replace it
  // instead of being thrown away (found 2026-11-29).
  if (hook && hookWritten) hook.written = true;
  if (hook && !preset.hook.pro) Object.assign(hook, hookWords(hook.text, dict));
  if (hook && cleanScenes) hook.duration = Math.min(hook.duration, cleanScenes[0].end - hook.start);
  let zooms = []; // planned after the cards and cutaways are known, so punch-ins never land under them
  // A CTA given for this reel wins; otherwise a client's keyword map picks one from what they say (#nocta: none).
  const cta = preset.cta?.enabled ? pickCta(duration, preset.cta) : !opts.noCta ? autoCta(cleanWords, duration, preset.cta) : null;
  let premise = await svc.makePremise({ workDir, groups, hook, duration, settings: preset.premise, force: !!opts.force });
  let timeLabels = await svc.makeTimeLabels({ workDir, groups, hook, duration, settings: preset.timeLabels, force: !!opts.newGraphics });

  // Face: captions sit just under the chin (never over the mouth), the hook stays off the head.
  let shownGroups = groups;
  const canvas0 = canvasFor(preset.canvas, cleanMeta);
  const sameShape = Math.abs(canvas0.width / canvas0.height - cleanMeta.width / cleanMeta.height) < 0.05;
  let detection = null;
  const wantFace = sameShape && ((showCaptions && (preset.captions.autoPlace || preset.captions.pro) && opts.captionPosition == null && shownGroups.length) || (hook && preset.hook.autoPlace && opts.hookPosition == null) || (hook && preset.hook.behind) || premise || timeLabels.length || preset.graphics?.persistent || preset.graphics?.ladder || requestedCredits.length || ["window", "split", "mix"].includes(preset.broll?.layout));
  const sceneFaces = cleanScenes ? await measureSceneFaces(videoSrc, cleanScenes, svc.detectFaces, { ...preset, captions: { ...preset.captions, autoPlace: preset.captions.autoPlace && opts.captionPosition == null } }) : null;
  if (sceneFaces) detection = sceneFaces[0].detection;
  if (wantFace && !cleanScenes) {
    const t0 = hook ? hook.start : 0, t1 = hook ? hook.start + hook.duration : Math.min(duration, 6);
    const times = preset.captions.pro ? [...new Set(groups.flatMap((g) => [g.start, (g.start + g.end) / 2, Math.min(duration - 0.05, g.end)]).map(r3))] : premise || timeLabels.length || preset.graphics?.persistent || preset.graphics?.ladder
      ? Array.from({ length: 12 }, (_, i) => r3(Math.min(duration - 0.05, 0.1 + (i * Math.max(0, duration - 0.2)) / 11)))
      : [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => Math.min(duration - 0.05, t0 + f * (t1 - t0)));
    detection = await svc.detectFaces(videoSrc, times);
  }
  // Base framing (long form): the face sampled across the whole video sets a tighter default frame on a wide
  // shot, and which side of the speaker has room for cards.
  let framing = { scale: 1, origin: preset.zooms.origin || "50% 40%" };
  let face = null;
  let people = [];
  if (sceneFaces) { framing = sceneFaces[0].framing; face = sceneFaces[0].face; }
  if (preset.framing?.enabled && sameShape && !cleanScenes) {
    const det = await svc.detectFaces(videoSrc, Array.from({ length: 12 }, (_, i) => r3(Math.min(duration - 0.05, 0.5 + (i * duration) / 12))));
    face = faceBox(det);
    people = peopleFrom(det);
    if (people.length >= 2 && !speakerFollowed) {
      // Two or more people in the shot: fit all of them, and aim the camera at whoever talks.
      const g = groupFraming(people, { max: preset.framing.max ?? 1.3, eyeLine: preset.framing.eyeLine ?? 0.42 });
      framing = { scale: g.scale, origin: g.origin, shift: g.shift, multi: true, people };
      face = g.face;
      detection = det; // the caption and hook placement see every person across the whole video
      log(`framing: ${people.length} people at ${people.map((p) => Math.round(p.cx * 100) + "%").join(", ")} across → base ${framing.scale}x on the group, zooms aim at whoever is talking, cards above the heads`);
    } else if (face) {
      framing = baseFraming(face, { target: preset.framing.faceHeight ?? 0.27, max: preset.framing.max ?? 1.3, eyeLine: preset.framing.eyeLine ?? 0.42 });
      log(`framing: face ${Math.round(face.h * 100)}% of the frame at ${Math.round(face.cx * 100)}% across → base ${framing.scale}x, cards on the ${face.cx < 0.5 ? "right" : "left"}`);
      if (detection) detection = { ...detection, frames: detection.frames }; // the hook and caption placement see the same frames, scaled below
    } else log("framing: no face found, keeping the frame as shot");
  }
  // Where the head is on the canvas: the base framing scales the footage about its origin AND slides it (framing.shift,
  // applied as the wrap's y in compose.mjs). Leaving the slide out put a v2 hook on the forehead: placement thought
  // the head sat 12% lower than it did.
  const zoomedHead = (d, z) => {
    const h = headExtent(d, { zoom: framing.scale * z, originY: parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38 });
    const shift = framing.shift || 0;
    return h && shift ? { top: Math.max(0, h.top + shift), bottom: Math.min(1, h.bottom + shift) } : h;
  };
  let captionTop = preset.captions.position - 0.04;
  if (!preset.captions.pro && showCaptions && preset.captions.autoPlace && opts.captionPosition == null && sameShape && shownGroups.length) {
    const head = zoomedHead(detection, framing.multi ? Math.max(1, ...(preset.zooms.scales || [1])) : 1);
    const spot = placeCaptions(head, { fontSizeFrac: preset.captions.fontSizeFrac, defaultPosition: preset.captions.position, min: preset.captions.placeMin ?? 0.56, max: preset.captions.placeMax ?? 0.76, gap: preset.captions.placeGap ?? 0.03 });
    preset.captions.position = spot.position;
    captionTop = spot.top - 0.02;
    const where = { "below-chin": "just under the chin", capped: "as low as the caption overlay allows (chin is low in the frame)", "safe-zone": "at the safe-zone line (wide shot)", default: "at the preset height (no face found)" }[spot.zone];
    log(`captions: ${where}, ${Math.round(spot.position * 100)}% from the top`);
  }
  if (hook) {
    const hide = preset.captions.pro || preset.hook.pro ? new Set() : captionsRepeatingHook(groups, hook);
    if (hide.size) {
      shownGroups = groups.filter((_, i) => !hide.has(i));
      log(`captions: ${hide.size} line${hide.size === 1 ? "" : "s"} hidden while the hook shows the same words`);
    }
    if (preset.hook.pro) {
      shownGroups = proCaptionsUnderHook(groups, hook, { measure: proMeasure });
      if (preset.captions.pro) shownGroups = markProKeywords(shownGroups, duration, dict);
    }
    const hookFrac0 = preset.hook.fontSizeFrac; // the preset size, before the band above the head shrinks it
    if (preset.hook.autoPlace && opts.hookPosition == null && sameShape) {
      const t0 = hook.start, t1 = hook.start + hook.duration;
      const head = zoomedHead(detection, 1.06); // the opening push-in reaches 1.06 by the end of the hook
      const fontPx = Math.round(preset.hook.fontSizeFrac * canvas0.height * (preset.hook.style === "headline" ? 1.08 : 1));
      const spot = placeHook(head, { words: hook.words || hook.text.split(/\s+/).map((t) => ({ text: t })), W: canvas0.width, H: canvas0.height, fontPx, captionTop, defaultPosition: preset.hook.position });
      if (head) {
        preset.hook.position = spot.position;
        preset.hook.fontSizeFrac = r3(preset.hook.fontSizeFrac * spot.fontScale);
        const where = { above: "above the head", below: "between the chin and the captions", fallback: "in the biggest gap (tight frame)" }[spot.zone];
        log(`hook placement: ${where} at ${Math.round(spot.position * 100)}%${spot.fontScale < 1 ? `, text at ${Math.round(spot.fontScale * 100)}%` : ""} (head spans ${Math.round(head.top * 100)}-${Math.round(head.bottom * 100)}%)`);
      } else {
        log(`hook placement: no face found, keeping ${Math.round(preset.hook.position * 100)}% from the top`);
      }
    }
    if (preset.hook.plaque === true && opts.hookPosition == null && sameShape) {
      const head = zoomedHead(detection, 1.06);
      const before = preset.hook.fontSizeFrac;
      const hookWordList = hook.words || hook.text.split(/\s+/).map((text) => ({ text }));
      // A wide canvas puts the plaque on the wall beside the head, full size on two or three lines.
      const span = canvas0.width > canvas0.height && head ? headSpanX(detection, { zoom: framing.scale * 1.06, originX: parseFloat(framing.origin.split(" ")[0]) / 100 || 0.5 }) : null;
      const side = span && sidePlaqueLayout(hookWordList, { headLeft: span.left, headRight: span.right, headTop: head.top, headBottom: head.bottom, fontSizeFrac: hookFrac0, W: canvas0.width, H: canvas0.height });
      const fit = side ? null : plaqueLayout(hookWordList, { headTop: head?.top, headBottom: head?.bottom, captionTop, fontSizeFrac: before, W: canvas0.width, H: canvas0.height });
      if (side) {
        Object.assign(preset.hook, { fontSizeFrac: side.fontSizeFrac, position: side.position, side: { left: side.left, right: side.right } });
        log(`hook plaque: beside the head on the ${side.side}, ${side.lines} line${side.lines === 1 ? "" : "s"} at ${Math.round(side.position * 100)}% from the top, text at ${Math.round(100 * side.fontSizeFrac / hookFrac0)}% of the preset size`);
      } else if (fit) {
        preset.hook.fontSizeFrac = fit.fontSizeFrac;
        preset.hook.position = fit.position;
        log(`hook plaque: ${fit.zone === "below" ? "between the chin and the captions" : "above the head"} at ${Math.round(fit.position * 100)}%${fit.fontSizeFrac < before ? `, text at ${Math.round(100 * fit.fontSizeFrac / before)}%` : ""}`);
      }
    }
  }
  // Text behind you: the person is cut out of the hook window and layered over the headline, so the hook is placed
  // to run behind the top of the head (its lower part hidden by the forehead) instead of clearing it.
  let behindPlan = null;
  let behindHead = null;
  if (hook && preset.hook.behind && preset.hook.plaque !== true && sameShape && opts.hookPosition == null) {
    const head0 = zoomedHead(detection, 1.06);
    if (!head0) log("hook behind you: off (no face found in the hook frames)");
    else {
      const cut = await svc.makeCutout({ video: videoSrc, start: hook.start, duration: hook.duration, fps: preset.render.fps || 30, outDir: workDir });
      if (cut.error) warn(describeCutout(cut));
      else {
        behindPlan = { file: cut.src, start: cut.start, duration: cut.duration, coverage: cut.coverage };
        behindHead = { top: head0.top, fontSizeFrac: preset.hook.fontSizeFrac };
        preset.hook.fontSizeFrac = r3(preset.hook.fontSizeFrac * (preset.hook.behindScale ?? 1.12));
        const fontPx = Math.round(preset.hook.fontSizeFrac * canvas0.height * (preset.hook.style === "headline" ? 1.08 : 1));
        const h = hookBlockHeight(hook.words || hook.text.split(/\s+/).map((t) => ({ text: t })), { W: canvas0.width, H: canvas0.height, fontPx });
        // The head tucks under the bottom of the block, never more than about half of the last line: with three
        // lines, 40% of the block was a whole line, and the hook's payoff could not be read (Reel 9).
        const line = fontPx / canvas0.height;
        const tuck = Math.min((preset.hook.behindOverlap ?? 0.4) * h, 0.5 * line);
        preset.hook.position = r3(Math.max(0.06, head0.top - (h - tuck)));
        log(`${describeCutout(cut)}; hook at ${Math.round(preset.hook.position * 100)}%, the bottom ${Math.round((tuck / line) * 100)}% of its last line behind the head (head top ${Math.round(head0.top * 100)}%)`);
      }
    }
  }
  // Wide source into a tall canvas: follow the face instead of cropping the middle.
  let reframe = null;
  const canvas1 = canvasFor(preset.canvas, cleanMeta);
  if (preset.reframe?.enabled !== false && needsReframe(cleanMeta, canvas1)) {
    // Face detection runs on clean.mp4: each join is the cumulative length of the kept segments before it.
    let at = 0;
    const cutTimes = cleanScenes ? cleanScenes.slice(1).map((s) => s.start) : [];
    for (let i = 0; i < cuts.segments.length - 1; i++) {
      at += cuts.segments[i].end - cuts.segments[i].start;
      if (cuts.segments[i + 1].start > cuts.segments[i].end) cutTimes.push(r3(at));
    }
    // Sample the exact first frame of every new shot as well as the regular grid, including a very short last shot.
    const grid = sampleTimes(duration, preset.reframe?.step ?? 0.25);
    const times = preset.reframe?.smoother === "average" ? grid : [...new Set([...grid, ...cutTimes])].sort((a, b) => a - b);
    const det = await svc.detectFaces(videoSrc, times);
    if (det?.frames?.length) {
      const centres = faceCentres(det);
      let track;
      if (preset.reframe?.smoother === "average") track = smoothTrack(centres);
      else {
        try {
          track = planCropPath(centres, { ...preset.reframe, cuts: cutTimes });
          if (!track.length) throw new Error("no usable crop points");
        } catch (e) {
          warn(`reframe smoother failed: ${String(e.message).split("\n")[0]}; using the average path`);
          track = smoothTrack(centres);
        }
      }
      reframe = objectPositionLane(track, cleanMeta, canvas1);
      log(`reframe: following the face across ${reframe.length} move${reframe.length === 1 ? "" : "s"} (wide source into ${canvas1.mode})`);
    } else log("reframe: no face found in the wide shot, keeping the centre crop");
  }
  // A reframed wide source: the hook is placed and guarded through the crop window too. Before, nothing measured the
  // head there, and a close-up's hook at the preset 22% landed on the forehead and eyes (Julee, 2026-11-18).
  let hookHead = null;
  if (hook && reframe?.length && !sameShape && opts.hookPosition == null && !behindPlan) {
    const t0 = hook.start, t1 = hook.start + hook.duration;
    const det = reframeDetection(await svc.detectFaces(videoSrc, [0.1, 0.3, 0.5, 0.7, 0.9].map((f) => r3(Math.min(duration - 0.05, t0 + f * (t1 - t0))))), reframe, cleanMeta, canvas0);
    hookHead = zoomedHead(det, 1.06);
    if (hookHead && preset.hook.autoPlace && preset.hook.plaque !== true) {
      const fontPx = Math.round(preset.hook.fontSizeFrac * canvas0.height * (preset.hook.style === "headline" ? 1.08 : 1));
      const spot = placeHook(hookHead, { words: hook.words || hook.text.split(/\s+/).map((t) => ({ text: t })), W: canvas0.width, H: canvas0.height, fontPx, captionTop, defaultPosition: preset.hook.position });
      preset.hook.position = spot.position;
      preset.hook.fontSizeFrac = r3(preset.hook.fontSizeFrac * spot.fontScale);
      log(`hook placement (through the face-following crop): ${spot.zone} at ${Math.round(spot.position * 100)}% (head spans ${Math.round(hookHead.top * 100)}-${Math.round(hookHead.bottom * 100)}%)`);
    }
  }
  log(`captions: ${groups.length} lines, ${groups.filter((g) => g.words.some((w) => w.key)).length} with a highlight`);
  log(`hook: ${hook ? `"${hook.text}"${hook.auto ? " (auto, pass --hook for a written one)" : ""}` : "none"}`);
  if (cta) log(`cta: "${cta.text}" at ${cta.start}s for ${cta.duration}s (${cta.style})`);
  if (review) {
    const spots = writeReview(workDir, { ...review, segments: cuts.segments, title: hook?.text || name });
    log(spots.length ? `review: ${spots.length} spot${spots.length === 1 ? "" : "s"} to check, see ${path.join(workDir, "review.txt")}` : `review: both engines agree, nothing to check`);
  }
  return { behindHead, behindPlan, canvas0, captionTop, cta, detection, face, framing, hook, hookHead, premise, protectedPhrases, reframe, sameShape, sceneFaces, showCaptions, shownGroups, timeLabels, zoomedHead, zooms };
}

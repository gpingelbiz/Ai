import { applyScenePlan } from "../stitch-scenes.mjs";
import { boldEnabled } from "../bold.mjs";
import { canvasFor } from "../compose.mjs";
import { endAfterPhrase, endingMetadata } from "../ending.mjs";
import { faceBox, headBoxFor } from "../placement.mjs";
import fs from "node:fs";
import { glowEnabled, glowIconDir, loadIconLibrary } from "../glow.mjs";
import { log, r3, warn, writeJSON } from "../util.mjs";
import path from "node:path";
import { readJSONSafe } from "./shared.mjs";
import { runEdit } from "../pipeline.mjs";
import { writeFeatures } from "../features.mjs";

/**
 * Finish: the edit plan assembled from every step's results and written (plan.json, features, the composed
 * project), then, unless --no-render, the render with its checks, the bold or glow second pass, and the cover.
 * Returns what runEdit returns: { workDir, plan } without a render, else with the output and the cover.
 */
export async function finishEdit({ allGraphics, audio, behindPlan, broll, cleanMeta, cleanScenes, cleanWords, coldOpen, cta, cuts, deps, detection, duration, early, endingOverride, evidence, face, framing, graphicsSchema, hook, icons, input, lowerThird, meta, mirrored, motion, name, opts, premise, preset, proCaptionSource, proGraphics, proOn, projectDir, protectedPhrases, reframe, sceneFaces, sceneSchema, scriptPath, showCaptions, shownGroups, slams, sourceScenes, structure, svc, timeLabels, videoSrc, vslPlan, words, workDir, zoomedHead, zooms }) {
  if (sourceScenes && early.envelope) await early.envelope;
  const signatureHead = preset.signature?.enabled !== false && preset.brand?.signature?.kind !== "none"
    ? headBoxFor(face || faceBox(detection), detection, { zoom: Math.max(1, ...zooms.map((z) => z.scale || 1)), scale: framing.scale, originY: parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38, shift: framing.shift || 0 })
    : null;

  const plan = {
    version: 1,
    name,
    preset: preset.name,
    source: input,
    video: { src: videoSrc, duration, width: cleanMeta.width, height: cleanMeta.height, fps: cleanMeta.fps, hasAudio: cleanMeta.hasAudio, ...(mirrored ? { mirrored: true } : {}) },
    canvas: canvasFor(preset.canvas, cleanMeta),
    style: preset,
    hook,
    premise,
    timeLabels,
    cta,
    captions: showCaptions ? shownGroups : [],
    lines: shownGroups,
    zooms,
    graphics: allGraphics,
    ...(proOn ? { proGraphics, proCaptionSource } : {}),
    ...(opts.clipSource ? { clipSource: opts.clipSource } : {}),
    // The voice track is a clone (reel proof): Publish labels the post as AI-made, as Instagram and TikTok ask.
    ...(opts.aiVoice ? { aiVoice: true } : {}),
    ...(opts.proofReel ? { proofReel: true } : {}),
    // reel proof's texts, quotes and wall: compose.mjs draws the receipts look from them (no photo on screen).
    ...(opts.proofReel && opts.proofData ? { proofData: readProofData(opts.proofData) } : {}),
    evidence,
    graphicsSchema,
    scenes: { schema: sceneSchema },
    broll,
    slams,
    ...(motion ? { motion } : {}),
    icons,
    coldOpen,
    lowerThird,
    structure,
    ...(cleanScenes ? { stitchScenes: cleanScenes, stitchFaces: sceneFaces } : {}),
    ...(vslPlan ? { vslSections: vslPlan.sections, vslScript: scriptPath } : {}),
    framing: { ...framing, face, side: face ? (face.cx < 0.5 ? "right" : "left") : "right", ...(signatureHead ? { headBox: signatureHead } : {}) },
    reframe,
    behind: behindPlan,
    head: (() => { const h = zoomedHead(detection, 1); return h ? { top: r3(h.top), bottom: r3(h.bottom) } : null; })(),
    audio,
    words: cleanWords,
    ending: endingMetadata(words, meta.duration, cuts, preset.cuts, endingOverride),
  };
  if (cleanScenes) { plan.style.hook.push = false; applyScenePlan(plan); }
  if (opts.noRender && boldEnabled(preset, plan)) {
    const pickFile = path.join(workDir, "bold-picks.json");
    const result = await svc.restyleBold(plan, { outDir: workDir, protectedPhrases, picks: !opts.repick ? readJSONSafe(pickFile) : null });
    Object.assign(plan, result.plan);
    writeJSON(pickFile, result.picks);
  }
  writeJSON(path.join(workDir, "plan.json"), plan);
  writeFeatures(workDir, plan, { sceneSchema });
  svc.composeProject(plan, projectDir);
  log(`project: ${projectDir} (edit ${path.join(workDir, "plan.json")} and run: reel build ${workDir})`);
  if (opts.noRender) return { workDir, plan };
  // The glow look (Greg's vertical reels only, never a client job): a quick first render gives the face positions with
  // every zoom in place, then Claude picks the feature lines, icons and scenes and the final render is checked as usual.
  const boldOn = boldEnabled(preset, plan);
  const glowOn = !boldOn && glowEnabled(preset, plan);
  // An earlier run's verdict must never stand in for this one (its retry would re-edit this reel).
  for (const file of ["gate.json", "gate.txt"]) fs.rmSync(path.join(workDir, file), { force: true });
  let output = await svc.renderProject(workDir, glowOn || boldOn ? { ...opts, masterIntermediate: true, noPreflight: true, noReview: true, ...(boldOn ? { boldMeasure: true } : {}) } : opts, deps);
  // The gate may have changed plan.json (moved captions, dropped a card); later steps write the plan back out.
  const syncPlan = () => { const fresh = readJSONSafe(path.join(workDir, "plan.json")); if (fresh) Object.assign(plan, fresh); };
  syncPlan();
  if (boldOn) {
    const pickFile = path.join(workDir, "bold-picks.json");
    const result = await svc.restyleBold(plan, { outDir: workDir, protectedPhrases, render: output, picks: !opts.repick ? readJSONSafe(pickFile) : null });
    Object.assign(plan, result.plan);
    writeJSON(pickFile, result.picks);
    writeJSON(path.join(workDir, "plan.json"), plan);
    writeFeatures(workDir, plan, { sceneSchema });
    svc.composeProject(plan, projectDir);
    log(`bold look: ${plan.bold.groups.length} phrases, ${plan.bold.overlays.length} overlays`);
    output = await svc.renderProject(workDir, opts, deps);
    syncPlan();
  }
  if (glowOn) {
    try {
      const library = loadIconLibrary(glowIconDir(preset.glow));
      const { picks } = await svc.restyleGlow(plan, { render: output, library, outDir: workDir });
      writeJSON(path.join(workDir, "glow-picks.json"), picks);
      writeJSON(path.join(workDir, "plan.json"), plan);
      svc.composeProject(plan, projectDir);
      log(`glow look: ${picks.features.length} feature lines, ${plan.icons.length} icons, ${plan.glowOverlays.length} overlays, ${plan.glowScenes.length} scenes${plan.glowScenes.length ? ` (${plan.glowScenes.map((sc) => sc.type).join(", ")})` : ""}`);
    } catch (e) {
      warn(`glow look skipped: ${String(e.message).split("\n")[0]}; keeping the standard look`);
    }
    output = await svc.renderProject(workDir, opts, deps);
    syncPlan();
  }
  // The gate found the spoken ask cut off the ending: edit once more, ending after it (the transcript is cached).
  const gateNow = readJSONSafe(path.join(workDir, "gate.json"));
  if (gateNow?.retry?.endAfter && opts.endAfter == null && opts.endAt == null && !opts.noCuts && !opts.gateRetry) {
    let found = false;
    try { endAfterPhrase(words, gateNow.retry.endAfter); found = true; } catch {}
    if (found) {
      log(`master gate: the ending cut the spoken ask; editing again to end after "${gateNow.retry.endAfter}"`);
      return runEdit(input, { ...opts, endAfter: gateNow.retry.endAfter, gateRetry: true }, deps);
    }
  }
  // Dead air the gate found (Greg reading the chat between lines): edit once more with those stretches cut.
  if (gateNow?.retry?.cutGaps?.length && !opts.noCuts && !opts.gateRetryGaps) {
    log(`master gate: ${gateNow.retry.cutGaps.length} stretch${gateNow.retry.cutGaps.length === 1 ? "" : "es"} with no words over 2 s; editing again with ${gateNow.retry.cutGaps.length === 1 ? "it" : "them"} cut`);
    return runEdit(input, { ...opts, cutGaps: [...(opts.cutGaps || []), ...gateNow.retry.cutGaps], gateRetryGaps: true }, deps);
  }
  // The ear check's after-render scan confirmed a leftover repeat at a join: edit once more with it cut, the same
  // way the dead-air retry works. A repeat that survives this one re-edit holds (gate.mjs reads earcheck.json again).
  if (gateNow?.retry?.earCuts?.length && !opts.noCuts && !opts.gateRetryEar) {
    log(`master gate: ear check confirmed a leftover repeat; editing again with it cut`);
    return runEdit(input, { ...opts, earCuts: [...(opts.earCuts || []), ...gateNow.retry.earCuts], gateRetryEar: true }, deps);
  }
  let cover = null;
  if (preset.cover?.enabled !== false && hook) {
    // Pick an open-eyed, sharp frame that survives the grid crop. Archetypes build a separate cover composition;
    // frame keeps the existing rendered-reel cover, only at the scored time instead of a fixed first blink.
    try {
      let selection;
      const fallbackMs = Math.round((preset.cover?.at ?? 0.05) * 1000);
      try { selection = preset.cover?.scoreFrames === false ? { frameTimeMs: fallbackMs, scores: { total: 0 }, face: null, faces: [], ranked: [] } : await svc.scoreCoverFrames(workDir, plan, { fallbackMs, frameMode: !["designed", "archetypes"].includes(preset.cover?.style) }); }
      catch (error) {
        selection = { frameTimeMs: fallbackMs, scores: { total: 0 }, face: null, faces: [], ranked: [] };
        warn(`cover scoring: ${String(error.message).split("\n")[0]}; using ${selection.frameTimeMs}ms`);
      }
      plan.cover = { style: preset.cover?.style || "frame", frameTimeMs: selection.frameTimeMs, scores: selection.scores };
      writeJSON(path.join(workDir, "plan.json"), plan);
      cover = ["designed", "archetypes"].includes(preset.cover?.style)
        ? await svc.makeCover(workDir, plan, { handle: preset.carousel?.handle || "", selection })
        : await svc.makeFrameCover(workDir, output, plan, selection);
    } catch (e) { warn(`cover skipped: ${String(e.message).split("\n")[0]}`); }
  }
  return { workDir, plan, output, cover };
}

/** reel proof's proof.json; a missing or broken one leaves the reel in the older proof layout. */
function readProofData(file) {
  const data = readJSONSafe(file);
  if (!data?.items?.length) { warn(`proof data not usable: ${file} (the reel keeps the older proof layout)`); return null; }
  return data;
}

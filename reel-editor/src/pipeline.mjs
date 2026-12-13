import { sceneAt, fitSceneWindow } from "./stitch-scenes.mjs";
import { speakerLoudnessFilter } from "./speaker-normalize.mjs";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { probe } from "./probe.mjs";
import { transcribe } from "./transcribe.mjs";
import { whisperCppWords } from "./whisper-cpp.mjs";
import { applyCuts, audioEnvelope } from "./cuts.mjs";
import { studioVoice } from "./studio.mjs";
import { fixWords } from "./correct.mjs";
import { realignWords, hasAlignment } from "./align.mjs";
import { makeCutout } from "./behind.mjs";
import { runPreflight, writePreflight, describePreflight, silences } from "./preflight.mjs";
import { writeFeatures } from "./features.mjs";
import { watchRender, watchItems, describeWatch } from "./watch.mjs";
import { toneMapToSdr } from "./hdr.mjs";
import { reframeDetection } from "./frame-place.mjs";
import { detectFaces, zoomDuring, faceBox } from "./placement.mjs";
import { hookWords } from "./captions.mjs";
import { planProHook, proCaptionsUnderHook } from "./hook.mjs";
import { makePremise } from "./premise.mjs";
import { makeTimeLabels } from "./time-labels.mjs";
import { driftDuring } from "./motion.mjs";
import { brollSoundTracks } from "./sounds.mjs";
import { measureSfxFile } from "./event-clock.mjs";
import { runTextcheck } from "./textcheck.mjs";
import { runGate, planFixes, silentCaptions } from "./gate.mjs";
import { failedMasterRules, runMasterCheck } from "./master-check.mjs";
import { codexExec, hasCodex } from "./codex.mjs";
import { detectMirrored } from "./mirror.mjs";
import { makeStructure } from "./chapters.mjs";
import { composeProject } from "./compose.mjs";
import { restyleGlow } from "./glow.mjs";
import { boldEnabled, restyleBold } from "./bold.mjs";
import { makeProGraphics, attachProWordMarks, placeProGraphics, proSoundCues, proCaptionBand, resolveProCollisions, applyCaptionSwaps, groundProOverlay, refillPrompt, proCardRange, budgetProOverlays, dropFragments, fitHolds, findProCollisions, PRO_MIN_CARDS } from "./pro.mjs";
import { claudeText, firstJSON, hasClaude } from "./claude.mjs";
import { checkPlanCards } from "./card-check.mjs";
import { speakerTimeline } from "./group.mjs";

import { holdForSplit, planBrollOpen } from "./broll.mjs";
import { planBrollLayouts } from "./layouts.mjs";
import { isPersistentScene, makeGraphics } from "./graphics.mjs";
import { makeEvidence } from "./evidence.mjs";
import { makePopoutSlams, makeCutoutBroll, brollLayout } from "./cutouts.mjs";
import { chooseMoods } from "./music.mjs";
import { makeCover, makeFrameCover, scoreCoverFrames } from "./cover.mjs";
import { check, render } from "./render.mjs";
import { loadDictionary } from "./presets.mjs";
import * as eleven from "./elevenlabs.mjs";
import * as voicestudio from "./voicestudio.mjs";
import { log, warn, readJSON, writeJSON, ensureDir, r3, slug, run, VIDEO_EXTS, fontFile } from "./util.mjs";
import { loadProMeasure, splitProPhrases, markProKeywords } from "./pro-captions.mjs";
import { recordProMusic, proDuckingLane, measureProLoudness, normalizeProDelivery } from "./pro-audio.mjs";
import { wordsStep } from "./edit/words.mjs";
import { readJSONSafe } from "./edit/shared.mjs";
import { secondOpinionStep } from "./edit/second-opinion.mjs";
import { wordFixStep } from "./edit/word-fix.mjs";
import { cutPlanStep } from "./edit/cut-plan.mjs";
import { earCheckStep, earScan } from "./edit/ear-check.mjs";
import { hearWindows } from "./hear-windows.mjs";
import { cleanFootageStep } from "./edit/clean-footage.mjs";
import { captionsHookStep } from "./edit/captions-hook.mjs";
import { cardsStep } from "./edit/cards.mjs";
import { brollStep, planBrollPicks } from "./edit/broll.mjs";
import { prepareAudio, audioExtrasStep } from "./edit/audio-extras.mjs";
import { setupEdit } from "./edit/setup.mjs";
import { layoutStep } from "./edit/layout.mjs";
import { finishEdit } from "./edit/finish.mjs";
import { speakerFollowStep } from "./edit/speaker-follow.mjs";
import { scanFaces, reframeClip } from "./speakers.mjs";
import { withProgress, envProgress } from "./progress.mjs";
export { prepareAudio };

/**
 * Every outside service an edit reaches, real by default: probing and ffmpeg passes, transcription and the second
 * engine, the word fix and alignment, studio sound, face and mirror detection, cutouts, the Claude steps (premise,
 * time labels, chapters, cards, evidence), the bold restyle, composing and rendering, and the audio extras (music
 * mood, loudness, ffmpeg, voices and sound effects). runEdit's `deps` replaces any of them by name, so a test can run
 * a whole edit with stand-ins. Optional stand-ins with no default here: askHook (the written hook), makeBroll (the
 * B-roll engines; the engine choice stays in planBrollPicks, src/edit/broll.mjs), proDirection, frameBusy.
 */
export const EDIT_SERVICES = Object.freeze({
  probe, transcribe, audioEnvelope, fixWords, hasAlignment, realignWords, toneMapToSdr, studioVoice, applyCuts,
  detectMirrored, detectFaces, makeCutout, makeCutoutBroll, makePopoutSlams, makePremise, makeTimeLabels, makeStructure,
  makeProGraphics, makeGraphics, makeEvidence, restyleBold, restyleGlow, composeProject, renderProject,
  scoreCoverFrames, makeCover, makeFrameCover,
  chooseMoods, measureProLoudness, measureSfxFile, run, eleven, voicestudio, speakerTimeline, scanFaces, reframeClip, whisperCpp: whisperCppWords,
  hearWindows,
});

/** The services one edit uses: the real ones, with any of `deps` in their place. */
export const editServices = (deps = {}) => ({ ...EDIT_SERVICES, ...deps });

/**
 * The edit's steps, in the order runEdit runs them (GLOSSARY.md "Step"): setup, then the ten steps (words, second
 * opinion, word fix, cut plan, ear check, clean footage, captions and hook, cards, B-roll, audio extras) with the
 * layout pass between B-roll and audio, then the finish. `deps.steps` replaces one by name (a test records the order).
 */
export const EDIT_STEPS = Object.freeze({
  setup: setupEdit,
  words: wordsStep,
  secondOpinion: secondOpinionStep,
  wordFix: wordFixStep,
  cutPlan: cutPlanStep,
  earCheck: earCheckStep,
  cleanFootage: cleanFootageStep,
  speakerFollow: speakerFollowStep,
  captionsHook: captionsHookStep,
  cards: cardsStep,
  broll: brollStep,
  layout: layoutStep,
  audioExtras: audioExtrasStep,
  finish: finishEdit,
});

export async function runEdit(input, opts = {}, deps = {}) {
  const svc = editServices(deps);
  // Progress marks (src/progress.mjs): each step names its plain stage first. Best effort, never changes the edit.
  const step = withProgress({ ...EDIT_STEPS, ...deps.steps }, deps.progress ?? envProgress());
  // 0. Setup: the preset, the dictionary, credits, and the recording's probe.
  let dict, meta, name, preset, requestedCredits, scriptPath, sourceScenes, workDir;
  ({ dict, input, meta, name, preset, requestedCredits, scriptPath, sourceScenes, workDir } = await step.setup({ input, opts, svc }));

  // 1. Words
  let { dictChanged, early, primaryEngine, reusedWords, sourceStat, words, wordsPath } = await step.words({ dict, input, meta, opts, preset, sourceScenes, svc, workDir });

  // 1b. Second opinion
  let { review } = await step.secondOpinion({ dict, early, input, opts, preset, primaryEngine, reusedWords, svc, words, workDir });
  if (!words.length) warn("transcript is empty: no captions, no cuts");

  // 1c. Word fix
  ({ words } = await step.wordFix({ dict, dictChanged, input, opts, preset, primaryEngine, reusedWords, review, sourceStat, svc, words, wordsPath, workDir }));

  // 2. Cut plan
  let cleanScenes, cuts, cutsOn, endingOverride;
  ({ cleanScenes, cuts, cutsOn, endingOverride, words } = await step.cutPlan({ early, meta, opts, preset, sourceScenes, words, workDir }));

  // 2b. Ear check
  ({ cuts, words } = await step.earCheck({ cuts, cutsOn, dict, input, meta, opts, preset, sourceScenes, svc, words, workDir }));

  // 3. Clean footage
  let { cleanMeta, cleanWords, duration, mirrored, videoSrc } = await step.cleanFootage({ cuts, cutsOn, early, input, meta, opts, preset, sourceScenes, svc, words, workDir });

  // 3b. Speaker follow: a wide two-person shot becomes a portrait source that follows whoever talks.
  let speakerFollowed = false, speakerSplits = [];
  ({ cleanMeta, speakerFollowed, speakerSplits, videoSrc } = await step.speakerFollow({ cleanMeta, cleanWords, cuts, duration, input, opts, preset, svc, videoSrc, workDir }));

  // 4. Captions and hook
  let { behindHead, behindPlan, canvas0, captionTop, cta, detection, face, framing, hook, hookHead, premise, protectedPhrases, reframe, sameShape, sceneFaces, showCaptions, shownGroups, timeLabels, zoomedHead, zooms } = await step.captionsHook({ speakerFollowed, cleanMeta, cleanScenes, cleanWords, cuts, dict, duration, name, opts, preset, requestedCredits, review, svc, videoSrc, workDir });

  // 4b. Cards
  let { allCards, allGraphics, evidence, graphicsSchema, proGraphics, proOn, progress, sceneSchema, structure, tail, tightFrame, transientCards, vslPlan } = await step.cards({ behindHead, behindPlan, canvas0, captionTop, cleanScenes, cleanWords, cta, detection, dict, duration, face, framing, hook, opts, preset, sceneFaces, scriptPath, shownGroups, svc, videoSrc, words, workDir, zoomedHead });
  // 4c. B-roll
  let { broll } = await step.broll({ cleanScenes, cta, duration, evidence, hook, opts, preset, proGraphics, shownGroups, svc, tail, transientCards, videoSrc, workDir });
  // 4d. Layout
  const layoutStepResult = await step.layout({ speakerSplits, allCards, allGraphics, behindPlan, broll, canvas0, captionTop, cleanMeta, cleanScenes, cleanWords, detection, dict, duration, evidence, face, framing, graphicsSchema, hook, hookHead, premise, preset, proGraphics, proOn, progress, reframe, requestedCredits, sameShape, sceneFaces, showCaptions, shownGroups, structure, svc, tail, tightFrame, timeLabels, transientCards, videoSrc, workDir, zoomedHead, zooms });
  let { coldOpen, icons, lowerThird, motion, proCaptionSource, projectDir, slams } = layoutStepResult;
  ({ allCards, allGraphics, broll, premise, proGraphics, shownGroups, timeLabels, zooms } = layoutStepResult);
  // 5. Audio extras
  const audio = await step.audioExtras({ workDir, projectDir, preset, opts, duration, hook, zooms, voiceFile: videoSrc, words: cleanWords, envelope: early.envelope, segments: cuts.segments, transcript: preset.audio.pro ? cleanWords.map((w) => w.text).join(" ") : shownGroups.map((g) => g.text).join(" "), cues: { zooms, graphics: allCards, slams, icons, broll, brollCut: preset.broll.cut, coldOpen, captions: shownGroups, annotate: !!preset.captions.annotate, ...(proOn ? { proGraphics } : {}) } }, svc);
  // 6. Finish: the edit plan, the project, the render.
  return await step.finish({ allGraphics, audio, behindPlan, broll, cleanMeta, cleanScenes, cleanWords, coldOpen, cta, cuts, deps, detection, duration, early, endingOverride, evidence, face, framing, graphicsSchema, hook, icons, input, lowerThird, meta, mirrored, motion, name, opts, premise, preset, proCaptionSource, proGraphics, proOn, projectDir, protectedPhrases, reframe, sceneFaces, sceneSchema, scriptPath, showCaptions, shownGroups, slams, sourceScenes, structure, svc, timeLabels, videoSrc, vslPlan, words, workDir, zoomedHead, zooms });
}


/**
 * Hook A/B: the first `seconds` of the reel rendered once per alternative hook, into <workDir>/hooks/. The plan is
 * reused as is (same cuts, captions, music); only the hook text changes. Returns the output paths.
 */
export async function renderHookVariants(workDir, hooks, { seconds = 4, quality = "draft" } = {}, deps = {}) {
  workDir = path.resolve(workDir);
  const base = readJSON(path.join(workDir, "plan.json"));
  if (!base.hook) throw new Error("this reel has no hook to vary");
  const outDir = ensureDir(path.join(workDir, "hooks"));
  const outs = [];
  for (let i = 0; i < hooks.length; i++) {
    const text = String(hooks[i]).trim();
    if (!text) continue;
    const dict = loadDictionary();
    const plan = structuredClone(base);
    plan.name = `hook-${i + 1}`;
    plan.hook = plan.style.hook.pro
      ? planProHook(plan.words || [], { text, duration: plan.hook.duration, reelDuration: plan.video.duration, measure: loadProMeasure(fontFile(plan.style, "Anton-Regular.ttf"), { size: 108, weight: 400, tracking: 0 }) })
      : { ...plan.hook, ...hookWords(text, dict) };
    const D = Math.min(seconds, plan.video.duration);
    plan.video = { ...plan.video, duration: D };
    plan.captions = (plan.captions || []).filter((g) => g.start < D).map((g) => ({ ...g, end: Math.min(g.end, D) }));
    plan.zooms = (plan.zooms || []).filter((z) => z.t < D);
    if (plan.style.hook.pro) {
      plan.hook.duration = Math.min(plan.hook.duration, D);
      const measure = loadProMeasure(fontFile(plan.style, "Inter.ttf"));
      // Rebuild from speech: the original title may have carried words this alternative no longer shows.
      if (plan.style.captions.pro) {
        const groups = markProKeywords(splitProPhrases(plan.words || [], D, { measure }), D, dict);
        plan.captions = groups.map((g) => ({ ...g, y: base.captions.find((b) => b.thought === g.thought)?.y ?? 1248 * plan.canvas.height / 1920 }));
      }
      plan.captions = proCaptionsUnderHook(plan.captions, plan.hook, { measure });
    }
    if (plan.style.zooms.pro) plan.zooms = plan.zooms.filter((z) => z.t + z.snap <= D - 2);
    plan.graphics = (plan.graphics || []).filter((g) => g.start < D);
    plan.broll = (plan.broll || []).filter((b) => b.start < D);
    plan.slams = (plan.slams || []).filter((sl) => sl.t < D);
    plan.icons = (plan.icons || []).filter((icon) => icon.t < D);
    plan.timeLabels = (plan.timeLabels || []).filter((item) => item.at < D);
    plan.cta = null;
    plan.audio = { ...(plan.audio || {}), tracks: (plan.audio?.tracks || []).filter((t) => t.start < D).map((t) => ({ ...t, duration: Math.min(t.duration || D, D - t.start), lane: t.lane ? t.lane.filter((p) => p.t <= D) : t.lane })) };
    if (plan.style.audio.pro) plan.audio.tracks = plan.audio.tracks.map((t) => t.id === "music" ? { ...t, fadeOut: 0.24, lane: proDuckingLane(plan.words || [], { duration: D, level: t.volume }) } : t);
    const projectDir = path.join(outDir, `project-${i + 1}`);
    // Assets (footage, music, stills) are shared with the main project.
    ensureDir(projectDir);
    const mainAssets = path.join(workDir, "project", "assets");
    if (fs.existsSync(mainAssets)) { fs.rmSync(path.join(projectDir, "assets"), { recursive: true, force: true }); fs.symlinkSync(mainAssets, path.join(projectDir, "assets")); }
    fs.writeFileSync(path.join(projectDir, "index.html"), (await import("./compose.mjs")).projectHTML(plan, `assets/footage${path.extname(plan.video.src) || ".mp4"}`));
    const output = path.join(outDir, `Hook ${i + 1} - ${text.replace(/\*/g, "").replace(/[/:"*?<>|\\]/g, "").replace(/[.\s]+$/, "")}.mp4`);
    log(`hook ${i + 1}: "${text}" → ${path.basename(output)}`);
    await (deps.render || render)(projectDir, output, { quality });
    if (plan.style.audio.pro && (plan.video.hasAudio || plan.audio.tracks.length)) await (deps.normalizeProDelivery || normalizeProDelivery)(output);
    outs.push(output);
  }
  return outs;
}

export async function buildProject(workDir, opts = {}, deps = {}) {
  workDir = path.resolve(workDir);
  const planPath = path.join(workDir, "plan.json");
  if (!fs.existsSync(planPath)) throw new Error(`no plan.json in ${workDir}`);
  const plan = readJSON(planPath);
  const projectDir = path.join(workDir, "project");
  writeFeatures(workDir, plan);
  composeProject(plan, projectDir);
  log(`project rebuilt from plan.json: ${projectDir}`);
  if (opts.noRender) return { workDir, plan };
  const output = await renderProject(workDir, opts, deps);
  return { workDir, plan: readJSON(planPath), output };
}

export async function renderProject(workDir, opts = {}, deps = {}) {
  workDir = path.resolve(workDir);
  const plan = readJSON(path.join(workDir, "plan.json"));
  const projectDir = path.join(workDir, "project");
  const defaultOutput = path.join(workDir, "renders", `${plan.name}.mp4`);
  const output = path.resolve(opts.output || defaultOutput);
  const savedOutput = !opts.masterRebuild && output !== defaultOutput ? output : undefined;
  if (plan.masterTrim || (!opts.masterRebuild && plan.masterOutput !== savedOutput)) {
    delete plan.masterTrim;
    if (!opts.masterRebuild) {
      if (savedOutput) plan.masterOutput = savedOutput;
      else delete plan.masterOutput;
    }
    writeJSON(path.join(workDir, "plan.json"), plan);
  }
  if (!opts.masterIntermediate && !opts.boldMeasure && !opts.masterRebuild && !opts.gateRound) {
    for (const name of ["master-check.json", "master-check.txt"]) fs.rmSync(path.join(workDir, name), { force: true });
  }
  const gateOn = !opts.noGate && plan.style?.gate?.enabled !== false && process.env.REEL_GATE !== "0";
  // The master gate's plan-only fixes (caption doubles and flashes, a near-miss hook word) go in before the render.
  if (gateOn && !opts.gateRound && !opts.boldMeasure) {
    let pre = planFixes(plan);
    // The voice track alone (no music yet): a caption over silence captions words nobody hears.
    if (plan.video?.hasAudio && plan.video?.src && fs.existsSync(plan.video.src)) {
      const quiet = await silences(plan.video.src, { noise: -50, min: 1 }).catch(() => []);
      const heard = silentCaptions(pre.plan, quiet);
      pre = { plan: heard.plan, applied: [...pre.applied, ...heard.applied] };
    }
    if (pre.applied.length) {
      for (const fix of pre.applied) log(`master gate fix: ${fix}`);
      writeJSON(path.join(workDir, "plan.json"), pre.plan);
      writeFeatures(workDir, pre.plan);
      composeProject(pre.plan, projectDir);
      Object.assign(plan, pre.plan);
      opts = { ...opts, gateFixes: [...(opts.gateFixes || []), ...pre.applied] };
    }
  }
  if (opts.check) await check(projectDir);
  log(`rendering → ${output}`);
  const t0 = Date.now();
  await (deps.render || render)(projectDir, output, { quality: opts.quality || plan.style?.render?.quality || "looks", fps: opts.fps || plan.style?.render?.fps });
  if (plan.style?.audio?.pro && (plan.video.hasAudio || plan.audio?.tracks?.length)) {
    const measured = await normalizeProDelivery(output);
    log(`pro loudness: ${measured.input_i} LUFS, ${measured.input_tp} dBTP (encoded AAC)`);
  }
  else if (plan.video.hasAudio && plan.style?.render?.deliveryLoudness !== false) await normalizeDelivery(output);
  const outMeta = await probe(output);
  log(`done in ${Math.round((Date.now() - t0) / 1000)}s: ${output} (${outMeta.width}x${outMeta.height}, ${r3(outMeta.duration)}s)`);
  if (!(opts.boldMeasure && boldEnabled(plan.style, plan) && !plan.bold)) {
    const textcheck = await (deps.runTextcheck || runTextcheck)(workDir, { video: output });
    (textcheck.verdict === "hold" ? warn : log)(`text check: ${textcheck.verdict}${textcheck.notes.length ? ` (${textcheck.notes.join("; ")})` : ""}`);
  }
  // The master gate: measured overlap, safe zone, caption text and the spoken ask. It fixes what it can in plan.json,
  // re-renders (at most twice) and holds the rest; gate.txt says what it did. Skipped on the measuring first passes.
  const intermediate = opts.boldMeasure || opts.masterIntermediate;
  // The ear check's after-render scan, once per finished file: not on a measuring pass, a gate-fix round (the cuts
  // did not change) or a master-check rebuild (its own short-lived temp file).
  if (!intermediate && gateOn && !opts.gateRound && !opts.masterRebuild) {
    const scanned = await (deps.earScan || earScan)(workDir, output).catch(() => null);
    if (scanned?.candidates) log(`ear scan: ${scanned.confirmed} of ${scanned.candidates} candidate${scanned.candidates === 1 ? "" : "s"} confirmed, ${scanned.seconds} s`);
  }
  if (!intermediate && gateOn) {
    const round = opts.gateRound || 0, before = opts.gateFixes || [];
    const gate = await (deps.runGate || runGate)(workDir, { round, fixes: before });
    if (gate.verdict === "fix") {
      for (const fix of gate.fixes.slice(before.length)) log(`master gate fix: ${fix}`);
      writeJSON(path.join(workDir, "plan.json"), gate.plan);
      writeFeatures(workDir, gate.plan);
      composeProject(gate.plan, path.join(workDir, "project"));
      return renderProject(workDir, { ...opts, gateRound: round + 1, gateFixes: gate.fixes }, deps);
    }
    const holds = gate.problems.filter((p) => p.level === "hold");
    (gate.verdict === "hold" ? warn : log)(`master gate: ${gate.verdict === "hold" ? `HELD (${holds.map((p) => p.message).join("; ")})` : "ok"}${gate.fixes.length ? `, fixed: ${gate.fixes.join("; ")}` : ""}`);
  }
  // Preflight: sound, the open, dead air, length and layout checked on the finished file; preflight.txt sits next
  // to plan.json. With preflight.strict a failing file is kept as <name>.failed.mp4 and the run stops.
  const pf = plan.style?.preflight;
  let preflight;
  if (pf?.enabled !== false && !opts.noPreflight) {
    try {
      const res = preflight = await (deps.runPreflight || runPreflight)(output, { plan });
      // The render reviewer: Claude looks at frames of the finished file; what it sees joins the check note.
      if (plan.style?.review?.watch !== false && !opts.noReview) {
        const seen = await watchRender(output, plan, { workDir, duration: res.measures.duration });
        log(describeWatch(seen));
        const extra = watchItems(seen);
        if (extra.length) { res.items.push(...extra); if (res.status === "ok") res.status = "warn"; }
        if (!seen.error) res.viewer = seen.viewer;
      }
      writePreflight(workDir, res);
      (res.status === "fail" ? warn : log)(describePreflight(res));
    } catch (e) {
      warn(`preflight skipped: ${String(e.message).split("\n")[0]}`);
    }
  }
  if (!intermediate && !opts.masterRebuild) {
    const master = await checkProject(workDir, { fix: true, video: output, preflight, opts, deps, onPreflight: (result) => {
      if (result === preflight) return;
      preflight = result;
      if (pf?.enabled !== false && !opts.noPreflight && preflight.items) writePreflight(workDir, preflight);
    } });
    if (preflight?.status === "fail" && pf?.strict && master.status !== "fail") {
      const failed = output.replace(/\.mp4$/, ".failed.mp4");
      fs.renameSync(output, failed);
      throw new Error(`preflight failed (${preflight.items.filter((i) => i.level === "fail").map((i) => i.message).join("; ")}); the file is at ${failed}`);
    }
    if (plan.style?.audio?.pro && plan.audio?.musicPick) recordProMusic(plan.audio.musicPick);
  }
  return output;
}


/**
 * Picks pro teaching cards for a saved plan, either from scratch (`deps.mode` left at its default "full") or by
 * keeping whatever cards already pass the final check and asking for more only where the reel is still short
 * (`deps.mode === "refill"`). Returns `{ proGraphics, captions, report }`; `report` rows say kept, tidied,
 * repaired, dropped (refill mode only, from the final check) or added (a refill card that made it in).
 * `deps.ask` / `deps.available` default to Claude; `deps.detectFaces` and `deps.review` pass straight through to
 * card placement and `makeProGraphics`.
 */
export async function replanProCards(workDir, plan, deps = {}) {
  const { style, video, hook, canvas } = plan;
  const groups = plan.proCaptionSource || plan.lines || plan.captions || [];
  const dimensions = { W: canvas.width, H: canvas.height };
  const footage = path.resolve(workDir, video.src);
  const sameShape = !video.width || !video.height || Math.abs(video.width / video.height - canvas.width / canvas.height) < 0.02;
  const detect = async (file, times) => {
    const detection = await (deps.detectFaces || detectFaces)(file, times);
    return sameShape ? detection : plan.reframe?.length ? reframeDetection(detection, plan.reframe, video, canvas) : null;
  };
  const duration = video.duration;
  const hookEnd = hook ? hook.start + hook.duration : 2.6;
  const swap = style.captions?.pro;
  const ask = deps.ask || claudeText, available = deps.available || hasClaude;
  const review = deps.review || (async (cards) => ({ cards, report: [] }));

  // Place a batch of grounded, budgeted cards exactly as the full-replan flow below always has: mark, place,
  // resolve collisions, then re-mark against whatever the collision pass and any caption-swap left standing.
  const placeBatch = async (cards, existingCaptions, placeOpts = {}) => {
    const marked = attachProWordMarks(cards, existingCaptions);
    const placed = await placeProGraphics(marked.filter((g) => !plan.stitchScenes || fitSceneWindow(g, plan.stitchScenes)), {
      ...dimensions, video: footage, detect,
      framingAt: (t) => sceneAt(plan.stitchFaces || [], t)?.framing || plan.framing,
      zoomAt: (a, b) => zoomDuring(plan.zooms, a, b) * driftDuring(plan.motion?.drift || [], a, b),
      ...proCaptionBand(existingCaptions, dimensions), ...placeOpts,
    });
    const kept = resolveProCollisions(placed, { ...dimensions, captions: swap ? applyCaptionSwaps(placed, existingCaptions).groups : existingCaptions, hook }).kept;
    return swap ? applyCaptionSwaps(kept, existingCaptions) : { cards: kept, groups: existingCaptions };
  };

  // Task 4: ask fresh for the whole reel. This is the top-level "full" mode below, and also the refill path's
  // own fallback (items 1 and 2) when the refill cannot fill the reel: a budget step and a placement pass that,
  // in refill mode, may never move or bump a kept card, can eat every refill candidate on a tight shot — three
  // real scheduled reels did exactly this (6/4/3 candidates down to 1/0/0 placed). A full pick starts clean, with
  // no kept cards to protect, so it can place anywhere. Tracks its own asked/answered the same way the top-level
  // call always has, so a caller combining it with a refill attempt knows whether either one got a real answer.
  const runFull = async () => {
    let asked = false, answered = false;
    const trackedAsk = async (...args) => {
      asked = true;
      const reply = await ask(...args);
      try { if (Array.isArray(firstJSON(reply, { lenient: true }).overlays)) answered = true; } catch {}
      return reply;
    };
    const captions = style.captions?.enabled === false ? [] : groups;
    const overlays = await makeProGraphics({ workDir, words: plan.words, groups, duration, hook, available, ask: trackedAsk, review, ...deps.proDirection, force: true });
    const final = await placeBatch(overlays, captions);
    return { proGraphics: attachProWordMarks(final.cards, final.groups), captions: final.groups, asked, answered };
  };
  // Every card plan.proGraphics (any plan the refill path started from) carried, marked as swapped out for a
  // fresh pick — never half the story (some rows "kept", others "replaced"): once a full pick is adopted, none
  // of the old cards survived it, whatever the plain check or the reader made of them on their own.
  const replacedReport = () => (plan.proGraphics || []).map((c) => ({ id: c.id, type: c.type, status: "replaced" }));
  const fullAddedReport = (cards) => cards.filter((c) => c.type !== "wordMark").map((c) => ({ id: c.id, type: c.type, status: "added" }));

  if (deps.mode === "refill") {
    // A broken card check never stops the refill: the plan's cards stand as they are and the refill goes on.
    let checkedRun;
    try { checkedRun = checkPlanCards(plan); }
    catch (e) { log(`pro cards: card check skipped (${String(e.message).split("\n")[0]})`); checkedRun = { plan, report: [] }; }
    const { plan: checked, report: checkReport } = checkedRun;
    let checkedKept = checked.proGraphics || [];
    let report = checkReport.map((r) => ({ id: r.id, type: r.type, status: r.status }));
    let readerRejected = [];
    // Item A: given a reader, it reads every card the plain rules already kept, not only the fresh candidates
    // below. A kept card it rejects is repaired only inside the plain rules plus the same final-mode window/size/
    // collision limits Task 1 already enforces on a placed card — coldReadCards applies those itself whenever the
    // card it is given carries a `.place`, which every one of these already does — or it is dropped; the refill
    // then fills whatever gap that leaves exactly as it already does. Without a reader (deps.review unset)
    // nothing here changes, so the master check's own floor replan (which never passes one) stays untouched.
    // P: a throw here is no different from the refill's own grounding/sense/review/budget pass below — it must
    // never escape replanProCards, so a reader that blows up just means the kept cards stand as the plain check
    // already left them.
    if (deps.review) {
      try {
        const beforeReader = checkedKept;
        const { cards: readKept, report: readerReport } = await deps.review(checkedKept, { words: plan.words, workDir, duration });
        const verdictById = new Map(readerReport.map((r) => [r.id, r]));
        report = report.map((r) => { const v = verdictById.get(r.id); return v && v.verdict !== "kept" ? { ...r, status: v.verdict } : r; });
        readerRejected = readerReport.filter((r) => r.verdict === "dropped").map((r) => {
          const original = beforeReader.find((c) => c.id === r.id);
          const range = original && proCardRange(original);
          return range && { ...range, type: r.type, reason: r.why || "did not read as one complete thing" };
        }).filter(Boolean);
        checkedKept = readKept;
      } catch (e) {
        log(`pro cards: cold reader on the kept cards skipped (${String(e.message).split("\n")[0]})`);
      }
    }
    // Task 4, item 1: nothing survived the plain rules (and, if given one, the reader) at all. A refill ask has
    // nothing left to anchor its "do not use these moments again" list to, and its own budget/placement step
    // must not move or bump a kept card — with no kept card, that protection buys nothing, so the whole refill
    // flow below is skipped in favor of one full, fresh pick.
    if (checkedKept.filter((c) => c.type !== "wordMark").length === 0) {
      try {
        const full = await runFull();
        const fullCount = full.proGraphics.filter((c) => c.type !== "wordMark").length;
        log(`pro cards: refill left 0 cards; a fresh pick gave ${fullCount}, using it`);
        return { proGraphics: full.proGraphics, captions: full.captions, report: [...replacedReport(), ...fullAddedReport(full.proGraphics)], asked: full.asked, answered: full.answered };
      } catch (e) {
        log(`pro cards: fresh pick on an empty reel failed (${String(e.message).split("\n")[0]}); kept nothing`);
        return { proGraphics: checkedKept, captions: checked.captions || plan.captions, report, asked: false, answered: false };
      }
    }
    const target = Math.max(PRO_MIN_CARDS, Math.round(duration / 30 * 3));
    const short = checkedKept.filter((c) => c.type !== "wordMark").length < target;
    if (!short || !plan.words?.length) {
      return { proGraphics: checkedKept, captions: checked.captions || plan.captions, report, asked: false, answered: false };
    }
    const rejected = [...checkReport.filter((r) => r.status === "dropped").map((r) => {
      const original = (plan.proGraphics || []).find((c) => c.id === r.id);
      const range = original && proCardRange(original);
      return range && { ...range, type: r.type, reason: r.reasons?.[0] || "did not make sense" };
    }).filter(Boolean), ...readerRejected];
    const takenRanges = checkedKept.filter((c) => c.type !== "wordMark").map(proCardRange).filter(Boolean);
    let more = [];
    // L: every refill logs one line and saves the same numbers beside the plan, in card-refill.json — a timeout
    // or an unavailable model is logged (and saved) differently from "answered with nothing usable", so M can
    // read exactly where candidates were lost without re-running anything.
    let info;
    if (!available()) {
      info = { status: "unavailable", candidates: 0, grounded: 0, sensedKept: 0, sensedDropped: [], budgeted: 0, placed: 0 };
      log(`pro refill: unavailable; kept the ${checkedKept.filter((c) => c.type !== "wordMark").length} card(s) that already passed`);
    } else {
      try {
        const reply = firstJSON(await ask(refillPrompt(plan.words, { duration, rejected, kept: takenRanges }), { timeoutMs: 420000 }), { lenient: true });
        // Q: "answered" means a direction with an overlays array came back — a reply that parses but carries
        // nothing of that shape is no better than one that failed to parse at all.
        if (!Array.isArray(reply.overlays)) throw new Error("reply had no overlays array");
        more = reply.overlays;
      } catch (e) {
        const reason = String(e.message).split("\n")[0];
        warn(`pro refill: ${reason}`);
        info = { status: "failed", reason, candidates: 0, grounded: 0, sensedKept: 0, sensedDropped: [], budgeted: 0, placed: 0 };
        log(`pro refill: ask failed (${reason}); kept the ${checkedKept.filter((c) => c.type !== "wordMark").length} card(s) that already passed`);
      }
    }
    const captionsNow = checked.captions || plan.captions || groups;
    // P: nothing past this point — grounding, the sense check, `review`, the budget step or placement — may
    // ever escape replanProCards; a throw just means the refill is skipped and the kept cards stand as they are.
    let safeNew = [];
    try {
      const grounded = more.map((p) => groundProOverlay(p, plan.words, { groups })).filter(Boolean);
      const { senseCards } = await import("./card-check.mjs");
      const { cards: sensed, report: sensedReport } = senseCards(grounded, plan.words, { mode: "plan" });
      const { cards: reviewed } = await review(sensed, { words: plan.words, workDir, duration });
      const ready = fitHolds(dropFragments(reviewed, plan.words), plan.words);
      const addedBudgeted = budgetProOverlays(ready, { duration, hookEnd, existing: checkedKept });
      // New cards never use the floor rescue (minCards: 0): a caption swap would reindex the caption groups the
      // kept cards' own word marks already point into, and the kept cards' placement must not change.
      const placedNewRaw = addedBudgeted.length
        ? (await placeBatch(addedBudgeted, captionsNow, { minCards: 0 })).cards
        : [];
      // A new card may never bump a kept one: checked one at a time, in time order, against kept plus whatever
      // new cards already got in, so a collision always drops the new card, never a kept one.
      for (const c of [...placedNewRaw].sort((a, b) => a.start - b.start)) {
        const hits = findProCollisions({ cards: [...checkedKept, ...safeNew, c], captions: captionsNow, hook, ...dimensions }).filter((h) => h.a === c.id || h.b === c.id);
        if (!hits.length) safeNew.push(c);
      }
      if (!info) {
        const sensedDropped = sensedReport.filter((r) => r.status === "dropped").map((r) => ({ type: r.type, reason: r.reasons[0] || "did not make sense" }));
        info = { status: "answered", candidates: more.length, grounded: grounded.length, sensedKept: sensed.length, sensedDropped, budgeted: addedBudgeted.length, placed: safeNew.length };
        log(`pro refill: answered — ${more.length} candidate(s), ${grounded.length} grounded, ${sensed.length} passed sense (${sensedDropped.length} dropped), ${addedBudgeted.length} survived the budget step, ${safeNew.length} placed`);
      }
    } catch (e) {
      safeNew = [];
      log(`pro cards: refill skipped (${String(e.message).split("\n")[0]})`);
      if (!info) info = { status: "answered", candidates: more.length, grounded: 0, sensedKept: 0, sensedDropped: [], budgeted: 0, placed: 0 };
    }
    writeJSON(path.join(workDir, "card-refill.json"), info);
    const finalCards = attachProWordMarks([...checkedKept, ...safeNew].sort((a, b) => a.start - b.start), captionsNow);
    const addedReport = safeNew.map((c) => ({ id: c.id, type: c.type, status: "added" }));
    const refillAsked = info.status !== "unavailable", refillAnswered = info.status === "answered";
    const refillCount = finalCards.filter((c) => c.type !== "wordMark").length;
    let result = { proGraphics: finalCards, captions: captionsNow, report: [...report, ...addedReport], asked: refillAsked, answered: refillAnswered };
    // Task 4, item 2: the refill ran but still left the reel under the hard floor — the same failure the three
    // real scheduled reels showed (candidates passed the sense check, then the budget step and placement, which
    // in refill mode may never move or bump a kept card, ate them). One fresh pick, used only if it does better;
    // never a second one (this is the only fallback point reachable once item 1's check above has passed).
    if (refillCount < PRO_MIN_CARDS) {
      try {
        const full = await runFull();
        const fullCount = full.proGraphics.filter((c) => c.type !== "wordMark").length;
        const asked = refillAsked || full.asked, answered = refillAnswered || full.answered;
        if (fullCount > refillCount) {
          log(`pro cards: refill left ${refillCount} card(s); a fresh pick gave ${fullCount}, using it`);
          result = { proGraphics: full.proGraphics, captions: full.captions, report: [...replacedReport(), ...fullAddedReport(full.proGraphics)], asked, answered };
        } else {
          log(`pro cards: refill left ${refillCount} card(s); a fresh pick gave ${fullCount}, keeping the refill`);
          result = { ...result, asked, answered };
        }
      } catch (e) {
        log(`pro cards: fresh-pick fallback skipped (${String(e.message).split("\n")[0]}); keeping the refill result`);
      }
    }
    return result;
  }

  // Full mode (top-level call, deps.mode !== "refill"): just the shared full pick, as this always has.
  const full = await runFull();
  return { proGraphics: full.proGraphics, captions: full.captions, report: [], asked: full.asked, answered: full.answered };
}

/**
 * Retry only the missing lanes of a saved plan, including hand-edited build projects. Returns
 * `{ plan: <changed plan, or null>, cardFloor: { asked, answered } | null }` — `cardFloor` is set only when
 * `ids` asked for "card-floor"; `asked`/`answered` come straight from `replanProCards` (J), so the master check
 * can tell "the model was asked and answered, whatever survived" from "no answer came back".
 */
export async function replanMaster(workDir, plan, ids, deps) {
  const { style, video, hook, cta, canvas } = plan;
  const next = { ...plan };
  const groups = plan.proCaptionSource || plan.lines || plan.captions || [];
  const dimensions = { W: canvas.width, H: canvas.height };
  const footage = path.resolve(workDir, video.src);
  const sameShape = !video.width || !video.height || Math.abs(video.width / video.height - canvas.width / canvas.height) < 0.02;
  const detect = async (file, times) => {
    const detection = await (deps.detectFaces || detectFaces)(file, times);
    return sameShape ? detection : plan.reframe?.length ? reframeDetection(detection, plan.reframe, video, canvas) : null;
  };
  let changed = false;
  let cardFloor = null;
  if (ids.includes("card-floor") && plan.words?.length) {
    const result = await replanProCards(workDir, plan, {
      available: deps.available || hasCodex, ask: deps.ask || ((prompt, options) => codexExec(prompt, { cwd: workDir, ...options })),
      detectFaces: deps.detectFaces, proDirection: deps.proDirection,
      mode: (plan.proGraphics || []).length ? "refill" : "full",
    });
    cardFloor = { asked: result.asked, answered: result.answered };
    const count = (cards) => (cards || []).filter((c) => c.type !== "wordMark").length;
    if (count(result.proGraphics) > count(plan.proGraphics)) {
      next.proGraphics = result.proGraphics;
      next.captions = result.captions;
      changed = true;
    }
  }
  if (ids.includes("broll-present") && groups.length) {
    const settings = style.broll;
    const tail = Math.max(1.5, style.youtube?.endSafe || 0);
    const fontSizeFrac = style.captions?.fontSizeFrac ?? 0.04;
    const position = style.captions?.position ?? 0.65;
    const busy = [...(plan.graphics || []).filter((g) => !isPersistentScene(g)), ...(plan.evidence || []), ...(next.proGraphics || []).filter((g) => g.type !== "wordMark")];
    const args = { workDir, groups, duration: video.duration, hook, cta, settings, life: style.brollLife, force: true, busy, tail, footage, caption: { top: position - 0.6 * fontSizeFrac, height: 0.18, fontSizeFrac, uppercase: style.captions?.uppercase }, style: { colors: style.colors, fonts: style.fonts } };
    let broll = await planBrollPicks(args, deps);
    if (plan.stitchScenes) broll = broll.filter((shot) => fitSceneWindow(shot, plan.stitchScenes));
    if (broll.length && ["window", "split", "mix", "full-split"].includes(settings.layout)) {
      if (settings.layout === "full-split") broll = holdForSplit(broll, { duration: video.duration, cta, busy, tail, gap: settings.gap, hold: settings.hold, clipSeconds: settings.videoSeconds });
      const perShot = await Promise.all(broll.map(async (shot) => {
        const detection = await detect(footage, [0.15, 0.5, 0.85].map((f) => r3(shot.start + f * shot.duration)));
        return { face: faceBox(detection), detection };
      }));
      broll = planBrollLayouts(broll, { layout: settings.layout, ...dimensions, captionTop: args.caption.top, face: plan.framing?.face, framing: plan.framing, zooms: plan.zooms, perShot }).shots;
    }
    if (broll.length && (brollLayout(settings.layout) === "cutout" || broll.some((shot) => shot.layout === "cutout"))) {
      broll = (await makeCutoutBroll({ broll, layout: settings.layout, video: footage, fps: style.render?.fps || 30, outDir: workDir })).broll;
    }
    if (broll.length) {
      next.broll = broll;
      next.coldOpen = planBrollOpen(broll, video.duration, style.coldOpen, settings);
      changed = true;
    }
  }
  return { plan: changed ? next : null, cardFloor };
}

export async function checkProject(workDir, { fix = false, video, preflight, opts = {}, deps = {}, onPreflight } = {}) {
  workDir = path.resolve(workDir);
  const planPath = path.join(workDir, "plan.json");
  const original = readJSON(planPath);
  const output = path.resolve(video || original.masterOutput || path.join(workDir, "renders", `${original.name}.mp4`));
  const projectDir = path.join(workDir, "project");
  const rebuild = async (plan) => {
    const before = readJSON(planPath);
    delete plan.masterTrim;
    const temporary = path.join(path.dirname(output), `.master-rebuild-${randomUUID()}.mp4`);
    const files = ["textcheck.json", "textcheck.txt", "gate.json", "gate.txt", "preflight.json", "preflight.txt", "watch.json"];
    const saved = new Map(files.map((name) => [name, fs.existsSync(path.join(workDir, name)) ? fs.readFileSync(path.join(workDir, name)) : null]));
    try {
      const previousCards = new Set((before.proGraphics || []).map((c) => c.id));
      const remaining = new Set([...(plan.proGraphics || []), ...(plan.graphics || [])].map((c) => c.id));
      const changedCards = plan.proGraphics?.some((c) => !previousCards.has(c.id));
      if (plan.audio?.tracks) {
        const tracks = plan.audio.tracks.filter((t) => !previousCards.has(t.eventId) || (!changedCards && remaining.has(t.eventId)));
        if (changedCards && plan.style.audio?.sounds) tracks.push(...proSoundCues(plan.proGraphics, { fps: plan.style.render?.fps, level: plan.style.audio.soundsVolume }));
        if (plan.broll?.length && !before.broll?.length) tracks.push(...brollSoundTracks(plan.broll, ensureDir(path.join(projectDir, "assets")), { volume: plan.style.broll.sfxVolume }));
        plan.audio = { ...plan.audio, tracks };
      }
      writeJSON(planPath, plan);
      writeFeatures(workDir, plan);
      composeProject(plan, projectDir);
      await renderProject(workDir, { ...opts, output: temporary, gateRound: 0, noReview: true, masterRebuild: true }, deps);
      fs.renameSync(temporary, output);
      const text = readJSONSafe(path.join(workDir, "textcheck.json"));
      if (text?.video === temporary) writeJSON(path.join(workDir, "textcheck.json"), { ...text, video: output });
    } catch (error) {
      writeJSON(planPath, before);
      writeFeatures(workDir, before);
      composeProject(before, projectDir);
      for (const [name, content] of saved) {
        const file = path.join(workDir, name);
        if (content) fs.writeFileSync(file, content);
        else fs.rmSync(file, { force: true });
      }
      throw error;
    } finally { fs.rmSync(temporary, { force: true }); }
  };
  const result = await runMasterCheck(workDir, {
    video: output, fix, preflight, rebuild, onPreflight,
    replan: (plan, ids) => {
      log(`master check: retrying ${ids.join(", ")} once`);
      return (deps.replanMaster || replanMaster)(workDir, plan, ids, deps);
    },
    deps, useGate: !opts.noGate && original.style?.gate?.enabled !== false && process.env.REEL_GATE !== "0",
  });
  if (result.status === "fail" && fix) {
    log(`MASTER CHECK FAILED: ${failedMasterRules(result).map((r) => r.id).join(", ")}`);
  }
  return result;
}

/**
 * Delivery loudness: the mix lands at -14 LUFS integrated, -1 dBTP (what Instagram normalizes toward), measured
 * in a first pass and applied linearly in a second, video copied untouched. Skipped quietly on any failure.
 */
export async function normalizeDelivery(file) {
  const tmp = file.replace(/\.mp4$/, ".loud.mp4");
  try {
    const { err } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-af", "loudnorm=I=-14:TP=-1:LRA=11:print_format=json", "-f", "null", "-"], { capture: true, allowFail: true });
    const m = err.match(/\{[^{}]*"input_i"[^{}]*\}/);
    if (!m) return false;
    const j = JSON.parse(m[0]);
    // The AAC encode puts inter-sample peaks back over a plain loudnorm's line (a glow restyle's sound cues came out
    // at 0 dBTP on 11-10), so this uses the speaker reels' filter: aim for -2 dBTP and hold samples at -2 dBFS.
    const af = speakerLoudnessFilter(j);
    await run("ffmpeg", ["-y", "-loglevel", "error", "-i", file, "-map", "0:v", "-map", "0:a", "-c:v", "copy", "-af", af, "-ar", "48000", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", tmp]);
    fs.renameSync(tmp, file);
    log(`loudness: ${Number(j.input_i).toFixed(1)} LUFS → -14 LUFS, peak -2 dBTP`);
    return true;
  } catch (e) {
    warn(`loudness pass skipped: ${String(e.message).split("\n")[0]}`);
    fs.rmSync(tmp, { force: true });
    return false;
  }
}

export async function batchEdit(folder, opts = {}) {
  folder = path.resolve(folder);
  const files = fs.readdirSync(folder).filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase())).sort();
  const results = [];
  for (const f of files) {
    const name = slug(path.basename(f, path.extname(f)));
    const workDir = path.resolve(opts.out ? path.join(opts.out, name) : path.join("videos", name));
    const done = fs.existsSync(path.join(workDir, "renders", `${name}.mp4`));
    if (done && !opts.force) {
      log(`skip ${f} (already rendered)`);
      continue;
    }
    log(`=== ${f}`);
    try {
      results.push(await runEdit(path.join(folder, f), { ...opts, out: workDir, title: name }));
    } catch (e) {
      warn(`${f}: ${e.message}`);
    }
  }
  return results;
}

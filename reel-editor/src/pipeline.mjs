import { loadStitchScenes, planSceneCuts, remapStitchScenes, measureSceneFaces, applyScenePlan, sceneAt, fitSceneWindow, sceneZooms, endSceneCuts } from "./stitch-scenes.mjs";
import { speakerLoudnessFilter } from "./speaker-normalize.mjs";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { probe } from "./probe.mjs";
import { transcribe, importTranscript, applyCorrections } from "./transcribe.mjs";
import { planCuts, applyCuts, remapWords, audioEnvelope, guardSilenceCuts, snapSegments, findRoomTone, remapEnvelope, mostlyNotTalking, dropInaudibleWords, removeRanges } from "./cuts.mjs";
import { resolveEndingOverride, endingMetadata, endAfterPhrase } from "./ending.mjs";
import { studioVoice, describeStudio, STUDIO_CHAIN } from "./studio.mjs";
import { fixWords, describeFix } from "./correct.mjs";
import { realignWords, describeAlignment, hasAlignment, savedAlignmentFits } from "./align.mjs";
import { makeCutout, describeCutout } from "./behind.mjs";
import { runPreflight, writePreflight, describePreflight, silences } from "./preflight.mjs";
import { writeFeatures } from "./features.mjs";
import { watchRender, watchItems, describeWatch } from "./watch.mjs";
import { toneMapToSdr } from "./hdr.mjs";
import { resolveEngine, secondEngine, compareTranscripts, writeReview } from "./review.mjs";
import { planPlacements, reframeDetection, placeCard } from "./frame-place.mjs";
import { detectFaces, headExtent, headSpanX, placeHook, placeCaptions, zoomDuring, captionsRepeatingHook, faceBox, baseFraming, hookBlockHeight, fitBlockHook, placeProgressRail, placeCredentialLowerThird, cardHeadTop, headBoxFor } from "./placement.mjs";
import { groupWords, markKeywords, hookWords } from "./captions.mjs";
import { pickHook, pickCta, autoCta, hookSeconds, plaqueLayout, sidePlaqueLayout, planProHook, proCaptionsUnderHook, autoHookText } from "./hook.mjs";
import { claudeText, firstJSON, hasClaude } from "./claude.mjs";
import { makePremise, premiseDuckSchedule, premiseGeometry } from "./premise.mjs";
import { makeTimeLabels, timeLabelGeometry } from "./time-labels.mjs";
import { planZooms, planCadence } from "./zooms.mjs";
import { planBumps, planDrift, driftDuring } from "./motion.mjs";
import { soundCues, describeCues, brollSoundTracks } from "./sounds.mjs";
import { eventClock, legacyLanding, measureSfxFile } from "./event-clock.mjs";
import { runTextcheck } from "./textcheck.mjs";
import { runGate, planFixes, silentCaptions } from "./gate.mjs";
import { failedMasterRules, runMasterCheck } from "./master-check.mjs";
import { codexExec, hasCodex } from "./codex.mjs";
import { detectMirrored } from "./mirror.mjs";
import { makeStructure } from "./chapters.mjs";
import { composeProject, canvasFor } from "./compose.mjs";
import { restyleGlow, loadIconLibrary, glowIconDir, glowEnabled } from "./glow.mjs";
import { boldEnabled, restyleBold } from "./bold.mjs";
import { proEnabled, makeProGraphics, attachProWordMarks, placeProGraphics, proSoundCues, proCaptionBand, resolveProCollisions, applyCaptionSwaps, seamCaptions, PRO_MIN_CARDS } from "./pro.mjs";
import { peopleFrom, groupFraming, speakerTimeline, aimZooms } from "./group.mjs";
import { THEMES, applyTheme } from "./looks.mjs";
import { parseCredits, brandCredit, scheduleCredits, credentialDimensions } from "./credentials.mjs";

import { makeBroll, holdForSplit, planBrollOpen } from "./broll.mjs";
import { makeRunwayBroll } from "./broll-runway.mjs";
import { planBrollLayouts, planPersistentLayout } from "./layouts.mjs";
import { isPersistentScene, makeGraphics, persistentDuckSchedule } from "./graphics.mjs";
import { makeVslGraphics, parseVslScript, scriptTerms } from "./vsl-script.mjs";
import { makeEvidence } from "./evidence.mjs";
import { planSlams } from "./slams.mjs";
import { makePopoutSlams, makeCutoutBroll, brollLayout } from "./cutouts.mjs";
import { iconCandidates, planIcons } from "./icons.mjs";
import { voiceFile } from "../scripts/write-caption.mjs";
import { listTracks, moodsOf, pickTrack, chooseMoods, duckingLane, duckingLaneFromEnvelope, describePick } from "./music.mjs";
import { needsReframe, sampleTimes, faceCentres, smoothTrack, planCropPath, objectPositionLane } from "./reframe.mjs";
import { makeCover, makeFrameCover, scoreCoverFrames } from "./cover.mjs";
import { check, render, hyperframesBin } from "./render.mjs";
import { loadPreset, mergeOverrides, loadDictionary } from "./presets.mjs";
import * as eleven from "./elevenlabs.mjs";
import * as voicestudio from "./voicestudio.mjs";
import { log, warn, readJSON, writeJSON, ensureDir, r3, slug, run, sha1, VIDEO_EXTS, fontFile, PKG_ROOT } from "./util.mjs";
import { loadProMeasure, splitProPhrases, markProKeywords, placeProCaptions } from "./pro-captions.mjs";
import { readMusicHistory, pickProTrack, recordProMusic, proMoodChoice, proMusicGain, proDuckingLane, limitProSfx, measureProLoudness, normalizeProDelivery } from "./pro-audio.mjs";

/** A saved transcript is reused only for the same source file (same path, size and modified time). A work folder
 *  name can repeat for a different clip (IMG_0287 edited in chat, then dropped again), and reusing its words
 *  would caption the new video with the old transcript. Transcripts saved before this check carry only a path. */
/** A half-written words.json (a killed run) reads as absent instead of failing every retry. */
function readJSONSafe(p) {
  try { return readJSON(p); } catch { return null; }
}

/** reel proof's proof.json; a missing or broken one leaves the reel in the older proof layout. */
function readProofData(file) {
  const data = readJSONSafe(file);
  if (!data?.items?.length) { warn(`proof data not usable: ${file} (the reel keeps the older proof layout)`); return null; }
  return data;
}

function sameSource(saved, input) {
  if (!saved?.source || path.resolve(saved.source) !== input) {
    if (saved?.source) log(`saved transcript is for ${saved.source}; transcribing this file fresh`);
    return false;
  }
  if (!saved.sourceStat) return true;
  try {
    const st = fs.statSync(input);
    return st.size === saved.sourceStat.size && Math.round(st.mtimeMs) === saved.sourceStat.mtimeMs;
  } catch {
    return false;
  }
}

/**
 * Every outside service an edit reaches, real by default: probing and ffmpeg passes, transcription and the second
 * engine, the word fix and alignment, studio sound, face and mirror detection, cutouts, the Claude steps (premise,
 * time labels, chapters, cards, evidence), the bold restyle, composing and rendering, and the audio extras (music
 * mood, loudness, ffmpeg, voices and sound effects). runEdit's `deps` replaces any of them by name, so a test can run
 * a whole edit with stand-ins. Optional stand-ins with no default here: askHook (the written hook), makeBroll (the
 * B-roll engines; the engine choice stays in planBrollPicks), proDirection, frameBusy.
 */
export const EDIT_SERVICES = Object.freeze({
  probe, transcribe, audioEnvelope, fixWords, hasAlignment, realignWords, toneMapToSdr, studioVoice, applyCuts,
  detectMirrored, detectFaces, makeCutout, makeCutoutBroll, makePopoutSlams, makePremise, makeTimeLabels, makeStructure,
  makeProGraphics, makeGraphics, makeEvidence, restyleBold, restyleGlow, composeProject, renderProject,
  scoreCoverFrames, makeCover, makeFrameCover,
  chooseMoods, measureProLoudness, measureSfxFile, run, eleven, voicestudio,
});

/** The services one edit uses: the real ones, with any of `deps` in their place. */
export const editServices = (deps = {}) => ({ ...EDIT_SERVICES, ...deps });

export async function runEdit(input, opts = {}, deps = {}) {
  const svc = editServices(deps);
  input = path.resolve(input);
  if (!fs.existsSync(input)) throw new Error(`no such file: ${input}`);
  const name = slug(opts.title || path.basename(input, path.extname(input)));
  const workDir = path.resolve(opts.out || path.join("videos", name));
  ensureDir(workDir);
  const preset = mergeOverrides(loadPreset(opts.preset), opts);
  if (preset.captions.pro) Object.assign(preset.captions, { fontSizeFrac: 80 / 1920, position: 0.65, style: "pro", animation: "cut", uppercase: false, annotate: false, activeWord: false });
  // proPosition (reel proof): the photo's head sits high, so the hook goes under the chin instead of at 260 px.
  if (preset.hook.pro) Object.assign(preset.hook, { fontSizeFrac: 108 / 1920, position: Number.isFinite(preset.hook.proPosition) ? preset.hook.proPosition : 260 / 1920, autoPlace: false, plaque: false, behind: false, push: false });
  const scriptPath = opts.script ? path.resolve(opts.script) : null;
  if (scriptPath && !fs.existsSync(scriptPath)) throw new Error(`no such VSL script: ${scriptPath}`);
  if (scriptPath) preset.graphics = { ...preset.graphics, enabled: true };
  const baseDict = loadDictionary(opts.dictionary);
  // A VSL script names the speaker and the offers; the transcript prompt and the caption fix spell them its way.
  const spoken = scriptPath ? scriptTerms(parseVslScript(fs.readFileSync(scriptPath, "utf8"))) : [];
  const dict = spoken.length ? { ...baseDict, terms: [...spoken, ...(baseDict.terms || [])], names: [...spoken, ...(baseDict.names || [])] } : baseDict;
  let requestedCredits = [];
  try {
    const supplied = parseCredits(opts.credit, opts.creditAt);
    const own = opts.creditSelf ? brandCredit(preset.brand) : null;
    if (opts.creditSelf && !own) warn("credential lower third: the brand identity needs both name and credential; using the old lower third");
    requestedCredits = [...(own ? [own] : []), ...supplied];
  } catch (error) {
    warn(`credential lower third: ${error.message}; using the old lower third`);
  }
  log(`work dir: ${workDir}`);
  log(`preset: ${preset.name}`);

  const meta = await svc.probe(input);
  const sourceScenes = opts.scenes ? loadStitchScenes(path.resolve(opts.scenes), meta.duration) : null;
  writeJSON(path.join(workDir, "meta.json"), { input, ...meta });
  log(`source: ${meta.width}x${meta.height} ${r3(meta.duration)}s ${meta.fps}fps audio=${meta.hasAudio}`);

  // 1. Words
  const wordsPath = path.join(workDir, "words.json");
  const early = { second: null, envelope: meta.hasAudio ? svc.audioEnvelope(input).catch(() => ({ step: 0.02, db: [] })) : null };
  let words;
  let primaryEngine = null;
  let reusedWords = false;
  if (opts.transcript) {
    words = importTranscript(path.resolve(opts.transcript));
    log(`imported ${words.length} words from ${opts.transcript}`);
  } else if (fs.existsSync(wordsPath) && !opts.force && sameSource(readJSONSafe(wordsPath), input)) {
    const saved = readJSONSafe(wordsPath);
    words = saved.words;
    primaryEngine = saved.engine || null;
    reusedWords = true;
    log(`reusing ${wordsPath} (${words.length} words); pass --force to re-transcribe`);
  } else {
    if (!meta.hasAudio) throw new Error("source has no audio track, nothing to transcribe (pass --transcript to supply words)");
    const eng = resolveEngine(preset.transcribe.engine);
    log(`transcribing with ${eng === "elevenlabs" ? "ElevenLabs Scribe" : `faster-whisper (${preset.transcribe.model})`}…`);
    // The second opinion and the audio level run alongside the first transcript: each decodes the input on its own.
    if (preset.transcribe.verify && !opts.noVerify) {
      const other = secondEngine(eng);
      if (other) {
        log(`second opinion from ${other === "elevenlabs" ? "ElevenLabs Scribe" : `faster-whisper (${preset.transcribe.verifyModel || preset.transcribe.model})`} (alongside)…`);
        early.second = svc.transcribe(input, { engine: other, model: preset.transcribe.verifyModel || preset.transcribe.model, language: preset.transcribe.language, prompt: (dict.terms || []).slice(0, 40).join(", "), out: path.join(workDir, "words-second.json"), hyperframesBin: hyperframesBin() }).catch((e) => { warn(`second opinion failed: ${String(e.message).split("\n")[0]}`); return null; });
      }
    }
    words = await svc.transcribe(input, {
      engine: preset.transcribe.engine,
      model: preset.transcribe.model,
      language: preset.transcribe.language,
      prompt: (dict.terms || []).slice(0, 40).join(", "),
      out: wordsPath,
      hyperframesBin: hyperframesBin(),
    });
    primaryEngine = readJSON(wordsPath).engine || resolveEngine(preset.transcribe.engine);
    log(`${words.length} words`);
  }
  if (sourceScenes) words = words.filter((w) => !sceneAt(sourceScenes, w.start)?.silent);
  // Words nobody can hear (the caller in Greg's earbuds) would keep silent stretches in the reel with captions on them.
  if (meta.hasAudio && words.length && preset.cuts.audioGuard !== false && preset.cuts.inaudible !== false) {
    const heard = dropInaudibleWords(words, await early.envelope);
    if (heard.dropped.length) {
      const secs = heard.dropped.reduce((a, w) => a + Math.max(0, w.end - w.start), 0);
      log(`audio check: dropped ${heard.dropped.length} word${heard.dropped.length === 1 ? "" : "s"} too quiet to hear (under ${heard.cutoff} dB, speech is ${heard.speech} dB, ${r3(secs)} s of talking), so that stretch is cut and gets no captions`);
      words = heard.words;
    }
  }
  const heard = words;
  words = applyCorrections(words, dict.corrections);
  // A dictionary fix changes words, so its timing (split evenly across what it replaced) needs the aligner too.
  const dictChanged = words.length !== heard.length || words.some((w, i) => w.text !== heard[i].text);
  let sourceStat = null;
  try { const st = fs.statSync(input); sourceStat = { size: st.size, mtimeMs: Math.round(st.mtimeMs) }; } catch {}
  writeJSON(wordsPath, { source: input, sourceStat, engine: primaryEngine, words });

  // 1b. Second opinion: a different engine hears the same audio; disagreements go into review.txt.
  let review = null;
  if (preset.transcribe.verify && !opts.transcript && !opts.noVerify && words.length) {
    const other = secondEngine(primaryEngine || "faster-whisper");
    const secondPath = path.join(workDir, "words-second.json");
    let second = null;
    if (early.second) second = await early.second;
    else if (fs.existsSync(secondPath) && !opts.force && reusedWords) second = readJSONSafe(secondPath)?.words || null;
    else if (other) {
      log(`second opinion from ${other === "elevenlabs" ? "ElevenLabs Scribe" : `faster-whisper (${preset.transcribe.verifyModel || preset.transcribe.model})`}…`);
      try {
        second = await svc.transcribe(input, {
          engine: other,
          model: preset.transcribe.verifyModel || preset.transcribe.model,
          language: preset.transcribe.language,
          prompt: (dict.terms || []).slice(0, 40).join(", "),
          out: secondPath,
          hyperframesBin: hyperframesBin(),
        });
      } catch (e) {
        warn(`second opinion failed: ${String(e.message).split("\n")[0]}`);
      }
    }
    if (second) second = applyCorrections(second, dict.corrections);
    review = { items: compareTranscripts(words, second, { minProb: preset.transcribe.minProb ?? 0.5 }), primaryEngine, secondEngineName: second ? other || "saved" : null };
  }
  if (!words.length) warn("transcript is empty: no captions, no cuts");

  // 1c. Caption word fix (Claude, text only, against the dictionary) and forced alignment (ElevenLabs), so a fixed
  // word and a faster-whisper word both land on the syllable. Both are cached in the work folder.
  if (words.length && !opts.transcript) {
    let changed = dictChanged;
    if (preset.transcribe.fix !== false) {
      const before = words;
      const fix = await svc.fixWords({ words, dict, review, workDir, force: !!opts.force, minProb: preset.transcribe.minProb ?? 0.5 });
      (fix.note ? warn : log)(describeFix(fix, before));
      if (fix.edits.length) {
        words = fix.words;
        changed = true;
        // Review spots the fix resolved come off the list.
        if (review?.items?.length) {
          const spans = fix.edits.map((e) => [before[e.i].start - 0.015, before[e.i + e.n - 1].end]);
          review.items = review.items.filter((it) => !spans.some(([s, e]) => it.start >= s && it.start <= e));
        }
      }
    }
    const alignMode = preset.transcribe.align ?? "auto";
    const softTimings = (primaryEngine || "") !== "elevenlabs";
    if (alignMode === "always" || (alignMode === "auto" && (changed || softTimings))) {
      if (!svc.hasAlignment()) log("word timing: ELEVENLABS_API_KEY not set, keeping the engine's timings");
      else {
        const alignedPath = path.join(workDir, "words-aligned.json");
        // Keyed on the audio and the words' text, never their times: the aligned times are saved into words.json,
        // so a key on times changed after every paid alignment and the next edit of the same clip paid again.
        const key = sha1(JSON.stringify(words.map((w) => w.text)));
        const saved = !opts.force && fs.existsSync(alignedPath) ? readJSONSafe(alignedPath) : null;
        let res;
        if (savedAlignmentFits(saved, words, { source: sourceStat, reusedWords })) res = { ...saved.result, cached: true };
        else {
          res = await svc.realignWords(input, words);
          if (!res.error) writeJSON(alignedPath, { key, source: sourceStat, result: res });
        }
        (res.error ? warn : log)(describeAlignment(res, changed ? "after the fix" : softTimings ? "faster-whisper timings" : "requested") + (res.cached ? " (saved)" : ""));
        if (!res.error) { words = res.words; changed = true; }
      }
    }
    if (changed) writeJSON(wordsPath, { source: input, sourceStat, engine: primaryEngine, words });
  }

  if (sourceScenes) words = words.filter((w) => !sceneAt(sourceScenes, w.start)?.silent);

  // 2. Cut plan
  // A clip that is mostly not talking (a walk-up, a vlog shot, a room) has nothing to cut around: cutting the
  // "silence" would leave only its few words ("Greg? Yeah" out of a 20 s walk-up came back as a 1 s reel).
  const endingOverride = resolveEndingOverride(opts, words, readJSONSafe(path.join(workDir, "cuts.json")));
  const quiet = mostlyNotTalking(words, meta.duration);
  if (quiet && !opts.noCuts && endingOverride == null) log(`cuts: only ${words.length} word${words.length === 1 ? "" : "s"} spoken in ${r3(meta.duration)} s, keeping every frame (no talking to cut around)`);
  const cutsOn = endingOverride != null || (!opts.noCuts && !quiet && words.length > 0 && (preset.cuts.silence !== "off" || preset.cuts.badTakes || preset.cuts.fillers));
  let cuts = sourceScenes && cutsOn ? planSceneCuts(words, meta.duration, sourceScenes, { ...preset.cuts, ...(endingOverride != null ? { signOff: false } : {}) }) : cutsOn
    ? planCuts(words, meta.duration, { ...preset.cuts, endAt: endingOverride, ...(opts.clipSource ? { endHold: Math.max(preset.cuts.endHold || 0, 0.5 + 1 / (meta.fps || 30)) } : {}) })
    : { segments: [{ start: 0, end: r3(meta.duration) }], removed: [], originalDuration: r3(meta.duration), keptDuration: r3(meta.duration), words };
  if (cutsOn && meta.hasAudio && preset.cuts.audioGuard !== false) {
    const guarded = guardSilenceCuts(cuts, await early.envelope, meta.duration);
    cuts = guarded.cuts;
    if (guarded.restored) log(`audio check: kept sound in ${guarded.restored} cut${guarded.restored === 1 ? "" : "s"} the transcript timing would have clipped`);
    if (guarded.noisy) warn("audio check: the room is noisy (fan, AC, traffic?), so most silence cuts were kept; the reel will run longer. A quieter room or --silence off avoids this");
  }
  // The master gate found dead air (a no-word stretch over 2 s): this edit cuts it (runEdit's gate retry below).
  if (cutsOn && opts.cutGaps?.length) {
    cuts = removeRanges(cuts, opts.cutGaps, "dead-air");
    log(`cuts: ${opts.cutGaps.length} no-word stretch${opts.cutGaps.length === 1 ? "" : "es"} the master gate found taken out`);
  }
  if (sourceScenes && endingOverride != null) cuts = endSceneCuts(cuts, sourceScenes, endingOverride, meta.duration);
  if (cutsOn) {
    // Frame-aligned edges keep video and audio cutting at the same instants (no lip-sync drift over many cuts).
    cuts.segments = snapSegments(cuts.segments, meta.fps || preset.render.fps || 30, meta.duration);
    cuts.keptDuration = r3(cuts.segments.reduce((a, s) => a + (s.end - s.start), 0));
  }
  const cleanScenes = sourceScenes ? remapStitchScenes(endingOverride != null ? sourceScenes.filter((s) => s.start < cuts.segments.at(-1).end) : sourceScenes, cuts.segments) : null;
  writeJSON(path.join(workDir, "cuts.json"), cuts);
  const byReason = {};
  for (const r of cuts.removed) byReason[r.reason] = (byReason[r.reason] || 0) + 1;
  log(`cuts: ${cuts.removed.length} removed (${Object.entries(byReason).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}), ${r3(meta.duration)}s → ${cuts.keptDuration}s`);

  // 3. Clean footage
  const cleanPath = path.join(workDir, "clean.mp4");
  // Mirrored selfie footage (words in the shot read backwards) is flipped back in the clean pass.
  const mirrorCheck = preset.gate?.enabled !== false && preset.gate?.mirror !== false && process.env.REEL_GATE !== "0" && !sourceScenes && !opts.noMirrorCheck;
  const mirrored = mirrorCheck ? await svc.detectMirrored(input, meta.duration) : false;
  if (mirrored) log("master gate fix: the footage is mirrored (words in the shot read backwards); flipping it back");
  const needsPass = (cutsOn && cuts.removed.length > 0) || (preset.audio.cleanAudio && meta.hasAudio) || meta.rotation !== 0 || meta.hdr || preset.finish?.enabled || !!mirrored;
  let videoSrc = input;
  let cleanMeta = meta;
  let cutInput = input;
  let cutHdr = meta.hdr;
  if (meta.hdrKind === "pq") {
    const sdrPath = path.join(workDir, "source-sdr.mov");
    log("tone-mapping PQ HDR source to BT.709 with VideoToolbox…");
    if (await svc.toneMapToSdr(input, sdrPath, meta)) {
      cutInput = sdrPath;
      cutHdr = false;
    } else {
      warn("VideoToolbox tone mapping unavailable: converting PQ with the colorspace filter, colors may look flat");
    }
  }
  // Studio sound: DeepFilterNet denoises the whole voice on the source timeline; the cut pass then takes that WAV
  // instead of the source audio and runs the leveler chain. Falls back to the spectral denoiser when it is missing.
  let roomTone = null;
  if (needsPass && !sourceScenes && cuts.segments.length > 1 && meta.hasAudio && preset.audio.roomTone !== false) {
    roomTone = findRoomTone(await early.envelope, words, meta.duration);
    if (roomTone) log(`room tone: ${r3(roomTone.end - roomTone.start)} s from ${roomTone.start.toFixed(2)} s, ${Math.round(roomTone.db)} dB`);
    else log("room tone: no clean room found, cuts fade to silence as before");
  }
  let studio = null;
  if (needsPass && meta.hasAudio && preset.audio.cleanAudio && preset.audio.studio !== false) {
    const res = await svc.studioVoice(cutInput, path.join(workDir, "studio-voice.wav"));
    if (res && !res.error) studio = res;
    (res && !res.error ? log : warn)(describeStudio(res));
  }
  if (needsPass) {
    log("encoding clean.mp4 (cuts" + (preset.audio.cleanAudio && meta.hasAudio ? (studio ? " + studio sound" : " + clean audio") : "") + (cutHdr ? ` + ${meta.hdrKind} → BT.709 SDR` : "") + (preset.finish?.enabled ? " + finish" : "") + ")…");
    await svc.applyCuts(cutInput, cuts.segments, cleanPath, { hasAudio: meta.hasAudio, cleanAudio: preset.audio.cleanAudio, fps: preset.render.fps || 30, hdr: cutHdr, scaleTo: canvasFor(preset.canvas, meta), audioInput: studio?.wav || null, voiceChain: studio ? STUDIO_CHAIN : undefined, roomTone, finish: preset.finish, sourceDuration: meta.duration, mirror: !!mirrored });
    videoSrc = cleanPath;
    cleanMeta = await svc.probe(cleanPath);
  }
  const duration = r3(cleanMeta.duration);
  const cleanWords = remapWords(cuts.words, cuts.segments).filter((w) => w.start < duration);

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
  if (preset.hook.enabled && !hookText && !opts.noAutoHook) {
    const auto = await autoHookText(cleanWords, { maxWords: preset.hook.pro ? 12 : preset.hook.maxWords || 8, cache: path.join(workDir, "hook-written.json"), fsx: fs, voice: readVoice({ style: preset }),
      // Tests never reach Claude: they inject deps.askHook, and node --test sets NODE_TEST_CONTEXT.
      ask: svc.askHook || (!process.env.NODE_TEST_CONTEXT && hasClaude() ? async (prompt) => firstJSON(await claudeText(prompt, { timeoutMs: 120000 })) : null) });
    if (auto) { hookText = auto.text; log(`hook: ${auto.source}: "${auto.text.replace(/\*/g, "")}"`); }
  }
  let hook = preset.hook.enabled ? (preset.hook.pro
    ? planProHook(cleanWords, { text: hookText, duration: preset.hook.duration, reelDuration: duration, measure: loadProMeasure(fontFile(preset, "Anton-Regular.ttf"), { size: 108, weight: 400, tracking: 0 }) })
    : pickHook(cleanWords, { text: hookText, maxWords: preset.hook.maxWords, duration: hookSeconds(preset.hook.duration, duration) })) : null;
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
    if (people.length >= 2) {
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

  // 4b. Graphic cards (Claude writes them from the transcript), then b-roll photos (Codex) in the gaps between
  // them. Either one failing leaves the reel without it. Punch-ins come last: on gold lines, clear of both.
  const headForZoom = zoomedHead(detection, 1);
  const tightFrame = !!(headForZoom && headForZoom.bottom - headForZoom.top > 0.4);
  // Long form: the last `endSafe` seconds stay clean for YouTube's end screen; the structure (chapters, re-hooks)
  // comes first so its title cards take their slots before the other cards are planned around them.
  const endSafe = preset.youtube?.endSafe || 0;
  const tail = Math.max(1.5, endSafe);
  let structure = null;
  let structureCards = [];
  if (!scriptPath && preset.youtube?.chapters && shownGroups.length) {
    structure = await svc.makeStructure({ workDir, groups: shownGroups, duration, handle: preset.carousel?.handle || "", voice: readVoice({ style: preset }), force: !!opts.newGraphics, endSafe });
    if (structure) {
      if (hook && structure.promise && hook.auto) { Object.assign(hook, { text: structure.promise.replace(/\*/g, ""), auto: false }, hookWords(structure.promise, dict)); log(`hook: "${hook.text}" (the promise, from the structure)`); }
      structureCards = [
        ...structure.chapters.slice(1).map((c, i) => ({ type: "chapter", text: c.title, number: i + 2, eyebrow: "", start: r3(c.start), duration: 3.5 })),
        ...structure.rehooks.filter((h) => !structure.chapters.some((c) => Math.abs(c.start - h.start) < 8)).map((h) => ({ type: "headline", text: h.text, eyebrow: "", start: r3(h.start), duration: 4.5 })),
      ].filter((c) => c.start > (hook ? hook.start + hook.duration + 0.5 : 3) && c.start + c.duration < duration - tail).sort((a, b) => a.start - b.start);
    }
  }
  const vslPlan = scriptPath ? makeVslGraphics({ scriptPath, workDir, words: cleanWords, groups: shownGroups, duration, settings: { ...preset.graphics, houseLooks: preset.houseLooks?.enabled === false ? [] : preset.brand?.houseLooks || [] } }) : null;
  const proOn = !scriptPath && proEnabled(preset, { preset: preset.name, canvas: canvas0 });
  let proGraphics = proOn && preset.graphics?.enabled
    ? await svc.makeProGraphics({ workDir, words: cleanWords, groups: shownGroups, duration, hook, force: !!opts.newGraphics, ...(svc.proDirection || {}) }) : [];
  let graphics = vslPlan ? vslPlan.scenes : proOn ? [] : preset.graphics?.enabled && shownGroups.length
    ? await svc.makeGraphics({ workDir, groups: shownGroups, words: cleanWords, duration, hook, cta, settings: { ...preset.graphics, houseLooks: preset.houseLooks?.enabled === false ? [] : preset.brand?.houseLooks || [], modes: preset.brand?.modes || preset.brand?.contentModes || {} }, voice: readVoice({ style: preset }), force: !!opts.newGraphics, handle: preset.carousel?.handle || "", tail })
    : [];
  if (cleanScenes) graphics = graphics.filter((g) => fitSceneWindow(g, cleanScenes));
  const graphicsSchema = graphics.schema || 1;
  const sceneSchema = graphicsSchema;
  // The reel's look (picked with the cards) themes the rest of it: hook treatment, caption marker, slam style,
  // b-roll grade and cut, camera move. A reel without cards keeps its preset's look.
  const look = graphics.look;
  if (look && THEMES[look]) {
    Object.assign(preset, applyTheme(preset, look, { keep: { zoomStyle: !!opts.zoomStyle, brollCut: !!opts.brollCut } }));
    const t = THEMES[look];
    const hookLook = preset.looks?.lockHook === true ? "keeps the locked hook" : `sets the hook (${t.hook})`;
    const captionLook = preset.looks?.lockCaptions === true ? "keeps the locked captions" : `sets the caption marker (${t.marker})`;
    log(`look: ${look} ${hookLook}, ${captionLook}, sets the slams (${t.slam}), the b-roll grade (${t.grade.preset}) and cut (${preset.broll.cut}), and the camera (${preset.zooms.style})`);
    // A hook on a solid block is opaque: it cannot run behind the head (the cutout would hide whole words of the
    // cover, frame 0) or reach the eyes. It is measured in its own type and sits above the head, smaller if that is
    // what it takes; the cutout stays under it (over a cold-open still, the cutout keeps the person on the cover).
    const headTop = behindHead?.top ?? (hook && detection ? zoomedHead(detection, 1.06)?.top : null);
    const above = !behindHead && headTop != null && preset.hook.position <= headTop;
    if (hook && preset.hook.plaque !== true && (behindHead || above)) {
      const words = hook.words || hook.text.split(/\s+/).map((x) => ({ text: x }));
      const fit = fitBlockHook(words, { treat: t.hook, headTop, fontSizeFrac: behindHead?.fontSizeFrac ?? preset.hook.fontSizeFrac, W: canvas0.width, H: canvas0.height });
      if (fit) {
        if (behindPlan) behindPlan.under = true;
        preset.hook.fontSizeFrac = fit.fontSizeFrac;
        preset.hook.position = fit.position;
        log(`hook: the ${t.hook} block sits above the head${behindPlan ? " over the cutout" : ""} at ${Math.round(preset.hook.position * 100)}%, so every word shows on the cover and the eyes stay clear${fit.fits ? "" : " (it could not fully clear the head at 60% size)"}`);
      }
    }
  }
  // The payoff rail is laid out after the final hook treatment and caption position are known. The horizontal
  // band wins; a collision moves it to the empty face side, and an unsafe side strip drops it altogether.
  if (hook && graphics.some((g) => g.type === "progress")) {
    const words = hook.words || hook.text.split(/\s+/).map((text) => ({ text }));
    const fontPx = Math.round(preset.hook.fontSizeFrac * canvas0.height * (preset.hook.style === "headline" ? 1.08 : 1));
    const blockH = hookBlockHeight(words, { W: canvas0.width, H: canvas0.height, fontPx });
    const hookTop = preset.hook.style === "headline" ? preset.hook.position : Math.max(0, preset.hook.position - 1.2 * preset.hook.fontSizeFrac);
    const progressFace = face || faceBox(detection);
    // The rail must clear the whole head (hair included) at the strongest zoom, not only the face box.
    const railDrift = preset.motion?.drift?.enabled ? 1 + (preset.motion.drift.scale || 0) : 1;
    const railHead = headBoxFor(progressFace, detection, { zoom: Math.max(1.1, ...(preset.zooms?.scales || [1])) * railDrift, scale: framing.scale, originY: parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38, shift: framing.shift || 0 });
    const placement = placeProgressRail({ W: canvas0.width, H: canvas0.height, hookTop, hookBottom: hookTop + blockH, captionTop, face: railHead, side: progressFace && progressFace.cx >= 0.5 ? "left" : "right" });
    if (placement.skip) {
      graphics = graphics.filter((g) => g.type !== "progress");
      log(`graphics: progress rail skipped (${placement.reason})`);
    } else {
      graphics = graphics.map((g) => g.type === "progress" ? { ...g, placement } : g);
      log(`graphics: progress rail ${placement.orientation === "vertical" ? "moved to the empty face side" : placement.at === "top" ? "placed at the top, above the hook and clear of the head" : "placed between the hook and captions"}`);
    }
  }
  // A card that only restates the hook title shows the same line twice in a row (the render reviewer caught one).
  if (hook && graphics.length) {
    const toks = (t) => String(t || "").toLowerCase().replace(/[*"“”'’.,!?:]/g, "").split(/\s+/).filter(Boolean);
    const hk = new Set(toks(hook.text));
    const repeats = (g) => { const t = toks(g.text || g.title); return t.length && t.filter((x) => hk.has(x)).length / t.length >= 0.8; };
    const before = graphics.length;
    graphics = graphics.filter((g) => g.source === "script" || !(["headline", "quote"].includes(g.type) && repeats(g)));
    graphics.schema = graphicsSchema;
    if (graphics.length < before) log(`graphics: dropped ${before - graphics.length} card${before - graphics.length === 1 ? "" : "s"} that only repeated the hook`);
  }
  // Structure cards win their slots: a planned card within 6 s of one is dropped.
  const progressGraphics = graphics.filter((g) => g.type === "progress");
  const regularGraphics = graphics.filter((g) => g.type !== "progress");
  let allCards = [
    ...structureCards.map((g) => ({ ...g, version: g.version || 1 })),
    ...regularGraphics.filter((g) => isPersistentScene(g) || !structureCards.some((s) => Math.abs(s.start - g.start) < Math.max(6, s.duration + 2))).map((g) => ({ ...g, version: g.version || sceneSchema })),
  ].sort((a, b) => a.start - b.start);
  const evidence = await svc.makeEvidence({
    specs: preset.evidence?.items || [],
    workDir,
    transcript: shownGroups,
    duration,
    video: videoSrc,
    fps: preset.render.fps || 30,
    settings: { ...preset.evidence, zoomScales: preset.zooms?.scales || [1] },
    tokens: preset.brand,
    canvas: canvas0,
    captionTop: captionTop * canvas0.height,
    face: face || faceBox(detection),
    detection,
    framing,
    ...(sceneFaces ? { sceneFaces } : {}),
  });
  const overlapsEvidence = (item) => evidence.some((proof) => item.start < proof.start + proof.duration && item.start + item.duration > proof.start);
  const coveredProof = allCards.filter((item) => item.type === "message" && item.mode === "proof" && overlapsEvidence(item));
  allCards = allCards.filter((item) => !coveredProof.includes(item)).map((item) => {
    const evidenceDuck = evidence
      .map((proof) => ({ start: Math.max(item.start, proof.start), end: Math.min(item.start + item.duration, proof.start + proof.duration) }))
      .filter((window) => window.end > window.start);
    return evidenceDuck.length ? { ...item, evidenceDuck } : item;
  });
  const duckedCards = allCards.filter((item) => item.evidenceDuck?.length);
  if (coveredProof.length || duckedCards.length) log(`evidence: removed ${coveredProof.length} rebuilt proof card${coveredProof.length === 1 ? "" : "s"}; ducked ${duckedCards.length} other card${duckedCards.length === 1 ? "" : "s"} during real source material`);
  let transientCards = allCards.filter((g) => !isPersistentScene(g));
  const progress = progressGraphics.map((g) => ({ ...g, version: g.version || sceneSchema, pulses: (g.pulses || []).map((p) => ({ ...p, hidden: p.hidden || transientCards.some((c) => p.at < c.start + c.duration && p.at + 1.4 > c.start) || overlapsEvidence({ start: p.at, duration: 1.4 }) })) }));
  let allGraphics = [...allCards, ...progress].sort((a, b) => a.start - b.start);
  allGraphics.schema = graphicsSchema;
  // Shared-frame layouts never sit under a card. The legacy full cutaway keeps the short-reel exception unchanged.
  const sharedBrollLayout = ["window", "split", "mix", "full-split"].includes(preset.broll?.layout);
  const codexCardClearance = preset.broll?.engine === "codex" && preset.broll?.cardClear != null && preset.broll?.animate !== true;
  const cardWindows = [...transientCards, ...evidence];
  // A-roll zooms already depend on the B-roll cuts. Reserve pro card windows before their spatial placement.
  const busyBroll = codexCardClearance ? [...cardWindows, ...proGraphics.filter((g) => g.type !== "wordMark")]
    : sharedBrollLayout || duration >= 20 ? cardWindows : evidence;
  const brollArgs = { workDir, groups: shownGroups, duration, hook, cta, settings: preset.broll, force: !!opts.newBroll, busy: busyBroll, tail, footage: videoSrc, caption: { top: preset.captions.position - 0.6 * preset.captions.fontSizeFrac, height: 0.18, fontSizeFrac: preset.captions.fontSizeFrac, uppercase: preset.captions.uppercase } };
  let broll = await planBrollPicks(brollArgs, svc);
  // "full-split": one cutaway with clear time after it is held longer, to become a split once the face is known.
  if (preset.broll?.layout === "full-split" && broll.length) broll = holdForSplit(broll, { duration, cta, busy: brollArgs.busy, tail, gap: preset.broll.gap ?? 4, hold: preset.broll.hold ?? 5, clipSeconds: preset.broll.videoSeconds ?? 5 });
  if (cleanScenes) broll = broll.filter((b) => fitSceneWindow(b, cleanScenes));
  // Cutout layout: the generated still or clip remains the moving background; a window-matched person matte stays
  // registered over it. Each failed matte falls back to the established full-frame cutaway.
  if (brollLayout(preset.broll?.layout) === "cutout") {
    const cutoutBroll = await svc.makeCutoutBroll({ broll, layout: preset.broll.layout, video: videoSrc, fps: preset.render.fps || 30, outDir: workDir });
    broll = cutoutBroll.broll;
    if (cutoutBroll.events.length) cutoutBroll.events.forEach((event) => log(event));
    else log("cutout b-roll: no cutaways to matte");
  }
  let speakerPlan = null;
  if (preset.zooms.enabled && !boldEnabled(preset, { preset: preset.name, canvas: canvas0 })) {
    // onKey uses transcript punctuation: caption grouping strips sentence-ending periods from the display text.
    zooms = planZooms(shownGroups, duration - Math.max(0, tail - 1.5), { ...preset.zooms, words: cleanWords, busy: [...transientCards, ...broll, ...evidence], hook, tight: tightFrame });
    log(`zooms: ${zooms.filter((z) => z.scale > 1).length} punch-in${zooms.filter((z) => z.scale > 1).length === 1 ? "" : "s"} on key ${preset.zooms.onKey ? "words" : "lines"}${tightFrame ? " (tight frame, gentle)" : ""}${preset.zooms.style === "camera" ? ", camera move" : ""}`);
    if (!preset.zooms.pro && preset.zooms.cadence?.enabled) {
      zooms = planCadence(shownGroups, duration, zooms, { ...preset.zooms.cadence, busy: [...broll, ...evidence], hook, tight: tightFrame, tail });
      log(`cadence: ${zooms.filter((z) => z.cut).length} jump cuts between the punch-ins`);
    }
    if (framing.multi) {
      speakerPlan = await speakerTimeline(videoSrc, cleanWords, { duration, people: framing.people });
      const ox = parseFloat(framing.origin) / 100;
      zooms = aimZooms(zooms, { people: framing.people, base: framing.scale, originX: ox, at: speakerPlan?.at });
      log(speakerPlan ? `speakers: ${speakerPlan.turns.length} turn${speakerPlan.turns.length === 1 ? "" : "s"}, ${zooms.filter((z) => z.who != null).length} of ${zooms.filter((z) => z.scale > 1).length} punch-ins and cuts aimed at the person talking` : "speakers: could not tell who talks, zooms aim at the middle of the group");
    }
  }
  if (cleanScenes) zooms = sceneZooms(zooms, cleanScenes, cleanWords);
  if (requestedCredits.length && framing.multi && !speakerPlan) speakerPlan = await speakerTimeline(videoSrc, cleanWords, { duration, people: framing.people });
  // Shared-frame b-roll is placed after zooms: each panel clears the whole head at the strongest move in its window.
  if (broll.length && ["window", "split", "mix", "full-split"].includes(preset.broll?.layout)) {
    // The face inside each cutaway's own window (three samples), not the reel's opening frames. "full-split" only
    // needs it for the held shot; its full-screen cutaways have no face to clear.
    const perShot = [];
    for (const b of broll) {
      if (preset.broll.layout === "full-split" && !b.hold) { perShot.push(null); continue; }
      const det = sameShape ? await svc.detectFaces(videoSrc, [0.15, 0.5, 0.85].map((f) => r3(b.start + f * b.duration))) : null;
      const f = faceBox(det);
      perShot.push(f ? { face: f, detection: det, ...(sceneFaces ? { framing: sceneAt(sceneFaces, b.start).framing, captionTop: sceneAt(sceneFaces, b.start).captionPosition - 0.04 } : {}) } : null);
    }
    const placed = planBrollLayouts(broll, { layout: preset.broll.layout, W: canvas0.width, H: canvas0.height, captionTop, face: face || faceBox(detection), detection, zooms, framing, perShot });
    broll = placed.shots;
    placed.logs.forEach((line) => log(line));
    // "mix" marks some items as cutouts; matte just those.
    if (broll.some((b) => b.layout === "cutout")) {
      const cutoutBroll = await svc.makeCutoutBroll({ broll, layout: preset.broll.layout, video: videoSrc, fps: preset.render.fps || 30, outDir: workDir });
      broll = cutoutBroll.broll;
      cutoutBroll.events.forEach((event) => log(event));
    }
  }
  // Persistent teaching structure shares the established window lane. If the head leaves no safe 40px panel,
  // fail open by dropping only this new overlay.
  if (allCards.some(isPersistentScene)) {
    const kept = [];
    let persistentFace = face || faceBox(detection);
    const originY = parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38;
    const driftScale = preset.motion?.drift?.enabled ? 1 + (preset.motion.drift.scale || 0) : 1;
    const persistentFraming = { ...framing, scale: framing.scale * driftScale };
    for (const card of allCards) {
      if (!isPersistentScene(card)) { kept.push(card); continue; }
      const localScene = sceneFaces ? sceneAt(sceneFaces, card.start) : null;
      if (localScene) persistentFace = localScene.face;
      const placed = planPersistentLayout(card, { W: canvas0.width, H: canvas0.height, captionTop, face: persistentFace, detection: localScene?.detection || detection, zooms, framing: localScene?.framing || persistentFraming, brand: preset.brand });
      if (placed.skip) { log(`graphics: persistent ${card.type} skipped (${placed.reason})`); continue; }
      const head = headBoxFor(persistentFace, localScene?.detection || detection, { zoom: zoomDuring(zooms, card.start, card.start + card.duration), scale: localScene?.framing.scale || persistentFraming.scale, originY: localScene ? parseFloat(localScene.framing.origin.split(" ")[1]) / 100 : originY, shift: localScene?.framing.shift || framing.shift || 0 });
      Object.assign(card, { placement: placed.placement, box: { x: placed.placement.x, y: placed.placement.y, w: placed.placement.w, h: placed.placement.h }, fontSize: placed.fontSize, ...(head ? { head } : {}) });
      kept.push(card);
      log(`graphics: ${placed.note}`);
    }
    allCards = kept;
    transientCards = allCards.filter((g) => !isPersistentScene(g));
    allGraphics = [...allCards, ...progress].sort((a, b) => a.start - b.start);
    allGraphics.schema = graphicsSchema;
  }
  // The hook never covers the head either: in front of the speaker (not the text-behind-you cutout) the page measures
  // the real hook text and shrinks it toward its top until it ends above this head top (at the opening push-in).
  if (hook && !behindPlan && ((detection && sameShape) || hookHead)) {
    const head = sameShape ? zoomedHead(detection, 1.06) : hookHead;
    if (head) { hook.headTop = r3(head.top); hook.headBottom = r3(head.bottom); }
  }
  // Cold open: the first b-roll still holds under the hook for a beat before the speaker appears.
  const coldOpen = planBrollOpen(broll, duration, preset.coldOpen, preset.broll);
  if (preset.coldOpen?.enabled) log(coldOpen ? `cold open: ${coldOpen.duration}s on the first still` : "cold open: moving-only b-roll or no still to open on");
  // Climax words: the strongest gold words stamp in big as they are said, clear of the cards and cutaways.
  // The rail's visible pulses count as busy too: a slam word stamping in at the top would land on the rail.
  const railPulses = progress.flatMap((g) => (g.pulses || []).filter((p) => !p.hidden).map((p) => ({ start: p.at, duration: 1.4 })));
  let slams = preset.slams?.enabled && shownGroups.length ? planSlams(shownGroups, duration, { ...preset.slams, dict, hook, busy: [...transientCards, ...broll, ...evidence, ...railPulses], zooms, tail, includeRank: !!preset.slams?.popout?.enabled }) : [];
  if (preset.slams?.enabled) log(`slams: ${slams.length} climax word${slams.length === 1 ? "" : "s"}${slams.length ? ": " + slams.map((sl) => `"${sl.text}" at ${sl.t}s`).join(", ") : ""}`);
  // Pop-out slams reuse the already-spaced slam plan: only its highest-ranked words pay the Vision cost.
  if (preset.slams?.popout?.enabled) {
    const originY = parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38;
    const popouts = await svc.makePopoutSlams({ slams, video: videoSrc, fps: preset.render.fps || 30, outDir: workDir, canvas: canvas0, settings: preset.slams.popout, framing, zoomDuring: (t0, t1) => zoomDuring(zooms, t0, t1), headTopFor: (sl) => cardHeadTop(detection, { zooms, t0: sl.t, t1: sl.end, scale: framing.scale, originY, shift: framing.shift || 0 }) });
    slams = popouts.slams;
    if (popouts.events.length) popouts.events.forEach((event) => log(event));
    else log(`pop-out slams: none ranked at least ${preset.slams.popout.minRank ?? 2.5}`);
  }
  for (const card of allCards.filter(isPersistentScene)) card.duck = persistentDuckSchedule({ scene: card, cards: allCards, broll: [...broll, ...evidence], slams, fps: preset.render.fps || 30 });

  // Motion accents live on inner wrappers, independent of the punch-in transform. Drift is planned from the final
  // zoom/cutaway lanes; bumps use the exact card and slam landing times.
  const bumpPlan = planBumps(transientCards, slams, zooms, { ...preset.motion?.impact, ...(preset.zooms.pro ? { enabled: false } : {}), broll, hook, duration, tail });
  const driftPlan = planDrift(zooms, broll, duration, { ...preset.motion?.drift, ...(preset.zooms.pro ? { enabled: false } : {}), hook, tail, zoomStyle: preset.zooms.style });
  const motion = preset.motion?.impact?.enabled || preset.motion?.drift?.enabled ? { bumps: bumpPlan.bumps, drift: driftPlan.stretches } : null;
  if (preset.motion?.impact?.enabled) {
    const reasons = [["nearMove", "near a punch-in/jump cut"], ["cutaway", "under a cutaway"], ["hook", "under the hook"], ["tail", "in the clean tail"], ["spacing", "too close together"], ["cap", "over the cap"]].filter(([k]) => bumpPlan.skipped[k]).map(([k, s]) => `${bumpPlan.skipped[k]} ${s}`);
    log(`motion: ${bumpPlan.bumps.length} bump${bumpPlan.bumps.length === 1 ? "" : "s"}${reasons.length ? `; skipped ${reasons.join(", ")}` : ""}`);
  }
  if (preset.motion?.drift?.enabled) {
    const ranges = driftPlan.stretches.map((d) => `${d.start.toFixed(1)}s to ${d.end.toFixed(1)}s`).join(", ");
    const why = !driftPlan.stretches.length && driftPlan.skipped.short ? `; no gap reached ${preset.motion.drift.minGap}s` : driftPlan.skipped.cap ? `; ${driftPlan.skipped.cap} shorter stretch${driftPlan.skipped.cap === 1 ? "" : "es"} skipped by the cap` : "";
    log(`motion: drift on ${driftPlan.stretches.length} stretch${driftPlan.stretches.length === 1 ? "" : "es"}${ranges ? ` (${ranges})` : ""}${why}`);
  }

  // Cards never cover the head: drift multiplies the strongest punch-in in each card window, and the page drops
  // the footage just far enough below the card's real bottom edge (graphics.mjs headGuard).
  if (detection && sameShape) {
    const originY = parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38;
    for (const g of allCards) {
      if (isPersistentScene(g)) continue;
      const top = cardHeadTop(sceneFaces ? sceneAt(sceneFaces, g.start)?.detection : detection, { zooms, drift: driftPlan.stretches, t0: g.start, t1: g.start + g.duration, scale: sceneFaces ? sceneAt(sceneFaces, g.start).framing.scale : framing.scale, originY: sceneFaces ? parseFloat(sceneAt(sceneFaces, g.start).framing.origin.split(" ")[1]) / 100 : originY, shift: sceneFaces ? sceneAt(sceneFaces, g.start).framing.shift || 0 : framing.shift || 0 });
      if (top != null) g.headTop = top;
    }
  }
  // Frame-aware card placement (frame-place.mjs): each card reads its own frames (head, body, captions, quiet
  // space) and takes the open spot that suits it, sized to fit: beside the speaker, above, a top corner, between
  // chin and captions, full screen, or (only when it is the best choice) the old top card with the footage pushed
  // down. A preset pins it with graphics.placement: a slot name or list, or "push" for the old layout everywhere.
  const placePin = preset.graphics?.placement ?? "auto";
  const placeable = transientCards.filter((g) => !(g.type === "message" && g.mode === "proof"));
  // A reframed wide source is read through its crop window, so it gets the same placement as a native tall clip.
  const placeDetect = async (video, times) => {
    const det = await svc.detectFaces(video, times);
    return sameShape ? det : reframe?.length ? reframeDetection(det, reframe, cleanMeta, canvas0) : null;
  };
  const placeBusy = sameShape ? svc.frameBusy : async () => null;
  if ((sameShape || reframe?.length) && canvas0.height > canvas0.width && (preset.graphics?.mode || "overlay") === "overlay" && !["push", "legacy", "off"].includes(placePin) && placeable.length) {
    const origin = framing.scale > 1 && framing.origin ? framing.origin : preset.zooms.origin || "50% 40%";
    const allowBehind = preset.graphics?.behind !== false;
    const { placements, frames: placeFrames, log: placeLog } = await planPlacements(placeable, {
      video: videoSrc,
      detect: placeDetect,
      ...(placeBusy ? { busy: placeBusy } : {}),
      zoomAt: (t0, t1) => zoomDuring(zooms, t0, t1) * driftDuring(driftPlan.stretches, t0, t1),
      framingAt: (t) => (sceneFaces ? sceneAt(sceneFaces, t).framing : framing),
      originAt: (t) => (sceneFaces ? sceneAt(sceneFaces, t).framing.origin : origin),
      W: canvas0.width, H: canvas0.height,
      captionTop: captionTop + 0.02,
      captionFontFrac: preset.captions.fontSizeFrac,
      pin: placePin === "auto" ? null : placePin,
      ...(preset.graphics?.placeScale ? { maxScale: preset.graphics.placeScale } : {}),
      allowBehind,
      // Greg 11-18: cards go "below to the side anywhere", never full screen; a card with no clear readable spot is
      // left out. graphics.placeFull: true lets a brand use the full-screen fallback.
      allowFull: preset.graphics?.placeFull === true,
    });
    // A card behind the speaker needs a person matte for its window (the head is drawn again over the card). A
    // failed matte puts the card back in the best spot that does not need one.
    for (let i = 0; i < placements.length; i++) {
      if (placements[i]?.slot !== "behind") continue;
      const g = placeable[i];
      const start = r3(Math.max(0, g.start - 0.05)), end = r3(g.start + g.duration + 0.05);
      const cut = await svc.makeCutout({ video: videoSrc, start, duration: r3(end - start), fps: preset.render.fps || 30, outDir: workDir, name: `gfx-behind-${i + 1}` });
      if (!cut.error) { g.cutout = { file: cut.src, start: cut.start, duration: cut.duration }; continue; }
      log(`cards: the card at ${r3(g.start)}s stays out of the head instead (${cut.error})`);
      const history = placements.slice(0, i).filter(Boolean).map((p) => ({ slot: p.slot, side: p.side }));
      placements[i] = placeFrames[i] ? placeCard(g, placeFrames[i], { history, pin: placePin === "auto" ? null : placePin, allowFull: preset.graphics?.placeFull === true }) : null;
    }
    // Measured with no clear spot (and no full screen allowed): the card is left out rather than covering anyone.
    const noRoom = new Set(placeable.filter((g, i) => !placements[i] && placeFrames[i]?.measured));
    if (noRoom.size) {
      log(`cards: left out ${noRoom.size} card${noRoom.size === 1 ? "" : "s"} with no readable spot clear of the face and captions (${[...noRoom].map((g) => `${g.type} at ${r3(g.start)}s`).join(", ")})`);
      allCards = allCards.filter((g) => !noRoom.has(g));
      transientCards = transientCards.filter((g) => !noRoom.has(g));
      allGraphics = allGraphics.filter((g) => !noRoom.has(g));
      allGraphics.schema = graphicsSchema;
    }
    placements.forEach((p, i) => { if (p) placeable[i].place = p; });
    if (placeLog) log(`cards placed by frame: ${placements.map((p) => (p ? `${p.slot}${p.side && p.side !== "center" ? ` ${p.side}` : ""}` : "unmeasured")).join(", ")}`);
  }
  // Keyword slams read their frames the same way: the top band when the head leaves room, else beside the head or
  // between chin and captions, smaller when that is what fits. Pop-out slams keep their own cut-out placement.
  const slamPin = preset.slams?.placement ?? "auto";
  const plainSlams = slams.filter((sl) => !sl.popout);
  if ((sameShape || reframe?.length) && canvas0.height > canvas0.width && slamPin !== "top" && slamPin !== "legacy" && plainSlams.length) {
    const origin = framing.scale > 1 && framing.origin ? framing.origin : preset.zooms.origin || "50% 40%";
    const H0 = canvas0.height, font0 = Math.round(0.115 * H0);
    const items = plainSlams.map((sl) => {
      const w = Math.min(0.86 * canvas0.width, String(sl.text).length * 0.52 * font0);
      return { start: sl.t, duration: Math.max(0.3, sl.end - sl.t), kind: "slam", foot: { w, h: Math.round(font0 * 1.1), minW: w, wrap: 0 } };
    });
    const { placements, frames: slamFrames, log: slamLog } = await planPlacements(items, {
      video: videoSrc,
      detect: placeDetect,
      busy: (sameShape && svc.frameBusy) || (async () => null),
      zoomAt: (t0, t1) => zoomDuring(zooms, t0, t1) * driftDuring(driftPlan.stretches, t0, t1),
      framingAt: (t) => (sceneFaces ? sceneAt(sceneFaces, t).framing : framing),
      originAt: (t) => (sceneFaces ? sceneAt(sceneFaces, t).framing.origin : origin),
      W: canvas0.width, H: H0,
      captionTop: captionTop + 0.02,
      captionFontFrac: preset.captions.fontSizeFrac,
      maxScale: 1, minScale: 0.5, maxArea: 0.2,
      pin: slamPin === "auto" ? null : slamPin,
    });
    placements.forEach((p, i) => { if (p) plainSlams[i].place = { x: p.x, y: p.y, w: p.w, h: p.h, fontSize: Math.round(font0 * p.scale), slot: p.slot, side: p.side }; });
    // A measured frame with no clear spot: the slam is left out rather than stamped over someone's head.
    const dropped = plainSlams.filter((_, i) => !placements[i] && slamFrames[i]?.measured);
    if (dropped.length) {
      slams = slams.filter((sl) => !dropped.includes(sl));
      log(`slams: left out ${dropped.map((sl) => `"${sl.text}"`).join(", ")} (no spot clear of the head and captions)`);
    }
    if (slamLog) log(`slams placed by frame: ${slamLog}`);
  }
  // The premise is one fixed band, measured against the highest head position across its full lifetime. It does not
  // count as a card; only cards and slams that occupy the band make it duck for their exact window.
  if (premise) {
    const originY = parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38;
    const headTop = sameShape ? cardHeadTop(detection, { zooms, drift: driftPlan.stretches, t0: premise.start, t1: duration, scale: framing.scale, originY, shift: framing.shift || 0 }) : null;
    const geometry = premiseGeometry({ brand: preset.brand, W: canvas0.width, H: canvas0.height, sections: premise.sections, headTop, captionTop: captionTop * canvas0.height });
    if (geometry.skip) {
      log(`premise: skipped (${geometry.reason})`);
      premise = null;
    } else {
      Object.assign(premise, geometry, { ...(headTop != null ? { headTop } : {}) });
      premise.duck = premiseDuckSchedule({ box: premise.box, cards: allCards, slams, busy: evidence, start: premise.start, end: duration, fps: preset.render.fps || 30 });
    }
  }
  if (timeLabels.length) {
    const originY = parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38;
    const labelHead = sameShape ? headBoxFor(face || faceBox(detection), detection, { zoom: Math.max(1, ...zooms.map((z) => z.scale || 1)), scale: framing.scale, originY, shift: framing.shift || 0 }) : null;
    const geometry = timeLabelGeometry({ brand: preset.brand, W: canvas0.width, H: canvas0.height, premise, captionTop: captionTop * canvas0.height, head: labelHead });
    if (geometry.skip) {
      log(`time labels: skipped (${geometry.reason})`);
      timeLabels = [];
    } else timeLabels = timeLabels.map((item) => ({ ...item, ...geometry }));
  }
  // Spoken icon pops use the final zoom lane and every finished busy window, including a 0.3 s guard around slams.
  let iconDetection = detection;
  if (preset.icons?.enabled && sameShape && shownGroups.length) {
    const times = [...new Set(iconCandidates(shownGroups).map((x) => x.t))];
    if (times.length) iconDetection = await svc.detectFaces(videoSrc, times) || detection;
  }
  const icons = preset.icons?.enabled && shownGroups.length ? planIcons(shownGroups, duration, {
    ...preset.icons,
    hook,
    busy: [
      ...allCards.map((g) => ({ ...g, kind: "card" })),
      ...broll.map((b) => ({ ...b, kind: "cutaway" })),
      ...evidence.map((item) => ({ ...item, kind: "evidence" })),
      ...railPulses.map((p) => ({ ...p, kind: "rail pulse" })),
      ...slams.map((sl) => ({ start: sl.t, duration: sl.end - sl.t, pad: 0.3, kind: "slam" })),
    ],
    zooms,
    face: face || faceBox(iconDetection),
    detection: iconDetection,
    framing,
    W: canvas0.width,
    H: canvas0.height,
    captionTop,
    tail,
    ...(sceneFaces ? { sceneFaces } : {}),
  }) : [];
  if (preset.icons?.enabled) {
    const skipped = Object.entries(icons.skipped || {}).map(([why, n]) => `${n} ${why}`).join(", ");
    log(`icons: ${icons.length} spoken pop${icons.length === 1 ? "" : "s"}${icons.length ? ": " + icons.map((x) => `"${x.word}" at ${x.t}s`).join(", ") : ""}${skipped ? `; skipped ${skipped}` : ""}`);
  }

  // 5. Audio extras
  const projectDir = path.join(workDir, "project");
  const legacyLowerThird = () => preset.lowerThird?.enabled && preset.lowerThird.name ? { name: preset.lowerThird.name, handle: preset.lowerThird.handle || "", at: Math.min(preset.lowerThird.at ?? 4, Math.max(0, duration - 8)), duration: preset.lowerThird.duration ?? 5 } : null;
  let lowerThird = legacyLowerThird();
  if (preset.lowerThird?.credential && requestedCredits.length) {
    try {
      const scheduled = scheduleCredits(requestedCredits, {
        turns: speakerPlan?.turns || [],
        hook,
        cards: allCards,
        chapters: structure?.chapters || [],
        duration,
        at: preset.lowerThird.at ?? 4,
        hold: preset.lowerThird.duration ?? 5,
        fps: preset.render.fps || 30,
        youtube: !!preset.youtube?.chapters,
        offscreen: preset.lowerThird.reshowAfter ?? 180,
        minTurn: preset.lowerThird.longTurn ?? 3,
        tail,
      });
      const items = [];
      for (const item of scheduled.items) {
        if (!sameShape) {
          scheduled.skipped.push({ credit: item, reason: "face-safe placement is unavailable for a reframed source" });
          continue;
        }
        let itemDetection = detection;
        const times = [0.12, 0.5, 0.88].map((part) => Math.min(duration - 0.05, item.at + part * item.duration));
        itemDetection = await svc.detectFaces(videoSrc, times) || detection;
        if (!itemDetection) {
          scheduled.skipped.push({ credit: item, reason: "face detection unavailable" });
          continue;
        }
        const itemFace = framing.multi ? framing.face : faceBox(itemDetection) || face;
        const originY = parseFloat(framing.origin.split(" ")[1]) / 100 || 0.38;
        const head = headBoxFor(itemFace, itemDetection, { zoom: zoomDuring(zooms, item.at, item.at + item.duration), scale: framing.scale, originY, shift: framing.shift || 0 });
        const size = credentialDimensions(preset.brand, item, { W: canvas0.width, H: canvas0.height });
        const noCaptionTop = canvas0.height > canvas0.width ? 0.833 : 0.92;
        const creditCaptionTop = showCaptions ? captionTop : noCaptionTop;
        const placement = placeCredentialLowerThird({ W: canvas0.width, H: canvas0.height, ...size, captionTop: creditCaptionTop, face: head, gap: preset.brand.spacing?.md });
        if (placement.skip) {
          scheduled.skipped.push({ credit: item, reason: placement.reason });
          continue;
        }
        items.push({ ...item, placement: { ...placement, captionTop: Math.round(creditCaptionTop * canvas0.height) }, head });
      }
      if (items.length) lowerThird = { credential: true, items };
      else lowerThird = legacyLowerThird();
      // A credential placed up in the premise band would sit under the strip: the strip steps aside for it, as it
      // does for cards and slams.
      if (premise && items.length) premise.duck = premiseDuckSchedule({ box: premise.box, cards: [...allCards, ...items.map((item) => ({ start: item.at, duration: item.duration, box: item.placement }))], slams, busy: evidence, start: premise.start, end: duration, fps: preset.render.fps || 30 });
      if (scheduled.skipped.length) warn(`credential lower third: skipped ${scheduled.skipped.length} (${[...new Set(scheduled.skipped.map((x) => x.reason))].join("; ")})`);
      log(items.length ? `credential lower third: ${items.length} grounded appearance${items.length === 1 ? "" : "s"} at ${items.map((item) => `${item.at}s`).join(", ")}` : "credential lower third: no safe grounded appearance; using the old lower third");
    } catch (error) {
      warn(`credential lower third: ${String(error.message).split("\n")[0]}; using the old lower third`);
      lowerThird = legacyLowerThird();
    }
  }
  if (preset.captions.pro) {
    const heads = (detection?.frames || []).flatMap((frame) => {
      const t = frame.time ?? frame.t ?? 0;
      const head = zoomedHead({ frames: [frame] }, zoomDuring(zooms, t, t));
      return head ? [{ t, chin: head.bottom, top: head.top }] : [];
    });
    shownGroups = placeProCaptions(shownGroups, heads, { height: canvas0.height, ...(Number.isFinite(preset.captions.proBase) ? { base: preset.captions.proBase } : {}) });
    if (!heads.length) warn("pro captions: no chin measurements; keeping y=1248 (1080x1920)");
  }
  const proCaptionSource = proOn && showCaptions ? shownGroups : null;
  if (proOn) {
    proGraphics = attachProWordMarks(proGraphics, showCaptions ? shownGroups : []);
    if (cleanScenes) proGraphics = proGraphics.filter((g) => fitSceneWindow(g, cleanScenes));
    proGraphics = await placeProGraphics(proGraphics, {
      video: videoSrc, detect: placeDetect, W: canvas0.width, H: canvas0.height,
      framingAt: (t) => sceneFaces ? sceneAt(sceneFaces, t).framing : framing,
      zoomAt: (t0, t1) => zoomDuring(zooms, t0, t1) * driftDuring(driftPlan.stretches, t0, t1),
      // Reserve where the captions really sit (pro captions are placed above, per thought).
      ...(preset.captions.pro && shownGroups.some((g) => Number.isFinite(g.y))
        ? proCaptionBand(shownGroups, { H: canvas0.height })
        : { captionTop, captionBottom: Math.max(1300 / 1920, preset.captions.position + preset.captions.fontSizeFrac * 1.4) }),
    });
    const noRoom = proGraphics.missed || [];
    const swapCaps = showCaptions && preset.captions.pro;
    const capsBeforeSwap = swapCaps ? seamCaptions(proGraphics, shownGroups, { H: canvas0.height }) : shownGroups;
    if (swapCaps) shownGroups = applyCaptionSwaps(proGraphics, capsBeforeSwap).groups;
    if (noRoom.length) warn(`pro graphics: ${noRoom.length} planned card${noRoom.length === 1 ? "" : "s"} had no free space beside the face, captions and mic (${noRoom.map((o) => o.type).join(", ")})`);
    // Nothing may cover anything else: cards vs captions, the hook and each other, frame by frame in time.
    const clash = resolveProCollisions(proGraphics, { captions: showCaptions && preset.captions.pro ? shownGroups : [], hook: hook?.pro || preset.hook?.pro ? hook : null, W: canvas0.width, H: canvas0.height });
    proGraphics = clash.kept;
    if (swapCaps) {
      // Hide captions only under swap cards that survived the overlap check.
      const swapped = applyCaptionSwaps(proGraphics, capsBeforeSwap);
      if (swapped.groups.length !== capsBeforeSwap.length) log(`pro graphics: ${proGraphics.filter((c) => c.place?.slot === "caption-swap").length} card(s) stand in for the captions in a tight shot`);
      shownGroups = swapped.groups; proGraphics = swapped.cards;
    }
    if (proGraphics.filter((o) => o.type !== "wordMark").length < PRO_MIN_CARDS) warn(`pro graphics: only ${proGraphics.filter((o) => o.type !== "wordMark").length} card${proGraphics.filter((o) => o.type !== "wordMark").length === 1 ? "" : "s"} placed (floor ${PRO_MIN_CARDS}); try --new-graphics or a wider shot`);
    if (clash.dropped.length) warn(`pro graphics: dropped ${clash.dropped.length} card${clash.dropped.length === 1 ? "" : "s"} that would cover ${[...new Set(clash.dropped.map((d) => d.with))].join(", ")}${process.env.REEL_PRO_DEBUG ? " " + JSON.stringify(clash.dropped) : ""}`);
    log(`pro graphics: ${proGraphics.length} teaching overlays placed`);
  }
  const audio = await prepareAudio({ workDir, projectDir, preset, opts, duration, hook, zooms, voiceFile: videoSrc, words: cleanWords, envelope: early.envelope, segments: cuts.segments, transcript: preset.audio.pro ? cleanWords.map((w) => w.text).join(" ") : shownGroups.map((g) => g.text).join(" "), cues: { zooms, graphics: allCards, slams, icons, broll, brollCut: preset.broll.cut, coldOpen, captions: shownGroups, annotate: !!preset.captions.annotate, ...(proOn ? { proGraphics } : {}) } }, svc);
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

function readVoice(plan) {
  try { return fs.readFileSync(voiceFile(plan), "utf8"); } catch { return ""; }
}

export async function prepareAudio({ workDir, projectDir, preset, opts, duration, hook, zooms, voiceFile = null, words = [], envelope = null, segments = [], transcript = "", cues = null }, svc = EDIT_SERVICES) {
  const assets = ensureDir(path.join(projectDir, "assets"));
  const audio = { tracks: brollSoundTracks(cues?.broll || [], assets, { volume: preset.broll?.sfxVolume ?? 0.35 }), replaceAudio: !!opts.replaceAudio };

  // The bed: a file (--music), or a pick from the music folder (--music-dir) by the mood of what is said.
  let src = preset.audio.music ? path.resolve(preset.audio.music) : null;
  let pickNote = null;
  const history = preset.audio.pro ? readMusicHistory() : [];
  if (preset.audio.pro) audio.musicPick = { reel: workDir, track: null };
  if (src && !fs.existsSync(src)) throw new Error(`music file not found: ${src}`);
  if (src && preset.audio.pro && !pickProTrack([{ file: src, name: path.basename(src) }], { history, reel: workDir })) {
    log("pro music: requested track is blocked by rotation; leaving the bed silent");
    src = null;
  }
  if (!src && preset.audio.musicDir) {
    const tracks = listTracks(path.resolve(preset.audio.musicDir));
    if (!tracks.length) log(`music: no tracks in ${preset.audio.musicDir}`);
    else {
      const want = preset.audio.musicWant || "";
      let choice = want && !preset.audio.pro ? { moods: [] } : await svc.chooseMoods({ transcript, hook: hook?.text, moods: moodsOf(tracks), voice: readVoice({ style: preset }), workDir, force: !!opts.force });
      if (preset.audio.pro && !choice.none && !choice.moods.length) choice = proMoodChoice(transcript, moodsOf(tracks));
      if (choice.none && (preset.audio.pro || !want)) log(`music: none for this one${choice.why ? ` (${choice.why})` : ""}`);
      else {
        const t = preset.audio.pro ? pickProTrack(tracks, { want, moods: choice.moods, seed: workDir, history, reel: workDir }) : pickTrack(tracks, { want, moods: choice.moods, seed: workDir });
        if (t) { src = t.file; pickNote = describePick(t, choice); }
        else log("pro music: no eligible track for this mood and rotation; leaving the bed silent");
      }
    }
  }
  if (src) {
    const dst = path.join(assets, "music.m4a");
    let level = preset.audio.musicVolume;
    if (preset.audio.pro) {
      const measured = voiceFile ? await svc.measureProLoudness(voiceFile) : null;
      level = proMusicGain(Number(measured?.input_i ?? -16));
      audio.musicPick.track = path.basename(src);
    }
    const startAt = preset.audio.pro ? 0 : Math.min(0.5, duration / 4);
    // Trim (or loop a short track) to the reel length and normalize the bed, so the level means the same for
    // a loud trap beat and a soft pad: -16 LUFS like the voice, then `level` under it.
    await svc.run("ffmpeg", ["-y", "-loglevel", "error", "-stream_loop", "-1", "-i", src, "-t", String(r3(duration - startAt)), "-vn", "-af", preset.audio.pro ? "loudnorm=I=-20:TP=-2:LRA=11" : "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-c:a", "aac", "-b:a", "192k", dst]);
    let lane = null;
    if (preset.audio.pro) {
      let mapped = null;
      try { mapped = remapEnvelope(await envelope, segments); } catch {}
      lane = proDuckingLane(words, { duration, level, envelope: mapped });
      log("pro music: phrase ducking, 6 dB down, 120 ms pre-roll, 100/250/450 ms ramps/hold");
    } else if (preset.audio.duck !== false) {
      if ((preset.audio.duckFrom || "voice") === "words") {
        lane = duckingLane(words, { duration, level, start: startAt });
        log("music ducking: transcript words");
      } else {
        try {
          const mapped = remapEnvelope(await envelope, segments);
          if (!mapped.db.length || mapped.db.length * mapped.step < duration - Math.max(0.1, mapped.step * 2)) throw new Error("level scan does not cover the reel");
          lane = duckingLaneFromEnvelope(mapped, { duration, words, level, start: startAt });
          log("music ducking: voice envelope + transcript words");
        } catch (e) {
          lane = duckingLane(words, { duration, level, start: startAt });
          warn(`music ducking: voice envelope unavailable (${String(e.message).split("\n")[0]}); using transcript words`);
        }
      }
    } else log("music ducking: off");
    audio.tracks.push({ id: "music", src: "assets/music.m4a", start: startAt, duration: r3(duration - startAt), volume: level, fadeIn: preset.audio.pro ? 0.03 : 1, fadeOut: preset.audio.pro ? 0.24 : 1.5, lane, track: 8 });
    fs.writeFileSync(path.join(workDir, "music.txt"), `Music: ${path.basename(src)}\n`);
    log(`music: ${pickNote || path.basename(src)} at ${level}${lane ? ", swelling in the pauses" : ""}`);
  }
  if (preset.audio.pro && !src) fs.writeFileSync(path.join(workDir, "music.txt"), "Music: none (pro mood/rotation)\n");

  if (opts.voiceover) {
    const text = fs.readFileSync(path.resolve(opts.voiceover), "utf8").trim();
    const dst = path.join(assets, "narration.mp3");
    const voiceId = opts.voice || preset.audio.voiceId || undefined;
    if (svc.voicestudio.isVoiceStudioVoice(voiceId)) {
      log(`voiceover: generating in the cloned voice ${voiceId} (VoiceStudio)…`);
      await svc.voicestudio.speak({ text, voice: voiceId, out: dst });
    } else if (svc.eleven.isCloneVoice(voiceId)) {
      log(`voiceover: generating in the cloned voice ${voiceId} (ElevenLabs)…`);
      await svc.eleven.speakClone({ text, voice: voiceId, out: dst, seed: process.env.REEL_VOICE_SEED ?? svc.voicestudio.DEFAULT_SEED });
    } else {
      log("voiceover: generating with ElevenLabs…");
      await svc.eleven.tts({ text, voiceId, out: dst });
    }
    audio.tracks.push({ id: "narration", src: "assets/narration.mp3", start: 0, volume: 1, track: 7 });
    if (audio.replaceAudio) log("voiceover replaces the footage audio");
  }

  if (preset.audio.sounds && cues) {
    const tracks = cues.proGraphics ? proSoundCues(cues.proGraphics, { fps: preset.render?.fps || 30, level: preset.audio.soundsVolume ?? 0.08 }) : soundCues({ ...cues, markers: !!preset.audio.soundMarkers, level: preset.audio.soundsVolume ?? 0.3, fps: preset.render?.fps || 30, zoomStyle: preset.zooms?.style || "snap", graphicsMode: preset.graphics?.mode || "overlay", duration });
    audio.tracks.push(...tracks);
    log(`sounds: ${tracks.length ? describeCues(tracks) : "nothing to sound"}`);
  }
  if (preset.audio.sfx) {
    if (!svc.eleven.hasKey()) warn("--sfx needs ELEVENLABS_API_KEY; skipping sound effects");
    else {
      const sfxDir = ensureDir(path.join(assets, "sfx"));
      const clock = (kind, event, sfx) => eventClock({ landAt: legacyLanding(kind, event, { fps: preset.render?.fps || 30, zoomStyle: preset.zooms?.style || "snap", hookStyle: preset.hook?.style || "gold" }), sfx, fps: preset.render?.fps || 30 }).start;
      const zoomIns = zooms.filter((z) => z.scale > 1);
      if (zoomIns.length) {
        await svc.eleven.sfx({ prompt: preset.audio.sfxPrompts.zoom, durationSeconds: 0.7, out: path.join(sfxDir, "whoosh.mp3") });
        const transient = svc.measureSfxFile(path.join(sfxDir, "whoosh.mp3"));
        zoomIns.forEach((z, i) => audio.tracks.push({ id: `sfx-zoom-${i}`, src: "assets/sfx/whoosh.mp3", start: clock("move", z, transient), duration: 0.7, volume: preset.audio.sfxVolume, track: 9 }));
      }
      if (hook) {
        await svc.eleven.sfx({ prompt: preset.audio.sfxPrompts.hook, durationSeconds: 0.6, out: path.join(sfxDir, "pop.mp3") });
        audio.tracks.push({ id: "sfx-hook", src: "assets/sfx/pop.mp3", start: clock("hook", hook, svc.measureSfxFile(path.join(sfxDir, "pop.mp3"))), duration: 0.6, volume: preset.audio.sfxVolume, track: 9 });
      }
      log(`sfx: ${audio.tracks.filter((t) => t.id.startsWith("sfx")).length} hits`);
    }
  }
  if (preset.audio.pro) {
    const peaks = {};
    for (const track of audio.tracks.filter((t) => t.id.startsWith("sfx-"))) {
      if (track.src in peaks) continue;
      const local = path.join(projectDir, track.src);
      const asset = fs.existsSync(local) ? local : path.join(PKG_ROOT, track.src);
      const { err } = await svc.run("ffmpeg", ["-hide_banner", "-nostats", "-i", asset, "-af", "volumedetect", "-f", "null", "-"], { capture: true });
      const peak = String(err).match(/max_volume:\s*([-\d.]+) dB/);
      if (peak) peaks[track.src] = Number(peak[1]);
    }
    audio.tracks = limitProSfx(audio.tracks, duration, peaks);
  }
  return audio;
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

async function planBrollPicks(args, deps) {
  const { settings, groups } = args;
  if (!settings?.enabled || !groups.length) return [];
  const planner = settings.engine === "runway" ? makeRunwayBroll : makeBroll;
  let shots = await (deps.makeBroll || planner)(args);
  if (!shots.length && settings.engine === "runway" && settings.runwayFallback === "codex") {
    log("b-roll: Runway placed none; drawing Codex stills instead");
    shots = await (deps.makeBroll || makeBroll)({ ...args, force: true, settings: { ...settings, engine: "codex", library: false, stock: [], stillFallback: true } });
  }
  return shots;
}

/** Retry only the missing lanes of a saved plan, including hand-edited build projects. */
async function replanMaster(workDir, plan, ids, deps) {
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
  if (ids.includes("card-floor") && plan.words?.length) {
    const overlays = await makeProGraphics({
      workDir, words: plan.words, groups, duration: video.duration, hook,
      available: hasCodex, ask: (prompt, options) => codexExec(prompt, { cwd: workDir, ...options }),
      ...deps.proDirection, force: true,
    });
    const captions = style.captions?.enabled === false ? [] : groups;
    const marked = attachProWordMarks(overlays, captions);
    const placed = await placeProGraphics(marked.filter((g) => !plan.stitchScenes || fitSceneWindow(g, plan.stitchScenes)), {
      ...dimensions, video: footage, detect,
      framingAt: (t) => sceneAt(plan.stitchFaces || [], t)?.framing || plan.framing,
      zoomAt: (a, b) => zoomDuring(plan.zooms, a, b) * driftDuring(plan.motion?.drift || [], a, b),
      ...proCaptionBand(captions, dimensions),
    });
    const swap = style.captions?.pro;
    const kept = resolveProCollisions(placed, { ...dimensions, captions: swap ? applyCaptionSwaps(placed, captions).groups : captions, hook }).kept;
    const count = (cards) => (cards || []).filter((c) => c.type !== "wordMark").length;
    if (count(kept) > count(plan.proGraphics)) {
      const final = swap ? applyCaptionSwaps(kept, captions) : { cards: kept, groups: captions };
      next.proGraphics = attachProWordMarks(final.cards, final.groups);
      next.captions = final.groups;
      changed = true;
    }
  }
  if (ids.includes("broll-present") && groups.length) {
    const settings = style.broll;
    const tail = Math.max(1.5, style.youtube?.endSafe || 0);
    const fontSizeFrac = style.captions?.fontSizeFrac ?? 0.04;
    const position = style.captions?.position ?? 0.65;
    const busy = [...(plan.graphics || []).filter((g) => !isPersistentScene(g)), ...(plan.evidence || []), ...(next.proGraphics || []).filter((g) => g.type !== "wordMark")];
    const args = { workDir, groups, duration: video.duration, hook, cta, settings, force: true, busy, tail, footage, caption: { top: position - 0.6 * fontSizeFrac, height: 0.18, fontSizeFrac, uppercase: style.captions?.uppercase } };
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
  return changed ? next : null;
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

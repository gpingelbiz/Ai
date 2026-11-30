import { STUDIO_CHAIN, describeStudio } from "../studio.mjs";
import { canvasFor } from "../compose.mjs";
import { findRoomTone, remapWords } from "../cuts.mjs";
import { log, r3, warn } from "../util.mjs";
import path from "node:path";

/**
 * Clean footage: the footage the rest of the edit works from. Mirrored selfie footage is detected and flipped
 * back, PQ HDR is tone-mapped to SDR, studio sound denoises the voice, room tone fills the cuts, and one ffmpeg
 * pass (clean.mp4) applies the cuts, the clean audio, rotation, HDR and the finish. When nothing needs a pass, the
 * original recording is used as is. Returns the footage to use (videoSrc) and its probe, its duration, the words
 * on its timeline, and whether it was mirrored.
 */
export async function cleanFootageStep({ cuts, cutsOn, early, input, meta, opts, preset, sourceScenes, svc, words, workDir }) {
  const cleanPath = path.join(workDir, "clean.mp4");
  // Mirrored selfie footage (words in the shot read backwards) is flipped back in the clean pass.
  const mirrorCheck = preset.gate?.enabled !== false && preset.gate?.mirror !== false && process.env.REEL_GATE !== "0" && !sourceScenes && !opts.noMirrorCheck;
  // A clip of a long recording arrives with the recording's verdict (opts.mirrored), so all of its clips agree.
  const mirrored = !mirrorCheck ? false : typeof opts.mirrored === "boolean" ? (opts.mirrored ? { mirrored: true } : false) : await svc.detectMirrored(input, meta.duration);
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
  return { cleanMeta, cleanWords, duration, mirrored, videoSrc };
}

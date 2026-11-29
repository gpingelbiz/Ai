import fs from "node:fs";
import path from "node:path";
import { ensureDir, log, r3, warn, PKG_ROOT } from "../util.mjs";
import { brollSoundTracks, soundCues, describeCues } from "../sounds.mjs";
import { readMusicHistory, pickProTrack, proMoodChoice, proMusicGain, proDuckingLane, limitProSfx } from "../pro-audio.mjs";
import { listTracks, moodsOf, pickTrack, describePick, duckingLane, duckingLaneFromEnvelope } from "../music.mjs";
import { remapEnvelope } from "../cuts.mjs";
import { proSoundCues } from "../pro.mjs";
import { eventClock, legacyLanding } from "../event-clock.mjs";
import { readVoice } from "./shared.mjs";
// Runtime-only: the edit's real services are the default when a caller passes none.
import { EDIT_SERVICES } from "../pipeline.mjs";

/**
 * Audio extras: the music bed (a given file, or a track picked by mood from the music folder, with the pro look's
 * rotation and loudness), its ducking under the voice, a voiceover, and the sounds (B-roll sounds, zoom and hook
 * effects, pro card cues) with their peaks limited. Writes music.txt. Returns the audio tracks for the plan.
 */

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
 * The audio extras step (prepareAudio is its older name, kept for callers and tests). A function declaration, not a
 * const: pipeline.mjs lists it in EDIT_STEPS while this module may still be loading (it imports pipeline.mjs back).
 */
export function audioExtrasStep(args, svc) {
  return prepareAudio(args, svc);
}

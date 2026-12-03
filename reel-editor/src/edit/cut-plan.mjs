import { endSceneCuts, planSceneCuts, remapStitchScenes, sceneAt } from "../stitch-scenes.mjs";
import { fitWordsToSound, guardSilenceCuts, mostlyNotTalking, planCuts, removeRanges, snapSegments } from "../cuts.mjs";
import { log, r3, warn, writeJSON } from "../util.mjs";
import path from "node:path";
import { readJSONSafe } from "./shared.mjs";
import { resolveEndingOverride } from "../ending.mjs";

/**
 * Cut plan: which parts of the recording to keep. Silences, bad takes and fillers come out by the preset's rules
 * (stitch scenes by their own plan), a word timed over a pause is fitted to its sound, the audio level keeps sound
 * the word timings would have clipped, gaps the master gate found come out, an ending override (--end-at and the like) trims the end, and every edge snaps to a
 * frame. A clip that is mostly not talking keeps every frame. Writes cuts.json. Returns the cuts, whether cutting
 * is on, the ending override, the stitch scenes on the cut timeline, and the words (silent stitch scenes dropped).
 */
export async function cutPlanStep({ early, meta, opts, preset, sourceScenes, words, workDir }) {
  if (sourceScenes) words = words.filter((w) => !sceneAt(sourceScenes, w.start)?.silent);

  // A clip that is mostly not talking (a walk-up, a vlog shot, a room) has nothing to cut around: cutting the
  // "silence" would leave only its few words ("Greg? Yeah" out of a 20 s walk-up came back as a 1 s reel).
  const endingOverride = resolveEndingOverride(opts, words, readJSONSafe(path.join(workDir, "cuts.json")));
  const quiet = mostlyNotTalking(words, meta.duration);
  if (quiet && !opts.noCuts && endingOverride == null) log(`cuts: only ${words.length} word${words.length === 1 ? "" : "s"} spoken in ${r3(meta.duration)} s, keeping every frame (no talking to cut around)`);
  const cutsOn = endingOverride != null || (!opts.noCuts && !quiet && words.length > 0 && (preset.cuts.silence !== "off" || preset.cuts.badTakes || preset.cuts.fillers));
  // A pause hidden inside one word's timing becomes a gap the silence rules can see (fitWordsToSound).
  if (cutsOn && meta.hasAudio && preset.cuts.audioGuard !== false && preset.cuts.silence !== "off") {
    const fit = fitWordsToSound(words, await early.envelope);
    if (fit.fitted.length) {
      words = fit.words;
      const most = fit.fitted.reduce((a, f) => Math.max(a, (f.from[1] - f.from[0]) - (f.to[1] - f.to[0])), 0);
      log(`audio check: ${fit.fitted.length} word${fit.fitted.length === 1 ? " was" : "s were"} timed over a pause (up to ${r3(most)} s, "${String(fit.fitted[0].text).replace(/["“”]/g, "")}" at ${r3(fit.fitted[0].from[0])} s); fitted to the sound, so the pause is cut like any other`);
    }
  }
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
  // The ear check's after-render scan confirmed a leftover repeat at a join (runEdit's gate retry in edit/finish.mjs).
  if (cutsOn && opts.earCuts?.length) {
    cuts = removeRanges(cuts, opts.earCuts, "ear-check");
    log(`cuts: ${opts.earCuts.length} leftover repeat${opts.earCuts.length === 1 ? "" : "s"} the ear check confirmed taken out`);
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
  return { cleanScenes, cuts, cutsOn, endingOverride, words };
}

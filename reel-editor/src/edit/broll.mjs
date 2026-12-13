import { brollLayout } from "../cutouts.mjs";
import { fitSceneWindow } from "../stitch-scenes.mjs";
import { holdForSplit } from "../broll.mjs";
import { log } from "../util.mjs";
import { makeBroll } from "../broll.mjs";
import { makeRunwayBroll } from "../broll-runway.mjs";
import { bringStillsToLife } from "../broll-life.mjs";

/**
 * B-roll: choosing and placing B-roll in the gaps between cards, across every engine (Codex stills, Runway clips,
 * stock and the free tiers, with Runway falling back to Codex stills when it places none, and a look's drawn stills
 * brought to life where it asks for that). Card and evidence
 * windows stay clear, a "full-split" cutaway is held to become a split, stitch scenes keep only shots inside one
 * scene, and the cutout layout mattes the speaker over each shot. Shared-frame panels are placed later, once the
 * zooms are known. Returns the shots.
 */
export async function brollStep({ cleanScenes, cta, duration, evidence, hook, opts, preset, proGraphics, shownGroups, svc, tail, transientCards, videoSrc, workDir }) {
  // Shared-frame layouts never sit under a card. The legacy full cutaway keeps the short-reel exception unchanged.
  const sharedBrollLayout = ["window", "split", "mix", "full-split"].includes(preset.broll?.layout);
  const codexCardClearance = preset.broll?.engine === "codex" && preset.broll?.cardClear != null && preset.broll?.animate !== true;
  const cardWindows = [...transientCards, ...evidence];
  // A-roll zooms already depend on the B-roll cuts. Reserve pro card windows before their spatial placement.
  const busyBroll = codexCardClearance ? [...cardWindows, ...proGraphics.filter((g) => g.type !== "wordMark")]
    : sharedBrollLayout || duration >= 20 ? cardWindows : evidence;
  const brollArgs = { workDir, groups: shownGroups, duration, hook, cta, settings: preset.broll, life: preset.brollLife, force: !!opts.newBroll, busy: busyBroll, tail, footage: videoSrc, caption: { top: preset.captions.position - 0.6 * preset.captions.fontSizeFrac, height: 0.18, fontSizeFrac: preset.captions.fontSizeFrac, uppercase: preset.captions.uppercase }, style: { colors: preset.colors, fonts: preset.fonts } };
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
  return { broll };
}

/** The B-roll engine the settings name (or deps.makeBroll), with the Runway-to-Codex fallback. */
export async function planBrollPicks(args, deps) {
  const { settings, groups } = args;
  if (!settings?.enabled || !groups.length) return [];
  const planner = settings.engine === "runway" ? makeRunwayBroll : makeBroll;
  let shots = await (deps.makeBroll || planner)(args);
  if (!shots.length && settings.engine === "runway" && settings.runwayFallback === "codex") {
    log("b-roll: Runway placed none; drawing Codex stills instead");
    // Stills, drawn the way the look draws them. The Runway timing carries animate: true, which sent this
    // "fallback" straight back to Runway (clip 6 of the Nov 30 call, 2026-12-01: no B-roll at all).
    shots = await (deps.makeBroll || makeBroll)({ ...args, force: true, settings: { ...(settings.fallbackSettings || settings), engine: "codex", animate: false, library: false, stock: [], stillFallback: true } });
  }
  // A look can have its drawn stills brought to life (brollLife, beside broll): Runway moves the approved picture,
  // and a still whose clip is not clean stays a still.
  if (args.life?.enabled && shots.length) {
    shots = await (deps.bringStillsToLife || bringStillsToLife)({ shots, workDir: args.workDir, duration: args.duration, cta: args.cta, busy: args.busy, tail: args.tail, settings: args.life, look: settings.fallbackSettings || settings, deps: deps.life || {} });
  }
  return shots;
}

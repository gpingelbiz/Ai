import { PRO_MIN_CARDS, applyCaptionSwaps, attachProWordMarks, placeProGraphics, proCaptionBand, resolveProCollisions, seamCaptions } from "../pro.mjs";
import { aimZooms } from "../group.mjs";
import { quietZoomsDuring } from "./speaker-follow.mjs";
import { boldEnabled } from "../bold.mjs";
import { cardHeadTop, faceBox, headBoxFor, placeCredentialLowerThird, zoomDuring } from "../placement.mjs";
import { credentialDimensions, scheduleCredits } from "../credentials.mjs";
import { driftDuring, planBumps, planDrift } from "../motion.mjs";
import { fitSceneWindow, sceneAt, sceneZooms } from "../stitch-scenes.mjs";
import { iconCandidates, planIcons } from "../icons.mjs";
import { isPersistentScene, persistentDuckSchedule } from "../graphics.mjs";
import { log, r3, warn } from "../util.mjs";
import path from "node:path";
import { placeCard, planPlacements, reframeDetection } from "../frame-place.mjs";
import { placeProCaptions } from "../pro-captions.mjs";
import { planBrollLayouts, planPersistentLayout } from "../layouts.mjs";
import { planBrollOpen } from "../broll.mjs";
import { planCadence, planZooms } from "../zooms.mjs";
import { planSlams } from "../slams.mjs";
import { premiseDuckSchedule, premiseGeometry } from "../premise.mjs";
import { timeLabelGeometry } from "../time-labels.mjs";

/**
 * Layout: everything placed on screen once the captions, hook, cards and B-roll are known, in the order each
 * depends on the last. Zooms (punch-ins, cadence, aimed at whoever talks), shared-frame B-roll panels clear of the
 * head, persistent teaching panels, the hook fitted above the head, the cold open, slams and pop-outs, motion
 * accents, frame-aware card and slam placement, the premise band, spoken icons, credential lower thirds and the
 * final pro caption and card placement. Not one of the nine named steps: it is where their results meet the frame.
 */
export async function layoutStep({ speakerSplits = [], allCards, allGraphics, behindPlan, broll, canvas0, captionTop, cleanMeta, cleanScenes, cleanWords, detection, dict, duration, evidence, face, framing, graphicsSchema, hook, hookHead, premise, preset, proGraphics, proOn, progress, reframe, requestedCredits, sameShape, sceneFaces, showCaptions, shownGroups, structure, svc, tail, tightFrame, timeLabels, transientCards, videoSrc, workDir, zoomedHead, zooms }) {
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
      speakerPlan = await svc.speakerTimeline(videoSrc, cleanWords, { duration, people: framing.people });
      const ox = parseFloat(framing.origin) / 100;
      zooms = aimZooms(zooms, { people: framing.people, base: framing.scale, originX: ox, at: speakerPlan?.at });
      log(speakerPlan ? `speakers: ${speakerPlan.turns.length} turn${speakerPlan.turns.length === 1 ? "" : "s"}, ${zooms.filter((z) => z.who != null).length} of ${zooms.filter((z) => z.scale > 1).length} punch-ins and cuts aimed at the person talking` : "speakers: could not tell who talks, zooms aim at the middle of the group");
    }
  }
  if (speakerSplits.length && zooms.length) {
    const before = zooms.filter((z) => z.scale > 1).length;
    zooms = quietZoomsDuring(zooms, speakerSplits);
    const dropped = before - zooms.filter((z) => z.scale > 1).length;
    if (dropped) log(`zooms: ${dropped} punch-in${dropped === 1 ? "" : "s"} dropped over the split screen`);
  }
  if (cleanScenes) zooms = sceneZooms(zooms, cleanScenes, cleanWords);
  if (requestedCredits.length && framing.multi && !speakerPlan) speakerPlan = await svc.speakerTimeline(videoSrc, cleanWords, { duration, people: framing.people });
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

  // On-screen extras: lower thirds, final pro caption and card placement.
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
  return { coldOpen, icons, lowerThird, motion, proCaptionSource, projectDir, slams, allCards, allGraphics, broll, premise, proGraphics, shownGroups, timeLabels, zooms };
}

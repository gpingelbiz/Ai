import { THEMES, applyTheme } from "../looks.mjs";
import { faceBox, fitBlockHook, headBoxFor, hookBlockHeight, placeProgressRail } from "../placement.mjs";
import { fitSceneWindow } from "../stitch-scenes.mjs";
import { hookWords } from "../captions.mjs";
import { isPersistentScene } from "../graphics.mjs";
import { log, r3 } from "../util.mjs";
import { makeVslGraphics } from "../vsl-script.mjs";
import { proEnabled } from "../pro.mjs";
import { coldReadCards } from "../card-reader.mjs";
import { readVoice } from "./shared.mjs";

/**
 * Cards: the graphics written from what is said and where they go in time. Long form gets its structure first
 * (chapters and re-hooks keep their slots, the end screen stays clean), then the VSL script's cards, the pro
 * teaching overlays or the classic cards (Claude, saved in the work folder), and evidence (proof). The chosen look
 * themes the hook, captions, slams, B-roll and camera; the payoff rail is laid out; cards that repeat the hook or
 * crowd a structure card are dropped, and cards over evidence duck. Returns every card and graphic with the
 * windows the B-roll step must keep clear.
 */
export async function cardsStep({ behindHead, behindPlan, canvas0, captionTop, cleanScenes, cleanWords, cta, detection, dict, duration, face, framing, hook, opts, preset, sceneFaces, scriptPath, shownGroups, svc, videoSrc, words, workDir, zoomedHead }) {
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
      if (hook && structure.promise && (hook.auto || hook.written)) { Object.assign(hook, { text: structure.promise.replace(/\*/g, ""), auto: false, written: false }, hookWords(structure.promise, dict)); log(`hook: "${hook.text}" (the promise, from the structure)`); }
      structureCards = [
        ...structure.chapters.slice(1).map((c, i) => ({ type: "chapter", text: c.title, number: i + 2, eyebrow: "", start: r3(c.start), duration: 3.5 })),
        ...structure.rehooks.filter((h) => !structure.chapters.some((c) => Math.abs(c.start - h.start) < 8)).map((h) => ({ type: "headline", text: h.text, eyebrow: "", start: r3(h.start), duration: 4.5 })),
      ].filter((c) => c.start > (hook ? hook.start + hook.duration + 0.5 : 3) && c.start + c.duration < duration - tail).sort((a, b) => a.start - b.start);
    }
  }
  const vslPlan = scriptPath ? makeVslGraphics({ scriptPath, workDir, words: cleanWords, groups: shownGroups, duration, settings: { ...preset.graphics, houseLooks: preset.houseLooks?.enabled === false ? [] : preset.brand?.houseLooks || [] } }) : null;
  const proOn = !scriptPath && proEnabled(preset, { preset: preset.name, canvas: canvas0 });
  const cardReaderOn = preset.pro?.cardReader !== false && process.env.REEL_CARD_READER !== "0";
  let proGraphics = proOn && preset.graphics?.enabled
    ? await svc.makeProGraphics({
        workDir, words: cleanWords, groups: shownGroups, duration, hook, force: !!opts.newGraphics,
        review: cardReaderOn ? (cards, ctx) => coldReadCards(cards, ctx.words, { workDir: ctx.workDir }) : undefined,
        ...(svc.proDirection || {}),
      }) : [];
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
  return { allCards, allGraphics, evidence, graphicsSchema, proGraphics, proOn, progress, sceneSchema, structure, tail, tightFrame, transientCards, vslPlan };
}

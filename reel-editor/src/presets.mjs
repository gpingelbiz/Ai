import fs from "node:fs";
import path from "node:path";
import { readJSON, deepMerge, PKG_ROOT, warn } from "./util.mjs";
import { resolveBrandTokens } from "./brandtokens.mjs";
import { GREG_PRESETS, isClientJob } from "./client-mode.mjs";

const PRESET_DIR = path.join(PKG_ROOT, "presets");

export function listPresets() {
  return fs
    .readdirSync(PRESET_DIR)
    .filter((f) => f.endsWith(".json") && !f.startsWith("_") && !f.startsWith("pace-") && f !== "broll-shotlist.json")
    .map((f) => f.replace(/\.json$/, ""))
    .filter((name) => !isClientJob() || !GREG_PRESETS.includes(name));
}

/**
 * Client brand presets (`brand-<slug>`, written by brandkit) are built on pingel-brand. Greg's own captions and
 * punch-in spacing changed on 2026-11-02 (bigger caps, gold, markers, a punch-in about every 6 s); a client keeps
 * the October 30 captions and the old spacing unless its own preset says otherwise, including presets written
 * before this change. Chin clearance still inherits the current placement fix. Client brands also keep faster-whisper as
 * their local engine even on Greg's Macs; whisper.cpp is for Greg's own presets.
 */
export const CLIENT_CAPTIONS = { uppercase: false, fontSizeFrac: 0.0355, animation: "cut", autoKeywords: false, annotate: false, dimFuture: false, keywordColorOnFootage: false, maxKeywordsPerLine: 1 };
// Clients use real free footage first; an unmatched line stays on the speaker.
// Best-take picking across clips (stitch-takes.mjs) stays off in client kits for now; reviewed after a week.
export const CLIENT_BASE = { transcribe: { localEngine: "faster-whisper" }, captions: CLIENT_CAPTIONS, zooms: { minSpacing: 10, maxPer30: 3, onKey: false }, broll: { animate: false, stock: ["pexels", "pixabay", "wikimedia"], library: true, stillFallback: false }, stitch: { takes: { enabled: false } }, earCheck: { enabled: false } };
export const isClientBrand = (own = {}) => own.extends === "pingel-brand" && /^brand-/.test(String(own.name || ""));

/** Default preset: REEL_PRESET (a name in presets/ or a path to a .json, set by install.sh), else pingel-brand. */
export function loadPreset(nameOrPath = process.env.REEL_PRESET || (isClientJob() ? "clean" : "pingel-brand")) {
  const client = isClientJob();
  const personal = (name) => GREG_PRESETS.includes(path.basename(String(name || ""), ".json").toLowerCase());
  const refuse = () => { throw new Error("This look belongs to Greg. Choose your own brand look or clean."); };
  if (client && personal(nameOrPath)) refuse();
  const file = fs.existsSync(nameOrPath) && nameOrPath.endsWith(".json") ? nameOrPath : path.join(PRESET_DIR, `${nameOrPath}.json`);
  if (!fs.existsSync(file)) throw new Error(`preset not found: ${nameOrPath} (have: ${listPresets().join(", ")})`);
  const base = readJSON(path.join(PRESET_DIR, "_defaults.json"));
  const own = readJSON(file);
  if (client && personal(own.name)) refuse();
  // "extends": another preset's settings underneath this one's (pingel-runway builds on pingel-brand). A client
  // brand (brand-<slug>) keeps pingel-brand as its engine base, as every kit always has, so a kit renders exactly
  // like today; client mode only stops a client picking one of Greg's looks as their own look.
  if (client && personal(own.extends) && !isClientBrand(own)) refuse();
  let parent = own.extends ? deepMerge(base, readJSON(path.join(PRESET_DIR, `${own.extends}.json`))) : base;
  if (isClientBrand(own)) parent = deepMerge(parent, CLIENT_BASE);
  const p = deepMerge(parent, own);
  delete p.extends;
  if (!p.name) p.name = path.basename(file, ".json");
  // A brand preset names its fonts relative to itself (a kit installs them next to it in ~/.reel/fonts).
  if (own.fonts) {
    p.fonts = { ...p.fonts };
    for (const k of ["display", "displayItalic", "body"]) if (own.fonts[k] && !path.isAbsolute(own.fonts[k])) p.fonts[k] = path.resolve(path.dirname(file), own.fonts[k]);
  }
  let brand = p.brand?.schemaVersion === 2 ? p.brand : null;
  if (p.brandFile) {
    const candidates = path.isAbsolute(p.brandFile)
      ? [p.brandFile]
      : [path.resolve(PKG_ROOT, p.brandFile), path.resolve(path.dirname(file), p.brandFile)];
    const brandPath = candidates.find((candidate) => fs.existsSync(candidate));
    if (brandPath) {
      try { brand = readJSON(brandPath); }
      catch (error) { warn(`brand tokens: ${error.message}; using preset colors and fonts`); }
    } else warn(`brand tokens: file not found: ${p.brandFile}; using preset colors and fonts`);
  }
  if (own.name === "vsl" && process.env.REEL_PRESET && !personal(process.env.REEL_PRESET) && path.resolve(process.env.REEL_PRESET) !== path.resolve(file) && process.env.REEL_PRESET !== "vsl") {
    const active = loadPreset(process.env.REEL_PRESET);
    if (client || process.env.REEL_CLIENT || active.name.startsWith("brand-")) {
      p.colors = structuredClone(active.colors);
      if (active.fonts) p.fonts = structuredClone(active.fonts);
      brand = structuredClone(active.brand);
    }
  }
  p.brand = resolveBrandTokens({ preset: p, brand });
  // Privacy is the preset-safe default. Only the explicit CLI escape hatch may turn it off for one edit.
  p.evidence = { ...(p.evidence || {}), redact: true };
  if (!["none", "edge-rule", "corner-mark", "title-plate"].includes(p.brand.signature?.kind)) {
    warn(`brand signature: unknown kind "${p.brand.signature.kind}"; disabled`);
    p.brand.signature = { ...p.brand.signature, kind: "none" };
  }
  return p;
}

export function loadDictionary(file) {
  const f = file || process.env.REEL_DICTIONARY || path.join(PKG_ROOT, "dictionary.json");
  return fs.existsSync(f) ? readJSON(f) : { terms: [], powerWords: [], corrections: [] };
}

/** The Runway b-roll timing and budget from presets/pingel-runway.json (clip length, gaps, counts, credit cap). */
export function runwayTiming() {
  const { enabled, engine, ...timing } = readJSON(path.join(PRESET_DIR, "pingel-runway.json")).broll || {};
  return timing;
}

/** CLI flags win over the preset. */
/** A pacing overlay (presets/pace-<name>.json) on top of any preset: `--pace fast` is the measured short-form pacing. */
export function applyPace(preset, pace) {
  if (!pace || pace === "normal") return preset;
  const file = path.join(PRESET_DIR, `pace-${pace}.json`);
  if (!fs.existsSync(file)) throw new Error(`no pacing "${pace}" (have: ${fs.readdirSync(PRESET_DIR).filter((f) => f.startsWith("pace-")).map((f) => f.slice(5, -5)).join(", ") || "none"})`);
  const { name, _about, ...over } = readJSON(file);
  return { ...deepMerge(preset, over), pace };
}

export function mergeOverrides(preset, o = {}) {
  const p = structuredClone(applyPace(preset, o.pace));
  // Numbers are read with `!= null`, so --music-volume 0 and --hook-position 0 count (a bare `if (o.x)` dropped them).
  const num = (v) => (v == null || v === "" ? null : parseFloat(v));
  if (o.silence) p.cuts.silence = o.silence;
  if (o.noBadTakes) p.cuts.badTakes = false;
  if (o.noFillers) p.cuts.fillers = false;
  if (o.noZooms) p.zooms.enabled = false;
  if (o.noCaptions) p.captions.enabled = false;
  if (o.captions) p.captions.enabled = true;
  if (o.noHook) p.hook.enabled = false;
  if (o.premise) p.premise = { ...(p.premise || {}), mode: "on", text: o.premise };
  if (["auto", "on", "off"].includes(o.premiseMode)) p.premise = { ...(p.premise || {}), mode: o.premiseMode };
  if (o.noPremise) p.premise = { ...(p.premise || {}), mode: "off", text: null };
  if (o.premiseIcons) p.premise = { ...(p.premise || {}), icons: true };
  if (o.noPremiseIcons) p.premise = { ...(p.premise || {}), icons: false };
  if (o.timeLabels) p.timeLabels = { ...(p.timeLabels || {}), enabled: true };
  if (o.noTimeLabels) p.timeLabels = { ...(p.timeLabels || {}), enabled: false };
  if (o.activeWord) p.captions.activeWord = true;
  if (o.titleStyle) p.hook.style = o.titleStyle;
  if (num(o.hookPosition) != null) p.hook.position = num(o.hookPosition);
  if (o.hookSeconds === "reel") p.hook.duration = "reel";
  else if (num(o.hookSeconds) > 0) p.hook.duration = num(o.hookSeconds);
  if (num(o.captionPosition) != null) p.captions.position = num(o.captionPosition);
  if (o.noAutoKeywords) p.captions.autoKeywords = false;
  if (o.cta) { p.cta.enabled = true; p.cta.text = o.cta; }
  if (o.ctaLast) p.cta.last = parseFloat(o.ctaLast);
  if (o.ctaAt) p.cta.start = parseFloat(o.ctaAt);
  if (o.ctaDuration) p.cta.duration = parseFloat(o.ctaDuration);
  if (o.ctaStyle) p.cta.style = o.ctaStyle;
  if (num(o.ctaPosition) != null) p.cta.position = num(o.ctaPosition);
  if (o.wordsPerLine) p.captions.wordsPerLine = parseInt(o.wordsPerLine, 10);
  if (o.canvas) p.canvas = o.canvas;
  if (o.music) p.audio.music = o.music;
  if (o.musicDir) p.audio.musicDir = o.musicDir;
  if (o.musicWant) p.audio.musicWant = o.musicWant;
  if (o.noDuck) p.audio.duck = false;
  if (o.duckFrom === "voice" || o.duckFrom === "words") p.audio.duckFrom = o.duckFrom;
  if (num(o.musicVolume) != null) p.audio.musicVolume = num(o.musicVolume);
  if (o.sfx) p.audio.sfx = true;
  if (o.noCleanAudio) p.audio.cleanAudio = false;
  if (o.roomTone) p.audio.roomTone = true;
  if (o.noRoomTone) p.audio.roomTone = false;
  if (o.voice) p.audio.voiceId = o.voice;
  if (o.engine) p.transcribe.engine = o.engine;
  if (o.model) p.transcribe.model = o.model;
  if (o.language) p.transcribe.language = o.language;
  if (o.quality) p.render.quality = o.quality;
  if (o.fps) p.render.fps = parseFloat(o.fps);
  if (o.broll) p.broll.enabled = true;
  // Off in every preset (a saved key would change every b-roll cache key); only this flag turns it on.
  if (o.motionGraphics) p.broll.motionGraphics = true;
  if (o.graphics) p.graphics.enabled = true;
  if (o.noGraphics) p.graphics.enabled = false;
  if (o.persistentGraphics) { p.graphics.enabled = true; p.graphics.persistent = true; }
  if (o.noPersistentGraphics) p.graphics.persistent = false;
  if (o.ladder) { p.graphics.enabled = true; p.graphics.ladder = true; }
  if (o.noLadder) p.graphics.ladder = false;
  if (o.captionStyle) p.captions.style = o.captionStyle;
  if (o.noBroll) p.broll.enabled = false;
  if (o.noBrollLife) delete p.brollLife;
  if (o.slams) p.slams.enabled = true;
  if (o.noSlams) p.slams.enabled = false;
  if (o.annotate) p.captions.annotate = true;
  if (o.noAnnotate) p.captions.annotate = false;
  // reel proof: the real texts are the only cards. No pro/graphic cards, slams or markers repeating them, captions low,
  // each text whole above the captions (quote highlighted, not zoomed past the caption band)
  // and up only while its quote is read; a match needs five words in a row so a common phrase does not light up
  // another card's line.
  if (o.proofReel) {
    p.graphics.enabled = false;
    p.broll.enabled = false;
    p.slams.enabled = false;
    p.captions.annotate = false;
    // Captions low (inside the Instagram safe area) so the texts get the room above and the hook fits under the chin
    // of the photo; the hook placer still picks above or below the head itself.
    if (num(o.captionPosition) == null) { p.captions.position = 0.72; p.captions.proBase = 0.72; }
    // The pro hook normally sits at 260 px, over the head of a photo framed this way: put it between chin and captions.
    if (num(o.hookPosition) == null) p.hook.proPosition = 0.5;
    p.evidence = { ...(p.evidence || {}), layout: "focus", zoom: false, until: "quote", minQuoteWords: 5 };
    // The narration is a clean cloned voice with its pauses set on purpose (reel proof): never cut it and never run
    // it through the phone-mic cleanup (noise reduction, de-esser, compressor). Greg 2026-11-25: "the voice is also
    // sounding off" on a reel where every pause had been cut and that chain had processed the clone.
    p.cuts = { ...p.cuts, silence: "off", badTakes: false, fillers: false };
    p.audio = { ...p.audio, cleanAudio: false };
  }
  if (o.zoomStyle) p.zooms.style = o.zoomStyle;
  if (o.brollCut) p.broll.cut = o.brollCut;
  if (o.brollEngine) {
    // A preset that is not a Runway preset (a client's brand, from the Runway drop folder) gets the pingel-runway
    // timing and budget under its own look, instead of the 2-second still timing.
    if (o.brollEngine === "runway" && p.broll.engine !== "runway") {
      // The look's own still settings stay with it, for the reel where Runway places nothing (runwayFallback).
      const stills = { ...p.broll };
      Object.assign(p.broll, runwayTiming());
      if (stills.runwayFallback === "codex") p.broll.fallbackSettings = stills;
    }
    p.broll.engine = o.brollEngine;
    // A look can say how its own Runway clips sit in the edit (brollRunway, beside broll): the pro look wants a few
    // short, quiet, real-looking cutaways, where the pingel-runway timing was set for the big moving analogy shots.
    if (o.brollEngine === "runway" && p.brollRunway) Object.assign(p.broll, p.brollRunway);
    // Stills asked for by name are the cheap tier (Greg 11-02): they never spend Runway credits.
    if (o.brollEngine === "codex") delete p.brollLife;
  }
  if (o.noCadence) p.zooms.cadence.enabled = false;
  if (o.coldOpen) p.coldOpen.enabled = true;
  if (o.noColdOpen) p.coldOpen.enabled = false;
  if (o.sounds) p.audio.sounds = true;
  if (o.noSounds) p.audio.sounds = false;
  if (o.studio) p.audio.studio = true;
  if (o.noStudio) p.audio.studio = false;
  if (o.fixWords) p.transcribe.fix = true;
  if (o.noFixWords) p.transcribe.fix = false;
  if (o.align) p.transcribe.align = "always";
  if (o.noAlign) p.transcribe.align = false;
  if (o.noPreflight) p.preflight = { ...(p.preflight || {}), enabled: false };
  if ((Array.isArray(o.credit) ? o.credit.length : o.credit) || o.creditSelf) p.lowerThird.credential = true;
  if (o.look) p.graphics = { ...(p.graphics || {}), look: o.look === "auto" ? null : o.look };
  if (o.signature) p.signature = { ...(p.signature || {}), enabled: true };
  if (o.noSignature) p.signature = { ...(p.signature || {}), enabled: false };
  if (o.houseLooks) p.houseLooks = { ...(p.houseLooks || {}), enabled: true };
  if (o.noHouseLooks) p.houseLooks = { ...(p.houseLooks || {}), enabled: false };
  if (o.families) p.carousel = { ...(p.carousel || {}), families: true };
  if (o.noFamilies) p.carousel = { ...(p.carousel || {}), families: false };
  if (o.behind) p.hook.behind = true;
  if (o.noBehind) p.hook.behind = false;
  if (["frame", "designed", "archetypes"].includes(o.coverStyle)) p.cover.style = o.coverStyle;
  if (o.noEvidence) p.evidence.enabled = false;
  if (Array.isArray(o.evidence) ? o.evidence.length : o.evidence) p.evidence.items = Array.isArray(o.evidence) ? o.evidence : [o.evidence];
  if (["auto", "card", "focus", "over"].includes(o.evidenceLayout)) p.evidence.layout = o.evidenceLayout;
  if (Array.isArray(o.redact) ? o.redact.length : o.redact) p.evidence.extraWords = Array.isArray(o.redact) ? o.redact : [o.redact];
  if (o.noRedact) p.evidence.redact = false;
  return p;
}

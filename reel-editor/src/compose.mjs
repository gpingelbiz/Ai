import { stitchTimeline } from "./stitch-scenes.mjs";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, copyOrLink, r3, PKG_ROOT, fontFile, ownDisplay } from "./util.mjs";
import { mixCSS, MIX_JS, MIX_MARKS } from "./mix-render.mjs";
import { sceneHTML, graphicsCSS, proofMessageCSS, GRAPHICS_JS, STRUCTURE_GRAPHICS_JS, placedGraphicsJS, numberMotion, progressHTML, progressCSS, PROGRESS_JS, isPersistentScene } from "./graphics.mjs";
import { skinsCSS, skinFonts, themeCSS, themeFontSkins, MARKERS, THEMES } from "./looks.mjs";
import { inlineIconSVG } from "./icons.mjs";
import { brandQuietCSS } from "./brandlooks.mjs";
import { tokensCSS } from "./brandtokens.mjs";
import { signatureCSS, signatureHTML } from "./signature.mjs";
import { creditValueGrounded, creditVerifiedGrounded } from "./credentials.mjs";
import { zoneFor } from "./safe-zone.mjs";
import { evidenceCSS, evidenceHTML, EVIDENCE_JS } from "./evidence.mjs";
import { timeLabelHTML, TIME_LABELS_JS } from "./time-labels.mjs";
import { keywordColorOnFootage } from "./captions.mjs";
import { glowIconAction, glowIconExtras, glowIconsCSS, GLOW_ICONS_JS } from "./glow-icons.mjs";
import { glowScenesHTML, glowOverlaysHTML, glowScenesCSS, glowRuntime, GLOW_SCENES_JS, glowInsetCSS, GLOW_INSET_JS, isInsetScene } from "./glow-scenes.mjs";
import { GLOW_DEPTH_JS } from "./glow-depth.mjs";
import { glowLightWord, glowLightCSS, glowLightRuntime, GLOW_LIGHT_JS } from "./glow-light.mjs";
import { boldEnabled, boldSettings } from "./bold.mjs";
import { boldHTML, boldCSS, boldRuntime, boldOverlayTimeline, BOLD_JS } from "./bold-render.mjs";
import { isClientJob } from "./client-mode.mjs";
import { warn } from "./util.mjs";
import { proCaptionHTML, proHookHTML, proCSS as proTextCSS } from "./pro-text.mjs";

// The quiet and serif captions' shadow. "strong" (captions.quietShadow) is darker and tighter, for thin light type over
// light clothes or hair (Julee's cream serif on a striped shirt, 2026-11-03); "soft" is the October 30 look.
export const QUIET_SHADOWS = {
  soft: "0 0.03em 0.08em rgba(0,0,0,0.45), 0 0.04em 0.24em rgba(0,0,0,0.4)",
  strong: "0 0 0.06em rgba(0,0,0,0.85), 0 0 0.06em rgba(0,0,0,0.85), 0 0.03em 0.14em rgba(0,0,0,0.7), 0 0 0.5em rgba(0,0,0,0.45)",
};

export function canvasFor(mode, meta) {
  const m = mode === "auto" || !mode ? (meta.height > meta.width ? "portrait" : meta.width > meta.height ? "landscape" : "square") : mode;
  if (m === "portrait") return { width: 1080, height: 1920, mode: m };
  if (m === "landscape") return { width: 1920, height: 1080, mode: m };
  if (m === "square") return { width: 1080, height: 1080, mode: m };
  if (m === "source") {
    const long = Math.max(meta.width, meta.height);
    const s = Math.min(1, 1920 / long);
    const even = (n) => Math.max(2, Math.round((n * s) / 2) * 2);
    return { width: even(meta.width), height: even(meta.height), mode: m };
  }
  throw new Error(`unknown canvas: ${mode}`);
}

function hexA(hex, a) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})`;
}

import { esc } from "./text.mjs";
import { proEnabled } from "./pro.mjs";
import { renderProOverlay, proCSS, proTimeline } from "./pro-render.mjs";
import { receiptsHTML } from "./receipts.mjs";

function fadePoints(t) {
  const v = t.volume ?? 1;
  const d = t.duration;
  const fi = Math.min(t.fadeIn || 0, d / 2);
  const fo = Math.min(t.fadeOut || 0, d / 2);
  const pts = [];
  pts.push({ t: 0, v: fi ? 0 : v });
  if (fi) pts.push({ t: r3(fi), v });
  if (fo) pts.push({ t: r3(d - fo), v });
  pts.push({ t: r3(d), v: fo ? 0 : v });
  return pts;
}

/** Write the HyperFrames project (index.html + assets) from a plan.json. Re-runnable after plan edits. */
export function composeProject(plan, projectDir) {
  const assets = ensureDir(path.join(projectDir, "assets"));
  ensureDir(path.join(assets, "fonts"));
  ensureDir(path.join(assets, "vendor"));
  for (const f of ["Anton-Regular.ttf", "Inter.ttf"]) fs.copyFileSync(fontFile(plan.style, f), path.join(assets, "fonts", f));
  // The brand looks' italic serif (brandlooks.mjs); without it the browser slants the upright face.
  const italic = plan.style?.fonts?.displayItalic;
  if (italic && fs.existsSync(italic)) fs.copyFileSync(italic, path.join(assets, "fonts", "DisplayItalic.ttf"));
  // The fonts the reel's card look needs (typewriter, marker, serif).
  for (const f of skinFonts([...(plan.graphics || []).map((g) => g.skin || "glass"), ...themeFontSkins(THEMES[plan.style?.look] || null)], { display: ownDisplay(plan.style) }).files) fs.copyFileSync(path.join(PKG_ROOT, "assets", "fonts", f), path.join(assets, "fonts", f));
  // Credential plates use the semantic font families. Copy their exact files into the project; the established
  // display/body aliases remain a safe fallback for old client kits whose token file path is no longer present.
  if (plan.lowerThird?.credential && plan.lowerThird.items?.length && plan.style?.brand) {
    const brand = structuredClone(plan.style.brand);
    for (const [role, fallback] of [["display", "Anton-Regular.ttf"], ["body", "Inter.ttf"]]) {
      const spec = brand.type?.[role];
      if (!spec) continue;
      const candidates = spec.file ? [spec.file, path.resolve(PKG_ROOT, spec.file)] : [];
      const source = candidates.find((file) => fs.existsSync(file));
      const ext = path.extname(source || fallback) || ".ttf";
      const name = `credential-${role}${ext}`;
      if (source) fs.copyFileSync(source, path.join(assets, "fonts", name));
      else fs.copyFileSync(path.join(assets, "fonts", fallback), path.join(assets, "fonts", name));
      spec.file = `assets/fonts/${name}`;
    }
    plan.style.brand = brand;
  }
  fs.copyFileSync(path.join(PKG_ROOT, "assets", "vendor", "gsap.min.js"), path.join(assets, "vendor", "gsap.min.js"));
  const sfxUsed = new Set((plan.audio?.tracks || []).map((t) => t.src).filter((s) => s.startsWith("assets/sfx/")));
  if (sfxUsed.size) ensureDir(path.join(assets, "sfx"));
  for (const s of sfxUsed) {
    if (plan.style.audio?.pro && fs.existsSync(path.join(projectDir, s))) continue;
    fs.copyFileSync(path.join(PKG_ROOT, s), path.join(projectDir, s));
  }
  const ext = path.extname(plan.video.src) || ".mp4";
  const footage = `assets/footage${ext}`;
  copyOrLink(plan.video.src, path.join(projectDir, footage));
  (plan.broll || []).forEach((b, i) => {
    b.src = `assets/broll/broll-${i + 1}${path.extname(b.file) || ".png"}`;
    b.video = /\.(mp4|mov|webm|m4v)$/i.test(b.file || "");
    copyOrLink(b.file, path.join(projectDir, b.src));
  });
  // 3D icons: cut-out images copied in beside the footage (icon.file on disk, icon.image the project path).
  const iconImages = (plan.icons || []).filter((icon) => icon.file && fs.existsSync(icon.file));
  if (iconImages.length) ensureDir(path.join(assets, "icons"));
  iconImages.forEach((icon, i) => { icon.image = `assets/icons/icon-${i + 1}${path.extname(icon.file)}`; fs.copyFileSync(icon.file, path.join(projectDir, icon.image)); });
  // Glow scenes: the same cut-out icons, drawn large on the brand's dark ground.
  const sceneIcons = [...(plan.glowScenes || []), ...(plan.glowOverlays || [])].flatMap((x) => [...(x.icons || []), x.icon, x.cross, x.check, x.left?.icon, x.right?.icon, ...(x.items || []).map((it) => it.icon)]).filter((icon) => icon?.file && fs.existsSync(icon.file));
  if (sceneIcons.length) ensureDir(path.join(assets, "scenes"));
  const copied = new Map();
  sceneIcons.forEach((icon) => { if (!copied.has(icon.file)) { const rel = `assets/scenes/scene-icon-${copied.size + 1}${path.extname(icon.file)}`; fs.copyFileSync(icon.file, path.join(projectDir, rel)); copied.set(icon.file, rel); } icon.image = copied.get(icon.file); });
  // Window-matched person mattes for pop-out slams and cutout b-roll live beside the hook's alpha clip.
  const extraCutouts = [
    ...(plan.broll || []).map((b, i) => ({ cut: b.cutout, src: `assets/cutouts/broll-${i + 1}.webm` })),
    ...(plan.slams || []).map((sl, i) => ({ cut: sl.popout, src: `assets/cutouts/popout-${i + 1}.webm` })),
    ...(plan.graphics || []).map((g, i) => ({ cut: g.place?.slot === "behind" ? g.cutout : null, src: `assets/cutouts/gfx-behind-${i + 1}.webm` })),
    ...(plan.glowScenes || []).map((sc, i) => ({ cut: sc.place?.slot === "behind" ? sc.cutout : null, src: `assets/cutouts/gscene-behind-${i + 1}.webm` })),
  ].filter((x) => x.cut?.file && fs.existsSync(x.cut.file));
  if (extraCutouts.length) ensureDir(path.join(assets, "cutouts"));
  for (const x of extraCutouts) { x.cut.src = x.src; copyOrLink(x.cut.file, path.join(projectDir, x.src)); }
  for (const b of plan.broll || []) if (b.cutout && !b.cutout.src) b.cutout = null;
  for (const sl of plan.slams || []) if (sl.popout && !sl.popout.src) sl.popout = null;
  // A behind card whose matte is missing cannot sit behind the head: it goes full screen instead.
  for (const g of plan.graphics || []) if (g.place?.slot === "behind" && !g.cutout?.src) g.place = { slot: "full", side: "center", why: "matte missing" };
  for (const sc of plan.glowScenes || []) if (sc.place?.slot === "behind" && !sc.cutout?.src) delete sc.place;
  const evidenceItems = (plan.evidence || []).filter((item) => item.cleanedFile && fs.existsSync(item.cleanedFile));
  if (evidenceItems.length) ensureDir(path.join(assets, "evidence"));
  for (let i = 0; i < evidenceItems.length; i++) {
    const item = evidenceItems[i];
    item.src = `assets/evidence/${i + 1}.png`;
    copyOrLink(item.cleanedFile, path.join(projectDir, item.src));
    if (item.cutout?.file && fs.existsSync(item.cutout.file)) {
      item.cutout.src = `assets/evidence/${i + 1}-person.webm`;
      copyOrLink(item.cutout.file, path.join(projectDir, item.cutout.src));
    } else if (item.cutout) item.cutout = null;
  }
  // Text behind you: the person cutout (VP9 with alpha) for the hook window.
  if (plan.behind?.file && fs.existsSync(plan.behind.file)) {
    plan.behind.src = "assets/cutout.webm";
    copyOrLink(plan.behind.file, path.join(projectDir, plan.behind.src));
  } else if (plan.behind) plan.behind.src = null;
  // The cold open is a still: the first b-roll image, or a generated clip's own still frame.
  if (plan.coldOpen && plan.broll?.[0]) {
    const b = plan.broll[0];
    if (b.video && b.still && fs.existsSync(b.still)) { copyOrLink(b.still, path.join(projectDir, "assets", "broll", "open.png")); plan.coldOpen.src = "assets/broll/open.png"; }
    else if (!b.video) plan.coldOpen.src = b.src;
    else plan.coldOpen.src = null;
  }
  let pagePlan = plan;
  if (plan.opener) {
    const src = `assets/proof-opener${path.extname(plan.opener.src).toLowerCase()}`;
    const source = path.resolve(projectDir, plan.opener.src);
    const target = path.resolve(projectDir, src);
    if (source !== target) fs.copyFileSync(source, target);
    pagePlan = { ...plan, opener: { ...plan.opener, src } };
  }
  fs.writeFileSync(path.join(projectDir, "index.html"), projectHTML(pagePlan, footage));
  return projectDir;
}

/** The music and sound tracks as <audio> elements (shared by the normal reel and the reel proof receipts look). */
export function audioTracksHTML(plan) {
  return (plan.audio?.tracks || [])
    .map((t) => {
      const dur = t.duration ? ` data-duration="${t.duration}"` : "";
      // A lane (ducking: swell in the pauses) is in reel time; fades are relative to the clip start.
      const points = t.lane ? t.lane.map((p) => ({ t: r3(p.t - t.start), v: p.v })).filter((p) => p.t >= 0) : null;
      const vol =
        points || t.fadeIn || t.fadeOut
          ? ` data-automation="${esc(JSON.stringify({ version: 1, lanes: [{ target: "volume", points: points || fadePoints(t) }] }))}"`
          : ` data-volume="${t.volume ?? 1}"`;
      return `      <audio id="${esc(t.id)}" src="${esc(t.src)}" data-start="${t.start}"${dur} data-track-index="${t.track ?? 6}"${vol}></audio>`;
    })
    .join("\n");
}

/** The delivery true-peak ceiling on the root, whenever the reel has sound. */
export function deliveryFxAttr(plan) {
  return plan.video.hasAudio || (plan.audio?.tracks || []).length ? ` data-fx-chain="${esc(JSON.stringify({ version: 1, nodes: [{ type: "truepeak", id: "ceiling", label: "Delivery ceiling", params: { ceiling: -1.5, lookahead: 3, release: 80 } }] }))}"` : "";
}

/**
 * The proof-first opener: an obsidian ground over the footage and the proof image or clip fitted WHOLE (object-fit
 * contain) in `box`, the room between the hook and the captions, so a booking or CRM record is never cropped and no
 * caption sits on it (a 4:5 testimonial card lost its sides under cover, Nov 27).
 */
/**
 * True when the footage is taller than a wide canvas (a 9:16 phone video into 16:9): the composition shows it whole over
 * a blurred fill instead of a cover crop. A preset's `framing.tallSource: "crop"` keeps the crop.
 */
export function tallOnWide(plan, W, H) {
  const w = +plan?.video?.width, h = +plan?.video?.height;
  return W > H && w > 0 && h > 0 && w / h < W / H - 0.02 && plan?.style?.framing?.tallSource !== "crop";
}

function proofOpenerHTML(opener, box = null) {
  if (!opener) return "";
  const timing = `data-start="0" data-duration="${esc(opener.duration)}" data-track-index="1"`;
  const place = box ? `left:0;top:${Math.round(box.top)}px;width:100%;height:${Math.round(box.height)}px` : "inset:0;width:100%;height:100%";
  const attrs = `id="proof-opener" class="clip" src="${esc(opener.src)}" ${timing} style="position:absolute;${place};object-fit:contain;pointer-events:none"`;
  const ground = `      <div id="proof-opener-ground" class="clip" ${timing} style="position:absolute;inset:0;background:#0B0B0D;pointer-events:none"></div>`;
  return `${ground}
${opener.kind === "video" ? `      <video ${attrs} muted playsinline></video>` : `      <img ${attrs} alt="" />`}`;
}

/** The room the opener may fill: under the hook title and above the first captions shown while it is up. */
export function openerBox(plan, H = 1920) {
  if (!plan?.opener) return null;
  const k = H / 1920;
  const hook = plan.hook;
  const top = hook?.lines?.length ? (176 + hook.lines.length * (hook.fontSize || 100) * 1.06 + 32 + 24) * k : 0.25 * H;
  const caps = (plan.captions || []).filter((g) => Number(g.start) < plan.opener.duration && Number.isFinite(Number(g.y)));
  const bottom = caps.length ? Math.min(...caps.map((g) => Number(g.y))) - 24 * k : 1600 * k;
  return bottom - top >= 240 * k ? { top, height: bottom - top } : { top: 0.25 * H, height: 0.4 * H };
}

/**
 * The page for a plan: the reel proof receipts look when the plan carries proof data (reel proof, #proof), the
 * normal reel otherwise.
 */
export function projectHTML(plan, footage) {
  if (plan.proofReel && plan.proofData?.items?.length) {
    const videoAudio = plan.audio?.replaceAudio || !plan.video.hasAudio ? " muted" : ' data-has-audio="true"';
    const html = receiptsHTML({
      data: plan.proofData,
      heard: plan.words || [],
      duration: plan.video.duration,
      footageMarkup: `<video id="footage" src="${footage}" data-start="0" data-duration="${plan.video.duration}" data-track-index="0"${videoAudio} playsinline></video>`,
      audioMarkup: audioTracksHTML(plan),
      fxChain: deliveryFxAttr(plan),
      fps: plan.style?.render?.fps || 30,
    });
    return plan.opener ? html.replace('      <div id="opening"', (hook) => `${proofOpenerHTML(plan.opener)}\n${hook}`) : html;
  }
  return renderHTML(plan, footage);
}

export function renderHTML(plan, footage) {
  const { width: W, height: H } = plan.canvas;
  const s = plan.style;
  const bold = boldEnabled(s, plan);
  const pro = proEnabled(s, plan);
  const proGraphics = pro ? plan.proGraphics || [] : [];
  const proHTML = proGraphics.filter((o) => o.type !== "wordMark").map((o) => renderProOverlay(o).html).join("\n");
  const proMark = (i, j) => proGraphics.filter((o) => o.type === "wordMark" && o.caption === i && o.captionWord === j).map((o) => renderProOverlay(o).html).join("");
  const boldStyle = bold ? boldSettings(s) : null;
  if (!bold && isClientJob() && (plan.bold || s.bold?.enabled)) warn("bold look disabled for a client job");
  const c = s.colors;
  const cap = s.captions.pro ? { ...s.captions, style: "pro", animation: "cut", activeWord: false, annotate: false, uppercase: false, fontSizeFrac: 80 / 1920 } : s.captions;
  // A tall recording shown whole on a wide canvas (tallOnWide): the face sits high in the centre column, so the opening
  // title goes low, over the chest, instead of across the face at the preset's 14% (2026-11-29).
  const tallLayout = tallOnWide(plan, W, H);
  const hookBase = s.hook.pro ? { ...s.hook, style: "pro", plaque: false, behind: false, side: null, fontSizeFrac: 108 / 1920 } : s.hook;
  const hk = tallLayout && !hookBase.pro && !hookBase.behind ? { ...hookBase, position: Math.max(hookBase.position ?? 0, 0.78) } : hookBase;
  const D = plan.video.duration;
  const capFont = Math.round(cap.fontSizeFrac * H);
  const stroke = r3(cap.strokeWidthFrac * H);
  const hookFont = Math.round(hk.fontSizeFrac * H);
  const hookStroke = r3((hk.strokeWidthFrac ?? cap.strokeWidthFrac) * H);
  const captions = bold ? [] : plan.captions || [];
  const premise = plan.premise?.box && s.brand ? plan.premise : null;
  const evidenceList = (plan.evidence || []).filter((item) => item.src);
  const evidenceTokens = evidenceList.length && s.brand ? structuredClone(s.brand) : null;
  if (evidenceTokens?.type?.display) evidenceTokens.type.display.file = "assets/fonts/Anton-Regular.ttf";
  if (evidenceTokens?.type?.body) evidenceTokens.type.body.file = "assets/fonts/Inter.ttf";
  const evidenceMarkup = evidenceList.map((item, i) => evidenceHTML(item, i)).join("\n");
  const premiseHasIcons = !!premise?.sections?.some((section) => inlineIconSVG(section.icon));
  const timeLabelList = (plan.timeLabels || []).filter((item) => item.box && s.brand);
  const needsBrandTokens = !!(premise || timeLabelList.length || (plan.graphics || []).some(isPersistentScene));
  const structureTokens = needsBrandTokens ? structuredClone(s.brand) : null;
  if (structureTokens?.type?.display) structureTokens.type.display.file = "assets/fonts/Anton-Regular.ttf";
  if (structureTokens?.type?.body) structureTokens.type.body.file = "assets/fonts/Inter.ttf";
  const hookStyle = hk.style || "gold";
  const hookColor = hookStyle === "gold" ? c.accent : c.text;
  const headline = hookStyle === "headline" || hk.plaque === true;
  const hookBox = hookStyle === "box" ? `background: ${hexA(c.bg || "#0B0B0D", 0.86)}; padding: 0.18em 0.45em; border-radius: 0.14em; box-decoration-break: clone; -webkit-box-decoration-break: clone;` : "";
  const ct = s.cta || {};
  const ctaFont = Math.round((ct.fontSizeFrac || 0.036) * H);
  // The shared safe zone (src/safe-zone.mjs) as CSS margins. A vertical reel keeps captions, hooks and the CTA clear of
  // the 150 px side strips, and text in the right button column's rows (35% of the height down) clear of the column;
  // centred text keeps the column's width on both sides. A landscape canvas has no platform overlay.
  const tall = H / W >= 1.5;
  const zone = zoneFor(W, H);
  const sideM = tall ? zone.left / W : 0, railM = tall ? (W - Math.min(zone.right, zone.railX)) / W : 0;
  const marginAt = (top, height) => (tall && top + height > zone.railTop && top < zone.bottom ? railM : sideM);
  const capLeft = Math.max(cap.sideMarginFrac ?? 0, sideM), capRight = Math.max(cap.rightMarginFrac ?? cap.sideMarginFrac ?? 0, railM);
  const hookM = Math.max(0.04, marginAt(hk.position * H, 2.6 * hookFont));
  const ctaTop = (plan.cta?.position ?? ct.position ?? 0.62) * H - ctaFont * 0.9;
  const ctaM = Math.max(0.07, marginAt(ctaTop, 2.6 * ctaFont));
  const ctaStyle = plan.cta?.style || ct.style || "pill";
  const ctaLook =
    ctaStyle === "text"
      ? `color: ${c.accent}; -webkit-text-stroke: ${r3(cap.strokeWidthFrac * H)}px ${c.stroke}; paint-order: stroke fill; text-shadow: ${cap.shadow};`
      : ctaStyle === "box"
        ? `color: ${c.text}; background: ${hexA(c.bg || "#0B0B0D", 0.92)}; border: 0.08em solid ${c.accent}; padding: 0.32em 0.8em; border-radius: 0.18em; box-shadow: 0 0.25em 0.9em rgba(0,0,0,0.45);`
        : `color: ${c.bg || "#0B0B0D"}; background: ${c.accent}; padding: 0.34em 0.9em; border-radius: 10em; box-shadow: 0 0.25em 0.9em rgba(0,0,0,0.45);`;

  // Caption looks: "pop" (Anton with a black outline, the line pops in) or "reveal" (heavy Inter, no outline; the
  // whole phrase shows dimmed and each word lights up as it is spoken).
  const reveal = cap.style === "reveal";
  // dimFuture: false shows the whole phrase at full strength and swaps it hard (the niche winners' pattern); the
  // default dims the words not yet spoken.
  const dimFuture = reveal && cap.dimFuture !== false;
  const colorKeywords = keywordColorOnFootage(cap);
  // Hand-drawn marker on the gold word: a squiggle underline, or a loose circle around a number or amount. The
  // stroke draws on as the word is spoken (stroke-dashoffset, measured at runtime).
  const annotate = colorKeywords && !!cap.annotate;
  const marker = (w, first) => {
    if (!annotate || !w.key || !first) return "";
    // The look's marker shape (underline, scribble, box, bracket, circle); without a look, a circle for a number and
    // an underline for a word, as always.
    const m = MARKERS[cap.marker] || MARKERS[/\d|\$/.test(w.text) ? "circle" : "underline"];
    return `<svg class="an ${m.cls}" viewBox="${m.box}" preserveAspectRatio="none" aria-hidden="true"><path d="${m.d}"/></svg>`;
  };
  // "glow": the studio look. Feature lines (g.kind "feat") float in a planned spot as light-weight glowing capitals,
  // built word by word; every other line is a plain sentence-case subtitle low in the frame.
  const glow = !bold && cap.style === "glow";
  const hookPlace = glow && plan.hook?.place?.depth && !plan.behind?.src ? plan.hook.place.fallback : plan.hook?.place;
  const subFont = Math.round((cap.subFontSizeFrac || 0.028) * H);
  const glowCap = (g, i, spans) => g.kind === "feat" && g.place
    ? `      <div class="cap cap-feat${g.variant === "hero" || g.variant === "swap" ? ` cap-${g.variant}` : ""}${g.run ? " cap-run" : ""}" id="cap-${i}" style="left:${g.place.x}px;top:${g.place.y}px;width:${g.place.w}px;font-size:${g.place.size || capFont}px${g.variant === "hero" ? `;--hero-size:${g.place.heroSize || 2 * (g.place.size || capFont)}px` : ""}"><div class="cap-line">${spans}</div></div>`
    : `      <div class="cap cap-sub" id="cap-${i}" style="font-size:${subFont}px"><div class="cap-line">${spans}</div></div>`;
  const capsHTML = captions
    .map((g, i) => {
      if (cap.pro) return proCaptionHTML(g, i, { height: H, mark: proMark });
      if (glow) {
        const feat = g.kind === "feat" && g.place;
        const variant = feat && (g.variant === "hero" || g.variant === "swap");
        // Feature words carry a light layer for the sweep; a swap's wrong word also carries its strike.
        // A feature line the element mix marked (beat-jobs.mjs) draws its mark on the gold word as it is spoken.
        const markKey = feat && g.mark && MARKERS[g.mark] ? g.words.findIndex((w) => w.key) : -1;
        const featMark = (j) => j === markKey ? `<svg class="an ${MARKERS[g.mark].cls}" viewBox="${MARKERS[g.mark].box}" preserveAspectRatio="none" aria-hidden="true"><path d="${MARKERS[g.mark].d}"/></svg>` : "";
        const spans = g.words.map((w, j) => `${w.br ? variant ? '</span><span class="cap-row">' : '<span class="br"></span>' : ""}<span class="w${w.key ? " k" : ""}${variant && w.hero ? " hero" : ""}${variant && w.wrong ? " wrong" : ""}${variant && w.right ? " right" : ""}" id="cap-${i}-w${j}">${esc(w.text)}${feat ? glowLightWord(w.text) : ""}${featMark(j)}${variant && w.wrong ? `<span class="swap-strike" id="cap-${i}-strike" aria-hidden="true"></span>` : ""}</span>`).join("");
        return glowCap(g, i, variant ? `<span class="cap-row">${spans}</span>` : spans);
      }
      const len = g.text.length;
      const scale = cap.shrinkAfterChars && len > cap.shrinkAfterChars ? Math.max(0.7, cap.shrinkAfterChars / len) : 1;
      const firstKey = g.words.findIndex((w) => w.key);
      const spans = g.words.map((w, j) => `<span class="w${w.key ? " k" : ""}" id="cap-${i}-w${j}">${esc(w.text)}${marker(w, j === firstKey)}${proMark(i, j)}</span>`).join("");
      return `      <div class="cap" id="cap-${i}" style="font-size:${Math.round(capFont * scale)}px"><div class="cap-line">${spans}</div></div>`;
    })
    .join("\n");

  // headline: words on a soft scrim (no box), one gold emphasis, a gold rule drawn under it.
  const hookWordList = plan.hook ? plan.hook.words || plan.hook.text.split(/\s+/).map((t) => ({ text: t })) : [];
  const hookInner = headline
    ? `<div id="hook-block"><div id="hook-scrim"></div><div id="hook-lines">${hookWordList.map((w) => `${w.br ? "<br>" : ""}<span class="hw${w.key ? " k" : ""}">${esc(w.text)}${glow ? glowLightWord(w.text) : ""}</span>`).join(" ")}${hk.treat === "type" ? '<span class="hook-cursor"></span>' : ""}</div><div id="hook-bar"></div></div>`
    : `<span id="hook-text">${esc(plan.hook?.text || "")}</span>`;
  const hookHTML = hk.pro && plan.hook ? proHookHTML(plan.hook) : !bold && plan.hook
    ? `      <div id="hook" class="clip hook-t-${esc(hk.treat || "headline")}${hk.plaque === true ? " hook-plaque" : ""}${glow && headline ? " hook-glow" : ""}${glow && hookPlace?.depth ? " hook-glow-depth" : ""}" data-start="${plan.hook.start}" data-duration="${plan.hook.duration}" data-track-index="3" data-layout-allow-overflow>${hookInner}</div>`
    : "";

  const premiseSectionsHTML = premise?.sections?.length
    ? premise.sections.map((section, i) => {
      if (!premiseHasIcons) return `<div id="premise-section-${i}" class="premise-section">${esc(section.label)}</div>`;
      const icon = section.icon ? inlineIconSVG(section.icon) : "";
      return `<div id="premise-section-${i}" class="premise-section">${icon ? `<span class="premise-section-icon">${icon}</span>` : ""}<span>${esc(section.label)}</span></div>`;
    }).join("")
    : "";
  const premiseHTML = premise
    ? `      <div id="premise-strip" class="clip premise-${esc(premise.shape)}${premise.sections.length ? " premise-with-sections" : ""}" data-start="${premise.start}" data-duration="${premise.duration}" data-track-index="3" data-layout-allow-overflow><div id="premise-copy">${esc(premise.premise)}</div>${premiseSectionsHTML ? `<div id="premise-sections">${premiseSectionsHTML}</div>` : ""}</div>`
    : "";
  const timeLabelsHTML = timeLabelList.map(timeLabelHTML).join("\n");

  const ctaHTML = plan.cta
    ? `      <div id="cta" class="clip" data-start="${plan.cta.start}" data-duration="${plan.cta.duration}" data-track-index="4" data-layout-allow-overflow><span id="cta-text">${esc(plan.cta.text)}</span></div>`
    : "";

  // Text behind you: the person cut out of the same frames (VP9 with alpha) plays over the hook, in a wrap that
  // mirrors every move of the footage wrap, so the headline runs behind the head and shoulders.
  const behind = plan.behind && plan.behind.src ? plan.behind : null;
  const bumps = plan.motion?.bumps || [];
  const drifts = plan.motion?.drift || [];
  const hasImpact = bumps.length > 0;
  const hasDrift = drifts.length > 0;
  // Every cutout (the hook's, a cutout b-roll's, a pop-out's) gets the same inner wraps as the footage, so drift and
  // bumps move the person with the frame; the timeline targets them by class.
  const motionWrap = (inner, cutout = false) => {
    const pre = cutout === true ? "cutout-" : cutout || "";
    if (hasImpact) inner = `<div id="${pre}impact-wrap" class="motion-inner impact-inner">${inner}</div>`;
    if (hasDrift) inner = `<div id="${pre}drift-wrap" class="motion-inner drift-inner">${inner}</div>`;
    return inner;
  };
  const cutoutMedia = behind ? `<video id="cutout" class="clip" src="${esc(behind.src)}" data-start="${behind.start}" data-duration="${behind.duration}" data-track-index="4" muted playsinline></video>` : "";
  const cutoutHTML = behind
    ? `      <div id="cutout-wrap" data-layout-allow-overflow>${motionWrap(cutoutMedia, true)}</div>`
    : "";

  // B-roll stills: full-frame cutaways over the footage, under the captions. The voice keeps playing underneath.
  const brollList = (plan.broll || []).filter((b) => b.src);
  // The finish is HyperFrames' own grade on the image (preset, vignette and film grain from the preset's
  // broll.grade), with a short focus pull on the cut; the push or pan runs on a wrapper so the grade stays put.
  const grade = s.broll?.grade ? ` data-color-grading="${esc(JSON.stringify(s.broll.grade))}"` : "";
  const focusPull = Math.max(0, Math.min(1, s.broll?.focusPull ?? 0));
  const pullStyle = focusPull ? ` style="--hf-color-grading-blur: ${focusPull}"` : "";
  // The cut: hard (the default from the b-roll research), flash (the Social Flash recipe: a white wash with a warm
  // core on the frame of the cut, in and out), or blur (the still arrives from and leaves into a blur).
  const brollCut = ["flash", "blur", "whip"].includes(s.broll?.cut) ? s.broll.cut : "hard";
  // A still is an <img>; a generated clip (Runway) is a muted <video> that plays from its start while the cut holds.
  const brollMedia = (b) => (b.video
    ? `<video class="broll-media" src="${esc(b.src)}" data-start="${b.start}" data-duration="${b.duration}" data-track-index="2" muted playsinline${grade}${pullStyle}></video>`
    : `<img class="broll-media" src="${esc(b.src)}" alt=""${grade}${pullStyle} />`);
  const brollLayout = (b) => ["window", "split"].includes(b.layout) ? b.layout : "full";
  const sharedBroll = brollList.some((b) => brollLayout(b) !== "full");
  const splitBroll = brollList.some((b) => brollLayout(b) === "split");
  const brollHTML = brollList
    .map((b, i) => {
      const layout = brollLayout(b);
      if (layout === "window") {
        const p = b.panel;
        return `      <div id="broll-${i}" class="broll broll-window clip" style="left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px;--broll-radius:${Math.round(p.w * 0.04)}px" data-start="${b.start}" data-duration="${b.duration}" data-track-index="2"><div class="broll-move">${brollMedia(b)}</div><div class="broll-shade"></div></div>`;
      }
      if (layout === "split") return `      <div id="broll-${i}" class="broll broll-split clip" style="height:${b.split?.seamY ?? Math.round(H / 2)}px" data-start="${b.start}" data-duration="${b.duration}" data-track-index="2"><div class="broll-move">${brollMedia(b)}</div><div class="broll-shade"></div><div class="split-divider"></div></div>`;
      return `      <div id="broll-${i}" class="broll clip" data-start="${b.start}" data-duration="${b.duration}" data-track-index="2"><div class="broll-move">${brollMedia(b)}</div><div class="broll-shade"></div>${brollCut === "flash" ? '<div class="broll-flash"><div class="broll-flash-core"></div></div>' : ""}</div>`;
    })
    .join("\n");
  // A real directional blur for whip cuts. Chromium's SVG filter is seek-stable and `stdDeviation="x 0"` blurs
  // only horizontally; animating the attribute avoids frame-history tricks whose result depends on render order.
  const whip = brollCut === "whip" && brollList.length > 0;
  const whipFiltersHTML = whip
    ? `      <svg id="whip-filters" width="0" height="0" aria-hidden="true"><defs><filter id="whip-foot-filter" x="-25%" y="-5%" width="150%" height="110%"><feGaussianBlur id="whip-foot-blur" stdDeviation="0 0" edgeMode="duplicate" /></filter>${brollList.map((_, i) => `<filter id="whip-broll-filter-${i}" x="-25%" y="-5%" width="150%" height="110%"><feGaussianBlur id="whip-broll-blur-${i}" stdDeviation="0 0" edgeMode="duplicate" /></filter>`).join("")}</defs></svg>\n`
    : "";
  const brollCutoutHTML = brollList
    .map((b, i) => b.cutout?.src ? `      <div id="broll-cutout-wrap-${i}" class="cutout-wrap broll-cutout-wrap" data-layout-allow-overflow>${motionWrap(`<video id="broll-cutout-${i}" class="clip cutout-person broll-cutout-person" style="--cutout-outline:${r3(W * 0.004)}px" src="${esc(b.cutout.src)}" data-start="${b.cutout.start}" data-duration="${b.cutout.duration}" data-track-index="4" muted playsinline></video>`, `broll-cutout-${i}-`)}</div>` : "")
    .filter(Boolean)
    .join("\n");

  // Cold open: the strongest still under the hook for the first beat, then a flash into the speaker.
  const open = plan.coldOpen && plan.coldOpen.src ? plan.coldOpen : null;
  const openHTML = open
    ? `      <div id="cold-open" class="broll clip" data-start="0" data-duration="${open.duration}" data-track-index="2"><div class="broll-move"><img src="${esc(open.src)}" alt=""${grade} /></div><div class="broll-shade"></div></div>
      <div id="open-flash" class="clip" data-start="0" data-duration="${r3(open.duration + 0.5)}" data-track-index="5" data-layout-allow-overflow><div class="broll-flash"></div><div class="broll-flash-core"></div></div>`
    : "";

  // Lower third: the name and handle once, early in the first chapter (long-form).
  const lt = plan.lowerThird;
  const rawCredentialItems = lt?.credential && Array.isArray(lt.items) ? lt.items : [];
  const grounded = (item, key) => (item.input?.kind === "cli" || item.input?.kind === "brand.identity") && creditValueGrounded(item, key);
  const credentialItems = rawCredentialItems.filter((item) => item.name && grounded(item, "name") && [item.placement?.x, item.placement?.y, item.placement?.w, item.placement?.h].every(Number.isFinite));
  const credentialMode = credentialItems.length > 0;
  const credentialHTML = credentialItems.map((item, i) => {
    const p = item.placement;
    const verified = creditVerifiedGrounded(item) ? `<span class="lt-verified" aria-label="Verified"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="m8 12 2.5 2.5L16 9"></path></svg></span>` : "";
    return `      <div id="credential-lower-third-${i}" class="credential-lower-third clip" style="--lt-x:${p.x}px;--lt-y:${p.y}px;--lt-w:${p.w}px;--lt-h:${p.h}px" data-start="${item.at}" data-duration="${item.duration}" data-track-index="3" data-layout-allow-overflow><div class="lt-plate"><div class="lt-rule"></div><div class="lt-copy"><div class="lt-name-row"><div class="lt-name">${esc(item.name)}</div>${verified}</div>${grounded(item, "credential") ? `<div class="lt-credential">${esc(item.credential)}</div>` : ""}${grounded(item, "organisation") ? `<div class="lt-organisation">${esc(item.organisation)}</div>` : ""}${grounded(item, "source") ? `<div class="lt-source">${esc(item.source)}</div>` : ""}</div></div></div>`;
  }).join("\n");
  const lowerHTML = credentialMode
    ? credentialHTML
    : lt && lt.name
    ? `      <div id="lower-third" class="clip" data-start="${lt.at}" data-duration="${lt.duration}" data-track-index="3" data-layout-allow-overflow><div class="lt-bar"></div><div class="lt-text"><div class="lt-name">${esc(lt.name)}</div>${lt.handle ? `<div class="lt-handle">${esc(lt.handle)}</div>` : ""}</div></div>`
    : "";

  // Climax words: a gold word stamps in big in the top third as it is said.
  const slamList = plan.slams || [];
  const slamFont = (t) => Math.round(Math.min(0.115 * H, (0.86 * W) / Math.max(3, t.length * 0.52)));
  const slamHTML = slamList
    .map((sl, i) => {
      const p = sl.popout?.src ? sl.popout : null;
      const at = !p && sl.place ? sl.place : null;
      const stage = p ? ` style="left:${r3((zone.left / W) * 100)}%;right:${r3(((W - Math.min(zone.right, zone.railX)) / W) * 100)}%;top:${p.placement.top}px;height:${Math.round(p.placement.fontSize * 1.05)}px"` : at ? ` style="left:${at.x}px;right:auto;top:${at.y}px;width:${at.w}px;height:${at.h}px"` : "";
      return `      <div id="slam-${i}" class="slam clip${p ? " slam-popout" : ""}${p?.placement?.fallback ? " slam-front" : ""}" data-start="${sl.t}" data-duration="${r3(sl.end - sl.t)}" data-track-index="3" data-layout-allow-overflow><div class="slam-stage"${stage}><div class="slam-word slam-t-${esc(s.slams?.style || "slam")}" style="font-size:${p?.placement.fontSize || (at ? Math.min(at.fontSize, slamFont(sl.text)) : slamFont(sl.text))}px">${esc(sl.text)}</div></div></div>`;
    })
    .join("\n");
  const popoutBgHTML = slamList
    .map((sl, i) => sl.popout?.src ? `      <div id="popout-bg-${i}" class="popout-bg clip" style="background:radial-gradient(ellipse 46% 31% at 50% 45%, ${hexA(c.accent, 0.48)} 0%, ${hexA(c.accent, 0)} 72%),linear-gradient(${hexA(c.bg, sl.popout.dim ?? 0.62)},${hexA(c.bg, sl.popout.dim ?? 0.62)})" data-start="${sl.t}" data-duration="${r3(sl.end - sl.t)}" data-track-index="1" data-layout-allow-overflow></div>` : "")
    .filter(Boolean)
    .join("\n");
  const popoutCutoutHTML = slamList
    .map((sl, i) => sl.popout?.src ? `      <div id="popout-cutout-wrap-${i}" class="cutout-wrap popout-cutout-wrap" data-layout-allow-overflow>${motionWrap(`<video id="popout-cutout-${i}" class="clip cutout-person popout-cutout-person" style="--cutout-outline:${r3(W * (sl.popout.outline ?? 0.004))}px" src="${esc(sl.popout.src)}" data-start="${sl.popout.start}" data-duration="${sl.popout.duration}" data-track-index="4" muted playsinline></video>`, `popout-cutout-${i}-`)}</div>` : "")
    .filter(Boolean)
    .join("\n");

  // Spoken icon pops: the plan already chose the word, timing and face-safe square; compose only draws it.
  // A 3D icon is a cut-out image (icon.image, copied into the project's assets) drawn without the disc.
  const iconList = (plan.icons || []).map((icon) => ({ ...icon, svg: icon.image ? "" : inlineIconSVG(icon.icon) })).filter((icon) => icon.svg || icon.image);
  const iconSkin = s.icons?.skin === "glass" ? "glass" : "disc";
  // Full-screen glow scenes: one to three 3D icons over a dark brand ground, the spoken words glowing under them.
  // Glow display elements (glow-scenes.mjs): full-screen scenes on the brand ground and overlays in the band.
  const sceneList = glow ? plan.glowScenes || [] : [];
  const overList = glow ? plan.glowOverlays || [] : [];
  const glowSceneHTML = [glowScenesHTML(sceneList, { W, H, esc }), glowOverlaysHTML(overList, { W, H, esc })].filter(Boolean).join("\n");
  const iconHTML = iconList
    .map((icon, i) => `      <div id="icon-${i}" class="icon-pop icon-${icon.image ? "3d" : iconSkin}${glow && icon.image ? ` icon-act${icon.action === "stack" ? " icon-act-stack" : ""}` : ""} clip" style="left:${icon.x}px;top:${icon.y}px;width:${icon.size}px;height:${icon.size}px" data-start="${icon.t}" data-duration="${r3(icon.end - icon.t)}" data-track-index="3" data-layout-allow-overflow aria-label="${esc(icon.word)}">${glow && icon.image ? glowIconExtras(icon, esc) : ""}<div class="icon-disc">${icon.image ? `<img src="${esc(icon.image)}" alt="">` : icon.svg}</div></div>`)
    .join("\n");

  // Graphic scenes: designed full-screen cards over the footage, under the captions.
  const gfxList = plan.graphics || [];
  const gfxSchema = plan.graphicsSchema ?? gfxList.schema ?? 1;
  const progressList = gfxList.filter((g) => g.type === "progress" && g.placement && !g.placement.skip);
  const cardList = gfxList.some((g) => g.type === "progress") ? gfxList.filter((g) => g.type !== "progress") : gfxList;
  const hasPersistent = cardList.some(isPersistentScene);
  // Cards behind the speaker: the person matte of the card's window, drawn over the card (no outline: it is the
  // same footage, only the head and body are lifted above the card).
  const behindCards = cardList.map((g, i) => ({ g, i })).filter(({ g }) => g.place?.slot === "behind" && g.cutout?.src);
  // Glow scenes behind the speaker: the same lift, his matte over the scene's glass panel.
  const behindScenes = sceneList.map((sc, i) => ({ sc, i })).filter(({ sc }) => sc.place?.slot === "behind" && sc.cutout?.src);
  const gfxCutoutHTML = [...behindScenes.map(({ sc, i }) => `      <div id="gs-cutout-wrap-${i}" class="cutout-wrap gfx-cutout-wrap" data-layout-allow-overflow>${motionWrap(`<video id="gs-cutout-${i}" class="clip cutout-person gfx-cutout-person" src="${esc(sc.cutout.src)}" data-start="${sc.cutout.start}" data-duration="${sc.cutout.duration}" data-track-index="4" muted playsinline></video>`, `gs-cutout-${i}-`)}</div>`)].join("\n") + (behindScenes.length && behindCards.length ? "\n" : "") + behindCards
    .map(({ g, i }) => `      <div id="gfx-cutout-wrap-${i}" class="cutout-wrap gfx-cutout-wrap" data-layout-allow-overflow>${motionWrap(`<video id="gfx-cutout-${i}" class="clip cutout-person gfx-cutout-person" src="${esc(g.cutout.src)}" data-start="${g.cutout.start}" data-duration="${g.cutout.duration}" data-track-index="4" muted playsinline></video>`, `gfx-cutout-${i}-`)}</div>`)
    .join("\n");
  // Looks (looks.mjs) restyle the overlay cards; the YouTube band layout keeps the glass cards.
  const gfxMode = s.graphics?.mode || "overlay";
  const faceSide = plan.framing?.side === "left" ? "right" : "left";
  const skinned = (g) => ({ ...(gfxMode === "overlay" ? g : { ...g, skin: "glass" }), faceSide });
  const timed = (g) => ((g.type === "list" || g.type === "steps") && g.items?.length && g.items.every((it) => Number.isFinite(it.at))) || (g.type === "ladder" && g.rungs?.length && g.rungs.every((it) => Number.isFinite(it.at)));
  const hasProof = cardList.some((g) => g.type === "message" && g.mode === "proof");
  // The element mix (beat-jobs.mjs): flip cards, varied entrances and word marks bring their own styles and runtime.
  const hasMix = cardList.some((g) => g.type === "flip" || g.enter || g.mark);
  const gfxHTML = cardList.map((g, i) => {
    const p = g.placement;
    const vars = isPersistentScene(g) && p ? ` style="--structure-x:${p.x}px;--structure-y:${p.y}px;--structure-w:${p.w}px;--structure-h:${p.h}px;--structure-font:${Math.max(40, Number(g.fontSize || s.brand?.typeScale?.md) || 40)}px"` : "";
    return `      <div id="gfx-${i}" class="gfx clip gfx-${g.type}${timed(g) ? " gfx-timed" : ""}${isPersistentScene(g) ? " gfx-persistent" : ""}${g.type === "message" && g.mode === "proof" ? " gfx-message-proof" : ""} skin-${skinned(g).skin || "glass"}"${vars} data-start="${g.start}" data-duration="${g.duration}" data-track-index="2">${sceneHTML(skinned(g), { schema: gfxSchema })}</div>`;
  }).join("\n");
  const progressRailHTML = progressList.map((g, i) => {
    const p = g.placement;
    return `      <div id="progress-${i}" class="progress clip ${p.orientation === "vertical" ? "vertical" : "horizontal"} skin-${g.skin || "glass"}" style="left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px" data-start="${g.start}" data-duration="${g.duration}" data-track-index="3" data-layout-allow-overflow>${progressHTML(g)}</div>`;
  }).join("\n");
  const skinsUsed = [...new Set(gfxList.map((g) => skinned(g).skin || "glass"))];
  const theme = THEMES[s.look] || null;
  // A preset on the brand looks also gets the quiet house pieces (phone labels, name tag) and the brand fonts for them.
  const brandQuiet = (s.graphics?.includeLooks || []).length > 0;
  const fontsForSkins = skinFonts([...skinsUsed, ...themeFontSkins(theme), ...(brandQuiet ? ["atelier"] : [])], { display: ownDisplay(s) });
  const signatureTokens = s.brand ? structuredClone(s.brand) : null;
  if (signatureTokens?.type?.display) signatureTokens.type.display.file = "assets/fonts/Anton-Regular.ttf";
  if (signatureTokens?.type?.body) signatureTokens.type.body.file = "assets/fonts/Inter.ttf";
  const signatureLayerHTML = s.signature?.enabled === false ? "" : signatureHTML(signatureTokens, { format: W > H ? "thumbnail" : "reel", width: W, height: H, captionTop: cap.position * H, headBox: plan.framing?.headBox });
  const signatureStyle = signatureLayerHTML ? signatureCSS(signatureTokens) : "";

  const audioHTML = audioTracksHTML(plan);

  const videoAudio = plan.audio?.replaceAudio || !plan.video.hasAudio ? " muted" : ' data-has-audio="true"';
  const footageMedia = `<video id="footage" src="${footage}" data-start="0" data-duration="${D}" data-track-index="0"${videoAudio} playsinline></video>`;
  // A tall recording on a wide canvas (a phone video into the YouTube 16:9 frame) is shown whole, centred, over a
  // blurred, darkened copy filling the sides. The cover crop showed the chest and cut off the head (2026-11-29).
  const tallFill = tallLayout;
  const fillHTML = tallFill ? `      <div id="tall-fill" aria-hidden="true"><video id="footage-fill" src="${footage}" data-start="0" data-duration="${D}" data-track-index="0" muted playsinline></video></div>\n` : "";
  const videoWrapHTML = `      <div id="video-wrap" data-layout-allow-overflow>\n        ${motionWrap(footageMedia)}\n      </div>`;
  // Split b-roll moves the whole footage (with its zoom wrap) into the bottom half; the whip slides all of it sideways.
  const splitWrapHTML = splitBroll ? `      <div id="footage-layout" data-layout-allow-overflow><div id="footage-position" data-layout-allow-overflow>\n${videoWrapHTML}\n      </div></div>` : videoWrapHTML;
  const videoLayerHTML = whip ? `      <div id="whip-wrap" data-layout-allow-overflow>\n${splitWrapHTML}\n      </div>` : splitWrapHTML;

  const runtimePlan = {
    duration: D,
    hook: !bold && plan.hook ? { start: plan.hook.start, duration: plan.hook.duration, style: hookStyle, font: hookFont, treat: hk.treat || "headline", ...(hk.side ? { side: true } : {}), ...(!hk.pro && Number.isFinite(plan.hook.headTop) && !behind && !hk.side ? { headTop: plan.hook.headTop, headBottom: plan.hook.headBottom ?? 1 } : {}) } : null,
    cta: plan.cta ? { start: plan.cta.start, duration: plan.cta.duration } : null,
    captions: captions.map((g) => ({ start: g.start, end: g.end, words: g.words.map((w) => [w.start, w.end]) })),
    activeWord: !!cap.activeWord,
    zooms: plan.stitchScenes ? [] : plan.zooms || [],
    broll: brollList.map((b, i) => {
      const layout = brollLayout(b);
      const camera = b.camera ?? b.pick?.camera;
      const stillMove = !b.video && (camera || (pro && b.stillSource === "codex"))
        ? camera === "detail-48mm"
          ? [{ scale: 1.015, x: 0 }, { scale: 1.03, x: 0, ease: "none" }]
          : [{ scale: 1.0, x: 0 }, { scale: 1.035, x: 6, ease: "none" }]
        : null;
      return { start: b.start, duration: b.duration, motion: b.video ? "none" : b.motion || "in", video: !!b.video, ...(stillMove ? { stillMove } : {}), ...(b.cutout?.src ? { cutout: i } : {}), ...(layout !== "full" ? { layout, ...(layout === "split" ? { footageY: b.split.footageY, seamY: b.split.seamY ?? Math.round(H / 2) } : {}) } : {}) };
    }),
    graphics: cardList.map((g) => ({ start: g.start, duration: g.duration, motion: numberMotion(g, { schema: gfxSchema }) || undefined, ...(timed(g) ? { type: g.type, items: (g.type === "ladder" ? g.rungs : g.items).map((it) => ({ at: it.at })) } : {}), ...(isPersistentScene(g) ? { persistent: true, duck: g.duck || [], enterEase: s.brand?.motion?.enterEase || "none", exitEase: s.brand?.motion?.exitEase || "none" } : {}), ...(Number.isFinite(g.pivotAt) ? { pivotAt: g.pivotAt, kind: g.kind || "versus", faceSide } : {}), ...(g.type === "message" && g.mode === "proof" ? { mode: "proof", items: g.items.map((it) => ({ at: it.at, from: it.from })), ...(g.outcome ? { outcome: { at: g.outcome.at } } : {}) } : {}), ...(Number.isFinite(g.headTop) ? { headTop: g.headTop } : {}), ...(g.place ? { place: g.place } : {}), ...(g.evidenceDuck?.length ? { evidenceDuck: g.evidenceDuck } : {}), ...(g.type === "flip" ? { type: "flip" } : {}), ...(g.enter ? { enter: g.enter } : {}), ...(g.mark ? { mark: g.mark } : {}) })),
    ...(cardList.some((g) => g.mark) ? { mixMarks: MIX_MARKS } : {}),
    graphicsSchema: Math.max(gfxSchema, hasProof ? 2 : 1),
    graphicsMode: s.graphics?.mode || "overlay",
    ...(cardList.some((g) => g.place) ? { captionTop: r3(cap.position - 0.6 * (cap.fontSizeFrac || 0.04)), placeFull: s.graphics?.placeFull === true } : {}),
    graphicsSide: plan.framing?.side || "right",
    graphicsText: c.text,
    graphicsAccent: c.accent,
    slams: slamList.map((sl, i) => ({ t: sl.t, end: sl.end, ...(sl.popout?.src ? { popout: { i, blur: sl.popout.blur ?? 10 } } : {}) })),
    zoomStyle: s.zooms?.pro ? "pro" : s.zooms?.style || "snap",
    focusPull,
    brollCut,
    coldOpen: open ? { duration: open.duration } : null,
    lowerThird: !credentialMode && lt && lt.name ? { at: lt.at, duration: lt.duration } : null,
    premise: premise ? {
      start: premise.start,
      duration: premise.duration,
      enter: premise.enter,
      enterEase: premise.enterEase,
      exitEase: premise.exitEase,
      slide: premise.slide,
      sections: premise.sections.map((section) => ({ at: section.at })),
      duck: premise.duck || [],
    } : null,
    ...(credentialMode ? {
      credentialLowerThird: credentialItems.map((item, i) => ({ i, at: item.at, duration: item.duration })),
      credentialMotion: { enterEase: s.brand?.motion?.enterEase || "power3.out", exitEase: s.brand?.motion?.exitEase || "power2.in" },
    } : {}),
    annotate: annotate || (glow && captions.some((g) => g.kind === "feat" && g.place && MARKERS[g.mark])),
    width: W,
    height: H,
    reveal,
    ...(sceneList.length || overList.length ? glowRuntime(sceneList, overList) : {}),
    ...(glow ? { glow, capKinds: captions.map((g) => (g.kind === "feat" && g.place ? "feat" : "sub")), capSwaps: captions.map((g) => g.kind === "feat" && g.place && g.variant === "swap" ? { wrong: g.words.findIndex((w) => w.wrong), right: g.words.findIndex((w) => w.right) } : null), glowLights: glowLightRuntime(plan), ...(behind && hookPlace?.depth ? { glowDepth: { bottom: hookPlace.bottom, size: hookPlace.size } } : {}) } : {}),
    ...(bold ? { bold: boldRuntime(plan, boldStyle) } : {}),
    capCut: cap.animation === "cut",
    capDim: dimFuture,
    hookPush: s.zooms?.pro || hk.pro ? false : s.hook?.push !== false,
    reframe: plan.reframe || [],
    fps: s.render?.fps || 30,
    base: plan.framing?.scale || 1,
    baseShift: Math.round((plan.framing?.shift || 0) * H),
    behind: behind ? { start: behind.start, duration: behind.duration } : null,
    ...(hasImpact || hasDrift ? { motion: { bumps, drift: drifts } } : {}),
    cutoutWraps: [
      ...(behind ? ["#cutout-wrap"] : []),
      ...brollList.map((b, i) => b.cutout?.src ? `#broll-cutout-wrap-${i}` : null).filter(Boolean),
      ...slamList.map((sl, i) => sl.popout?.src ? `#popout-cutout-wrap-${i}` : null).filter(Boolean),
      ...behindCards.map(({ i }) => `#gfx-cutout-wrap-${i}`),
      ...behindScenes.map(({ i }) => `#gs-cutout-wrap-${i}`),
    ],
    cutoutMedia: [
      ...(behind ? ["#cutout"] : []),
      ...brollList.map((b, i) => b.cutout?.src ? `#broll-cutout-${i}` : null).filter(Boolean),
      ...slamList.map((sl, i) => sl.popout?.src ? `#popout-cutout-${i}` : null).filter(Boolean),
      ...behindCards.map(({ i }) => `#gfx-cutout-${i}`),
      ...behindScenes.map(({ i }) => `#gs-cutout-${i}`),
    ],
  };
  const customStillMotion = runtimePlan.broll.some((b) => b.stillMove);
  const brollMoveDuration = customStillMotion ? "moveFor" : "b.duration * 0.92";
  if (iconList.length) runtimePlan.icons = iconList.map((icon) => ({ t: icon.t, end: icon.end, ...(glow && icon.image ? { action: glowIconAction(icon.action) } : {}) }));
  if (progressList.length) runtimePlan.progress = progressList.map((g) => ({ start: g.start, duration: g.duration, hookEnd: g.hookEnd, pulses: g.pulses || [] }));
  if (evidenceList.length) runtimePlan.evidence = evidenceList.map((item) => ({
    start: item.start,
    duration: item.duration,
    layout: item.layout,
    zoom: item.zoom || 1,
    x: item.x || 0,
    y: item.y || 0,
    ...item.motion,
  }));
  if (timeLabelList.length) runtimePlan.timeLabels = timeLabelList.map((item) => ({ at: item.at, duration: item.duration, enter: item.enter, enterEase: item.enterEase, exitEase: item.exitEase, slide: s.brand?.spacing?.sm || 0 }));
  const framing = plan.framing || { scale: 1, side: "right", face: null };
  const origin = framing.scale > 1 && framing.origin ? framing.origin : s.zooms.origin || "50% 40%";
  // Cards beside the speaker: the free third, vertically on the face.
  const fx = framing.face;
  // The box takes the empty third: from the frame edge to a fifth of a face width short of the face, never wider
  // than 30% of the frame (the podcast convention) and never under 22%.
  const room = fx ? (framing.side === "right" ? 1 - (fx.cx + fx.w / 2) : fx.cx - fx.w / 2) - 0.2 * fx.w - 0.04 : 0.3;
  const gw = Math.round(Math.max(0.22, Math.min(0.3, room)) * 100);
  const multi = !!framing.multi && fx;
  // A group: the card band sits centred above the heads (the free wall), never beside one of the people.
  const headTop = multi ? Math.min(...(framing.people || []).map((p) => p.cy - 0.75 * p.h)) : 1;
  const topOfHeads = multi ? (framing.origin ? parseFloat(framing.origin.split(" ")[1]) / 100 : 0.5) + (headTop - (parseFloat(framing.origin.split(" ")[1]) / 100 || 0.5)) * (framing.scale || 1) + (framing.shift || 0) : 1;
  const sideVars = multi
    ? `--gx: ${Math.round((100 - 36) / 2)}%; --gw: 36%; --gy: ${Math.round(Math.max(3, Math.min(8, topOfHeads * 100 - 30)))}%; --ly: 80%;`
    : fx
    ? `--gx: ${framing.side === "right" ? `${100 - 4 - gw}%` : "4%"}; --gw: ${gw}%; --gy: ${Math.round(Math.max(6, Math.min(50, (fx.cy - fx.h * 0.6) * 100)))}%; --ly: ${Math.round(Math.max(30, Math.min(80, (fx.cy + fx.h * 0.55) * 100)))}%;`
    : tallLayout
    // Cards on the blurred side, clear of the centre column the footage fills (it was at 56%, across the head).
    ? (() => { const right = 0.5 + (H * (plan.video.width / plan.video.height)) / W / 2; const gx = Math.round((right + 0.02) * 100); return `--gx: ${gx}%; --gw: ${Math.max(20, 100 - gx - 3)}%; --gy: 20%; --ly: 70%;`; })()
    : "--gx: 56%; --gw: 40%; --gy: 20%; --ly: 70%;";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${W}, height=${H}" />
    <title>${esc(plan.name)}</title>
    <script src="assets/vendor/gsap.min.js"></script>
    <style>
      @font-face { font-family: "Anton"; src: url("assets/fonts/Anton-Regular.ttf") format("truetype"); font-weight: 400; font-style: normal; font-display: block; }
      @font-face { font-family: "Inter"; src: url("assets/fonts/Inter.ttf") format("truetype"); font-weight: 100 900; font-style: normal; font-display: block; }
      ${fontsForSkins.css}
${needsBrandTokens ? tokensCSS(structureTokens) : ""}
      html, body { margin: 0; background: #000; }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; background: #000; }
${splitBroll ? "      #footage-layout, #footage-position { position: absolute; inset: 0; will-change: transform, clip-path; }\n" : ""}      #video-wrap { position: absolute; inset: 0; transform-origin: ${origin}; will-change: transform; }
${whip ? `      #whip-wrap { position: absolute; inset: 0; filter: url(#whip-foot-filter); will-change: transform, filter; }
${brollList.map((_, i) => `      #broll-${i} { filter: url(#whip-broll-filter-${i}); will-change: transform, filter; }`).join("\n")}
` : ""}${hasImpact || hasDrift ? `      .motion-inner { position: absolute; inset: 0; transform-origin: ${origin}; will-change: transform; }\n` : ""}      #cutout-wrap { position: absolute; inset: 0; transform-origin: ${origin}; will-change: transform; pointer-events: none; }${behind?.under ? "\n      #cutout-wrap { z-index: 1; } #hook { z-index: 2; }" : ""}
      #cutout { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .cutout-wrap { position: absolute; inset: 0; transform-origin: ${origin}; will-change: transform; pointer-events: none; }
      .cutout-person { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .broll-cutout-person { filter: drop-shadow(var(--cutout-outline) 0 0 ${c.text}) drop-shadow(calc(-1 * var(--cutout-outline)) 0 0 ${c.text}) drop-shadow(0 var(--cutout-outline) 0 ${c.text}) drop-shadow(0 calc(-1 * var(--cutout-outline)) 0 ${c.text}) drop-shadow(0 ${Math.round(H * 0.009)}px ${Math.round(H * 0.014)}px ${hexA(c.stroke, 0.68)}); }
      .popout-cutout-person { opacity: 0; filter: drop-shadow(var(--cutout-outline) 0 0 ${c.text}) drop-shadow(calc(-1 * var(--cutout-outline)) 0 0 ${c.text}) drop-shadow(0 var(--cutout-outline) 0 ${c.text}) drop-shadow(0 calc(-1 * var(--cutout-outline)) 0 ${c.text}) drop-shadow(0 0 ${Math.round(H * 0.026)}px ${hexA(c.accent, 0.52)}); }
      #root { ${sideVars} }
      #footage { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
${tallFill ? `      #tall-fill { position: absolute; inset: 0; overflow: hidden; background: #0B0B0D; }
      #footage-fill { position: absolute; left: -8%; top: -8%; width: 116%; height: 116%; object-fit: cover; filter: blur(${Math.round(H * 0.04)}px) brightness(0.5) saturate(1.1); }
      #footage { object-fit: contain; }
` : ""}      /* Creator punch-in: the frame edges defocus for a beat while the camera moves (the centre stays sharp). */
      #defocus { position: absolute; inset: 0; opacity: 0; pointer-events: none; backdrop-filter: blur(7px); -webkit-backdrop-filter: blur(7px); -webkit-mask-image: radial-gradient(ellipse 62% 58% at 50% 45%, transparent 58%, rgba(0,0,0,0.85) 92%); mask-image: radial-gradient(ellipse 62% 58% at 50% 45%, transparent 58%, rgba(0,0,0,0.85) 92%); }
      .broll { position: absolute; inset: 0; overflow: hidden; opacity: 0; background: #000; }
      /* Finish: HyperFrames grades the still (muted editorial, vignette, film grain); the bottom keeps a scrim for the captions. */
      .broll-move { position: absolute; inset: 0; transform-origin: 50% 50%; will-change: transform; }
      .broll img, .broll video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      .broll-shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,0) 55%, rgba(0,0,0,0.45) 100%); }${sharedBroll ? `
      .broll-window { inset: auto; box-sizing: border-box; border: ${Math.max(1, Math.round(W / 720))}px solid ${c.text}; border-radius: var(--broll-radius); background: ${c.bg || "#000"}; box-shadow: 0 ${Math.round(H * 0.012)}px ${Math.round(H * 0.03)}px rgba(0,0,0,0.34); }
      .broll-window .broll-move, .broll-window .broll-shade { border-radius: calc(var(--broll-radius) - 2px); }
      .broll-split { inset: 0 0 auto 0; height: 50%; }
      .split-divider { position: absolute; left: 0; right: 0; bottom: 0; height: ${Math.max(2, Math.round(H * 0.002))}px; background: ${c.accent}; box-shadow: 0 1px 5px rgba(0,0,0,0.36); }` : ""}
      .broll-flash { position: absolute; inset: -12%; opacity: 0; background: rgb(255,253,250); pointer-events: none; }
      #open-flash { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
      .broll-flash-core { position: absolute; inset: -18%; opacity: 0; background: radial-gradient(ellipse 68% 92% at 37% 47%, rgb(255,255,255) 0%, rgba(255,255,255,0.98) 20%, rgba(255,253,250,0.86) 45%, rgba(255,174,105,0.32) 67%, rgba(255,174,105,0) 100%); }
      .popout-bg { position: absolute; inset: 0; opacity: 0; pointer-events: none; backdrop-filter: blur(0); -webkit-backdrop-filter: blur(0); }
      #lower-third { position: absolute; left: 5%; top: 80%; display: flex; align-items: stretch; gap: ${Math.round(H * 0.012)}px; opacity: 0; pointer-events: none; }
      .lt-bar { width: ${Math.round(H * 0.008)}px; background: ${c.accent}; border-radius: ${Math.round(H * 0.004)}px; transform-origin: 50% 100%; }
      .lt-text { display: flex; flex-direction: column; justify-content: center; gap: ${Math.round(H * 0.004)}px; padding: ${Math.round(H * 0.008)}px 0; font-family: "Inter", sans-serif; color: ${c.text}; text-shadow: 0 0.06em 0.4em rgba(0,0,0,0.6); }
      .lt-name { font-size: ${Math.round(H * 0.04)}px; font-weight: 850; letter-spacing: -0.01em; line-height: 1; }
      .lt-handle { font-size: ${Math.round(H * 0.022)}px; font-weight: 600; color: ${c.accent}; letter-spacing: 0.04em; }
${credentialMode ? `${tokensCSS(s.brand)}
      .credential-lower-third { position: absolute; left: var(--lt-x); top: var(--lt-y); width: var(--lt-w); min-height: var(--lt-h); opacity: 0; overflow: hidden; pointer-events: none; }
      .credential-lower-third .lt-plate { width: 100%; min-height: var(--lt-h); display: grid; grid-template-columns: var(--space-xs) 1fr; gap: var(--space-md); box-sizing: border-box; padding: var(--space-md); overflow: hidden; color: var(--brand-ink); background: var(--brand-surface); border: calc(var(--space-xs) / 4) solid var(--brand-stroke); border-radius: var(--brand-radius-md); }
      .credential-lower-third .lt-rule { width: var(--space-xs); height: 100%; background: var(--brand-accent); border-radius: var(--brand-radius-sm); transform-origin: 50% 100%; }
      .credential-lower-third .lt-copy { min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: var(--space-xs); font-family: var(--brand-body-font); font-weight: var(--brand-body-weight); line-height: var(--brand-body-line-height); }
      .credential-lower-third .lt-name-row { display: flex; align-items: center; gap: var(--space-sm); }
      .credential-lower-third .lt-name { overflow: hidden; font-family: var(--brand-display-font); font-weight: var(--brand-display-weight); font-size: var(--type-lg); line-height: var(--brand-display-line-height); letter-spacing: var(--brand-display-tracking); text-transform: var(--brand-display-case); text-overflow: ellipsis; white-space: nowrap; }
      .credential-lower-third .lt-credential { font-size: calc(var(--type-sm) + var(--space-xs) / 2); line-height: var(--brand-body-line-height); }
      .credential-lower-third .lt-organisation, .credential-lower-third .lt-source { font-size: var(--type-xs); line-height: var(--brand-body-line-height); color: var(--brand-muted); }
      .credential-lower-third .lt-source { padding-top: var(--space-xs); border-top: calc(var(--space-xs) / 4) solid var(--brand-stroke); }
      .credential-lower-third .lt-verified { flex: 0 0 var(--type-sm); width: var(--type-sm); height: var(--type-sm); color: var(--brand-accent); }
      .credential-lower-third .lt-verified svg { width: 100%; height: 100%; fill: var(--brand-surface); stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
` : ""}      .slam { position: absolute; inset: 0; opacity: 0; pointer-events: none; }${slamList.some((sl) => sl.popout?.src && sl.popout.placement?.fallback) ? `
      /* No spot kept the word readable behind the head (a cap or hair reaches higher than the face says): in front. */
      .slam-front { z-index: 2; }` : ""}
      .slam-stage { position: absolute; left: 5%; right: 5%; top: 4%; height: 18%; display: grid; place-items: center; }
      .slam-word { font-family: "Anton", sans-serif; font-weight: 400; line-height: 0.95; letter-spacing: 0.01em; text-transform: uppercase; color: ${s.slams?.color === "ink" ? c.text : c.accent}; white-space: nowrap; text-align: center; transform-origin: 50% 50%; -webkit-text-stroke: 0.016em ${c.stroke}; paint-order: stroke fill; text-shadow: 0 0.04em 0 rgba(0,0,0,0.6), 0 0.1em 0.45em rgba(0,0,0,0.6); will-change: transform, opacity; }
${iconList.length ? `      .icon-pop { position: absolute; opacity: 0; pointer-events: none; }
      .icon-disc { width: 100%; height: 100%; border-radius: 50%; display: grid; place-items: center; box-sizing: border-box; transform-origin: 50% 50%; will-change: transform, opacity; }
      .icon-disc svg { width: 55%; height: 55%; overflow: visible; }
      .icon-disc { color: ${iconSkin === "glass" ? c.accent : c.bg}; background: ${iconSkin === "glass" ? hexA(c.bg || "#0B0B0D", 0.7) : c.accent}; ${iconSkin === "glass" ? `border: 1.5px solid ${c.text};` : ""} }
` : ""}      .cap .w { position: relative; }
      .an { position: absolute; opacity: 0; overflow: visible; pointer-events: none; }
      .an path { fill: none; stroke: ${c.accent}; stroke-width: ${Math.max(3, Math.round(capFont * 0.085))}px; stroke-linecap: round; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
      .an-underline { left: -3%; width: 106%; bottom: -0.2em; height: 0.24em; }
      .an-circle { left: -14%; width: 128%; top: -22%; height: 144%; }${cap.marker === "arrow" || (glow && captions.some((g) => g.kind === "feat" && g.mark === "arrow")) ? "\n      .an-arrow { left: -0.95em; top: 50%; width: 0.85em; height: 0.85em; }" : ""}
${cardList.length ? graphicsCSS({ W, H, colors: c, mode: s.graphics?.mode || "overlay", captionTop: cap.position * H, persistent: hasPersistent, placed: cardList.some((g) => g.place) }) + skinsCSS({ H, colors: c, skins: skinsUsed }) + (hasProof ? proofMessageCSS({ W, H, colors: c, captionTop: cap.position * H }) : "") + (hasMix ? mixCSS({ H, colors: c }) : "") : ""}${progressList.length ? progressCSS({ H, colors: c }) : ""}${evidenceTokens ? evidenceCSS(evidenceTokens) : ""}
${premise ? `      #premise-strip {
        position: absolute; left: ${premise.box.x}px; top: ${premise.box.y}px; width: ${premise.box.w}px; height: ${premise.box.h}px;
        display: flex; flex-direction: column; justify-content: center; gap: ${premise.gap}px; box-sizing: border-box;
        padding: ${premise.pad}px var(--space-md); overflow: hidden; opacity: 0; pointer-events: none;
        color: var(--brand-ink); background: var(--brand-surface);
        border-top: ${premise.rule}px solid var(--brand-${premise.ruleColor.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}); border-radius: ${premise.shape === "pill" ? "var(--brand-radius-pill)" : "var(--brand-radius-md)"};
      }
      #premise-copy { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: clip; font-family: var(--brand-display-font); font-size: ${premise.fontSize}px; font-weight: var(--brand-display-weight); line-height: var(--brand-display-line-height); letter-spacing: var(--brand-display-tracking); text-transform: var(--brand-display-case); text-align: center; }
      #premise-sections { position: relative; min-height: calc(${premise.sectionFontSize}px * var(--brand-body-line-height)); overflow: hidden; }
      .premise-section { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; opacity: 0; white-space: nowrap; overflow: hidden; text-overflow: clip; font-family: var(--brand-body-font); font-size: ${premise.sectionFontSize}px; font-weight: var(--brand-body-weight); line-height: var(--brand-body-line-height); letter-spacing: var(--brand-body-tracking); text-transform: var(--brand-body-case); color: var(--brand-accent); }
${premiseHasIcons ? `      .premise-section-icon { flex: 0 0 ${premise.sectionFontSize}px; width: ${premise.sectionFontSize}px; height: ${premise.sectionFontSize}px; margin-right: var(--space-sm); color: var(--brand-accent); }
      .premise-section-icon svg { width: 100%; height: 100%; }
` : ""}` : ""}${timeLabelList.length ? `      .time-label { position: absolute; left: ${timeLabelList[0].box.x}px; top: ${timeLabelList[0].box.y}px; width: ${timeLabelList[0].box.w}px; min-height: ${timeLabelList[0].box.h}px; display: flex; align-items: center; gap: var(--space-sm); box-sizing: border-box; padding: ${timeLabelList[0].padY}px ${timeLabelList[0].padX}px; overflow: hidden; opacity: 0; color: var(--brand-ink); background: var(--brand-surface); border: calc(var(--space-xs) / 4) solid var(--brand-stroke); border-radius: ${timeLabelList[0].radius}; font-family: var(--brand-body-font); font-size: ${timeLabelList[0].fontSize}px; font-weight: var(--brand-body-weight); line-height: var(--brand-body-line-height); white-space: nowrap; pointer-events: none; }
      .time-label-icon { flex: 0 0 ${timeLabelList[0].fontSize}px; width: ${timeLabelList[0].fontSize}px; height: ${timeLabelList[0].fontSize}px; color: var(--brand-accent); }
      .time-label-icon svg { width: 100%; height: 100%; }
` : ""}
      #captions { position: absolute; inset: 0; pointer-events: none; }
      .cap {
        position: absolute; left: ${r3(capLeft * 100)}%; right: ${r3(capRight * 100)}%; top: ${r3(cap.position * 100)}%;
        margin-top: -0.6em; display: flex; justify-content: center; opacity: 0;
      }
      .cap-line {
        display: inline-flex; flex-wrap: wrap; justify-content: center; gap: 0.02em 0.26em; max-width: 100%;
        font-family: "Anton", sans-serif; font-weight: 400; line-height: 1.08; letter-spacing: 0.012em;
        text-transform: ${cap.uppercase ? "uppercase" : "none"}; color: ${c.text}; text-align: center;
        -webkit-text-stroke: ${stroke}px ${c.stroke}; paint-order: stroke fill; text-shadow: ${cap.shadow};
        transform-origin: 50% 50%;
      }
      .cap .w { display: inline-block; transform-origin: 50% 50%; }
      .cap .w.k { ${colorKeywords ? `color: ${c.accent};` : "color: inherit; font-weight: 950; font-size: 1.06em;"} }
${reveal ? `      .cap-line { font-family: "Inter", sans-serif; font-weight: 850; line-height: 1.04; letter-spacing: -0.01em; -webkit-text-stroke: 0; text-shadow: 0 0.04em 0.28em rgba(0,0,0,0.6), 0 0 0.8em rgba(0,0,0,0.3); gap: 0.02em 0.24em; max-width: 86%; }
${dimFuture ? "      .cap .w { opacity: 0.38; }" : ""}` : ""}${cap.quiet ? `
      .cap-line { font-family: "Inter", sans-serif; font-weight: 600; line-height: 1.2; letter-spacing: 0; -webkit-text-stroke: 0; text-shadow: ${QUIET_SHADOWS[cap.quietShadow] || QUIET_SHADOWS.soft}; gap: 0.06em 0.26em; }
      .cap .w.k { ${colorKeywords ? `color: #111111; background: ${c.accent}; padding: 0 0.16em; border-radius: 0.14em; text-shadow: none;` : "color: inherit; background: none; padding: 0; border-radius: 0; font-weight: 950; font-size: 1.06em;"} }${cap.serif ? `
      .cap-line { font-family: "Look Serif", "Anton", serif; font-weight: 500; line-height: 1.14; letter-spacing: 0; }
      .cap .w.k { font-weight: 500; }` : ""}${cap.plate ? `
      /* VSL subtitles on a soft dark plate: readable over a white shirt, bare arms or a light wall (Greg, 2026-11-10). */
      .cap-line { background: ${hexA(c.bg || "#0B0B0D", cap.plate === true ? 0.62 : Number(cap.plate))}; padding: 0.1em 0.5em 0.16em; border-radius: 0.3em; text-shadow: 0 0.03em 0.1em rgba(0,0,0,0.45); }` : ""}` : ""}${glow ? `
      .cap-line { font-family: "Inter", sans-serif; font-weight: 760; line-height: 1.08; letter-spacing: 0.012em; -webkit-text-stroke: 0; gap: 0.04em 0.26em; text-shadow: 0 0 0.12em rgba(255,255,255,0.5), 0 0 0.45em rgba(255,255,255,0.2), 0 0.05em 0.3em rgba(0,0,0,0.7); }
      .cap.cap-feat { right: auto; margin-top: 0; justify-content: flex-start; }
      .cap.cap-feat .cap-line { justify-content: flex-start; text-align: left; }
      .cap.cap-feat .w { opacity: 0; }
      .cap.cap-run .cap-line { text-shadow: 0 0 0.1em rgba(255,255,255,0.35), 0 0.04em 0.12em rgba(0,0,0,0.9), 0 0 0.5em rgba(0,0,0,0.6); }
      .cap .br { flex-basis: 100%; height: 0; }
      .cap .w.k { color: ${c.accent}; font-weight: 760; font-size: 1em; text-shadow: 0 0 0.14em ${hexA(c.accent, 0.7)}, 0 0 0.5em ${hexA(c.accent, 0.32)}, 0 0.05em 0.3em rgba(0,0,0,0.7); }
      .cap.cap-hero .cap-line, .cap.cap-swap .cap-line { display: flex; flex-direction: column; flex-wrap: nowrap; gap: 0.04em; }
      .cap-row { display: flex; flex-wrap: nowrap; gap: 0.26em; white-space: nowrap; }
      .cap.cap-hero .w.hero { font-size: var(--hero-size); }
      .cap .w.wrong { position: relative; }
      .swap-strike { position: absolute; left: 0; right: 0; top: 50%; height: 0.08em; margin-top: -0.04em; border-radius: 0.04em; background: ${c.accent}; box-shadow: 0 0 0.12em ${hexA(c.accent, 0.7)}; transform: scaleX(0); transform-origin: 0 50%; }
      .cap.cap-sub { top: ${r3((cap.subPosition || 0.79) * 100)}%; }
      .cap.cap-sub .cap-line { font-weight: 560; text-transform: none; letter-spacing: 0; line-height: 1.2; text-shadow: 0 0.04em 0.16em rgba(0,0,0,0.85), 0 0 0.6em rgba(0,0,0,0.45); background: ${hexA(c.bg || "#0B0B0D", 0.5)}; padding: 0.1em 0.5em 0.14em; border-radius: 0.6em; }
      .cap.cap-sub .w.k { color: inherit; text-shadow: inherit; }
      #hook.hook-glow #hook-scrim, #hook.hook-glow #hook-bar { display: none; }
      #hook.hook-glow #hook-block { right: auto; text-align: left; ${hookPlace ? `left: ${hookPlace.x}px; top: ${hookPlace.y}px; width: ${hookPlace.w}px; font-size: ${hookPlace.size}px;` : ""} }
      #hook.hook-glow #hook-lines { font-family: "Inter", sans-serif; font-weight: 760; font-size: 1em; line-height: 1.08; letter-spacing: 0.012em; text-transform: uppercase; color: ${c.text}; -webkit-text-stroke: 0; text-wrap: wrap; text-shadow: 0 0 0.12em rgba(255,255,255,0.5), 0 0 0.45em rgba(255,255,255,0.2), 0 0.05em 0.3em rgba(0,0,0,0.7); }
      #hook.hook-glow #hook-lines { word-spacing: 0.14em; }
      #hook.hook-glow #hook-lines .hw { margin: 0; }
      #hook.hook-glow #hook-lines .hw.k { color: ${c.accent}; font-size: 1em; text-shadow: 0 0 0.14em ${hexA(c.accent, 0.7)}, 0 0 0.5em ${hexA(c.accent, 0.32)}, 0 0.05em 0.3em rgba(0,0,0,0.7); }
      #hook.hook-glow-depth #hook-lines { font-family: "Anton", sans-serif; font-weight: 400; line-height: 1; white-space: nowrap; }
      #hook.hook-glow-depth #hook-block { text-align: center; }
${glowLightCSS()}` : ""}${iconList.some((icon) => icon.image) ? `
      .icon-3d .icon-disc { background: none; border: 0; border-radius: 0; }
      .icon-3d .icon-disc img { width: 100%; height: 100%; object-fit: contain; filter: drop-shadow(0 0.6em 1.2em rgba(0,0,0,0.55)) drop-shadow(0 0 1.4em ${hexA(c.accent, 0.25)}); }` : ""}${glow && iconList.some((icon) => icon.image) ? glowIconsCSS(c.accent) : ""}${sceneList.length || overList.length ? glowScenesCSS({ W, H, c }) : ""}${sceneList.some(isInsetScene) ? glowInsetCSS({ H, c }) : ""}
      #hook {
        position: absolute; inset: 0; display: flex; align-items: flex-start; justify-content: center;
        padding: ${Math.max(0, Math.round(hk.position * H - hookFont * 1.2))}px 7% 0; box-sizing: border-box;
        font-family: "Anton", sans-serif; font-weight: 400; font-size: ${hookFont}px; line-height: 1.05; letter-spacing: 0.01em;
        text-transform: ${hk.uppercase === false ? "none" : "uppercase"}; color: ${hookColor}; text-align: center;
        -webkit-text-stroke: ${hookStroke}px ${c.stroke}; paint-order: stroke fill; text-shadow: ${hk.shadow || cap.shadow};
      }
      #hook-block { position: absolute; left: ${r3(hookM * 100)}%; right: ${r3(hookM * 100)}%; top: ${Math.round(hk.position * H)}px; text-align: center; }
      #hook-scrim { position: absolute; inset: -38% -8%; background: radial-gradient(ellipse at 50% 50%, rgba(0,0,0,0.66) 0%, rgba(0,0,0,0.44) 46%, rgba(0,0,0,0) 74%); }
      #hook-lines { position: relative; font-size: 1.08em; line-height: 1.0; text-wrap: balance; -webkit-text-stroke: ${r3(hookStroke * 0.45)}px ${c.stroke}; text-shadow: 0 0.035em 0 rgba(0,0,0,0.55), 0 0.08em 0.45em rgba(0,0,0,0.6); color: ${c.text}; }
      #hook-lines .hw { display: inline-block; margin: 0 0.04em; }
      #hook-lines .hw.k { color: ${c.accent}; font-size: 1.14em; }
      #hook-bar { position: relative; margin: 0.28em auto 0; width: 22%; height: ${Math.max(8, Math.round(hookFont * 0.1))}px; background: ${c.accent}; border-radius: ${Math.max(3, Math.round(hookFont * 0.035))}px; box-shadow: 0 0.1em 0.4em rgba(0,0,0,0.5); transform-origin: 50% 50%; }
      #hook-text { display: inline-flex; align-items: center; justify-content: center; min-height: 2.4em; max-width: 100%; transform-origin: 50% 50%; ${hookBox} }
      #cta {
        position: absolute; inset: 0; display: flex; align-items: flex-start; justify-content: center;
        padding: ${Math.max(0, Math.round((plan.cta?.position ?? ct.position ?? 0.62) * H - ctaFont * 0.9))}px ${r3(ctaM * 100)}% 0; box-sizing: border-box;
        font-family: "Anton", sans-serif; font-weight: 400; font-size: ${ctaFont}px; line-height: 1.1; letter-spacing: 0.03em;
        text-transform: ${ct.uppercase === false ? "none" : "uppercase"}; text-align: center;
      }
      #cta-text { display: inline-block; max-width: 100%; transform-origin: 50% 50%; ${ctaLook} }
      .hook-cursor { display: inline-block; width: 0.5em; height: 0.9em; margin-left: 0.14em; vertical-align: -0.1em; background: ${c.accent}; }${themeCSS({ H, colors: c, theme })}${hk.plaque === true ? `
      #hook.hook-plaque #hook-block { ${hk.side ? `left: ${r3(hk.side.left * 100)}%; right: ${r3(hk.side.right * 100)}%; text-align: left;` : `left: ${r3(Math.max(0.07, hookM) * 100)}%; right: ${r3(Math.max(0.07, hookM) * 100)}%; text-align: center;`} }
      #hook.hook-plaque #hook-scrim, #hook.hook-plaque #hook-bar { display: none; }
      #hook.hook-plaque #hook-lines { display: inline-block; box-sizing: border-box; max-width: 100%; padding: 0.24em 0.38em 0.2em; color: ${c.text}; background: ${c.bg}; background-image: none; border: 0; border-left: ${Math.max(1, Math.round(6 * H / 1920))}px solid ${c.accent}; border-radius: 0.14em; box-shadow: none; transform: none; font-family: "Anton", sans-serif; font-style: normal; font-weight: 400; font-size: 1em; line-height: 1.05; letter-spacing: 0.01em; text-transform: ${hk.uppercase === false ? "none" : "uppercase"}; -webkit-text-stroke: 0; paint-order: normal; text-shadow: none; }
      #hook.hook-plaque #hook-lines::before, #hook.hook-plaque #hook-lines::after { display: none; }
      #hook.hook-plaque #hook-lines .hw, #hook.hook-plaque #hook-lines .hw.k { color: ${c.text}; background: none; transform: none; font-style: normal; font-size: 1em; text-decoration: none; text-shadow: none; }
      #hook.hook-plaque #hook-lines .hw.k { color: ${c.accent}; }
` : ""}${brandQuiet ? brandQuietCSS({ H, colors: c }) : ""}${signatureStyle}${bold ? boldCSS(boldStyle, plan) : ""}${pro ? proCSS({ types: new Set(proGraphics.map((o) => o.type)) }) : ""}${cap.pro || hk.pro ? proTextCSS({ height: H, captions: cap.pro, hook: hk.pro, ...(Number.isFinite(s.hook.proPosition) ? { hookTop: Math.round(s.hook.proPosition * 1920) } : {}) }) : ""}
    </style>
  </head>
  <body>
    <div id="root"${bold ? ' class="bold-root"' : ""} data-composition-id="reel" data-start="0" data-width="${W}" data-height="${H}" data-duration="${D}" data-fps="${s.render?.fps || 30}"${deliveryFxAttr(plan)}>
${whipFiltersHTML}${fillHTML}${videoLayerHTML}
${runtimePlan.zoomStyle === "camera" && (runtimePlan.zooms.length || (plan.stitchScenes && (plan.zooms || []).some((z) => !z.stitch))) ? `      <div id="defocus"></div>` : ""}
${openHTML}
${brollHTML}${plan.opener ? `\n${proofOpenerHTML(plan.opener, openerBox(plan, H))}` : ""}${signatureLayerHTML ? `
      ${signatureLayerHTML}` : ""}
${popoutBgHTML}
${lowerHTML}
${gfxHTML}${progressRailHTML ? `\n${progressRailHTML}` : ""}${evidenceMarkup ? `\n${evidenceMarkup}` : ""}
${premiseHTML}${timeLabelsHTML ? `\n${timeLabelsHTML}` : ""}
${slamHTML}${iconHTML ? `\n${iconHTML}` : ""}${glowSceneHTML ? `\n${glowSceneHTML}` : ""}
${hookHTML}${proHTML ? `\n${proHTML}` : ""}
${cutoutHTML}
${brollCutoutHTML}
${popoutCutoutHTML}${gfxCutoutHTML ? `\n${gfxCutoutHTML}` : ""}
      <div id="captions" data-layout-allow-caption-zone data-layout-allow-overflow>
${capsHTML}
      </div>${bold ? `\n${boldHTML(plan, { settings: boldStyle })}` : ""}
${ctaHTML}
${audioHTML}
    </div>
    <script>
      const PLAN = ${JSON.stringify(runtimePlan)};
      (function () {
        const tl = gsap.timeline({ paused: true });
        // Every footage move is mirrored on every person cutout, so hook, slam and b-roll mattes stay registered.
        const WRAP = PLAN.cutoutWraps.length ? ["#video-wrap", ...PLAN.cutoutWraps] : "#video-wrap";
        const FOOT = PLAN.cutoutMedia.length ? ["#footage", ...PLAN.cutoutMedia] : "#footage";
        // The hook never covers the head: with hook.headTop (the head top at the opening push-in) the real hook text is
        // measured and the whole hook moves up until it ends 1.5% of the frame above the head, never above the 7% top
        // bar; only if it still does not fit does it shrink toward its top (to 60% at most). Without a measurement the
        // hook is left as placed.
${hk.side ? `        // A plaque beside the head wraps inside its column, and a wrapped box keeps the column's full width; shrink it
        // to its longest line so no empty strip trails the text.
        if (PLAN.hook && PLAN.hook.side) {
          const box = document.getElementById("hook-lines");
          const ws = box ? [...box.querySelectorAll(".hw")] : [];
          if (ws.length) {
            const b = box.getBoundingClientRect();
            const right = Math.max(...ws.map((w) => w.getBoundingClientRect().right));
            const rh = document.getElementById("root").getBoundingClientRect().height, k = rh ? rh / PLAN.height : 1;
            box.style.width = Math.ceil((right - b.left) / k + (parseFloat(getComputedStyle(box).paddingRight) || 0) + 2) + "px";
          }
        }
` : ""}${glow ? GLOW_DEPTH_JS : ""}        if (PLAN.hook && Number.isFinite(PLAN.hook.headTop)) {
          const hookEl = document.getElementById("hook");
          const root = document.getElementById("root").getBoundingClientRect();
          const k = root.height ? root.height / PLAN.height : 1;
          let top = Infinity, bottom = -Infinity;
          hookEl.querySelectorAll("*").forEach((n) => {
            if (n.id === "hook-scrim" || n.closest("#hook-scrim")) return;
            const r = n.getBoundingClientRect();
            if (r.width && r.height) { top = Math.min(top, (r.top - root.top) / k); bottom = Math.max(bottom, (r.bottom - root.top) / k); }
          });
          const limit = PLAN.hook.headTop * PLAN.height - PLAN.height * 0.015;
          // A hook placed under the chin (wide shots) is already clear of the head; only an overlap moves it.
          const overlaps = top < (PLAN.hook.headBottom ?? 1) * PLAN.height;
          if (Number.isFinite(bottom) && overlaps && bottom > limit && bottom > top) {
            const bar = PLAN.height * 0.07, height = bottom - top;
            const y = Math.max(bar - top, limit - bottom);
            const scale = top + y + height > limit ? Math.max(0.6, (limit - top - y) / height) : 1;
            gsap.set(hookEl, { scale, y, transformOrigin: "50% " + Math.round(top) + "px" });
          }
        }
        ${hk.pro ? `if (PLAN.hook && PLAN.hook.style === "pro") {
          tl.set("#pro-title", { opacity: 1 }, 0);
          tl.set("#pro-title", { opacity: 0 }, PLAN.hook.duration);
        } else ` : ""}if (PLAN.hook && PLAN.hook.style === "headline") {
          const h = PLAN.hook;
          const words = document.querySelectorAll("#hook-lines .hw");
          const step = 0.06;
          // Frame 0 carries the whole hook at full strength (reels that spread show text by frame 4); the words
          // settle from a slight lift, the gold phrase pulses once and the rule draws in under it.
          const t0 = h.start;
          const done = t0 + 0.3 + step * words.length;
          tl.set("#hook-scrim", { opacity: 1 }, h.start);
          tl.fromTo(words, { opacity: 1, y: ${glow ? "PLAN.glowDepth ? -h.font * 0.06 : h.font * 0.12" : "h.font * 0.12"} }, { opacity: 1, y: 0, duration: 0.3, ease: "power3.out", stagger: step * 0.5 }, t0);
          ${glow ? "if (!PLAN.glow) " : ""}tl.fromTo("#hook-lines .hw.k", { scale: 1 }, { scale: 1.09, duration: 0.13, ease: "power2.out", yoyo: true, repeat: 1 }, done - 0.05);
          tl.fromTo("#hook-bar", { scaleX: 0 }, { scaleX: 1, duration: 0.36, ease: "power3.inOut" }, h.start + 0.08);
          // The look's treatment: never hides a word on frame 0 (it is the cover).
          if (h.treat === "stamp") tl.fromTo("#hook-lines", { scale: 1.06 }, { scale: 1, duration: 0.26, ease: "back.out(1.6)" }, t0);
          const cursor = document.querySelector(".hook-cursor");
          if (cursor) for (let k = 0; k * 0.5 < h.duration; k++) tl.set(cursor, { opacity: k % 2 ? 0 : 1 }, t0 + k * 0.5);
          tl.to("#hook-block", { opacity: 0, y: -h.font * 0.3, duration: 0.24, ease: "power2.in" }, h.start + h.duration - 0.28);
        } else if (PLAN.hook) {
          const h = PLAN.hook;
          tl.fromTo("#hook-text", { opacity: 0, scale: 0.7, y: 30 }, { opacity: 1, scale: 1, y: 0, duration: 0.35, ease: "back.out(1.7)" }, h.start + 0.04);
          tl.to("#hook-text", { opacity: 0, scale: 0.96, duration: 0.2, ease: "power2.in" }, h.start + h.duration - 0.24);
        }
        if (PLAN.cta) {
          const k = PLAN.cta;
          tl.fromTo("#cta-text", { opacity: 0, scale: 0.6, y: 24 }, { opacity: 1, scale: 1, y: 0, duration: 0.32, ease: "back.out(2.2)" }, k.start + 0.02);
          tl.to("#cta-text", { scale: 1.06, duration: 0.18, ease: "power1.inOut", yoyo: true, repeat: 1 }, k.start + 0.9);
          if (k.duration > 1.2) tl.to("#cta-text", { opacity: 0, scale: 0.9, duration: 0.18, ease: "power2.in" }, k.start + k.duration - 0.22);
        }
        if (PLAN.premise) {
          const p = PLAN.premise;
          const strip = document.getElementById("premise-strip");
          // Keep every truthful word visible. The token size may shrink to the requested 44px floor, never below it.
          strip.querySelectorAll("#premise-copy, .premise-section").forEach((line) => {
            let size = parseFloat(getComputedStyle(line).fontSize);
            while (line.scrollWidth > line.clientWidth && size > 44) { size--; line.style.fontSize = size + "px"; }
          });
          const blockedAtEntry = p.duck.find((d) => d.hiddenAt <= p.start && d.inAt > p.start);
          const enterAt = blockedAtEntry ? blockedAtEntry.inAt : p.start;
          tl.fromTo(strip, { opacity: 0, y: p.slide }, { opacity: 1, y: 0, duration: p.enter, ease: p.enterEase, immediateRender: false }, enterAt);
          let current = -1;
          for (let i = 0; i < p.sections.length; i++) if (p.sections[i].at <= enterAt) current = i;
          if (current >= 0) tl.set("#premise-section-" + current, { opacity: 1, x: 0 }, enterAt);
          const swap = 8 / (PLAN.fps || 30);
          for (let i = current + 1; i < p.sections.length; i++) {
            const at = Math.max(enterAt, p.sections[i].at);
            if (current >= 0) tl.to("#premise-section-" + current, { opacity: 0, x: -p.slide, duration: swap, ease: p.exitEase }, at);
            tl.fromTo("#premise-section-" + i, { opacity: 0, x: p.slide }, { opacity: 1, x: 0, duration: swap, ease: p.enterEase, immediateRender: false }, at);
            current = i;
          }
          p.duck.forEach((d) => {
            if (d.outAt > enterAt) tl.to(strip, { opacity: 0, duration: d.hiddenAt - d.outAt, ease: p.exitEase }, d.outAt);
            tl.set(strip, { opacity: 0 }, d.hiddenAt);
            tl.to(strip, { opacity: 1, duration: d.shownAt - d.inAt, ease: p.enterEase }, d.inAt);
          });
        }${timeLabelList.length ? `\n${TIME_LABELS_JS}` : ""}
        // Hand-drawn markers: measure each stroke once so the draw-on is a plain dash offset (seek-safe).
        if (PLAN.annotate) document.querySelectorAll(".an path").forEach((p) => { const L = p.getTotalLength(); p.style.strokeDasharray = L + " " + L; p.style.strokeDashoffset = L; });
        PLAN.captions.forEach((g, i) => {
          const el = document.getElementById("cap-" + i);
          const line = el.firstElementChild;
          tl.set(el, { opacity: 1 }, g.start);
          if (PLAN.annotate) g.words.forEach((w, j) => {
            const we = document.getElementById("cap-" + i + "-w" + j);
            const svg = we && we.querySelector(".an");
            if (!svg) return;
            const p = svg.querySelector("path");
            const L = parseFloat(p.style.strokeDashoffset);
            const at = Math.max(g.start, w[0]) + 0.04;
            tl.set(svg, { opacity: 1 }, at);
            tl.fromTo(p, { strokeDashoffset: L }, { strokeDashoffset: 0, duration: 0.38, ease: "power2.inOut", immediateRender: false }, at);
            tl.fromTo(we, { scale: 1 }, { scale: 1.06, duration: 0.09, ease: "power2.out", yoyo: true, repeat: 1, immediateRender: false }, at + 0.28);
          });
          ${glow ? `if (PLAN.glow) {
            if (PLAN.capKinds[i] === "feat") {
              // Each word lights up as it is spoken, from a soft blur; the finished line fades out.
              g.words.forEach((w, j) => tl.fromTo("#cap-" + i + "-w" + j, { opacity: 0, y: 8, filter: "blur(10px)" }, { opacity: 1, y: 0, filter: "blur(0px)", duration: 0.18, ease: "power2.out", immediateRender: false }, Math.max(g.start, w[0] - 0.03)));
              const swap = PLAN.capSwaps[i];
              if (swap && swap.wrong >= 0 && swap.right >= 0) {
                const at = Math.max(g.start, g.words[swap.right][0]);
                tl.fromTo("#cap-" + i + "-strike", { scaleX: 0 }, { scaleX: 1, duration: 0.22, ease: "power2.out", immediateRender: false }, at);
                // The wrong word's letters dim (colour, not opacity, so its gold strike stays at full strength).
                tl.fromTo("#cap-" + i + "-w" + swap.wrong, { color: "${c.text}" }, { color: "${hexA(c.text, 0.38)}", duration: 0.22, ease: "power2.out", immediateRender: false }, at);
              }
              tl.to(line, { opacity: 0, duration: 0.16, ease: "power2.in" }, Math.max(g.start + 0.2, g.end - 0.16));
            } else tl.fromTo(line, { opacity: 0 }, { opacity: 1, duration: 0.08, ease: "none" }, g.start);
          } else ` : ""}if (PLAN.reveal) {
            if (!PLAN.capCut) tl.fromTo(line, { y: 14, opacity: 0 }, { y: 0, opacity: 1, duration: 0.12, ease: "power2.out" }, g.start);
            if (PLAN.capDim) g.words.forEach((w, j) => tl.fromTo("#cap-" + i + "-w" + j, { opacity: 0.38 }, { opacity: 1, duration: 0.07, ease: "none", immediateRender: false }, Math.max(g.start, w[0])));
          } else if (!PLAN.capCut) {
            tl.fromTo(line, { scale: 0.8 }, { scale: 1, duration: 0.16, ease: "back.out(2.5)" }, g.start);
          }
          if (PLAN.activeWord) {
            g.words.forEach((w, j) => {
              const we = document.getElementById("cap-" + i + "-w" + j);
              tl.fromTo(we, { scale: 1 }, { scale: 1.08, duration: 0.09, ease: "power2.out", yoyo: true, repeat: 1 }, w[0]);
            });
          }
          tl.set(el, { opacity: 0 }, g.end);
        });
${glow ? GLOW_LIGHT_JS : ""}${bold ? BOLD_JS + boldOverlayTimeline(plan, boldStyle) : ""}${pro ? proTimeline(proGraphics, { motion: s.pro?.motion, scramble: s.pro?.scramble }) : ""}        // Face-tracking reframe: slide the crop window across a wide source as the speaker moves.
        if (PLAN.reframe.length) {
          const first = PLAN.reframe[0];
          tl.set(FOOT, { objectPosition: first.x + "% 50%" }, 0);
          for (let i = 1; i < PLAN.reframe.length; i++) {
            const p = PLAN.reframe[i], q = PLAN.reframe[i - 1];
            if (p.cut) tl.set(FOOT, { objectPosition: p.x + "% 50%" }, p.t);
            else tl.to(FOOT, { objectPosition: p.x + "% 50%", duration: Math.max(0.2, p.t - q.t), ease: "power1.inOut" }, q.t);
          }
        }
        // Base framing (long form): a tighter default frame on a wide shot; every punch-in is relative to it.
        const BASE = PLAN.base || 1;
        if (BASE !== 1 || PLAN.baseShift) tl.set(WRAP, { scale: BASE, y: PLAN.baseShift || 0 }, 0);
        // Motion from the first frame: a slow push-in under the hook (a static face in frame 1 reads as a still).
        if (PLAN.hook && PLAN.hookPush) tl.fromTo(WRAP, { scale: BASE }, { scale: BASE * 1.06, duration: Math.max(1, PLAN.hook.duration), ease: "power1.out" }, 0);
        // Punch-ins. "camera": the creator move (push with a slight tilt and lift, the edges defocus for a beat, a slow
        // return); "snap": the hard cut-in zoom.
        // Cut cadence: an instant change of framing (a jump cut) between the punch-ins.
        const jump = (z) => tl.set(WRAP, { scale: z.scale * BASE, xPercent: z.xPercent || 0, yPercent: z.scale > 1 ? -0.6 : 0, rotationX: 0, rotationY: 0 }, z.t);
        ${s.zooms?.pro ? `if (PLAN.zoomStyle === "pro") {
          PLAN.zooms.forEach((z) => tl.to(WRAP, { scale: z.scale * BASE, duration: z.snap, ease: "power2.out" }, z.t));
        } else ` : ""}if (PLAN.zoomStyle === "camera") {
          gsap.set(WRAP, { transformPerspective: 1200 });
          let n = 0;
          PLAN.zooms.forEach((z) => {
            if (z.cut) jump(z);
            else if (z.scale > 1) {
              const dir = n++ % 2 ? 1 : -1;
              tl.to(WRAP, { scale: z.scale * BASE, xPercent: z.xPercent || 0, yPercent: -1.2, rotationX: 1.8, rotationY: 1.2 * dir, duration: ${(plan.zooms || []).some((z) => z.onKey) ? "z.onKey ? z.snap : 0.55" : "0.55"}, ease: "power3.out" }, z.t);
              tl.to("#defocus", { opacity: 1, duration: 0.3, ease: "power2.out" }, z.t);
              tl.to("#defocus", { opacity: 0, duration: 0.45, ease: "power2.in" }, z.t + 0.3);
            } else {
              tl.to(WRAP, { scale: BASE, xPercent: 0, yPercent: 0, rotationX: 0, rotationY: 0, duration: 0.9, ease: "power2.inOut" }, z.t);
            }
          });
        } else PLAN.zooms.forEach((z) => (z.cut ? jump(z) : tl.to(WRAP, { scale: z.scale * BASE, xPercent: z.xPercent || 0, duration: z.snap, ease: "power3.out" }, z.t)));
${stitchTimeline(plan)}${hasImpact || hasDrift ? `        // Drift and impact are isolated from WRAP, so their scales multiply the active punch-in instead of replacing it.
        const MOTION_FRAME = 1 / (PLAN.fps || 30);
${hasDrift ? `        const DRIFT = ".drift-inner";
        PLAN.motion.drift.forEach((d) => {
          tl.fromTo(DRIFT, { scale: 1 }, { scale: d.scale, duration: d.end - d.start, ease: "sine.inOut", immediateRender: false }, d.start);
          if (d.reset === "cut") tl.set(DRIFT, { scale: 1 }, d.end);
          else tl.to(DRIFT, { scale: 1, duration: d.out || 5 * MOTION_FRAME, ease: d.reset === "move" ? "power3.out" : "power2.in" }, d.end);
        });
` : ""}${hasImpact ? `        const IMPACT = ".impact-inner";
        PLAN.motion.bumps.forEach((b) => {
          tl.fromTo(IMPACT, { scale: 1 }, { scale: b.scale, duration: 2 * MOTION_FRAME, ease: "expo.out", immediateRender: false }, b.t);
          tl.to(IMPACT, { scale: 1, duration: 4 * MOTION_FRAME, ease: "power2.out" }, b.t + 2 * MOTION_FRAME);
        });
` : ""}` : ""}        // Cold open: the still holds under the hook with a slow push, the flash hits on the cut to the speaker.
        if (PLAN.coldOpen) {
          const d = PLAN.coldOpen.duration;
          tl.set("#cold-open", { opacity: 1 }, 0);
          tl.fromTo("#cold-open .broll-move", { scale: 1.04 }, { scale: 1.1, duration: d, ease: "none" }, 0);
          tl.set("#cold-open", { opacity: 0 }, d);
          const wash = document.querySelector("#open-flash .broll-flash"), core = document.querySelector("#open-flash .broll-flash-core");
          tl.fromTo(wash, { opacity: 0 }, { opacity: 0.92, duration: 0.04, ease: "power4.in", immediateRender: false }, d - 0.04);
          tl.fromTo(core, { opacity: 0, scale: 0.86 }, { opacity: 1, scale: 1, duration: 0.05, ease: "power4.in", immediateRender: false }, d - 0.04);
          tl.to(wash, { opacity: 0, duration: 0.18, ease: "power3.out" }, d);
          tl.to(core, { opacity: 0, scale: 1.18, duration: 0.3, ease: "power2.out" }, d + 0.01);
        }
${cardList.length ? (cardList.some((g) => g.place) ? placedGraphicsJS(hasPersistent ? STRUCTURE_GRAPHICS_JS : GRAPHICS_JS) : hasPersistent ? STRUCTURE_GRAPHICS_JS : GRAPHICS_JS) : ""}${hasMix ? MIX_JS : ""}${progressList.length ? PROGRESS_JS : ""}${evidenceList.length ? `        PLAN.graphics.forEach((card, i) => (card.evidenceDuck || []).forEach((window) => {
          tl.set("#gfx-" + i, { opacity: 0 }, window.start);
          if (window.end < card.start + card.duration) tl.set("#gfx-" + i, { opacity: 1 }, window.end);
        }));
${EVIDENCE_JS}` : ""}
        // B-roll: hard cut in and out. The push (6%, ease-out, settles before the end) and the Ken Burns pans (a
        // steady drift with a little scale, no ease) run on the wrapper; the cut lands with a short focus pull.
        // A generated clip already moves, so it gets no push: "none" holds the frame.
        const MOVES = { none: [{ scale: 1.0 }, { scale: 1.0, ease: "none" }], in: [{ scale: 1.0 }, { scale: 1.06, ease: "power2.out" }], out: [{ scale: 1.06 }, { scale: 1.0, ease: "power2.out" }], left: [{ scale: 1.04, xPercent: 1.6 }, { scale: 1.07, xPercent: -1.6, ease: "none" }], right: [{ scale: 1.04, xPercent: -1.6 }, { scale: 1.07, xPercent: 1.6, ease: "none" }] };
        PLAN.broll.forEach((b, i) => {
          const el = document.getElementById("broll-" + i);
${customStillMotion ? `          const m = b.stillMove || MOVES[b.motion] || MOVES.in;
          const moveFor = b.stillMove ? b.duration : b.duration * 0.92;
` : `          const m = MOVES[b.motion] || MOVES.in;
`}          const img = el.querySelector(".broll-media");
          const bEnd = b.start + b.duration;
${sharedBroll ? `          if (b.layout === "window") {
            tl.fromTo(el, { opacity: 0, scale: 0.94, y: PLAN.height * 0.0125 }, { opacity: 1, scale: 1, y: 0, duration: 8 / 30, ease: "power3.out", immediateRender: false }, b.start);
            if (PLAN.focusPull) tl.fromTo(img, { "--hf-color-grading-blur": PLAN.focusPull }, { "--hf-color-grading-blur": 0, duration: 0.32, ease: "power3.out", immediateRender: false }, b.start);
            tl.fromTo(el.querySelector(".broll-move"), m[0], { ...m[1], duration: ${brollMoveDuration} }, b.start);
            tl.to(el, { opacity: 0, scale: 0.98, y: -PLAN.height * 0.006, duration: 5 / 30, ease: "power2.in" }, bEnd - 5 / 30);
            return;
          }
          if (b.layout === "split") {
            // The seam sits where the planner left room for the head above the captions (36-50% down).
            const seam = b.seamY || PLAN.height / 2;
            tl.fromTo(el, { opacity: 1, y: -seam }, { opacity: 1, y: 0, duration: 8 / 30, ease: "power3.out", immediateRender: false }, b.start);
            tl.fromTo("#footage-layout", { clipPath: "inset(0% 0 0 0)" }, { clipPath: "inset(" + (seam / PLAN.height) * 100 + "% 0 0 0)", duration: 8 / 30, ease: "power3.out", immediateRender: false }, b.start);
            tl.fromTo("#footage-position", { y: 0 }, { y: b.footageY, duration: 8 / 30, ease: "power3.out", immediateRender: false }, b.start);
            if (PLAN.focusPull) tl.fromTo(img, { "--hf-color-grading-blur": PLAN.focusPull }, { "--hf-color-grading-blur": 0, duration: 0.32, ease: "power3.out", immediateRender: false }, b.start);
            tl.fromTo(el.querySelector(".broll-move"), m[0], { ...m[1], duration: ${brollMoveDuration} }, b.start);
            tl.to(el, { y: -seam, duration: 6 / 30, ease: "power2.in" }, bEnd - 6 / 30);
            tl.to("#footage-layout", { clipPath: "inset(0% 0 0 0)", duration: 6 / 30, ease: "power2.in" }, bEnd - 6 / 30);
            tl.to("#footage-position", { y: 0, duration: 6 / 30, ease: "power2.in" }, bEnd - 6 / 30);
            tl.set(el, { opacity: 0 }, bEnd);
            return;
          }
` : ""}          ${whip ? `if (PLAN.brollCut === "whip") {
            const frames = 7 / (PLAN.fps || 30), peak = 3 / (PLAN.fps || 30), outAt = bEnd - frames;
            const footBlur = document.getElementById("whip-foot-blur"), brollBlur = document.getElementById("whip-broll-blur-" + i);
            const blur = (node, at) => {
              tl.fromTo(node, { attr: { stdDeviation: "0 0" } }, { attr: { stdDeviation: "42 0" }, duration: peak, ease: "power2.in", immediateRender: false }, at);
              tl.to(node, { attr: { stdDeviation: "0 0" }, duration: frames - peak, ease: "power2.out" }, at + peak);
            };
            tl.set(el, { opacity: 1 }, b.start);
            tl.fromTo("#whip-wrap", { xPercent: 0 }, { xPercent: -14, duration: frames, ease: "power2.inOut", immediateRender: false }, b.start);
            tl.fromTo(el, { xPercent: 14 }, { xPercent: 0, duration: frames, ease: "power2.inOut", immediateRender: false }, b.start);
            blur(footBlur, b.start); blur(brollBlur, b.start);
            tl.set("#whip-wrap", { xPercent: -14 }, outAt);
            tl.to("#whip-wrap", { xPercent: 0, duration: frames, ease: "power2.inOut" }, outAt);
            tl.to(el, { xPercent: 14, duration: frames, ease: "power2.inOut" }, outAt);
            blur(footBlur, outAt); blur(brollBlur, outAt);
            tl.set(el, { opacity: 0 }, bEnd);
          } else ` : ""}if (PLAN.brollCut === "blur") {
            tl.fromTo(el, { opacity: 0 }, { opacity: 1, duration: 0.3, ease: "power2.out" }, b.start);
            tl.fromTo(img, { "--hf-color-grading-blur": 1 }, { "--hf-color-grading-blur": 0, duration: 0.45, ease: "power3.out", immediateRender: false }, b.start);
            tl.to(img, { "--hf-color-grading-blur": 1, duration: 0.35, ease: "power2.in" }, bEnd - 0.35);
            tl.to(el, { opacity: 0, duration: 0.25, ease: "power2.in" }, bEnd - 0.25);
          } else {
            tl.set(el, { opacity: 1 }, b.start);
            if (PLAN.focusPull) tl.fromTo(img, { "--hf-color-grading-blur": PLAN.focusPull }, { "--hf-color-grading-blur": 0, duration: 0.32, ease: "power3.out", immediateRender: false }, b.start);
            tl.set(el, { opacity: 0 }, bEnd);
          }
          tl.fromTo(el.querySelector(".broll-move"), m[0], { ...m[1], duration: ${brollMoveDuration} }, b.start);
          if (PLAN.brollCut === "flash") {
            // Flash on both cuts: the wash hits in 0.04 s and clears in 0.18 s; the warm core blooms and drifts out.
            const wash = el.querySelector(".broll-flash"), core = el.querySelector(".broll-flash-core");
            [b.start, bEnd - 0.24].forEach((at) => {
              tl.fromTo(wash, { opacity: 0 }, { opacity: 0.92, duration: 0.04, ease: "power4.in", immediateRender: false }, at);
              tl.fromTo(core, { opacity: 0, scale: 0.86 }, { opacity: 1, scale: 1, duration: 0.05, ease: "power4.in", immediateRender: false }, at);
              tl.to(wash, { opacity: 0, duration: 0.18, ease: "power3.out" }, at + 0.04);
              tl.to(core, { opacity: 0, scale: 1.18, duration: 0.3, ease: "power2.out" }, at + 0.05);
            });
          }
        });
        // Lower third: the bar grows, the text slides in from behind it, then both leave the way they came.
        if (PLAN.lowerThird) {
          const l = PLAN.lowerThird;
          tl.set("#lower-third", { opacity: 1 }, l.at);
          tl.fromTo("#lower-third .lt-bar", { scaleY: 0 }, { scaleY: 1, duration: 0.35, ease: "power3.out" }, l.at);
          tl.fromTo("#lower-third .lt-text", { x: -30, opacity: 0 }, { x: 0, opacity: 1, duration: 0.4, ease: "power3.out" }, l.at + 0.15);
          tl.to("#lower-third .lt-text", { x: -30, opacity: 0, duration: 0.3, ease: "power2.in" }, l.at + l.duration - 0.45);
          tl.to("#lower-third .lt-bar", { scaleY: 0, duration: 0.25, ease: "power2.in" }, l.at + l.duration - 0.3);
          tl.set("#lower-third", { opacity: 0 }, l.at + l.duration);
        }
        if (PLAN.credentialLowerThird) {
          const frame = 1 / (PLAN.fps || 30);
          PLAN.credentialLowerThird.forEach((item) => {
            const root = "#credential-lower-third-" + item.i;
            const plate = root + " .lt-plate";
            const enter = 8 * frame, exit = 5 * frame;
            const out = item.at + item.duration - exit;
            tl.set(root, { opacity: 1 }, item.at);
            tl.fromTo(plate, { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: enter, ease: PLAN.credentialMotion.enterEase, immediateRender: false }, item.at);
            tl.fromTo(root + " .lt-rule", { scaleY: 0 }, { scaleY: 1, duration: enter, ease: PLAN.credentialMotion.enterEase, immediateRender: false }, item.at);
            tl.to(plate, { clipPath: "inset(0 100% 0 0)", duration: exit, ease: PLAN.credentialMotion.exitEase }, out);
            tl.to(root + " .lt-rule", { scaleY: 0, duration: exit, ease: PLAN.credentialMotion.exitEase }, out);
            tl.set(root, { opacity: 0 }, item.at + item.duration);
          });
        }
${sceneList.some(isInsetScene) ? GLOW_INSET_JS : ""}${sceneList.length || overList.length ? GLOW_SCENES_JS : ""}${iconList.length ? `        // Spoken icons: a seven-frame sticker landing, a small float, then a five-frame exit.
        const iconFrame = 1 / (PLAN.fps || 30);${glow && iconList.some((icon) => icon.image) ? GLOW_ICONS_JS : ""}
        PLAN.icons.forEach((icon, i) => {
          const el = document.getElementById("icon-" + i);
          const disc = el.querySelector(".icon-disc");${glow && iconList.some((icon) => icon.image) ? `
          if (icon.action) { giAnimate(icon, i, el, disc); return; }` : ""}
          const turn = i % 2 ? 8 : -8;
          const settled = icon.t + 7 * iconFrame;
          const outAt = Math.max(settled, icon.end - 5 * iconFrame);
          tl.set(el, { opacity: 1 }, icon.t);
          tl.fromTo(disc, { scale: 0, rotation: turn, opacity: 0 }, { scale: 1.12, rotation: -turn * 0.18, opacity: 1, duration: 4 * iconFrame, ease: "back.out(1.8)" }, icon.t);
          tl.to(disc, { scale: 1, rotation: 0, duration: 3 * iconFrame, ease: "power2.out" }, icon.t + 4 * iconFrame);
          const floatFor = outAt - settled;
          if (floatFor > 2 * iconFrame) tl.to(disc, { y: i % 2 ? 3 : -3, duration: floatFor / 2, ease: "sine.inOut", yoyo: true, repeat: 1 }, settled);
          tl.to(disc, { scale: 0.8, opacity: 0, duration: 5 * iconFrame, ease: "power2.in" }, outAt);
          tl.set(el, { opacity: 0 }, icon.end);
        });
` : ""}        // Climax words: slam down from 1.6x with expo weight, a three-frame impact shake, a quiet drift, a whip up and out.
        const frame = 1 / (PLAN.fps || 30);
        PLAN.slams.forEach((sl, i) => {
          const el = document.getElementById("slam-" + i);
          const stage = el.querySelector(".slam-stage");
          const word = el.querySelector(".slam-word");
${slamList.length ? `          // The size assumes Anton; a wider look (typewriter Courier, a boxed or padded word) can outgrow the stage and
          // run off the frame ("pipelin", IMG_4766 clip 4). Shrink it to the stage's width.
          if (word.offsetWidth > stage.clientWidth) word.style.fontSize = (parseFloat(getComputedStyle(word).fontSize) * stage.clientWidth / word.offsetWidth * 0.98) + "px";
` : ""}          const land = 0.42;
          const outAt = Math.max(sl.t + land + 3 * frame, sl.end - 0.28);
          if (sl.popout) {
            const bg = document.getElementById("popout-bg-" + i);
            const person = document.getElementById("popout-cutout-" + i);
            const release = Math.max(sl.t + 6 * frame, sl.end - 8 * frame);
            tl.fromTo(bg, { opacity: 0, backdropFilter: "blur(0px)", webkitBackdropFilter: "blur(0px)" }, { opacity: 1, backdropFilter: "blur(" + sl.popout.blur + "px)", webkitBackdropFilter: "blur(" + sl.popout.blur + "px)", duration: 6 * frame, ease: "power2.out", immediateRender: false }, sl.t);
            tl.fromTo(person, { opacity: 0 }, { opacity: 1, duration: 3 * frame, ease: "expo.out", immediateRender: false }, sl.t);
            tl.to(bg, { opacity: 0, backdropFilter: "blur(0px)", webkitBackdropFilter: "blur(0px)", duration: 8 * frame, ease: "power2.in" }, release);
            tl.to(person, { opacity: 0, duration: 8 * frame, ease: "power2.in" }, release);
          }
          tl.set(el, { opacity: 1 }, sl.t);
          tl.fromTo(word, { scale: 1.6, opacity: 0, y: 0 }, { scale: 1, opacity: 1, y: 0, duration: land, ease: "expo.out" }, sl.t);
          tl.to(stage, { x: PLAN.width * 0.0055, y: -PLAN.height * 0.003, duration: frame, ease: "power2.out" }, sl.t + land);
          tl.to(stage, { x: -PLAN.width * 0.0038, y: PLAN.height * 0.002, duration: frame, ease: "power2.out" }, sl.t + land + frame);
          tl.to(stage, { x: 0, y: 0, duration: frame, ease: "power2.out" }, sl.t + land + 2 * frame);
          const hold = outAt - (sl.t + land + 3 * frame);
          if (hold > 0.2) tl.to(word, { y: -PLAN.height * 0.0055, duration: hold / 2, ease: "sine.inOut", yoyo: true, repeat: 1 }, sl.t + land + 3 * frame);
          tl.to(word, { y: -PLAN.height * 0.3, opacity: 0, duration: 0.28, ease: "power4.in" }, outAt);
          tl.set(el, { opacity: 0 }, sl.end);
        });
        window.__timelines["reel"] = tl;
      })();
    </script>
  </body>
</html>
`;
}

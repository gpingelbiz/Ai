import fs from "node:fs";
import path from "node:path";
import { codexExec, hasCodex, codexPausedUntil, CodexLimited } from "./codex.mjs";
import { claudeLook, firstJSON } from "./claude.mjs";
import { contactSheet, visionJSON } from "./broll-qc.mjs";
import { frameChange } from "./broll-runway.mjs";
import { brollStep, spokenInShot, subjectStem } from "./broll.mjs";
import { parseBoldNumber } from "./bold-math.mjs";
import { ocrBinary, parseOcrJSON } from "./evidence.mjs";
import { zoneFor, rightLimit } from "./safe-zone.mjs";
import { render } from "./render.mjs";
import { norm } from "./text.mjs";
import { run, ensureDir, writeJSON, r3, PKG_ROOT, fontFile } from "./util.mjs";

/**
 * Motion graphics as B-roll: a short, flat, code-drawn animation (a calendar filling up, a number counting to the
 * figure Greg says) for a line that names something concrete when no real clip passed. Codex writes three fragments
 * (CSS, markup and a draw(t) function) and this module builds the page around them, so the wrapper can insist on no
 * network, local fonts and a picture that depends only on the time it is asked for. HyperFrames renders the page.
 * Everything fails closed: a graphic that is not clearly good is thrown away and the speaker stays on screen.
 * Nothing here calls Runway or Higgsfield.
 */
export const MOTION_VERSION = "motion-graphic-v1";
export const MOTION_SOURCE = "motion-graphic";
export const MOTION_LIMITS = { minMean: 0.6, minMovingShare: 0.4, maxWords: 4, maxHtmlBytes: 60000, frames: 6, fps: 30, width: 1080, height: 1920 };

export const MOTION_SCHEMA = {
  type: "object",
  properties: {
    idea: { type: "string" },
    visibleText: { type: "array", items: { type: "string" }, maxItems: 4 },
    numbers: { type: "array", items: { type: "string" } },
    css: { type: "string" },
    markup: { type: "string" },
    script: { type: "string" },
  },
  required: ["idea", "visibleText", "numbers", "css", "markup", "script"],
  additionalProperties: false,
};

const BRAND = { obsidian: "#0B0B0D", bone: "#F5F1E8", gold: "#C8A24B" };
/** The three colours a graphic may use: the brand's own when the style carries them, else the house palette. */
export const brandColors = (colors = {}) => ({ obsidian: colors.bg || BRAND.obsidian, bone: colors.text || BRAND.bone, gold: colors.accent || BRAND.gold });

/** True only for a graphic that passed its own check in this version. */
export const isMotionGraphic = (shot) => !!shot && shot.source === MOTION_SOURCE && shot.graphic?.ok === true && shot.graphic?.check === "pass" &&
  shot.graphic?.version === MOTION_VERSION && /\.mp4$/i.test(String(shot.file || ""));

// ---- numbers ------------------------------------------------------------------------------------------------------

const NUMBER_RE = /[$£€]?\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|percent)\b|[kmb]\b|%)?/gi;
const valueOf = (token) => {
  const parsed = parseBoldNumber(token);
  if (parsed) return parsed.value;
  const plain = Number(String(token).replace(/[^\d.]/g, ""));
  return Number.isFinite(plain) ? plain : null;
};

/** Every number said in the words, as values: "ten thousand", "10K", "$10,000" and "$10K" all give 10000. */
export function spokenNumbers(text) {
  const tokens = String(text || "").split(/\s+/).filter(Boolean), found = new Set();
  for (let i = 0; i < tokens.length;) {
    let used = 0;
    for (let n = Math.min(5, tokens.length - i); n >= 1 && !used; n--) {
      const parsed = parseBoldNumber(tokens.slice(i, i + n).join(" "));
      if (parsed) { found.add(parsed.value); used = n; }
    }
    i += used || 1;
  }
  return found;
}

const numbersIn = (text) => [...String(text || "").matchAll(NUMBER_RE)].map((m) => ({ text: m[0].trim(), value: valueOf(m[0]) }));

/** Digit runs in the texts whose value nobody said. */
export function inventedNumbers(texts, spokenText) {
  const said = spokenNumbers(spokenText);
  return [...new Set((texts || []).flatMap(numbersIn).filter((n) => n.value == null || !said.has(n.value)).map((n) => n.text))];
}

// Numbers written into string literals of the script (and css content values). Computed values are fine, literals are
// not. A digit run counts only when it stands alone ("2d" and "30px" are not numbers); 0 and 1 are let through.
const LITERAL_NUMBER_RE = /(?<![\w.#])[$£€]?\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|percent)\b|[kmb]\b|%)?(?!\w)/gi;
const STRING_LITERAL_RE = /(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\.|[^\\`])*`/g;
export function literalTexts(script, css = "") {
  const texts = [...String(script || "").matchAll(STRING_LITERAL_RE)].map((m) => m[0].slice(1, -1).replace(/\$\{[^}]*\}/g, " "));
  for (const m of String(css || "").matchAll(/\bcontent\s*:\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g)) texts.push(m[2]);
  return texts;
}
/** Numbers, as digits or number words, that sit in the texts and that nobody said. */
export function inventedLiteralNumbers(texts, spokenText) {
  const said = spokenNumbers(spokenText), found = [];
  for (const text of texts) {
    for (const m of text.matchAll(LITERAL_NUMBER_RE)) found.push({ text: m[0].trim(), value: valueOf(m[0]) });
    const tokens = text.split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length;) {
      let used = 0;
      for (let n = Math.min(5, tokens.length - i); n >= 1 && !used; n--) {
        const part = tokens.slice(i, i + n).join(" "), parsed = /[a-z]/i.test(part) ? parseBoldNumber(part) : null;
        if (parsed) { found.push({ text: part, value: parsed.value }); used = n; }
      }
      i += used || 1;
    }
  }
  return [...new Set(found.filter((n) => n.value == null || (n.value !== 0 && n.value !== 1 && !said.has(n.value))).map((n) => n.text))];
}

// ---- the static guard ---------------------------------------------------------------------------------------------

const BANNED = [
  [/https?:/i, "a web address"],
  [/(?:^|[\s"'(=])\/\/[a-z0-9.-]+\.[a-z]{2,}/i, "a web address"],
  [/\burl\s*\(/i, "url()"],
  [/@import\b/i, "@import"],
  [/@font-face\b/i, "@font-face"],
  [/<\s*(?:img|video|audio|iframe|link|script|object|embed)\b/i, "an image, media, link or script tag"],
  [/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bimport\s*\(|\bWorker\b/, "a network or worker call"],
  [/\beval\s*\(|\bnew\s+Function\b/, "eval"],
  [/\bMath\.random\b|\bDate\b|\bperformance\.now\b|\brequestAnimationFrame\b|\bsetTimeout\b|\bsetInterval\b/, "a clock, timer or random call (use t and rand(i))"],
  [/\bgetBoundingClientRect\b|\boffsetWidth\b|\boffsetHeight\b|\bclientWidth\b|\bclientHeight\b|\bgetComputedStyle\b/, "DOM measuring"],
  [/\b(?:rgb|hsl)a?\s*\(/i, "an rgb or hsl colour"],
  [/\bshadowBlur\b|\bbox-shadow\b|\btext-shadow\b|\bdrop-shadow\b/i, "a shadow or glow"],
  [/\b(?:const|let|var|function|class)\s+(?:rand|BRAND|DURATION|__hf\w*)\b/, "a name the page already defines"],
];
const NAMED_COLOUR = /(?:color|fill|stroke|background|border[\w-]*|outline|fillStyle|strokeStyle)\s*[:=]\s*["']?\s*(?:white|black|red|blue|green|purple|orange|yellow|pink|cyan|magenta|gray|grey|silver|navy|teal|violet|indigo|brown|lime|maroon|gold|ivory)\b/i;
const HEX = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![\w-])/gi;
const HAS_DRAW = /\bfunction\s+draw\s*\(|\b(?:const|let|var)\s+draw\s*=|\bwindow\.draw\s*=/;

const wordsOf = (text) => String(text || "").split(/\s+/).map(norm).filter(Boolean);
const hasDigit = (word) => /\d/.test(word);
function wordSet(text) {
  const set = new Set();
  for (const w of wordsOf(text)) { set.add(w); set.add(subjectStem(w)); }
  return set;
}
const markupText = (markup) => String(markup || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&[#\w]+;/g, " ");

/** Reasons a Codex reply cannot be rendered. Empty means it may go to the renderer. */
export function staticGuard(reply, { spoken = "", lineText = "", colors } = {}) {
  const problems = [];
  const r = reply || {};
  for (const key of ["css", "markup", "script", "idea"]) if (typeof r[key] !== "string" || !r[key].trim()) problems.push(`the reply has no ${key}`);
  if (!Array.isArray(r.visibleText) || r.visibleText.some((s) => typeof s !== "string")) problems.push("visibleText must be a list of strings");
  if (!Array.isArray(r.numbers) || r.numbers.some((s) => typeof s !== "string")) problems.push("numbers must be a list of strings");
  if (problems.length) return problems;

  const all = `${r.css}\n${r.markup}\n${r.script}`;
  for (const [re, what] of BANNED) if (re.test(all)) problems.push(`it uses ${what}`);
  if (NAMED_COLOUR.test(all)) problems.push("it uses a named colour");
  const allowed = Object.values(brandColors(colors)).map((c) => c.toLowerCase());
  const offBrand = [...new Set([...all.matchAll(HEX)].map((m) => m[0].toLowerCase()).filter((hex) => {
    const digits = hex.slice(1);
    return !(digits.length === 8 && allowed.includes(`#${digits.slice(0, 6)}`)) && !(digits.length === 6 && allowed.includes(hex));
  }))];
  if (offBrand.length) problems.push(`it uses colours outside the brand: ${offBrand.join(", ")}`);
  if (!HAS_DRAW.test(r.script)) problems.push("the script has no draw(t) function");
  if (Buffer.byteLength(all) > MOTION_LIMITS.maxHtmlBytes) problems.push(`the page is over ${MOTION_LIMITS.maxHtmlBytes} bytes`);

  const shown = r.visibleText.flatMap(wordsOf);
  if (shown.length > MOTION_LIMITS.maxWords) problems.push(`it shows ${shown.length} words and the limit is ${MOTION_LIMITS.maxWords}`);
  const said = wordSet(`${spoken} ${lineText}`);
  for (const w of shown) if (!hasDigit(w) && !said.has(w) && !said.has(subjectStem(w))) problems.push(`the word "${w}" is not spoken on this line`);
  const spokenText = `${spoken} ${lineText}`;
  const invented = inventedNumbers([...r.numbers, ...r.visibleText, markupText(r.markup)], spokenText);
  if (invented.length) problems.push(`invented number ${invented.join(", ")}: he did not say it`);
  const literal = inventedLiteralNumbers(literalTexts(r.script, r.css), spokenText);
  if (literal.length) problems.push(`invented number ${literal.join(", ")} written into the script or css: he did not say it`);
  const listed = new Set(shown);
  for (const w of wordsOf(markupText(r.markup))) if (!listed.has(w)) problems.push(`the page shows "${w}" and visibleText does not list it`);
  return [...new Set(problems)];
}

// ---- the Codex prompt ---------------------------------------------------------------------------------------------

export function motionGraphicPrompt({ pick = {}, shot = {}, spoken = "", lineText = "", duration, colors, defects = [] } = {}) {
  const c = brandColors(colors);
  const D = Number(duration ?? shot.duration) || 2;
  return [
    "You write one short animated graphic for a vertical talking head reel. Reply with JSON only, use no tools and write no files.",
    "",
    `The exact words spoken under the shot: ${JSON.stringify(spoken)}`,
    `The whole caption line: ${JSON.stringify(lineText)}`,
    `What it should show: ${JSON.stringify(pick.shows || "")}. What the viewer must see: ${JSON.stringify(pick.need || "")}. Scene idea: ${JSON.stringify(pick.scene || "")}.`,
    `It plays for ${r3(D)} seconds, full screen, 1080 by 1920.`,
    "",
    "Show literally what those words say. Never mood filler (sunrise, rocket, lightbulb, handshake). One idea per graphic.",
    `Brand colours only: Obsidian ${c.obsidian} is the background, Bone ${c.bone} is for text and lines, Signet Gold ${c.gold} is the one accent. Flat and matte. No glow, gloss, bevel or shadow on gold, and no blue or purple. Write colours as var(--obsidian), var(--bone), var(--gold) or BRAND.obsidian, BRAND.bone, BRAND.gold; alpha through opacity or globalAlpha is fine. No other hex, rgb or hsl colour.`,
    "Fonts: Anton (headlines, all caps) and Inter are already loaded. Use no other fonts, no @font-face and no @import.",
    "Text: at most 4 words in total, every one taken from the spoken words, each listed in visibleText. Show a number only if he says it, written the way he said it, and list it in numbers. A count up may pass lower values but must land on the spoken number. If he says no number, show no digits at all. Every word in the markup must appear in visibleText.",
    "Never show faces, people, hands, silhouettes, avatars or emoji. Never a fake dashboard, app screen, screenshot, browser or chat window, logo or brand name. Never clip art, mascots or childish shapes.",
    "Style: Apple keynote or Stripe motion. Flat geometric shapes, lots of negative space, eased motion (cubic in out), moving by 0.2 s, settling about 0.2 s before the end, no full frame flashes.",
    "Layout on the 1080 by 1920 frame: keep all content inside x 150 to 900 and y 200 to 1150. Nothing at x above 900 from y 672 down. Keep the caption band below about y 1250 quiet. Make the main shape at least 600 px wide.",
    "Technique: your markup goes inside #stage (a 1080 by 1920 layer): one <canvas id=\"c\" width=\"1080\" height=\"1920\">, inline SVG or divs. Write function draw(t) in the script, where t is the time in seconds from 0 to DURATION. draw(t) sets the whole picture from t alone. It is called again and again and in any order, so it keeps no state, uses no timers, requestAnimationFrame, Date or Math.random (use rand(i), a fixed hash from 0 to 1), and does no DOM measuring inside draw. The page defines DURATION, BRAND and rand(i) for you; do not declare them again. Do not load anything from the network.",
    "",
    'Reply: {"idea":"one plain sentence","visibleText":["WORD"],"numbers":[],"css":"...","markup":"...","script":"..."}',
    ...(defects.length ? ["", `Your previous graphic failed these checks: ${defects.join("; ")}. Fix every one.`] : []),
  ].join("\n");
}

// ---- the page ------------------------------------------------------------------------------------------------------

export function motionGraphicHTML(reply, { duration = 2, colors } = {}) {
  const c = brandColors(colors), D = r3(duration);
  return `<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=${MOTION_LIMITS.width}, height=${MOTION_LIMITS.height}">
<script src="assets/vendor/gsap.min.js"></script>
<style>
@font-face{font-family:"Anton";src:url("assets/fonts/Anton-Regular.ttf");font-weight:400}
@font-face{font-family:"Inter";src:url("assets/fonts/Inter.ttf");font-weight:100 900}
:root{--obsidian:${c.obsidian};--bone:${c.bone};--gold:${c.gold}}
html,body{margin:0;padding:0;background:var(--obsidian)}
#root{position:relative;width:${MOTION_LIMITS.width}px;height:${MOTION_LIMITS.height}px;overflow:hidden;background:var(--obsidian)}
#stage{position:absolute;left:0;top:0;width:${MOTION_LIMITS.width}px;height:${MOTION_LIMITS.height}px}
${reply.css}
</style></head><body>
<div id="root" data-composition-id="motion" data-start="0" data-duration="${D}" data-width="${MOTION_LIMITS.width}" data-height="${MOTION_LIMITS.height}" data-fps="${MOTION_LIMITS.fps}">
<div id="stage">${reply.markup}</div>
</div>
<script>
const DURATION = ${D};
const BRAND = ${JSON.stringify(c)};
const rand = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
</script>
<script>
${reply.script}
</script>
<script>
const __hfClock = { t: 0 };
const __hfTimeline = gsap.timeline({ paused: true });
__hfTimeline.to(__hfClock, { t: DURATION, duration: DURATION, ease: "none", onUpdate: () => draw(__hfClock.t) }, 0);
window.__timelines = window.__timelines || {};
window.__timelines["motion"] = __hfTimeline;
draw(0);
document.fonts.ready.then(() => draw(__hfClock.t));
</script>
</body></html>
`;
}

/** Write the project, copy the local fonts and gsap, and render it at 30 fps. Returns <dir>/graphic.mp4. */
export async function renderMotionGraphic({ reply, dir, duration, style = {}, deps = {} }) {
  const projectDir = ensureDir(path.join(dir, "project"));
  ensureDir(path.join(projectDir, "assets", "fonts"));
  ensureDir(path.join(projectDir, "assets", "vendor"));
  for (const f of ["Anton-Regular.ttf", "Inter.ttf"]) fs.copyFileSync(fontFile(style, f), path.join(projectDir, "assets", "fonts", f));
  fs.copyFileSync(path.join(PKG_ROOT, "assets", "vendor", "gsap.min.js"), path.join(projectDir, "assets", "vendor", "gsap.min.js"));
  fs.writeFileSync(path.join(projectDir, "index.html"), motionGraphicHTML(reply, { duration, colors: style.colors }));
  writeJSON(path.join(dir, "reply.json"), reply);
  const out = path.join(dir, "graphic.mp4");
  await (deps.renderComposition || render)(projectDir, out, { fps: MOTION_LIMITS.fps });
  return out;
}

// ---- measuring ------------------------------------------------------------------------------------------------------

/** The same 8 fps, 64 by 64 grey samples measureMotion uses, scored step by step. */
export async function graphicMotion(file, duration, { runFn = run, dir = path.dirname(file) } = {}) {
  const tmp = fs.mkdtempSync(path.join(dir, "motion-"));
  try {
    const raw = path.join(tmp, "frames.gray");
    await runFn("ffmpeg", ["-y", "-loglevel", "error", "-i", file, "-vf", `setpts=PTS-STARTPTS,fps=8:start_time=0:round=near,trim=duration=${duration},scale=360:640:force_original_aspect_ratio=increase,crop=360:640,scale=64:64,format=gray`, "-f", "rawvideo", raw], { quiet: true });
    const pixels = fs.readFileSync(raw), size = 64 * 64, frames = Math.floor(pixels.length / size), steps = [];
    for (let i = 1; i < frames; i++) steps.push(frameChange(pixels.subarray((i - 1) * size, (i + 1) * size), size).mean);
    if (!steps.length) throw new Error("not enough complete motion samples");
    return { mean: steps.reduce((a, b) => a + b, 0) / steps.length, movingShare: steps.filter((s) => s > 0.4).length / steps.length };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const frameTimes = (duration, n = MOTION_LIMITS.frames) => {
  const last = Math.max(0, Math.floor((duration - 1 / 30) * 1000) / 1000);
  return Array.from({ length: n }, (_, i) => r3(last * i / (n - 1)));
};

async function fullFrames(file, times, { dir, runFn = run }) {
  const out = [];
  for (const [i, time] of times.entries()) {
    const png = path.join(dir, `frame-${i + 1}.png`);
    await runFn("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(time), "-i", file, "-frames:v", "1", png], { quiet: true });
    if (!fs.existsSync(png)) throw new Error(`frame at ${time}s missing`);
    out.push({ file: png, time });
  }
  return out;
}

async function readOcr(file) {
  const bin = await ocrBinary();
  if (!bin) return null;
  const { out } = await run(bin, [file], { capture: true });
  return parseOcrJSON(out);
}

async function probeVideo(file, runFn) {
  const probe = await runFn("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file], { capture: true });
  const j = JSON.parse(probe.out);
  return { width: Number(j.streams?.[0]?.width), height: Number(j.streams?.[0]?.height), duration: Number(j.format?.duration) };
}

const VISION_FLAGS = { good: ["literal", "pro", "legible", "insideSafeArea", "moving"], bad: ["clipArt", "childish", "people", "fakeUI", "inventedNumbers", "offBrand"] };

/** Every check a rendered graphic must pass. Anything not clearly good fails. */
export async function checkMotionGraphic({ file, reply, pick = {}, shot, groups = [], spoken = "", dir = path.dirname(file), caption = {}, deps = {} }) {
  const runFn = deps.runFn || run, defects = [], W = MOTION_LIMITS.width, H = MOTION_LIMITS.height;
  const lineText = shot.text || groups[pick.line]?.text || "";
  const said = `${spoken} ${lineText}`;
  const result = { ok: false, defects, seen: "", motion: null, ocr: [] };
  const finish = () => { result.ok = defects.length === 0; try { writeJSON(path.join(dir, "verdict.json"), { ...result, version: MOTION_VERSION, idea: reply?.idea, visibleText: reply?.visibleText, numbers: reply?.numbers }); } catch {} return result; };
  const evidence = ensureDir(path.join(dir, "check"));
  for (const f of fs.readdirSync(evidence)) fs.rmSync(path.join(evidence, f), { recursive: true, force: true });

  // 1. The file itself.
  try {
    const info = await probeVideo(file, runFn);
    if (!(info.duration >= shot.duration - 0.05)) defects.push(`the video is ${r3(info.duration)}s and the shot needs ${shot.duration}s`);
    if (info.width !== W || info.height !== H) defects.push(`the video is ${info.width}x${info.height} and must be ${W}x${H}`);
  } catch (e) { defects.push(`the video could not be read: ${String(e.message).split("\n")[0]}`); return finish(); }
  if (defects.length) return finish();

  // 2. Motion.
  try {
    result.motion = await (deps.measureGraphicMotion || graphicMotion)(file, shot.duration, { runFn, dir: evidence });
    const { mean, movingShare } = result.motion;
    if (!(mean >= MOTION_LIMITS.minMean)) defects.push(`it is frozen: motion ${r3(mean)} is under ${MOTION_LIMITS.minMean}`);
    else if (!(movingShare >= MOTION_LIMITS.minMovingShare)) defects.push(`it is mostly still: it moves in ${r3(movingShare)} of the steps and needs ${MOTION_LIMITS.minMovingShare}`);
  } catch (e) { defects.push(`motion could not be measured: ${String(e.message).split("\n")[0]}`); return finish(); }
  if (defects.length) return finish();

  // 3. OCR on six full size frames. A missing reader fails the graphic.
  const times = frameTimes(shot.duration);
  let frames;
  try { frames = await (deps.motionFrames || fullFrames)(file, times, { dir: evidence, runFn }); }
  catch (e) { defects.push(`frames could not be read: ${String(e.message).split("\n")[0]}`); return finish(); }
  const zone = zoneFor(W, H);
  const captionTop = Number.isFinite(caption.top) ? Math.min(zone.bottom, caption.top * H) : zone.bottom;
  const allowedWords = wordSet(`${(reply?.visibleText || []).join(" ")} ${said}`);
  const spokenValues = spokenNumbers(said);
  const declared = (reply?.numbers || []).map(valueOf).filter((v) => v != null && spokenValues.has(v));
  let ocrFailed = false, previous = null;
  for (const [i, frame] of frames.entries()) {
    const seen = [];
    let ocr;
    try { ocr = await (deps.ocrFrame || readOcr)(frame.file); } catch (e) { ocr = null; }
    if (!ocr) { ocrFailed = true; break; }
    const scale = W / ocr.width, last = i === frames.length - 1;
    result.ocr.push({ time: frame.time, lines: ocr.lines.map((l) => l.text), faces: ocr.faces.length });
    if (ocr.faces.some((f) => f.confidence >= 0.5)) defects.push(`a face shows at ${frame.time}s`);
    for (const line of ocr.lines) {
      const x0 = line.box.x * ocr.width * scale, x1 = (line.box.x + line.box.w) * ocr.width * scale;
      const y0 = line.box.y * ocr.height * scale, y1 = (line.box.y + line.box.h) * ocr.height * scale;
      if (x0 < zone.left - 6 || x1 > rightLimit(zone, y0, y1) + 6 || y0 < zone.top - 6 || y1 > captionTop + 6) defects.push(`the text "${line.text}" is outside the safe area at ${frame.time}s`);
      for (const w of wordsOf(line.text)) if (w.length > 1 && !hasDigit(w) && !allowedWords.has(w) && !allowedWords.has(subjectStem(w))) defects.push(`the word "${w}" on screen at ${frame.time}s is not spoken`);
      seen.push(...numbersIn(line.text));
    }
    // Numbers: with none declared, any digit fails. With a declared spoken number it is a count up: one number token
    // per frame, never going down, landing on the spoken value on the last frame.
    if (!declared.length) {
      for (const n of seen) defects.push(`the number ${n.text} on screen at ${frame.time}s is not what he said`);
    } else {
      if (seen.length > 1) defects.push(`more than one number shows at ${frame.time}s: ${seen.map((n) => n.text).join(", ")}`);
      const n = seen[0];
      if (n) {
        if (n.value == null || (previous != null && n.value < previous)) defects.push(`the number ${n.text} at ${frame.time}s is not on a path up to the spoken value`);
        else if (last && !declared.includes(n.value)) defects.push(`the number ${n.text} on screen at ${frame.time}s is not what he said`);
        else if (!last && n.value > Math.max(...declared)) defects.push(`the number ${n.text} at ${frame.time}s is past the spoken value`);
        if (n.value != null) previous = n.value;
      } else if (last) defects.push(`the spoken number is not on screen at the last frame ${frame.time}s`);
    }
  }
  if (ocrFailed) defects.push("the picture text reader is not available, so the graphic cannot be checked");

  // 4. Claude looks at one contact sheet of the six frames.
  try {
    const sheets = await (deps.motionContactSheet || ((f, d, o) => contactSheet(f, d, o)))(file, shot.duration, { dir: evidence, times, runFn });
    const sheet = sheets.sheet || sheets.sheets?.[0];
    try { fs.copyFileSync(sheet, path.join(dir, "timeline-1.png")); } catch {}
    const look = deps.claudeLook || claudeLook;
    const ask = `Inspect the contact sheet ${JSON.stringify(path.basename(sheet))}: six frames of one short animated graphic in time order, each labelled with its time. The graphic fills a 1080 by 1920 reel frame and replaces the speaker while he says ${JSON.stringify(spoken)}. The writer's idea: ${JSON.stringify(reply?.idea || "")}.
First describe what you see in plain words, frame by frame, before you judge anything. Then answer each question strictly: if unsure, answer the way that fails the graphic.
literal: it shows what those spoken words literally say, as one clear idea.
pro: it looks like clean professional motion design (Apple keynote or Stripe), flat and matte.
clipArt: it looks like clip art or a stock icon pack. childish: it has mascots, cartoons or childish shapes.
people: it shows any face, person, hand, silhouette, avatar or emoji.
fakeUI: it shows a fake dashboard, app screen, screenshot, browser, chat window or logo.
inventedNumbers: it shows a number that is not in the spoken words, apart from a count up that lands on the spoken number.
legible: every word is large, sharp and easy to read.
insideSafeArea: all content sits inside x 150 to 900 and y 200 to 1150 of the frame, clear of the top bar and the caption band.
moving: the frames clearly change from one to the next.
offBrand: anything beyond an obsidian background, bone text and lines and one gold accent, or any glow, gloss, shadow, blue or purple.
Reply JSON only: {"seen":"...","literal":true,"pro":true,"clipArt":false,"childish":false,"people":false,"fakeUI":false,"inventedNumbers":false,"legible":true,"insideSafeArea":true,"moving":true,"offBrand":false,"defects":[],"why":"..."}`;
    let verdict;
    for (let attempt = 0; attempt < 2 && !verdict; attempt++) {
      try { const v = visionJSON(await look(ask, { cwd: evidence })); if (typeof v.seen === "string" && v.seen.trim()) verdict = v; } catch {}
    }
    if (!verdict) defects.push("the visual check gave no usable answer");
    else {
      result.seen = verdict.seen;
      for (const key of VISION_FLAGS.good) if (verdict[key] !== true) defects.push(`the visual check says it is not ${key}${verdict.why ? `: ${String(verdict.why).split("\n")[0]}` : ""}`);
      for (const key of VISION_FLAGS.bad) if (verdict[key] !== false) defects.push(`the visual check flags ${key}${verdict.why ? `: ${String(verdict.why).split("\n")[0]}` : ""}`);
      if (!Array.isArray(verdict.defects) || verdict.defects.length) defects.push(...(Array.isArray(verdict.defects) ? verdict.defects.map(String) : ["the visual check gave no defect list"]));
    }
  } catch (e) { defects.push(`the visual check failed: ${String(e.message).split("\n")[0]}`); }
  return finish();
}

// ---- the route ------------------------------------------------------------------------------------------------------

/** One graphic for one pick, or null. Two Codex tries at most; the second is told what failed. */
export async function makeMotionGraphic({ pick, shot, groups, dir, settings = {}, style = {}, caption = {}, deps = {} }) {
  if (settings.motionGraphics !== true) return null;
  const has = deps.hasCodex || hasCodex, paused = deps.codexPausedUntil || codexPausedUntil, exec = deps.codexExec || codexExec;
  if (!has()) { brollStep(pick, "motion graphic skipped: Codex is not signed in", deps); return null; }
  if (paused()) { brollStep(pick, "motion graphic skipped: Codex is paused after a rate limit", deps); return null; }
  const folder = ensureDir(path.join(dir, `motion-${pick.line}-${shot.start}`));
  const spoken = spokenInShot(shot, groups, { len: shot.duration }), lineText = shot.text || groups[pick.line]?.text || "";
  let defects = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const later = (why) => brollStep(pick, attempt === 1 ? `motion graphic retry: ${why}` : `motion graphic rejected: ${why}`, deps);
    let reply;
    try {
      reply = firstJSON(await exec(motionGraphicPrompt({ pick, shot, spoken, lineText, duration: shot.duration, colors: style.colors, defects }), { cwd: folder, schema: MOTION_SCHEMA, timeoutMs: 600000 }));
    } catch (e) {
      if (e instanceof CodexLimited) { brollStep(pick, "motion graphic rejected: Codex hit its rate limit", deps); return null; }
      defects = [`the reply was not usable: ${String(e.message).split("\n")[0]}`];
      later(defects[0]);
      continue;
    }
    const problems = staticGuard(reply, { spoken, lineText, colors: style.colors });
    if (problems.length) { defects = problems; later(problems.join("; ")); continue; }
    let file;
    try { file = await renderMotionGraphic({ reply, dir: folder, duration: shot.duration, style, deps }); }
    catch (e) { defects = [`the render failed: ${String(e.message).split("\n")[0]}`]; later(defects[0]); continue; }
    let checked;
    try { checked = await checkMotionGraphic({ file, reply, pick, shot, groups, spoken, dir: folder, caption, deps }); }
    catch (e) { checked = { ok: false, defects: [`the check failed: ${String(e.message).split("\n")[0]}`] }; }
    if (!checked.ok) { defects = checked.defects; later(defects.join("; ")); continue; }
    return { ...shot, file, video: true, move: "none", motion: "none", kind: "graphic", action: pick.action || "", source: MOTION_SOURCE,
      graphic: { ok: true, check: "pass", version: MOTION_VERSION, idea: reply.idea, visibleText: reply.visibleText, numbers: reply.numbers, project: path.join(folder, "project"), seen: checked.seen, motion: { mean: r3(checked.motion.mean), movingShare: r3(checked.motion.movingShare) }, attempts: attempt } };
  }
  return null;
}

// ---- a known good reply for tests and the smoke render --------------------------------------------------------------

export const SAMPLE_MOTION_REPLY = {
  idea: "A month grid draws in, then its days fill with gold one by one.",
  visibleText: ["CALENDAR"],
  numbers: [],
  css: `#title{position:absolute;left:150px;top:250px;font-family:"Anton",sans-serif;font-size:150px;line-height:1;letter-spacing:2px;color:var(--bone);opacity:0;white-space:nowrap}
#c{position:absolute;left:0;top:0}`,
  markup: `<div id="title">CALENDAR</div><canvas id="c" width="1080" height="1920"></canvas>`,
  script: `const COLS = 7, ROWS = 5, CELL = 96, GAP = 13, X0 = 150, Y0 = 470;
const ctx = document.getElementById("c").getContext("2d");
const title = document.getElementById("title");
const ease = (x) => { x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
function draw(t) {
  const settle = DURATION - 0.2, begin = Math.min(0.5, DURATION * 0.25), total = COLS * ROWS;
  ctx.clearRect(0, 0, 1080, 1920);
  const lead = ease(t / 0.4);
  title.style.opacity = String(lead);
  title.style.transform = "translateY(" + ((1 - lead) * 30) + "px)";
  for (let i = 0; i < total; i++) {
    const x = X0 + (i % COLS) * (CELL + GAP), y = Y0 + Math.floor(i / COLS) * (CELL + GAP);
    const shown = ease((t - 0.1 - i * 0.012) / 0.3);
    const start = begin + (settle - begin - 0.35) * (i / (total - 1));
    const filled = ease((t - start) / 0.35);
    const grow = 0.85 + 0.15 * shown, size = CELL * grow, off = (CELL - size) / 2;
    ctx.globalAlpha = shown * 0.55;
    ctx.strokeStyle = BRAND.bone;
    ctx.lineWidth = 3;
    ctx.strokeRect(x + off, y + off, size, size);
    ctx.globalAlpha = shown * filled;
    ctx.fillStyle = BRAND.gold;
    ctx.fillRect(x + off + 6, y + off + 6, size - 12, size - 12);
  }
  ctx.globalAlpha = 1;
}`,
};

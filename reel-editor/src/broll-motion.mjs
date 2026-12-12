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
/** Greg 2026-12-12: the graphics are written by GPT Astra 6.3 (needs Codex CLI 0.177 or later; older CLIs refuse it and fall back). broll.motionModel overrides it. */
export const MOTION_MODEL = "gpt-6.3-astra";
export const MOTION_SOURCE = "motion-graphic";
/** A top motion designer would ship it: Claude scores 1 to 10 and this is the pass line. */
export const MOTION_SHIP_SCORE = 7;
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

const NUMBER_RE = /\d{1,2}:\d{2}(?::\d{2})?(?!\d)|[$£€]?\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|percent)\b|[kmb]\b|%)?/gi;
const TIME_RE = /\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g;
/** A clock time is one figure: its value is the seconds it counts (4:40 is 280), the same whoever writes it. */
const timeValue = (token) => String(token).split(":").reduce((total, part) => total * 60 + Number(part), 0);
const valueOf = (token) => {
  if (/^\d{1,2}:\d{2}(?::\d{2})?$/.test(String(token).trim())) return timeValue(String(token).trim());
  const parsed = parseBoldNumber(token);
  if (parsed) return parsed.value;
  const plain = Number(String(token).replace(/[^\d.]/g, ""));
  return Number.isFinite(plain) ? plain : null;
};

const ORDINAL_WORDS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90, hundredth: 100 };
const TENS_WORDS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
/** Ordinals are numbers too: "fourth" and "4th" both say 4, "twenty first" says 21. */
function ordinalValues(text) {
  const out = new Set(), t = String(text || "").toLowerCase();
  for (const m of t.matchAll(/\b(\d+)(?:st|nd|rd|th)\b/g)) out.add(Number(m[1]));
  for (const m of t.matchAll(/\b(?:(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-]+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b/g)) out.add((TENS_WORDS[m[1]] || 0) + ORDINAL_WORDS[m[2]]);
  for (const m of t.matchAll(/\b([a-z]+th|first|second|third)\b/g)) if (ORDINAL_WORDS[m[1]] != null && ORDINAL_WORDS[m[1]] >= 10) out.add(ORDINAL_WORDS[m[1]]);
  return out;
}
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
  for (const m of String(text || "").matchAll(TIME_RE)) found.add(timeValue(m[0]));
  for (const v of ordinalValues(text)) found.add(v);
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
const LITERAL_NUMBER_RE = /(?<![\w.#:])\d{1,2}:\d{2}(?::\d{2})?(?![\w:])|(?<![\w.#:])[$£€]?\d[\d,]*(?:\.\d+)?(?:\s?(?:thousand|million|billion|percent)\b|[kmb]\b|%)?(?!\w)/gi;
const STRING_LITERAL_RE = /(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\.|[^\\`])*`/g;
// Code that sets how something looks, never what it says, is cut out before the literals are read: attributes, style
// properties and font weights. Then each literal drops its font shorthand prefix, CSS function arguments and numbers with units.
const NOT_SHOWN_CODE = [
  /\.setAttribute(?:NS)?\s*\([^)]*\)/g,
  /\.style\.\w+\s*=\s*(?:"[^"\n]*"|'[^'\n]*')/g,
  /\.style\.setProperty\s*\([^)]*\)/g,
  /\bfont-?[wW]eight["']?\s*[:=,]\s*["']?\d{3}["']?/g,
];
const CSS_FUNCTION = /\b(?:translate[XYZ3d]*|scale[XYZ3d]*|rotate[XYZ3d]*|skew[XY]?|matrix(?:3d)?|perspective|cubic-bezier|steps|calc|rgba?|hsla?|var|(?:linear|radial|conic)-gradient)\s*\([^)]*\)/gi;
const FONT_PREFIX = /^\s*(?:(?:italic|oblique|bold|bolder|lighter|normal|small-caps)\s+)*(?:\d{1,3}\s+)?\d+(?:\.\d+)?(?:px|pt|em|rem)\b/i;
const UNIT_NUMBER = /(?<![\w.#])-?\d+(?:\.\d+)?(?:px|pt|ms|s|deg|rad|turn|em|rem|vh|vw|vmin|vmax|fr)\b/gi;
const PERCENT_NUMBER = /(?<![\w.#])-?\d+(?:\.\d+)?%/g;
const cssOnly = (text) => text.replace(CSS_FUNCTION, " ").replace(FONT_PREFIX, " ").replace(UNIT_NUMBER, " ");
/** A percent is a unit inside CSS ("left: 50%") but a shown value on its own ("90%"). */
const withoutCssPercent = (text) => (/[(:;,]/.test(text) || /^\s*(?:-?\d+(?:\.\d+)?%\s*){2,}$/.test(text) ? text.replace(PERCENT_NUMBER, " ") : text);
export function literalTexts(script, css = "") {
  let code = String(script || "");
  for (const re of NOT_SHOWN_CODE) code = code.replace(re, " ");
  const texts = [...code.matchAll(STRING_LITERAL_RE)].map((m) => m[0].slice(1, -1).replace(/\$\{[^}]*\}/g, " "));
  for (const m of String(css || "").matchAll(/\bcontent\s*:\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g)) texts.push(m[2]);
  return texts.map((t) => withoutCssPercent(cssOnly(t)));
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
/** Edit distance, capped: returns cap + 1 when it is bigger than cap. */
function editDistance(a, b, cap = 2) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
/** The picture text reader turns drawn lines into scraps next to real words ("familyi", "tt", "fuurth", "fam" mid reveal).
 *  A word on screen is fine when it is 2 letters or fewer, is allowed, holds an allowed word plus up to 2 stray letters,
 *  is a partial of one (text mid reveal), or is a close misspelling of one. A real unspoken word is none of those. */
export function ocrWordOk(word, allowed) {
  const w = String(word || "").toLowerCase();
  if (w.length <= 2 || !/[a-z]/.test(w) || /^(.)\1{2,}$/.test(w) || (/^[ocli]+$/.test(w) && new Set(w).size <= 2)) return true; // also a ring of dots or ticks read as "ooc" // 2 letters or fewer, or no Latin letters at all (a drawn shape read as foreign letters)
  if (allowed.has(w) || allowed.has(subjectStem(w))) return true;
  for (const a of allowed) {
    if (a.length < 3) continue;
    if (w.includes(a) && w.length - a.length <= 2) return true;
    if (a.startsWith(w)) return true;
    const cap = a.length >= 5 ? 2 : 1;
    if (editDistance(w, a, cap) <= cap) return true;
  }
  return false;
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
  else { try { new Function(r.script); } catch (e) { problems.push(`the script has a syntax error: ${String(e.message).slice(0, 120)}`); } }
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
    "It must read instantly with the sound off, in under a second. Be bold and literal: show the thing itself, large. Never a timid, small or abstract picture.",
    "Anchor: the key spoken word or number is in big Anton type, at least 140 px tall letters, all caps, in Bone (or Gold for the one number that matters). A large drawn object, at least 70 percent of the safe width (525 px or more), shows the thing itself. One idea per graphic. Never mood filler (sunrise, rocket, lightbulb, handshake, arrows, dots drifting).",
    "Motion: continuous eased motion for the whole clip, no long holds. Something large keeps moving from the first frame until about 0.2 s before the end, then it settles. Many shapes should change at once (a sweep, a fill, a stagger) so the change between frames is obvious. Use cubic in out easing. No full frame flashes. Motion is measured as the average change between frames of a tiny greyscale copy, and thin lines or small shapes barely register. So move or fill large solid areas (bars, panels, big fills, a large shape sliding, scaling or rotating) so that at least 3 percent of the frame changes every eighth of a second, from the first frame to near the end. A big static headline is fine as long as the large object under it keeps changing.",
    "Recipes to adapt to his words (pick the one that shows his words literally, or invent a bolder one):",
    "  1. A big number counting up and landing on the spoken value, with a thin bar or ring filling beside it.",
    "  2. A calendar month grid (7 columns by 5 rows, no day numbers) with the days crossed off one by one by a gold stroke, and the spoken days or the word in big type.",
    "  3. A clock face (a large ring with tick marks) with two hands sweeping round to the spoken time, and the time in big type.",
    "  4. Two progress bars racing to the spoken percentages, each labelled with its own number in big type.",
    "  5. A scoreboard: a tall panel of rows with bars or blocks, the spoken numbers at the ends of the rows, one row in gold.",
    "  6. A funnel or pipe with drops falling through and some leaking out of the side.",
    "  7. A checklist of empty boxes being ticked one by one with a gold tick.",
    "Brand colours only: Obsidian " + c.obsidian + " is the background, Bone " + c.bone + " is for text and lines, Signet Gold " + c.gold + " is the one accent. Flat and matte. No glow, gloss, bevel or shadow on gold, and no blue or purple. Write colours as var(--obsidian), var(--bone), var(--gold) or BRAND.obsidian, BRAND.bone, BRAND.gold; alpha through opacity or globalAlpha is fine. No other hex, rgb or hsl colour.",
    "Fonts: Anton (headlines, all caps) and Inter are already loaded. In canvas use ctx.font = \"140px Anton\" or \"48px Inter\". Use no other fonts, no @font-face and no @import.",
    "Text: at most 4 words in total, every one taken from the spoken words, each listed in visibleText. Show a number only if he says it, written the way he said it (4:40, 90%, 26), and list each spoken number you show in numbers. A number that counts must only go up toward the spoken value, never down, and land on the spoken value by the last frame. Show no other digits anywhere, so no day numbers, no axis labels, no tick labels. If he says no number, show no digits at all. Every word in the markup must appear in visibleText. In the script never write a number inside a string except the spoken figure; keep other numbers as plain numbers.",
    "Never show faces, people, hands, silhouettes, avatars or emoji. Never a fake dashboard, app screen, screenshot, browser or chat window, logo or brand name. Never clip art, mascots, cartoon or childish shapes.",
    "Style: Apple keynote or Stripe motion. Flat geometric shapes with sharp or slightly rounded corners, strong contrast, lots of negative space, thick lines (6 px or more).",
    "Layout on the 1080 by 1920 frame: keep all content inside x 150 to 900 and y 200 to 1150. Nothing at x above 900 from y 672 down. Keep the caption band below about y 1250 quiet. Use it like this: the anchor type sits in the headline zone, y 240 to 440, centred on x 525, never above y 220, and no wider than 700 px (a long word gets a smaller size to fit, but never below 120 px; leave 20 px of air each side). The big drawn object fills the object zone, y 500 to 1100, and is 700 to 740 px wide centred on x 525, so a safe margin stays around it. Do not leave the object zone small or half empty. Polish: keep every number and word at least 24 px inside any box, bar or header that holds it, never touching an edge. Draw round things (a clock face, a dial) with ctx.arc at equal width and height, never with a non-uniform scale. The last frame must say the line at a glance: if the line says empty, the end state is dark and empty, not filled or bright. Keep the object bottom at or above y 1100 even at its biggest, and give blocks and cells solid fills, never faded half-dark ones. Let the motion keep going until the last frame, with no frozen last half second. Start state and end state must differ: the first frame never already shows the final answer, and the reveal moves one way, smoothly, not on and off. Text keeps one colour; never let a fill edge cut through glyphs, and keep letter spacing at least 4 px. Check that the code parses: every brace closed and nothing after the last function that breaks it.",
    "Technique: your markup goes inside #stage (a 1080 by 1920 layer): one <canvas id=\"c\" width=\"1080\" height=\"1920\">, inline SVG or divs. Write function draw(t) in the script, where t is the time in seconds from 0 to DURATION. draw(t) sets the whole picture from t alone, using only t and DURATION. It is called again and again and in any order, so it keeps no state, uses no timers, requestAnimationFrame, Date or Math.random (use rand(i), a fixed hash from 0 to 1), and does no DOM measuring inside draw. The page defines DURATION, BRAND and rand(i) for you; do not declare them again. Do not load anything from the network.",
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

const VISION_FLAGS = { good: ["literal", "legible", "insideSafeArea", "moving"], bad: ["clipArt", "childish", "people", "fakeUI", "inventedNumbers", "offBrand"] };

/** Every check a rendered graphic must pass. Anything not clearly good fails. */
export async function checkMotionGraphic({ file, reply, pick = {}, shot, groups = [], spoken = "", dir = path.dirname(file), caption = {}, deps = {} }) {
  const runFn = deps.runFn || run, defects = [], W = MOTION_LIMITS.width, H = MOTION_LIMITS.height;
  const lineText = shot.text || groups[pick.line]?.text || "";
  const said = `${spoken} ${lineText}`;
  const result = { ok: false, defects, seen: "", motion: null, ocr: [], score: null, notes: [] };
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
  const declared = [...new Set((reply?.numbers || []).map(valueOf).filter((v) => v != null && spokenValues.has(v)))];
  const digitsOf = (t) => String(t).replace(/\D/g, "");
  const declaredDigits = [...new Set((reply?.numbers || []).filter((x) => { const v = valueOf(x); return v != null && declared.includes(v); }).map(digitsOf).filter(Boolean))];
  // Digits of everything he said, so a fragment of any spoken number ("4", "0", "40" of 4:40) is not another number.
  const spokenDigits = [...new Set([...numbersIn(said).map((n) => digitsOf(n.text)), ...[...ordinalValues(said)].map(String), ...declaredDigits].filter(Boolean))];
  let ocrFailed = false;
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
      // Drawn lines (a fence, bars) read as foreign letters or symbols; only text with Latin letters or digits is judged here. The picture check judges the drawn shapes.
      if (/[A-Za-z0-9]/.test(line.text) && (x0 < zone.left - 6 || x1 > rightLimit(zone, y0, y1) + 6 || y0 < zone.top - 6 || y1 > captionTop + 6)) defects.push(`the text "${line.text}" is outside the safe area at ${frame.time}s`);
      // Shapes (a row of crosses, box outlines) can read as "xxxxxxx" or as a low confidence scrap; real type reads cleanly.
      for (const w of wordsOf(line.text)) if (line.confidence >= 0.5 && !hasDigit(w) && !ocrWordOk(w, allowedWords)) defects.push(`the word "${w}" on screen at ${frame.time}s is not spoken`);
      // A row of box outlines reads as "1 1 1" or "7 7 7" to the text reader; that is not a number on screen.
      const parts = line.text.trim().split(/\s+/);
      const outlines = (parts.length >= 2 && parts.every((x) => x === parts[0] && /^\d$/.test(x))) || (line.text.trim().length === 1 && line.confidence < 0.6);
      if (!outlines) seen.push(...numbersIn(line.text));
    }
    // Numbers are judged on the last frame only: mid animation the text reader turns ticks and strokes into "2000" or "07".
    // (Invented numbers written into the code are caught by the static guard, and the picture check judges the rest.)
    // On the last frame every number must be one he said or a fragment of one ("4", "0", "40" or "$4" beside 4:40),
    // and each number the graphic declared must be there.
    if (last) {
      for (let k = seen.length - 1; k >= 0; k--) {
        const d = digitsOf(seen[k].text);
        if (d && !spokenValues.has(seen[k].value) && spokenDigits.some((full) => full.length > d.length && full.includes(d))) seen.splice(k, 1);
      }
      for (const n of seen) if (n.value == null || !spokenValues.has(n.value)) defects.push(`the number ${n.text} on screen at the last frame ${frame.time}s is not what he said`);
      for (const v of declared) if (!seen.some((n) => n.value === v)) defects.push(`a spoken number is not on screen at the last frame ${frame.time}s`);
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
Scale: each tile is exactly one third of the real frame (360 by 640 for 1080 by 1920), so multiply any position or size you read from a tile by 3 before you compare it with the limits below. The lower part of the real frame is left empty on purpose, because captions and the platform buttons sit there; an empty lower half is correct and is never a defect. Content that touches but stays inside the limits is inside the limits.
First describe what you see in plain words, frame by frame, before you judge anything. Then answer each question strictly: if unsure, answer the way that fails the graphic.
literal: it shows what those spoken words literally say, as one clear idea.
clipArt: it looks like clip art or a stock icon pack. childish: it has mascots, cartoons or childish shapes.
people: it shows any face, person, hand, silhouette, avatar or emoji.
fakeUI: it shows a fake dashboard, app screen, screenshot, browser, chat window or logo.
inventedNumbers: it shows a number that is not in the spoken words, apart from a count up that lands on the spoken number.
legible: every word is large, sharp and easy to read.
insideSafeArea: true unless content actually goes past x 150 to 900 or y 200 to 1150 of the frame, into the top bar or the caption band. Content that sits close to a limit but not past it is inside.
moving: the frames clearly change from one to the next.
offBrand: anything beyond an obsidian background, bone text and lines and one gold accent, or any glow, gloss, shadow, blue or purple.
score: a whole number from 1 to 10 for "would a top motion designer ship this as a 2 second social cutaway": 10 is Apple keynote or Stripe quality, 7 is good enough to ship, 4 is amateur. Small polish points go in polish, not in the hard answers above; only a real failure of a hard answer makes it false.
Reply JSON only: {"seen":"...","score":8,"polish":["..."],"literal":true,"clipArt":false,"childish":false,"people":false,"fakeUI":false,"inventedNumbers":false,"legible":true,"insideSafeArea":true,"moving":true,"offBrand":false,"why":"..."}`;
    let verdict;
    for (let attempt = 0; attempt < 2 && !verdict; attempt++) {
      try { const v = visionJSON(await look(ask, { cwd: evidence })); if (typeof v.seen === "string" && v.seen.trim()) verdict = v; } catch {}
    }
    if (!verdict) defects.push("the visual check gave no usable answer");
    else {
      result.seen = verdict.seen;
      for (const key of VISION_FLAGS.good) if (verdict[key] !== true) defects.push(`the visual check says it is not ${key}${verdict.why ? `: ${String(verdict.why).split("\n")[0]}` : ""}`);
      for (const key of VISION_FLAGS.bad) if (verdict[key] !== false) defects.push(`the visual check flags ${key}${verdict.why ? `: ${String(verdict.why).split("\n")[0]}` : ""}`);
      const notes = [...(Array.isArray(verdict.polish) ? verdict.polish : []), ...(Array.isArray(verdict.defects) ? verdict.defects : [])].map(String).filter(Boolean);
      result.score = Number(verdict.score);
      result.notes = notes;
      if (!(result.score >= 1 && result.score <= 10)) defects.push("the visual check gave no 1 to 10 score");
      else if (result.score < MOTION_SHIP_SCORE) defects.push(`the visual check scores it ${result.score} of 10 and ${MOTION_SHIP_SCORE} is needed to ship${notes.length ? `: ${notes.join("; ")}` : ""}`);
    }
  } catch (e) { defects.push(`the visual check failed: ${String(e.message).split("\n")[0]}`); }
  return finish();
}

// ---- the route ------------------------------------------------------------------------------------------------------

/** One graphic for one pick, or null. Three Codex tries by default (broll.motionTries); each retry is told what failed. */
export async function makeMotionGraphic({ pick, shot, groups, dir, settings = {}, style = {}, caption = {}, deps = {} }) {
  if (settings.motionGraphics !== true) return null;
  const has = deps.hasCodex || hasCodex, paused = deps.codexPausedUntil || codexPausedUntil, exec = deps.codexExec || codexExec;
  if (!has()) { brollStep(pick, "motion graphic skipped: Codex is not signed in", deps); return null; }
  if (paused()) { brollStep(pick, "motion graphic skipped: Codex is paused after a rate limit", deps); return null; }
  const folder = ensureDir(path.join(dir, `motion-${pick.line}-${shot.start}`));
  const spoken = spokenInShot(shot, groups, { len: shot.duration }), lineText = shot.text || groups[pick.line]?.text || "";
  let defects = [];
  const tries = Math.max(1, Math.min(5, Number(settings.motionTries) || 3));
  for (let attempt = 1; attempt <= tries; attempt++) {
    // Everything an attempt produced stays in attempt-N/, even when the static guard stops it, so a rejection can be read.
    const keep = ensureDir(path.join(folder, `attempt-${attempt}`));
    const record = (stage, list, extra = {}) => {
      try {
        writeJSON(path.join(keep, "outcome.json"), { stage, defects: list, ...extra });
        for (const name of ["graphic.mp4", "verdict.json", "timeline-1.png"]) if (stage !== "guard" && stage !== "codex" && fs.existsSync(path.join(folder, name))) fs.copyFileSync(path.join(folder, name), path.join(keep, name));
      } catch {}
    };
    const later = (why) => brollStep(pick, attempt < tries ? `motion graphic retry: ${why}` : `motion graphic rejected: ${why}`, deps);
    let reply;
    try {
      const raw = await exec(motionGraphicPrompt({ pick, shot, spoken, lineText, duration: shot.duration, colors: style.colors, defects }), { cwd: folder, schema: MOTION_SCHEMA, timeoutMs: 600000, effort: "high", model: settings.motionModel || MOTION_MODEL });
      try { fs.writeFileSync(path.join(keep, "raw.txt"), String(raw)); } catch {}
      reply = firstJSON(raw);
    } catch (e) {
      if (e instanceof CodexLimited) { brollStep(pick, "motion graphic rejected: Codex hit its rate limit", deps); return null; }
      defects = [`the reply was not usable: ${String(e.message).split("\n")[0]}`];
      record("codex", defects);
      later(defects[0]);
      continue;
    }
    try { writeJSON(path.join(keep, "reply.json"), reply); } catch {}
    const problems = staticGuard(reply, { spoken, lineText, colors: style.colors });
    if (problems.length) { defects = problems; record("guard", problems); later(problems.join("; ")); continue; }
    let file;
    try { file = await renderMotionGraphic({ reply, dir: folder, duration: shot.duration, style, deps }); }
    catch (e) { defects = [`the render failed: ${String(e.message).split("\n")[0]}`]; record("render", defects); later(defects[0]); continue; }
    let checked;
    try { checked = await checkMotionGraphic({ file, reply, pick, shot, groups, spoken, dir: folder, caption, deps }); }
    catch (e) { checked = { ok: false, defects: [`the check failed: ${String(e.message).split("\n")[0]}`] }; }
    if (!checked.ok) { defects = checked.defects; record("check", defects, { seen: checked.seen, motion: checked.motion }); later(defects.join("; ")); continue; }
    record("pass", [], { seen: checked.seen, motion: checked.motion });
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

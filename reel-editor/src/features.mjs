import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { hookBlockHeight } from "./placement.mjs";
import { CARD_RULES, cardWords, cardOccupancy, maxMajorEvents } from "./preflight.mjs";
import { PKG_ROOT, r3, readJSON, writeJSON } from "./util.mjs";

/** Engagement asks, in reading order. Ordinary uses such as "save money" are not asks. */
export function findAsks(line) {
  const text = String(line || "").trim().replace(/^[-–—•*]+\s+/, "");
  const start = "(?:^|[.!?;,&—–―‒]\\s*|\\s+-{1,2}\\s+|\\b(?:please|then|and|or|also|remember to|you can|don't forget to|do not forget to|make sure to|make sure you)\\s+)";
  const patterns = {
    save: new RegExp(start + "save\\s+(?:(?:this|the)\\s+)?(?:this|it|post|reel|video|tip|checklist|for\\s+later|and)\\b", "i"),
    send: new RegExp(start + "send\\s+(?:(?:this|the)\\s+)?(?:this|it|post|reel|video|to)\\b", "i"),
    share: new RegExp(start + "share\\s+(?:(?:this|the)\\s+)?(?:this|it|post|reel|video|with|to)\\b", "i"),
    comment: new RegExp(start + "(?:comment\\s+(?!from\\b|by\\b|was\\b|is\\b|about\\b)\\S+|(?:leave|drop|add)\\s+(?:a|your)\\s+comment\\b)", "i"),
    // "DM automations", "DM responses" and the like name a thing, not an ask.
    dm: new RegExp(start + "(?:dm\\s+(?!(?:automations?|responses?|replies|inbox|inboxes|setters?|setting|flows?|funnels?|sequences?|conversations?|threads?|campaigns?|outreach|leads?)\\b)\\S+|(?:send|drop|message)\\s+(?:me|us)\\b)", "i"),
    follow: new RegExp(start + "follow\\s+(?:me\\b|us\\b|for\\b|along\\b|@|this\\s+(?:page|account)\\b)", "i"),
    link: /\b(?:click|tap|visit|check|use|hit|open)\s+(?:on\s+)?(?:the\s+)?link\b|\blink\s+in\s+(?:(?:my|the)\s+)?bio\b/i,
  };
  return Object.entries(patterns).flatMap(([ask, pattern]) =>
    [...text.matchAll(new RegExp(pattern.source, "gi"))].map((match) => ({ ask, at: match.index })))
    .sort((a, b) => a.at - b.at).map(({ ask }) => ask);
}

const tokens = (text) => String(text || "").replace(/\*/g, "").toLowerCase().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
const NUMBER = /\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|first|second|third)\b/i;
const TIME = /\b(?:seconds?|minutes?|hours?|days?|weeks?|months?|years?|today|tomorrow|yesterday)\b/i;

function hookLines(plan) {
  if (!plan.hook) return 0;
  const W = plan.canvas?.width || 1080, H = plan.canvas?.height || 1920;
  const style = plan.style?.hook || {};
  const fontPx = Math.round((style.fontSizeFrac || 0.052) * H * (style.style === "headline" ? 1.08 : 1));
  const list = plan.hook.words || tokens(plan.hook.text).map((text) => ({ text }));
  const height = hookBlockHeight(list, { W, H, fontPx });
  return Math.max(1, Math.round((height * H - 0.42 * fontPx) / fontPx));
}

function promisedPhraseAt(plan) {
  const hook = tokens(plan.hook?.text);
  const spoken = (plan.words || []).map((w) => ({ ...w, token: tokens(w.text)[0] || "" })).filter((w) => w.token);
  if (!hook.length || !spoken.length) return null;
  let best = null;
  for (let hi = 0; hi < hook.length; hi++) {
    for (let wi = 0; wi < spoken.length; wi++) {
      let n = 0;
      while (hi + n < hook.length && wi + n < spoken.length && hook[hi + n] === spoken[wi + n].token) n++;
      if (!best || n > best.n) best = { n, at: spoken[wi].start };
    }
  }
  return best && best.n >= Math.max(2, Math.ceil(hook.length / 2)) ? r3(best.at) : null;
}

function overlap(card, plan) {
  const start = +card.start || 0, end = start + (+card.duration || 0);
  const captionTokens = new Set((plan.captions || []).filter((c) => (+c.start || 0) < end && (+c.end || 0) > start).flatMap((c) => tokens(c.text)));
  const graphicTokens = cardWords(card).map((w) => tokens(w)[0]).filter(Boolean);
  const same = [...new Set(graphicTokens.filter((w) => captionTokens.has(w)))];
  return { ratio: graphicTokens.length ? r3(graphicTokens.filter((w) => captionTokens.has(w)).length / graphicTokens.length) : 0, words: same };
}

function informationRole(card, captionOverlap) {
  if (["message", "quote", "stat", "bars"].includes(card.type)) return "proof";
  if (["list", "steps", "compare", "chapter", "timeline", "progress"].includes(card.type)) return "orient";
  if (captionOverlap >= 0.6) return "repeat";
  return "new";
}

function visibleAtZero(plan) {
  let n = plan.hook && (+plan.hook.start || 0) <= 1 / 30 ? tokens(plan.hook.text).length : 0;
  for (const c of plan.captions || []) if ((+c.start || 0) <= 0 && (+c.end || 0) > 0) n += tokens(c.text).length;
  for (const g of plan.graphics || []) if ((+g.start || 0) <= 0 && (+g.start || 0) + (+g.duration || 0) > 0) n += cardWords(g).length;
  return n;
}

export function editorGitSha(cwd = PKG_ROOT) {
  try { return execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; } catch { return null; }
}

export function makeFeatures(plan, { gitSha, sceneSchema, cuts, createdAt = new Date().toISOString() } = {}) {
  const graphics = plan.graphics || [];
  const reading = { ...CARD_RULES, ...(plan.style?.preflight?.cards || {}) };
  const schema = sceneSchema ?? plan.scenes?.schema ?? 1;
  const types = [...new Set(graphics.map((g) => g.type).filter(Boolean))].sort();
  const graphicVersions = types.map((type) => ({ type, version: Math.max(...graphics.filter((g) => g.type === type).map((g) => Number(g.version ?? schema) || 1)) }));
  const hookText = String(plan.hook?.text || "").replace(/\*/g, "");
  const firstBroll = plan.coldOpen ? (plan.coldOpen.file || plan.coldOpen.src || plan.broll?.[0]?.file || plan.broll?.[0]?.src || null) : null;
  const featureGraphics = graphics.map((card) => {
    const wordCount = cardWords(card).length;
    const hold = +card.duration || 0;
    const readableSeconds = Math.max(0, hold - reading.orientationSeconds);
    const readingBudgetWords = Math.max(0, Math.floor(readableSeconds / (60 / reading.readingWpm)));
    const caption = overlap(card, plan);
    return {
      type: card.type || "card",
      version: Number(card.version ?? schema) || 1,
      start: r3(+card.start || 0),
      end: r3((+card.start || 0) + hold),
      wordCount,
      wordsPerSecond: readableSeconds ? r3(wordCount / readableSeconds) : null,
      wordsPerSecondBudgetUsed: readingBudgetWords ? r3(wordCount / readingBudgetWords) : null,
      readingBudgetWords,
      informationRole: informationRole(card, caption.ratio),
      captionOverlap: caption.ratio,
      captionOverlapWords: caption.words,
    };
  });
  const hookTokens = tokens(hookText);
  const duration = plan.video?.duration || 0;
  const firstCard = featureGraphics.length ? Math.min(...featureGraphics.map((g) => g.start)) : null;
  const cutsByReason = Object.create(null);
  for (const cut of cuts?.removed || []) {
    const reason = cut.reason || "unknown";
    const group = cutsByReason[reason] ||= { count: 0, seconds: 0 };
    group.count++;
    group.seconds += Math.max(0, cut.end - cut.start);
  }
  for (const group of Object.values(cutsByReason)) group.seconds = r3(group.seconds);
  const firstWordAt = (plan.words || []).filter((w) => Number.isFinite(w.start)).map((w) => w.start);
  const wordEnds = (plan.words || []).filter((w) => Number.isFinite(w.end)).map((w) => w.end);
  const firstCaption = [...(plan.captions || [])].sort((a, b) => a.start - b.start)[0];
  // Everything a viewer sees as a card, not just the classic graphics: pro overlays and evidence (screenshots, proof)
  // live in their own arrays. Counting only plan.graphics missed them (found 2026-11-29; the postmortem needs them).
  const span = (g) => { const start = +g.start || 0; const end = Number.isFinite(+g.end) && +g.end > start ? +g.end : start + (+g.duration || 0); return { start: r3(start), end: r3(end) }; };
  const proSeen = (Array.isArray(plan.proGraphics) ? plan.proGraphics : []).map((g) => ({ type: g.type || g.root || "pro", ...span(g) }));
  const evidenceSeen = (Array.isArray(plan.evidence) ? plan.evidence : []).map((e) => ({ type: e.layout || e.type || "evidence", ...span(e) }));
  const anyStarts = [...featureGraphics, ...proSeen, ...evidenceSeen].map((g) => g.start);
  return {
    recordSchema: 1,
    record: {
      source: { path: plan.source || null, basename: plan.source ? path.basename(plan.source) : null },
      preset: plan.preset || plan.style?.name || null,
      look: plan.style?.look || graphics.find((g) => g.look)?.look || graphics[0]?.skin || plan.style?.name || null,
      style: plan.style?.name || null,
      sourceDuration: cuts?.originalDuration ?? null,
      finishedDuration: cuts?.keptDuration ?? plan.video?.duration ?? null,
      cutsByReason: Object.fromEntries(Object.entries(cutsByReason)),
      zoomCount: (plan.zooms || []).filter((z) => !z.cut && z.scale > 1).length,
      broll: { count: (plan.broll || []).length, seconds: r3((plan.broll || []).reduce((n, b) => n + Math.max(0, b.duration ?? (b.end - b.start)), 0)) },
      coldOpen: !!plan.coldOpen,
      hookText,
      opening: { firstWordAt: firstWordAt.length ? Math.min(...firstWordAt) : null, firstCaption: firstCaption?.text ?? null },
      ending: plan.ending ? structuredClone(plan.ending) : { lastWordEnd: wordEnds.length ? Math.max(...wordEnds) : null },
      captionEnding: null,
      captionAsks: [],
      createdAt,
    },
    experiment: {
      graphics: graphicVersions,
      graphicsEnabled: plan.style?.graphics?.enabled ?? (graphics.length > 0),
      graphicsSchema: schema,
      preset: plan.preset || plan.style?.name || null,
      look: plan.style?.look || graphics.find((g) => g.look)?.look || graphics[0]?.skin || null,
      editorGitSha: gitSha === undefined ? editorGitSha() : gitSha,
    },
    hook: {
      text: hookText,
      wordCount: hookTokens.length,
      lineCount: hookLines(plan),
      hasNumber: NUMBER.test(hookText),
      hasTime: TIME.test(hookText),
      hasQuote: /["“”]/.test(hookText),
      promisedPhraseAt: promisedPhraseAt(plan),
    },
    frameZero: {
      // A proof-first variant opens on its proof image or clip (plan.opener), which used to be labelled "speaker".
      source: plan.opener ? "proof-opener" : plan.coldOpen ? "cold-open" : "speaker",
      ...(plan.opener ? { openerKind: plan.opener.kind || null } : {}),
      brollAsset: firstBroll,
      visibleWordCount: visibleAtZero(plan),
    },
    graphics: featureGraphics,
    visible: { pro: proSeen, evidence: evidenceSeen },
    derived: {
      firstCardDelay: firstCard,
      cardCount: graphics.length,
      proCardCount: proSeen.length,
      evidenceCount: evidenceSeen.length,
      allCardCount: featureGraphics.length + proSeen.length + evidenceSeen.length,
      firstAnyCardDelay: anyStarts.length ? Math.min(...anyStarts) : null,
      occupancyPct: r3(cardOccupancy(graphics, duration) * 100),
      majorEventsPer10s: maxMajorEvents(plan, 10),
    },
    performance: {},
  };
}

export function writeFeatures(dir, plan, options = {}) {
  const file = path.join(dir, "analytics-features.json");
  const cutsFile = path.join(dir, "cuts.json");
  const cuts = fs.existsSync(cutsFile) ? readJSON(cutsFile) : options.cuts;
  writeJSON(file, makeFeatures(plan, { ...options, cuts }));
  const captionFile = path.join(dir, "caption.txt");
  if (fs.existsSync(captionFile)) addCaptionToFeatures(dir, fs.readFileSync(captionFile, "utf8"));
  return file;
}

/** Update only caption metadata. A caption can also be written before a sidecar exists. */
export function addCaptionToFeatures(dir, captionText) {
  const file = path.join(dir, "analytics-features.json");
  if (!fs.existsSync(file)) return;
  const features = readJSON(file);
  const lines = String(captionText || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  features.recordSchema = 1;
  features.record ||= {};
  features.record.captionEnding = lines.at(-1) ?? null;
  features.record.captionAsks = lines.flatMap(findAsks);
  writeJSON(file, features);
}

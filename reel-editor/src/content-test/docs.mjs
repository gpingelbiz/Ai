import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { esc, noDashes, norm } from "../text.mjs";
import { checkCopy } from "./copy-check.mjs";

const EXPLAINER = new URL("../../kit/content-test/explainer.html", import.meta.url);
const s = (value) => esc(value ?? "");
const copy = (value) => s(noDashes(value));
const number = (pick, index) => Number(pick.n ?? index + 1);
const reelTitle = (reel, n) => copy(reel.title) || `Reel ${n}`;
const burned = (pick) => pick.burned === true;
const pres = (text) => `<pre style="white-space: pre-wrap; font-family: inherit;">${s(String(text ?? "").trimEnd())}</pre>`;
const gateVerdict = (gate) => String(gate?.verdict ?? gate?.status ?? "").trim().toUpperCase();
const isHeld = (verdict) => verdict === "HOLD" || verdict === "HELD";

function page(title, content, style = "") {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${s(title)}</title>${style}</head>
<body>
${content}
</body></html>\n`;
}

export function buildCaptionsDoc(captions) {
  const title = `Captions for the ${captions.length} ${captions.length === 1 ? "Reel" : "Reels"}`;
  const reels = captions.map((caption, i) => `<section>
<h2>${reelTitle(caption, number(caption, i))}</h2>
${pres(caption.text)}
</section>`);
  return page(title, [`<h1>${title}</h1>`, ...reels].join("\n"));
}

function field(value) {
  return noDashes(Array.isArray(value) ? value.filter(Boolean).join(", ") : value);
}

export function buildExplainer({ name, firstName, business, audience, terms, topics, look, count, byline, picks = [] } = {}) {
  const fields = {
    name: field(name) || "you",
    firstName: field(firstName) || field(name).split(/\s+/)[0],
    business: field(business),
    audience: field(audience) || "the people you coach",
    terms: field(terms),
    topics: field(topics) || field(picks.map((pick) => pick.topic || pick.title)),
    look: field(look) || "a consistent reel style",
    count: count ?? picks.length,
    byline: field(byline),
    keptCaptions: picks.some(burned),
    addedCaptions: picks.some((pick) => !burned(pick)),
  };
  return readFileSync(EXPLAINER, "utf8")
    .replace(/{{#(\w+)}}([\s\S]*?){{\/\1}}/g, (_, key, body) => fields[key] ? body : "")
    .replace(/{{(\w+)}}/g, (_, key) => s(fields[key]).replaceAll("{{", "&#123;&#123;"));
}

function highlightedHook(pick) {
  const hook = pick.hook;
  const original = typeof hook === "string" ? hook : hook?.text ?? "";
  const { cleaned } = checkCopy(original, original);
  const accent = pick.accentWord ?? pick.accent ?? hook?.accentWord ?? hook?.accent ?? hook?.emphasis;
  const word = Number.isInteger(accent) ? original.trim().split(/\s+/)[accent] : accent;
  const wanted = norm(word ?? "");
  let marked = false;
  return cleaned.split(/(\s+)/).map((part) => {
    if (marked || !wanted || norm(part) !== wanted) return s(part);
    marked = true;
    return `<mark>${s(part)}</mark>`;
  }).join("");
}

export function buildReview(picks, captions, { gates = new Map(), accent } = {}) {
  const byReel = new Map(captions.map((caption, i) => [number(caption, i), caption]));
  const color = /^#[0-9a-f]{6}$/i.test(accent ?? "") ? accent : "#8a6417";
  const cards = picks.map((pick, i) => {
    const n = number(pick, i);
    const caption = byReel.get(n);
    const gate = gates.get(n);
    const verdict = gateVerdict(gate);
    const held = isHeld(verdict);
    const problems = [...(pick.problems ?? []), ...(caption?.problems ?? []), ...(gate?.problems ?? [])]
      .map((problem) => typeof problem === "string" ? problem : problem.message ?? problem.note ?? problem.code)
      .filter(Boolean);
    return `<article>
<h2>${reelTitle(pick, n)}</h2>
<p><strong>Hook</strong> ${highlightedHook(pick)}</p>
<p><strong>Why</strong> ${copy(pick.why)}</p>
<p><strong>Burned captions</strong> ${burned(pick) ? "Yes. Existing captions kept." : "No. Brand captions added."}</p>
${verdict ? `<p${held ? ' class="problem"' : ""}><strong>Render gate</strong> ${held ? "HELD" : copy(verdict)}</p>` : ""}
<h3>Caption</h3>
${caption?.text ? pres(caption.text) : '<p class="problem">No caption available.</p>'}
${problems.length ? `<ul class="problem">${[...new Set(problems)].map((problem) => `<li>${copy(problem)}</li>`).join("")}</ul>` : ""}
</article>`;
  });
  const style = `<style>
body { margin: 2rem auto; padding: 0 1rem; max-width: 48rem; font: 1rem/1.45 system-ui, sans-serif; color: #202124; }
article { border: 1px solid #d8d9dc; border-radius: .75rem; padding: 1rem 1.25rem; margin: 1rem 0; }
article h2 { margin-top: 0; }
mark { color: inherit; background: #fff1c6; text-decoration: underline 2px ${color}; }
.problem { color: #a31515; }
</style>`;
  return page("Review the reels", ["<h1>Review the reels</h1>", ...cards].join("\n"), style);
}

async function optional(read, fallback) {
  try { return await read(); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}

const readJSON = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

export async function review(run, deps = {}) {
  const { dir, brand, config = {} } = run;
  const data = await readJSON(path.join(dir, "picks.json"));
  const picks = Array.isArray(data) ? data : data.picks;
  const { captions } = await readJSON(path.join(dir, "captions.json"));
  const work = path.join(dir, "work");
  const entries = await optional(() => fs.readdir(work, { withFileTypes: true }), []);
  const gates = new Map();
  for (const [i, pick] of picks.entries()) {
    const n = number(pick, i);
    const prefix = `${String(n).padStart(2, "0")}-`;
    for (const entry of entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))) {
      const gate = await optional(() => readJSON(path.join(work, entry.name, "gate.json")), null);
      if (gate) gates.set(n, gate);
      if (isHeld(gateVerdict(gate))) break;
    }
  }

  const identity = brand?.identity;
  const explainer = buildExplainer({
    name: config.name ?? brand?.name ?? identity?.name,
    firstName: config.firstName ?? brand?.firstName ?? identity?.firstName,
    business: config.business ?? brand?.business ?? identity?.business,
    audience: config.audience ?? brand?.audience ?? identity?.audience,
    terms: config.terms ?? brand?.terms,
    topics: config.topics,
    look: config.look ?? (typeof brand?.look === "string" ? brand.look : brand ? "your colors and type" : undefined),
    byline: config.byline,
    picks,
  });
  const staging = path.join(dir, "captions");
  await fs.mkdir(staging, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(dir, "REVIEW.html"), buildReview(picks, captions, { gates, accent: brand?.colors?.accent })),
    fs.writeFile(path.join(staging, "Captions.html"), buildCaptionsDoc(captions)),
    fs.writeFile(path.join(staging, "How the content system works.html"), explainer),
  ]);
  run.log?.("Wrote the review, captions and explainer documents");
}

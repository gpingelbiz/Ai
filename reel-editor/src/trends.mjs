import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { claudeBinary, firstJSON } from "./claude.mjs";
import { connectorPrefix, detectConnectors, toolPrompt } from "./studio-metricool.mjs";
import { takeLock } from "./content-studio.mjs";
import { clientStatus } from "./client-status.mjs";
import { readJSON, writeJSON } from "./util.mjs";

const SOURCES = ["sandcastles", "instagram"];
const HOUR = 3600000;
const DAY = 24 * HOUR;
const day = (now) => new Date(now).toISOString().slice(0, 10);
const age = (record, now) => Date.parse(day(now)) - Date.parse(record?.pulled);
const trendFile = (paths, name) => path.join(paths.state, "trends", name);
const read = (file) => { try { return readJSON(file); } catch { return null; } };
const clean = (value) => typeof value === "string" ? value.trim() : "";
const scoreOf = (row) => {
  const score = Number(row?.outlier_score);
  return Number.isFinite(score) ? score : 0;
};

export function reduceSandcastles(rows) {
  const hooks = [], formats = [], topics = [];
  // The hooks, formats and topics calls return many of the same videos; keep each pattern once, at its best score.
  const seen = new Set();
  const add = (list, key, item) => { if (!seen.has(key)) { seen.add(key); list.push(item); } };
  for (const row of [...rows].sort((a, b) => scoreOf(b) - scoreOf(a))) {
    const score = scoreOf(row);
    const pattern = clean(row?.spoken_hook_madlib), type = clean(row?.format_type);
    const category = clean(row?.format_category), topic = clean(row?.topic);
    if (pattern) add(hooks, `h:${pattern}`, { pattern, category: clean(row.spoken_hook_category), score });
    if (type || category) add(formats, `f:${type}|${category}`, { type, category, score });
    if (topic) add(topics, `t:${topic}`, { topic, score });
  }
  return { hooks, formats, topics };
}

const run = promisify(execFile);
async function sandcastlesCall(connector, tool, input) {
  const name = `${connectorPrefix(connector)}${tool}`;
  const { stdout } = await run(claudeBinary(), [
    "-p", toolPrompt(name, input), "--tools", "ToolSearch", "--allowedTools", name, "--output-format", "text",
  ], { cwd: os.tmpdir(), timeout: 300000, killSignal: "SIGKILL" });
  const reply = stdout.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try { return JSON.parse(reply); } catch { return firstJSON(reply); }
}

const NOTES = {
  ok: "trends are up to date.",
  partial: "some trends could not be loaded. The kit tries again tomorrow.",
  failed: "could not be reached. The kit tries again tomorrow.",
  "not-connected": "not connected. Connect Sandcastles in Claude so your posts follow what is winning on Instagram.",
  "tier-blocked": "your Sandcastles plan does not include these trends.",
  empty: "no trends came back yet. Add a few accounts in your space to your Sandcastles watchlist.",
  unavailable: "not available right now.",
};

// Sandcastles answers {"videos":[...]} for hooks and formats; take the named list first, then any list it sent.
function replyRows(reply, key) {
  if (Array.isArray(reply)) return reply;
  for (const value of [reply?.[key], reply?.videos, reply?.rows, reply?.results, reply?.data, reply?.data?.[key], reply?.data?.videos, reply?.data?.rows]) {
    if (Array.isArray(value)) return value;
  }
  const lists = Object.values(reply && typeof reply === "object" ? reply : {}).filter(Array.isArray);
  return lists.length === 1 ? lists[0] : null;
}

function nicheQuery(studio) {
  const brand = studio.brand;
  const positioning = studio.guide?.match(/(?:one.liner|niche|audience)\s*:\**\s*([^\n]+)/i)?.[1];
  return (clean(brand?.niche) || clean(brand?.credential) || clean(positioning).replace(/[*"]/g, "") ||
    clean(studio.config?.mix?.[0]?.pillar) || "content in my niche").slice(0, 100).trim();
}

const TIER_BLOCKED = /tier[-_ ]blocked|upgrade|subscription|pricing plan|plan required|paid plan|higher (?:tier|plan)|(?:current|your) (?:tier|plan)|payment required/i;
const EMPTY_WATCHLIST = /watchlist.*(?:empty|no accounts|no creators)|empty watchlist|watchlist_empty|no (?:accounts|creators).*watchlist/i;

export async function pullSandcastles(studio, deps = {}) {
  const finish = (status, patterns = reduceSandcastles([])) => ({ status, note: NOTES[status], ...patterns });
  let connector;
  try { connector = (await (deps.detectConnectors || detectConnectors)()).sandcastles; }
  catch { return finish("failed"); }
  if (!connector?.connected || !connector.name) return finish("not-connected");

  const call = deps.sandcastlesCall || sandcastlesCall;
  const fetchRows = async (key, input) => {
    let problem;
    try {
      const reply = await call(connector.name, `top_${key}`, input);
      problem = typeof reply === "string" ? reply : JSON.stringify([reply?.status, reply?.code, reply?.error, reply?.message]);
      const rows = replyRows(reply, key);
      if (rows && !reply?.error && !TIER_BLOCKED.test(problem)) return { status: "ok", rows };
    } catch (error) { problem = String(error); }
    if (TIER_BLOCKED.test(problem)) return { status: "tier-blocked", rows: [] };
    if (input.scope === "watchlist" && EMPTY_WATCHLIST.test(problem)) return { status: "ok", rows: [], emptyWatchlist: true };
    return { status: "failed", rows: [] };
  };

  const input = { scope: "watchlist", limit: 50, lookback_days: 30 };
  let hooks = await fetchRows("hooks", input);
  let formats = await fetchRows("formats", input);
  if (hooks.emptyWatchlist || formats.emptyWatchlist || [hooks, formats].every((r) => r.status === "ok" && !r.rows.length)) {
    const all = { ...input, scope: "all", query: nicheQuery(studio) };
    hooks = await fetchRows("hooks", all);
    formats = await fetchRows("formats", all);
  }
  const topics = await fetchRows("topics", { limit: 50 });
  const patterns = reduceSandcastles([...hooks.rows, ...formats.rows, ...topics.rows]);
  const hasPatterns = Object.values(patterns).some((rows) => rows.length);
  const results = [hooks, formats, topics];
  if (results.some((r) => r.status === "tier-blocked")) return finish("tier-blocked", patterns);
  if (results.some((r) => r.status === "failed")) return finish(hasPatterns ? "partial" : "failed", patterns);
  return finish(hasPatterns ? "ok" : "empty", patterns);
}

export function readTrends(paths, { now = new Date() } = {}) {
  return Object.fromEntries(SOURCES.map((source) => {
    const record = read(trendFile(paths, `${source}.json`));
    const elapsed = age(record, now);
    return [source, { status: null, pulled: null, ...record, fresh: elapsed >= 0 && elapsed <= 8 * DAY }];
  }));
}

export async function refreshTrends(studio, { now = new Date(), deps = {}, pull = false, force = false } = {}) {
  try {
    const { paths, config } = studio;
    if (config.trends?.enabled === false) return;
    const messages = [];
    for (const source of SOURCES) {
      if (source === "instagram" && config.trends?.instagram === false) continue;
      const file = trendFile(paths, `${source}.json`);
      const attempt = trendFile(paths, `${source}.last-try.json`);
      const due = () => {
        const elapsed = age(read(file), now);
        const last = Date.parse(read(attempt));
        return (pull || force || !(elapsed >= 0 && elapsed <= 7 * DAY)) && (force || !(new Date(now) - last < 20 * HOUR));
      };
      try {
        if (!due()) continue;
        const unlock = takeLock({ state: path.dirname(file), lock: trendFile(paths, `${source}.lock`) }, source);
        if (!unlock) continue;
        try {
          if (!due()) continue;
          writeJSON(attempt, new Date(now).toISOString());
          const base = { schema: 1, source, pulled: day(now) };
          if (source === "sandcastles") {
            writeJSON(file, { ...base, ...await pullSandcastles(studio, deps) });
          } else {
            try {
              const { scanInstagram } = await (deps.loadModule || ((file) => import(file)))("./ig-scan.mjs");
              await scanInstagram(studio, { now });
            } catch {
              writeJSON(file, { ...base, status: "unavailable", note: NOTES.unavailable,
                niche: { accounts: 0, posts: 0, byType: {}, byLook: {}, openers: [] },
                own: { handle: "", posts: 0, best: [] } });
            }
          }
          const { note } = read(file) || {};
          messages.push(`${source === "sandcastles" ? "Sandcastles" : "Instagram"}: ${note || NOTES.unavailable}`);
        } finally { unlock(); }
      } catch { messages.push(source === "sandcastles" ? "Sandcastles trends could not be saved." : "Instagram trends could not be saved."); }
    }
    if (messages.length) clientStatus(paths, "trends", messages.join(" "), new Date(now));
  } catch {}
}

const SHAPE = "Model the shape, never copy anyone's words.";

export function trendBrief({ sandcastles, instagram }, { format } = {}) {
  const lines = [];
  const add = (label, values) => {
    const items = [...new Set(values.map(clean).filter(Boolean))].slice(0, 5);
    if (items.length) lines.push(`${label}: ${items.map((item) => item.replace(/\s+/g, " ").slice(0, 70)).join("; ")}`);
  };
  if (sandcastles?.fresh) {
    add("Hook patterns", (sandcastles.hooks || []).map((hook) => hook.pattern));
    const formats = [...(sandcastles.formats || [])];
    formats.sort((a, b) => Number(b.type === format) - Number(a.type === format));
    add("Winning formats", formats.map(({ type, category }) => [type, category].filter(Boolean).join(" ")));
    add("Topics", (sandcastles.topics || []).map((topic) => topic.topic));
  }
  if (instagram?.fresh) {
    for (const [label, group] of [["Instagram types with lift", instagram.niche?.byType], ["Instagram looks with lift", instagram.niche?.byLook]]) {
      add(label, Object.entries(group || {}).filter(([, stats]) => stats?.lift > 0)
        .sort((a, b) => b[1].lift - a[1].lift).map(([name, stats]) => `${name} (${stats.lift} lift)`));
    }
  }
  if (!lines.length) return "";
  return `${lines.join("\n").slice(0, 1500 - SHAPE.length - 1).trimEnd()}\n${SHAPE}`;
}

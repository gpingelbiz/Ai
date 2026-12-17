import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleepFor } from "node:timers/promises";
import { writeJSON } from "./util.mjs";

const runAside = promisify(execFile);
const CALL_TIMEOUT = 44_000;
const SCAN_TIMEOUT = 6 * 60_000;

const notes = {
  ok: "Instagram scan finished.",
  partial: "Instagram results are available for some accounts.",
  failed: "The Instagram scan could not read any of the chosen accounts.",
  "no-aside": "The Aside command is missing. Run reel aside in Terminal to set it up.",
  "signed-out": "Open Aside and sign in to Instagram, then try again.",
  "no-accounts": "Add an Instagram handle to scan.",
};

function handleOf(value) {
  const handle = typeof value === "string" ? value.trim().replace(/^@/, "").toLowerCase() : "";
  return /^[a-z0-9._]{1,30}$/.test(handle) && !handle.startsWith(".") && !handle.endsWith(".") ? handle : null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "December 11, 2026" (as Instagram writes it) to 2026-12-11. */
function isoDate(text) {
  const m = String(text || "").match(/^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/);
  const month = m ? MONTHS.indexOf(m[1]) + 1 : 0;
  return month ? `${m[3]}-${String(month).padStart(2, "0")}-${m[2].padStart(2, "0")}` : null;
}

/** Each post read from the profile page and its own page: type, look, opener, date and lift (likes plus comments against this account's median). */
export function reduceProfile(json) {
  const posts = (Array.isArray(json?.posts) ? json.posts : []).map((post) => {
    const media = Number(post.media_type);
    const type = media === 8 ? "carousel" : media === 2 || post.product_type === "clips" ? "reel" : "static";
    const look = /\b(?:image|photo|picture) of (?:a |the )?text\b|^\s*text\b/i.test(post.alt || "") ? "text" : "photo";
    const opener = String(post.caption || "").split(/\r?\n/, 1)[0].replace(/@[\w.]+/g, "").trim().split(/\s+/).filter(Boolean).slice(0, 15).join(" ");
    return { type, look, engagement: (Number(post.likes) || 0) + (Number(post.comments) || 0), opener, date: isoDate(post.date) };
  });
  const counts = posts.map((post) => post.engagement).sort((a, b) => a - b);
  const middle = Math.floor(counts.length / 2);
  const median = counts.length % 2 ? counts[middle] : (counts[middle - 1] + counts[middle]) / 2;
  return posts.map(({ engagement, ...post }) => ({ ...post, lift: engagement / (median || 1) }));
}

function profileScript(handle) {
  // A tab of its own: openTab from a one-shot aside repl call closes when the call ends, so the client's tabs are never
  // touched. Read only: the profile page's own post data, then one plain GET of each post page for its like and comment
  // line. (Instagram's old profile JSON address answers 404 since late 2026.)
  return `
const page = await openTab("https://www.instagram.com/${handle}/");
await page.waitForTimeout(3000);
const result = await page.evaluate(async () => {
  if (location.origin !== "https://www.instagram.com") return null;
  if (location.pathname.startsWith("/accounts/login")) return { status: "signed-out" };
  const nodes = [];
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    if (typeof o.code === "string" && "media_type" in o) { nodes.push(o); return; }
    for (const v of Object.values(o)) walk(v);
  };
  for (const s of document.querySelectorAll('script[type="application/json"]')) {
    if (!/"media_type"/.test(s.textContent || "")) continue;
    try { walk(JSON.parse(s.textContent)); } catch {}
  }
  if (!nodes.length) {
    // Signed out, the grid still shows post links but the page carries no post data.
    const signedOut = document.documentElement.className.includes("not-logged-in") || document.querySelector('input[name="username"]') || document.querySelector('a[href*="/p/"], a[href*="/reel/"]');
    return signedOut ? { status: "signed-out" } : null;
  }
  const count = (text, re) => {
    const m = text.match(re);
    if (!m) return null;
    const n = Number(m[1].replace(/,/g, ""));
    return Math.round(m[2] === "K" ? n * 1e3 : m[2] === "M" ? n * 1e6 : n);
  };
  const posts = [];
  for (const node of nodes.slice(0, 12)) {
    try {
      const response = await fetch("/p/" + node.code + "/", { method: "GET", credentials: "include", signal: AbortSignal.timeout(8000) });
      if (!response.ok) continue;
      const html = await response.text();
      const meta = (html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/) || [])[1] || "";
      const likes = count(meta, /([\\d.,]+)([KM]?) likes?\\b/), comments = count(meta, /([\\d.,]+)([KM]?) comments?\\b/);
      if (likes == null && comments == null) continue;
      const date = (meta.match(/ on ([A-Z][a-z]+ \\d{1,2}, \\d{4})/) || [])[1] || null;
      posts.push({ media_type: Number(node.media_type), product_type: node.product_type || "", alt: node.accessibility_caption || "", caption: node.caption?.text || "", likes: likes || 0, comments: comments || 0, date });
    } catch {}
  }
  return { posts };
});
console.log("RESULT " + JSON.stringify(result));
`;
}

function groups(posts, key, values) {
  return Object.fromEntries(values.map((value) => {
    const matches = posts.filter((post) => post[key] === value);
    return [value, { posts: matches.length, lift: matches.length ? matches.reduce((sum, post) => sum + post.lift, 0) / matches.length : 0 }];
  }));
}

const byLift = (a, b) => b.lift - a.lift;

export async function scanInstagram(studio, { now = new Date(), run = runAside, sleep = sleepFor, own = false } = {}) {
  const handle = handleOf(studio.tokens?.identity?.handle);
  const peers = studio.config.trends?.accounts;
  const accounts = [...new Set([handle, ...(!own && Array.isArray(peers) ? peers.map(handleOf) : [])].filter(Boolean))].slice(0, 8);
  const linked = path.join(os.homedir(), ".local", "bin", "aside");
  const command = fs.existsSync(linked) ? linked : "aside";
  const deadline = performance.now() + SCAN_TIMEOUT;
  const nichePosts = [];
  let ownPosts = [], nicheAccounts = 0, read = 0;
  let status = accounts.length ? "failed" : "no-accounts";

  for (const [index, account] of accounts.entries()) {
    if (index) {
      const delay = 30_000 + Math.floor(Math.random() * 30_001);
      if (performance.now() + delay + CALL_TIMEOUT >= deadline) break;
      await sleep(delay);
    }
    if (performance.now() + CALL_TIMEOUT >= deadline) break;
    try {
      const result = await run(command, ["repl", profileScript(account)], {
        encoding: "utf8", timeout: CALL_TIMEOUT, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
      });
      if (result.error) throw result.error;
      if (result.status || result.code) continue;
      const marker = String(result.stdout ?? result.out ?? "").match(/^RESULT (.+)$/m);
      const json = marker && JSON.parse(marker[1]);
      if (json?.status === "signed-out" || json?.message === "login_required" || json?.require_login) {
        status = "signed-out";
        break;
      }
      if (!Array.isArray(json?.posts) || !json.posts.length) continue;
      const posts = reduceProfile(json);
      if (account === handle) ownPosts = posts;
      else {
        nicheAccounts++;
        nichePosts.push(...posts);
      }
      read++;
      status = read === accounts.length ? "ok" : "partial";
    } catch (error) {
      if (error.code === "ENOENT") {
        status = "no-aside";
        break;
      }
    }
  }

  const result = {
    schema: 1,
    source: "instagram",
    pulled: new Date(now).toISOString().slice(0, 10),
    status,
    note: notes[status],
    niche: {
      accounts: nicheAccounts,
      posts: nichePosts.length,
      byType: groups(nichePosts, "type", ["carousel", "static", "reel"]),
      byLook: groups(nichePosts, "look", ["photo", "text"]),
      openers: nichePosts.filter(({ opener }) => opener).sort(byLift).slice(0, 10)
        .map(({ opener, type, lift }) => ({ text: opener, type, lift })),
    },
    own: {
      handle,
      posts: ownPosts.length,
      best: ownPosts.sort(byLift).slice(0, 5).map(({ type, opener, lift, date }) => ({ type, opener, lift, date })),
    },
  };
  writeJSON(path.join(studio.paths.state, "trends", "instagram.json"), result);
  return result;
}

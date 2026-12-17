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

function profilePosts(json) {
  const edges = json?.data?.user?.edge_owner_to_timeline_media?.edges;
  return Array.isArray(edges) ? edges : null;
}

/** Lift compares likes plus comments with the median for this account. */
export function reduceProfile(json) {
  const posts = (profilePosts(json) || []).flatMap(({ node } = {}) => {
    if (!node) return [];
    const type = node.__typename === "GraphSidecar" ? "carousel"
      : node.is_video || node.__typename === "GraphVideo" || node.product_type === "clips" ? "reel" : "static";
    const look = /\b(?:image|photo|picture) of (?:a |the )?text\b|^\s*text\b/i.test(node.accessibility_caption || "") ? "text" : "photo";
    const caption = node.edge_media_to_caption?.edges?.[0]?.node?.text;
    const opener = String(caption || "").split(/\r?\n/, 1)[0]
      .replace(/@[\w.]+/g, "").trim().split(/\s+/).slice(0, 15).join(" ");
    const engagement = (node.edge_liked_by?.count ?? node.edge_media_preview_like?.count ?? 0) + (node.edge_media_to_comment?.count ?? 0);
    const date = node.taken_at_timestamp ? new Date(node.taken_at_timestamp * 1000).toISOString().slice(0, 10) : null;
    return [{ type, look, engagement, opener, date }];
  });
  const counts = posts.map((post) => post.engagement).sort((a, b) => a - b);
  const middle = Math.floor(counts.length / 2);
  const median = counts.length % 2 ? counts[middle] : (counts[middle - 1] + counts[middle]) / 2;
  return posts.map(({ engagement, ...post }) => ({ ...post, lift: engagement / (median || 1) }));
}

function profileScript(handle) {
  return `
const tabs = await listBrowserTabs();
const tab = tabs.find((t) => t.url?.startsWith("https://www.instagram.com/")) || tabs.find((t) => t.url);
let result = null;
if (tab) {
  await attachBrowserTab(tab.targetId);
  const previous = tab.url;
  try {
    await page.goto("https://www.instagram.com/${handle}/", { timeout: 10_000 });
    result = await page.evaluate(async () => {
      if (location.origin !== "https://www.instagram.com") return null;
      if (location.pathname.startsWith("/accounts/login")) return { status: "signed-out" };
      const response = await fetch("/api/v1/users/web_profile_info/?username=${handle}", {
        method: "GET",
        credentials: "include",
        headers: { "X-IG-App-ID": "936619743392459" },
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status === 401 || new URL(response.url).pathname.startsWith("/accounts/login")) {
        return { status: "signed-out" };
      }
      const json = await response.json();
      return json.message === "login_required" || json.require_login
        ? { status: "signed-out" } : response.ok ? json : null;
    });
  } finally {
    await page.goto(previous, { timeout: 10_000 });
  }
}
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
      if (!profilePosts(json)) continue;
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

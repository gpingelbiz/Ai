#!/usr/bin/env node
// Greg's list of client kit check-ins (2026-11-29): one line per installed kit with when it last checked in, its
// release, how its last weekly update went and which parts need attention. Reads the healthchecks.io project that
// kit/checkin.json points at, with that project's API key in ~/.reel/checkin-report.json on Greg's Mac only:
//   {"apiKey": "<key from the project's Settings, API Access>", "api": "https://healthchecks.io/api/v3"}
// A read-only key gives up/down and last seen; the project's full key also shows release and update from the last
// check-in body. Nothing here writes anywhere.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMain } from "../src/util.mjs";

export const REPORT_CONFIG = path.join(os.homedir(), ".reel", "checkin-report.json");

const ago = (iso, now) => {
  if (!iso) return "never";
  const m = Math.round((now - new Date(iso)) / 60000);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};

async function getJSON(fetcher, url, key) {
  const r = await fetcher(url, { headers: { "X-Api-Key": key }, redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`${new URL(url).pathname} answered ${r.status}`);
  return r.json();
}

/** The last check-in body of one kit, or null when the key cannot read bodies or none was sent. */
async function lastBody(fetcher, api, key, check) {
  if (!check.uuid) return null;
  try {
    const { pings = [] } = await getJSON(fetcher, `${api}/checks/${check.uuid}/pings/`, key);
    const withBody = pings.filter((p) => p.body_url).sort((a, b) => (b.n || 0) - (a.n || 0))[0];
    if (!withBody) return null;
    const r = await fetcher(withBody.body_url, { headers: { "X-Api-Key": key }, redirect: "error", signal: AbortSignal.timeout(20000) });
    return r.ok ? JSON.parse(await r.text()) : null;
  } catch { return null; }
}

export function reportLine(check, body, now = new Date()) {
  const name = check.slug || check.name || "unnamed";
  const parts = Object.entries(body?.parts || {}).filter(([, v]) => v?.state === "needs action").map(([k]) => k);
  return [
    name.padEnd(34),
    String(check.status || "?").padEnd(6),
    `last ${ago(check.last_ping, now)}`.padEnd(18),
    body ? `release ${body.release}` : "release ?",
    body ? `update ${body.update?.result || "?"}${body.update?.to ? ` (${body.update.to})` : ""}` : "",
    body?.lastFailedRelease ? `failed before: ${body.lastFailedRelease.id}` : "",
    parts.length ? `needs: ${parts.join(", ")}` : body ? "parts ok" : "",
  ].filter(Boolean).join("  ");
}

export async function checkinReport({ config = REPORT_CONFIG, fetcher = fetch, now = new Date(), out = console.log } = {}) {
  let c;
  try { c = JSON.parse(fs.readFileSync(config, "utf8")); } catch { c = null; }
  if (!c?.apiKey) {
    out(`No check-in report key yet. Put {"apiKey": "<healthchecks project API key>"} in ${config} (chmod 600).`);
    return 2;
  }
  const api = String(c.api || "https://healthchecks.io/api/v3").replace(/\/$/, "");
  const { checks = [] } = await getJSON(fetcher, `${api}/checks/`, c.apiKey);
  const kits = checks.sort((a, b) => String(a.slug || a.name).localeCompare(String(b.slug || b.name)));
  out(`KIT CHECK-INS: ${kits.length} kit${kits.length === 1 ? "" : "s"} (${kits.filter((k) => k.status === "up").length} up, ${kits.filter((k) => k.status === "down").length} down)`);
  for (const check of kits) out(reportLine(check, await lastBody(fetcher, api, c.apiKey, check), now));
  return kits.some((k) => k.status === "down") ? 1 : 0;
}

if (isMain(import.meta.url)) checkinReport().then((code) => { process.exitCode = code; }).catch((e) => { console.error(e.message); process.exitCode = 1; });

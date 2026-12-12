import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";

const SCRIPT = new URL("../scripts/install-aside.sh", import.meta.url).pathname;
const APP_BUNDLE_ID = "at.studio.AsideBrowser";

const WHY = {
  "no-network": "this Mac could not reach the download site",
  "needs-apple-silicon": "Aside needs an Apple Silicon Mac",
  "unexpected-download-address": "the download address was not the expected one",
  "no-checksum": "the download had no checksum to check",
  "checksum-mismatch": "the download did not match its checksum",
  download: "the download did not finish",
  "open-image": "the downloaded image would not open",
  signature: "the download was not signed by Aside",
  "not-accepted-by-macos": "macOS did not accept the download",
  "no-writable-applications-folder": "there is no Applications folder this account can write to",
  copy: "the app could not be copied",
  link: "the aside command could not be linked",
};
const why = (reason) => WHY[reason] || reason;

function parseResults(stdout) {
  const results = {};
  for (const match of String(stdout || "").matchAll(/^RESULT (\w+)=(.*)$/gm)) results[match[1]] = match[2].trim();
  return results;
}

const defaults = () => ({
  home: os.homedir(),
  write: (line) => console.log(line),
  readStdin: () => { try { return fs.readFileSync(0, "utf8"); } catch { return ""; } },
  runScript: () => {
    const r = spawnSync("bash", [SCRIPT], { encoding: "utf8", timeout: 25 * 60 * 1000 });
    return { status: r.status ?? 1, stdout: r.stdout || "" };
  },
  openApp: () => { spawnSync("open", ["-b", APP_BUNDLE_ID]); },
  async installRule(options) { const { installClaudeRule } = await import("./aside-claude.mjs"); return installClaudeRule(options); },
  async status(options) { const { asideStatus } = await import("./aside-claude.mjs"); return asideStatus(options); },
});

function describeStatus(st, write) {
  write(`Aside app: ${st.app ? `installed (${st.app})` : "not installed"}`);
  write(`Aside command: ${st.cli ? "ready" : "not set up"}`);
  write(`Claude rule: ${({ ok: "in place", old: "needs a refresh, run reel aside", missing: "not added", damaged: "damaged, needs a look" })[st.rule]}`);
  write(`Claude guard: ${({ ok: "in place", old: "needs a refresh, run reel aside", missing: "not added" })[st.hook]}`);
  write(`Key pages skill: ${({ ok: "in place", old: "needs a refresh, run reel aside", missing: "not added", foreign: "a skill of yours already uses that name, left alone" })[st.skill]}`);
  write(st.ready ? "Claude can open your key pages." : "Type reel aside in Terminal to finish setting this up.");
}

/** `reel aside`: add the Aside browser and the Claude rule, or one part of that. Returns an exit code. */
export async function asideCommand(args = [], overrides = {}) {
  const deps = { ...defaults(), ...overrides };
  const write = deps.write;
  if (args[0] === "guard") {
    const { guardOutput } = await import("./aside-guard.mjs");
    const { stdout, code } = guardOutput(deps.readStdin());
    if (stdout) process.stdout.write(stdout);
    if (code) process.stderr.write("Blocked: the Aside check could not read this command.\n");
    return code;
  }
  if (args[0] === "status") { describeStatus(await deps.status({ home: deps.home }), write); return 0; }
  const known = new Set(["--rule-only", "--no-open"]);
  const unknown = args.find((a) => !known.has(a));
  if (unknown) { write("Usage: reel aside [status] [--rule-only] [--no-open]"); return 2; }

  let attention = false;
  let freshApp = false;
  if (!args.includes("--rule-only")) {
    const before = await deps.status({ home: deps.home });
    if (!before.app) write("Getting the Aside browser (about 220 MB). This can take a few minutes.");
    const results = parseResults(deps.runScript().stdout);
    for (const [part, label] of [["app", "Aside browser"], ["cli", "Aside command"]]) {
      const value = results[part] || "failed:no-answer";
      if (value === "present") write(`${label}: already there`);
      else if (value === "installed") { write(`${label}: installed`); if (part === "app") freshApp = true; }
      else if (value === "foreign") { write(`${label}: something else is already at that spot, so it was left alone`); attention = true; }
      else { write(`${label}: not installed (${why(value.replace(/^failed:/, ""))}). Your reels are not affected. Run reel aside to try again.`); attention = true; }
    }
  }

  const rule = await deps.installRule({ home: deps.home });
  write(({ written: "Claude rule: added so Claude drives Aside the safe way", unchanged: "Claude rule: already in place", damaged: "Claude rule: your CLAUDE.md has a half finished Aside block, so it was left alone. Fix or remove that block, then run reel aside." })[rule.rule]);
  if (rule.rule === "damaged") attention = true;
  write(({ written: "Claude guard: added", unchanged: "Claude guard: already in place", "no-launcher": "Claude guard: not added (the reel command is not set up here yet)" })[rule.hook]);
  if (rule.settings === "unreadable") { write("Claude settings: your settings file could not be read, so it was left alone. Fix it, then run reel aside."); attention = true; }
  else write(`Claude settings: ${rule.settings === "written" ? "updated (a copy of the old file is in ~/.reel/backups/claude)" : "already in place"}`);
  if (rule.skill === "foreign") { write("Key pages skill: a skill of yours already uses the name api-keys, so it was left alone."); attention = true; }
  else write(`Key pages skill: ${rule.skill === "written" ? "added" : "already in place"}`);

  if (freshApp && !args.includes("--no-open")) {
    deps.openApp();
    write("Aside is open. Make a free account and sign in there. Then Claude can open your key pages for you.");
  }
  return attention ? 1 : 0;
}

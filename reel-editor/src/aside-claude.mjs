import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PKG_ROOT } from "./util.mjs";
import { launcherPath } from "./launcher.mjs";

export const RULE_START = "<!-- >>> reel kit: aside browser >>> -->";
export const RULE_END = "<!-- <<< reel kit: aside browser <<< -->";
export const HOOK_NAME = "reel-aside-guard.sh";
export const OWNER_FILE = "reel-owner.json";
const DENY = ["Bash(aside exec *)", "Bash(aside session resume *)", "Bash(aside session steer *)", "Bash(aside session queue *)", "mcp__aside__exec"];
// Claude may drive the pages with aside repl without a prompt at each step. Nothing else is allowed.
const ALLOW = ["Bash(aside repl *)"];

/**
 * Run through the shell's own $HOME so the script holds no path of its own. Quotes, backslashes and backticks are
 * removed before looking, so "a"'side' still counts. The guard runs when the text could spell aside (asid, side), or
 * holds a variable or glob that could expand to it. Ordinary calls never start Node.
 */
export const HOOK_SCRIPT = [
  "#!/bin/sh",
  "in=$(cat)",
  "norm=$(printf '%s' \"$in\" | tr -d '\\\\\"'\"'\"'`' | tr 'A-Z' 'a-z')",
  "case \"$norm\" in",
  "  *asid*|*side*|*'$'*|*'?'*|*'*'*|*'['*) ;;",
  "  *) exit 0 ;;",
  "esac",
  "printf '%s' \"$in\" | \"$HOME/.local/bin/reel\" aside guard && exit 0",
  "echo \"Blocked: the Aside check could not run. Type reel aside in Terminal, then try again.\" >&2",
  "exit 2",
  "",
].join("\n");

const claudeDir = (home) => path.join(home, ".claude");
const stampOf = (now) => new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

function readText(file) {
  try { return fs.readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
}

/** Write through a link when the file is one (a dotfiles setup), atomically, keeping the file's own mode. */
function writeAtomic(file, text, defaultMode = 0o644) {
  let target = file, mode = defaultMode;
  try { target = fs.realpathSync(file); mode = fs.statSync(target).mode & 0o777; } catch { /* a new file */ }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, text, { mode, flag: "wx" });
    fs.chmodSync(temp, mode);
    fs.renameSync(temp, target);
  } finally { fs.rmSync(temp, { force: true }); }
}

/** Copies a file that is about to change, once per change. Nothing is copied for a new file or an unchanged one. */
function backup(home, now, name, text) {
  if (text == null) return;
  const dir = path.join(home, ".reel", "backups", "claude");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.${stampOf(now)}`), text, { mode: 0o600 });
}

function change(home, now, file, name, next, mode) {
  const before = readText(file);
  if (before === next) return "unchanged";
  backup(home, now, name, before);
  writeAtomic(file, next, mode);
  return "written";
}

const readRule = (kitDir) => fs.readFileSync(path.join(kitDir, "aside-rule.md"), "utf8").trim();
const block = (rule) => `${RULE_START}\n${rule}\n${RULE_END}`;

function ruleText(before, rule) {
  const wanted = block(rule);
  if (before == null || before === "") return `${wanted}\n`;
  const start = before.indexOf(RULE_START), end = before.indexOf(RULE_END);
  if (start < 0 && end < 0) return `${before}${before.endsWith("\n") ? "" : "\n"}\n${wanted}\n`;
  if (start < 0 || end < start || before.indexOf(RULE_START, start + 1) >= 0) return null;
  return `${before.slice(0, start)}${wanted}${before.slice(end + RULE_END.length)}`;
}

const hookEntries = (settings) => (settings.hooks?.PreToolUse || []).filter((e) => e && typeof e === "object");
const isKitHook = (hook) => typeof hook?.command === "string" && hook.command.includes("reel-aside-guard");

/** Parses the settings file; anything but a JSON object is left alone. */
function parseSettings(text) {
  if (text == null) return {};
  try { const value = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value : null; } catch { return null; }
}

function mergeSettings(settings, { hookCommand }) {
  const next = structuredClone(settings);
  if (next.permissions != null && (typeof next.permissions !== "object" || Array.isArray(next.permissions))) return null;
  next.permissions = next.permissions || {};
  for (const [key, wanted] of [["deny", DENY], ["allow", ALLOW]]) {
    if (next.permissions[key] != null && !Array.isArray(next.permissions[key])) return null;
    const list = next.permissions[key] || [];
    for (const rule of wanted) if (!list.includes(rule)) list.push(rule);
    next.permissions[key] = list;
  }
  if (hookCommand) {
    if (next.hooks != null && (typeof next.hooks !== "object" || Array.isArray(next.hooks))) return null;
    next.hooks = next.hooks || {};
    if (next.hooks.PreToolUse != null && !Array.isArray(next.hooks.PreToolUse)) return null;
    const list = next.hooks.PreToolUse || [];
    let found = false;
    for (const entry of list) {
      if (!entry || !Array.isArray(entry.hooks)) continue;
      for (const hook of entry.hooks) if (isKitHook(hook)) { found = true; hook.command = hookCommand; }
    }
    if (!found) list.push({ matcher: "Bash", hooks: [{ type: "command", command: hookCommand, timeout: 10 }] });
    next.hooks.PreToolUse = list;
  }
  return next;
}

/** Order-preserving key-by-key equality of two parsed values. */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function installSkill({ home, now, kitDir }) {
  const dir = path.join(claudeDir(home), "skills", "api-keys");
  let stat = null;
  try { stat = fs.lstatSync(dir); } catch (e) { if (e.code !== "ENOENT") return "foreign"; }
  if (stat) {
    if (stat.isSymbolicLink() || !stat.isDirectory() || !fs.existsSync(path.join(dir, OWNER_FILE))) return "foreign";
  }
  const skill = fs.readFileSync(path.join(kitDir, "api-keys", "SKILL.md"), "utf8");
  const owner = `${JSON.stringify({ owner: "reel-editor-kit", skill: "api-keys" }, null, 2)}\n`;
  const a = change(home, now, path.join(dir, "SKILL.md"), "api-keys-SKILL.md", skill);
  const b = change(home, now, path.join(dir, OWNER_FILE), "api-keys-reel-owner.json", owner);
  return a === "written" || b === "written" ? "written" : "unchanged";
}

/**
 * Puts the kit's Aside rule, guard hook, permissions and api-keys skill into the client's Claude files. Any file it
 * changes is first copied to ~/.reel/backups/claude. A second run changes nothing. Returns a status for each part:
 * rule: written | unchanged | damaged, hook: written | unchanged | no-launcher, settings: written | unchanged | unreadable,
 * skill: written | unchanged | foreign.
 */
export function installClaudeRule({ home = os.homedir(), kitDir = path.join(PKG_ROOT, "kit"), now = Date.now() } = {}) {
  const result = { rule: "unchanged", hook: "no-launcher", settings: "unchanged", skill: "unchanged" };

  const claudeMd = path.join(claudeDir(home), "CLAUDE.md");
  const wantedMd = ruleText(readText(claudeMd), readRule(kitDir));
  result.rule = wantedMd == null ? "damaged" : change(home, now, claudeMd, "CLAUDE.md", wantedMd);

  const hookFile = path.join(claudeDir(home), "hooks", HOOK_NAME);
  let hookCommand = null;
  if (launcherPath({ home })) {
    result.hook = change(home, now, hookFile, HOOK_NAME, HOOK_SCRIPT, 0o755);
    try { fs.chmodSync(fs.realpathSync(hookFile), 0o755); } catch { /* already right or gone */ }
    hookCommand = `"${hookFile}"`;
  }

  const settingsFile = path.join(claudeDir(home), "settings.json");
  const text = readText(settingsFile);
  const parsed = parseSettings(text);
  const merged = parsed ? mergeSettings(parsed, { hookCommand }) : null;
  if (!merged) result.settings = "unreadable";
  else result.settings = same(merged, parsed) && text != null ? "unchanged" : change(home, now, settingsFile, "settings.json", `${JSON.stringify(merged, null, 2)}\n`);

  result.skill = installSkill({ home, now, kitDir });
  return result;
}

/** Reads only. Says what is in place so a person or the setup page knows whether Claude can open key pages. */
export function asideStatus({ home = os.homedir(), appsDirs, kitDir = path.join(PKG_ROOT, "kit") } = {}) {
  const dirs = appsDirs || ["/Applications", path.join(home, "Applications")];
  const app = dirs.map((d) => path.join(d, "Aside.app")).find((p) => fs.existsSync(p)) || null;
  const cliLink = path.join(home, ".local", "bin", "aside");
  const cli = fs.existsSync(cliLink) ? cliLink : null;

  let rule = "missing";
  try {
    const text = readText(path.join(claudeDir(home), "CLAUDE.md"));
    const wanted = ruleText(text, readRule(kitDir));
    rule = text == null || !text.includes(RULE_START) ? "missing" : wanted == null ? "damaged" : wanted === text ? "ok" : "old";
  } catch { rule = "missing"; }

  let hook = "missing";
  try {
    const file = path.join(claudeDir(home), "hooks", HOOK_NAME);
    const script = readText(file);
    const settings = parseSettings(readText(path.join(claudeDir(home), "settings.json")));
    const registered = settings ? hookEntries(settings).some((e) => (e.hooks || []).some((h) => isKitHook(h))) : false;
    hook = script === HOOK_SCRIPT && registered ? "ok" : script != null || registered ? "old" : "missing";
  } catch { hook = "missing"; }

  let skill = "missing";
  try {
    const dir = path.join(claudeDir(home), "skills", "api-keys");
    if (fs.existsSync(dir)) {
      if (fs.lstatSync(dir).isSymbolicLink() || !fs.existsSync(path.join(dir, OWNER_FILE))) skill = "foreign";
      else skill = readText(path.join(dir, "SKILL.md")) === fs.readFileSync(path.join(kitDir, "api-keys", "SKILL.md"), "utf8") ? "ok" : "old";
    }
  } catch { skill = "missing"; }

  return { app, cli, rule, hook, skill, ready: !!(app && cli && skill === "ok") };
}

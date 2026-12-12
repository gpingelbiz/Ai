// Decides whether a shell command may run. Claude may drive Aside only through `aside repl` and a few harmless
// commands. This is an allowlist: a command that mentions aside anywhere passes only when every part that mentions it
// is one of the allowed forms. Node built-ins only.

// First words that never start the AI agent.
const SAFE = new Set(["repl", "account", "login", "logout", "guide", "skills", "memory", "history", "host", "settings", "update", "help", "secret", "mcp"]);
// Global options that take a value.
const VALUE_OPTS = new Set(["--account", "--host", "--profile", "-m", "--model", "-p", "--provider", "-s", "--speed", "--effort", "--permission", "--agent", "--title"]);
const INFO_FLAGS = new Set(["-h", "--help", "-V", "--version", "--update"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
// Wrappers that run the next word; the options that take a value are skipped with it.
const WRAPPERS = { env: new Set(["-u", "-C", "-S"]), command: new Set(), time: new Set(), nohup: new Set(), exec: new Set(), xargs: new Set(), caffeinate: new Set(), timeout: new Set(), nice: new Set(["-n"]), builtin: new Set(), stdbuf: new Set(), setsid: new Set(), sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-U", "-r", "-t"]) };
const SSH_VALUE_OPTS = new Set("bcDEeFIiJLlmOopQRSWw".split(""));
const OPERATOR_CHARS = new Set([";", "&", "|", "(", ")", "\n", "`"]);

/** Splits like a shell: quotes and escapes are removed, and runs of ; & | ( ) ` newline become their own tokens. */
export function tokenize(cmd) {
  const tokens = [];
  let cur = "", has = false;
  let quotedPieces = false;
  const end = () => {
    if (has) tokens.push({ text: cur, quoted: quotedPieces });
    cur = ""; has = false; quotedPieces = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "'") {
      const close = cmd.indexOf("'", i + 1);
      const stop = close < 0 ? cmd.length : close;
      cur += cmd.slice(i + 1, stop); has = true; quotedPieces = true; i = stop;
    } else if (c === '"') {
      has = true; quotedPieces = true;
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        if (cmd[j] === "\\" && j + 1 < cmd.length && '"\\$`\n'.includes(cmd[j + 1])) j++;
        cur += cmd[j];
      }
      i = j;
    } else if (c === "\\") {
      if (i + 1 < cmd.length) { if (cmd[i + 1] !== "\n") { cur += cmd[i + 1]; has = true; } i++; }
    } else if (OPERATOR_CHARS.has(c)) {
      end();
      let j = i;
      while (j + 1 < cmd.length && OPERATOR_CHARS.has(cmd[j + 1])) j++;
      tokens.push({ text: cmd.slice(i, j + 1), operator: true });
      i = j;
    } else if (/\s/.test(c)) end();
    else { cur += c; has = true; }
  }
  end();
  return tokens;
}

function* splitCommands(tokens) {
  let cur = [];
  for (const t of tokens) {
    if (t.operator) { if (cur.length) yield cur; cur = []; }
    else cur.push(t);
  }
  if (cur.length) yield cur;
}

const DENY = "`aside` appears in a command that is not one of the allowed forms (aside repl, aside account, login, guide and similar, open -b at.studio.AsideBrowser, or reel aside)";
const isAssignment = (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w);
const mentions = (words) => /aside/i.test(words.join(" "));

/** The words after `aside`. True only for the allowed first words. */
function asideArgsAllowed(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (INFO_FLAGS.has(a)) return true;
    if (VALUE_OPTS.has(a)) { i++; continue; }
    if (a.startsWith("-")) continue;
    if (a === "session") return args[i + 1] === "list";
    return SAFE.has(a);
  }
  return false;
}

/** True when this whole segment is one of the allowed forms. */
function segmentAllowed(words) {
  const head = words[0], rest = words.slice(1);
  if (head === "aside" || head.endsWith("/aside")) return asideArgsAllowed(rest);
  if (head === "open") return rest.length === 3 && rest[0] === "-b" && rest[1] === "at.studio.AsideBrowser" && /^https?:\/\/\S+$/.test(rest[2]);
  if (head === "reel" || head.endsWith("/reel")) return rest[0] === "aside" && rest.slice(1).every((a) => ["status", "guard", "--rule-only", "--no-open"].includes(a));
  return false;
}

// A word with a glob that can spell aside (asi?e, a*e), as a whole word or as the last part of a path.
function globSpellsAside(word) {
  const base = word.slice(word.lastIndexOf("/") + 1);
  if (!/[?*[]/.test(base)) return false;
  let re = "";
  for (let i = 0; i < base.length; i++) {
    const c = base[i];
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "[") {
      const close = base.indexOf("]", i + 2);
      if (close < 0) return false;
      re += `[${base.slice(i + 1, close).replace(/^!/, "^").replace(/\\/g, "\\\\")}]`;
      i = close;
    } else re += c.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  try { return new RegExp(`^${re}$`, "i").test("aside"); } catch { return false; }
}

function scan(cmd, depth = 0) {
  if (depth > 5) return DENY;
  const tokens = tokenize(cmd);
  // A quoted piece can hold a command substitution: "$(aside exec x)".
  for (const t of tokens) {
    if (t.quoted && /\$\(|`/.test(t.text)) { const reason = scan(t.text, depth + 1); if (reason) return reason; }
  }
  const groups = [...splitCommands(tokens)].map((g) => g.map((t) => t.text));
  const anyAssignment = groups.some((w) => w.some(isAssignment));
  const ansiQuote = /\$'/.test(cmd);
  for (const words of groups) {
    if (mentions(words)) {
      if (!segmentAllowed(words)) return DENY;
      continue;
    }
    // No mention of aside: still refuse a command word that could expand to it.
    let i = 0;
    for (;;) {
      while (i < words.length && isAssignment(words[i])) i++;
      const wrapper = WRAPPERS[words[i]];
      if (!wrapper) break;
      i++;
      while (i < words.length && (words[i].startsWith("-") || /^\d+$/.test(words[i]))) i += wrapper.has(words[i]) ? 2 : 1;
    }
    if (i >= words.length) continue;
    const head = words[i], rest = words.slice(i + 1);
    if (globSpellsAside(head)) return DENY;
    if (head.includes("$") && !head.includes("/") && (anyAssignment || ansiQuote)) return DENY;
    const name = head.slice(head.lastIndexOf("/") + 1);
    let inner = null;
    if (SHELLS.has(name)) {
      const at = rest.findIndex((a, j) => j < rest.length - 1 && a.startsWith("-") && a.includes("c"));
      inner = at < 0 ? null : rest[at + 1];
      // A shell reading its commands from a pipe cannot be checked; refuse it when the text could spell aside.
      if (at < 0 && rest.every((a) => a.startsWith("-")) && /side|asid|\\x|\\[0-7]|\$/i.test(cmd)) return DENY;
    } else if (name === "eval") inner = rest.join(" ");
    else if (name === "ssh") inner = sshRemote(rest);
    if (inner) { const reason = scan(inner, depth + 1); if (reason) return reason; }
  }
  return null;
}

/** A plain reason when the command may not run, else null. */
export function asideVerdict(command) {
  return scan(String(command || ""));
}

/**
 * The PreToolUse hook: stdin text in, {stdout, code} out. Allow is empty output and code 0. Deny is the hook JSON.
 * Unreadable input exits 2 so a broken hook fails closed.
 */
export function guardOutput(stdinText) {
  let data;
  try { data = JSON.parse(stdinText); } catch { return { stdout: "", code: 2 }; }
  if (!data || typeof data !== "object") return { stdout: "", code: 2 };
  const command = data.tool_input?.command;
  const reason = typeof command === "string" ? asideVerdict(command) : null;
  if (!reason) return { stdout: "", code: 0 };
  return {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Blocked: ${reason}. Use aside repl instead: drive the page yourself, one step at a time, with aside repl "<JavaScript>".`,
      },
    }),
    code: 0,
  };
}

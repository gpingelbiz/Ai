// Decides whether a shell command would start Aside's own AI agent. Claude may drive Aside only through
// `aside repl`. Node built-ins only: this runs on every Bash call that mentions aside.

// First words that never start the AI agent.
const SAFE = new Set(["repl", "account", "login", "logout", "guide", "skills", "memory", "history", "host", "settings", "update", "help", "secret", "mcp"]);
// `aside session <x>`: these hand the agent a prompt.
const AGENT_SESSION = new Set(["resume", "steer", "queue"]);
// Global options that take a value.
const VALUE_OPTS = new Set(["--account", "--host", "--profile", "-m", "--model", "-p", "--provider", "-s", "--speed", "--effort", "--permission"]);
const INFO_FLAGS = new Set(["-h", "--help", "-V", "--version", "--update"]);
const SHELLS = new Set(["bash", "sh", "zsh"]);
// Wrappers that run the next word; the options that take a value are skipped with it.
const WRAPPERS = { env: new Set(["-u", "-C", "-S"]), command: new Set(), time: new Set(), nohup: new Set(), exec: new Set(), xargs: new Set(), caffeinate: new Set(), sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-U", "-r", "-t"]) };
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

const isAside = (word) => word === "aside" || word.endsWith("/aside");

/** args = the words after `aside`. Returns a reason when it would start the AI agent, else null. */
function checkAside(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (INFO_FLAGS.has(a)) return null;
    if (VALUE_OPTS.has(a)) { i++; continue; }
    if (a.startsWith("-")) continue;
    if (a === "exec") return "`aside exec` runs Aside's own AI agent";
    if (a === "session") {
      const next = args[i + 1] || "";
      return AGENT_SESSION.has(next) ? `\`aside session ${next}\` hands Aside's AI agent a prompt` : null;
    }
    if (SAFE.has(a)) return null;
    return "`aside <prompt or URL>` runs Aside's own AI agent";
  }
  return "bare `aside` starts Aside's own AI agent";
}

function sshRemote(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("-") && a.length === 2 && SSH_VALUE_OPTS.has(a[1])) { i++; continue; }
    if (a.startsWith("-")) continue;
    return args.slice(i + 1).join(" ");
  }
  return "";
}

function scan(cmd, depth = 0) {
  if (depth > 5 || !/aside/.test(cmd)) return null;
  const tokens = tokenize(cmd);
  // A quoted piece can hold a command substitution: "$(aside exec x)".
  for (const t of tokens) {
    if (t.quoted && /\$\(|`/.test(t.text)) { const reason = scan(t.text, depth + 1); if (reason) return reason; }
  }
  for (const group of splitCommands(tokens)) {
    const words = group.map((t) => t.text);
    let i = 0;
    for (;;) {
      if (i >= words.length) break;
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) { i++; continue; }
      const wrapper = WRAPPERS[words[i]];
      if (!wrapper) break;
      i++;
      while (i < words.length && words[i].startsWith("-")) { i += wrapper.has(words[i]) ? 2 : 1; }
    }
    if (i >= words.length) continue;
    const head = words[i], rest = words.slice(i + 1);
    const name = head.slice(head.lastIndexOf("/") + 1);
    let reason = null;
    if (isAside(head)) reason = checkAside(rest);
    else if (SHELLS.has(name)) {
      const at = rest.findIndex((a, j) => j < rest.length - 1 && a.startsWith("-") && a.includes("c"));
      reason = at < 0 ? null : scan(rest[at + 1], depth + 1);
    } else if (name === "eval") reason = scan(rest.join(" "), depth + 1);
    else if (name === "ssh") reason = scan(sshRemote(rest), depth + 1);
    if (reason) return reason;
  }
  return null;
}

/** A plain reason when the command hands work to Aside's own AI, else null. */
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

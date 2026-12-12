import { test } from "node:test";
import assert from "node:assert/strict";
import { asideVerdict, guardOutput, tokenize } from "../src/aside-guard.mjs";

const denied = [
  'aside exec x', 'aside "find my keys"', 'aside https://x.com', 'aside', 'aside --account u1 "x"',
  '~/.local/bin/aside exec x', "bash -c 'aside exec x'", 'cd /tmp && aside exec y', 'env A=1 aside exec', 'ssh h aside exec x',
  'aside session resume s "x"', 'aside session steer', 'aside session queue',
  'sudo -u me aside exec x', 'env -u FOO aside exec', 'echo hi; aside exec x', 'echo $(aside exec x)', 'echo "$(aside exec x)"',
  'eval "aside exec x"', 'zsh -lc "aside \\"do it\\""', 'FOO=1 aside "x"', 'ls | aside exec x', '"$HOME/.local/bin/aside" exec x',
  'bash -c "ssh h \'aside exec z\'"', 'aside\nexec x', 'xargs aside exec',
];
const allowed = [
  'aside repl "1"', 'aside repl --agent claude-code --title "Key pages" "1"', 'aside account list', 'aside login', 'aside guide',
  'aside --version', 'aside session list', 'open -b at.studio.AsideBrowser https://x', 'echo aside exec', 'reel aside status',
  'aside --account u2 repl "1"', 'ls', '', 'aside secret list', 'aside history', 'echo "aside exec"', "grep 'aside exec' notes.txt",
  'git commit -m "no aside exec here"',
];

test("commands that start Aside's own AI are denied", () => {
  for (const cmd of denied) assert.ok(asideVerdict(cmd), `should deny: ${cmd}`);
});
test("repl, account, login and plain mentions are allowed", () => {
  for (const cmd of allowed) assert.equal(asideVerdict(cmd), null, `should allow: ${cmd}`);
});
test("the tokenizer removes quotes and splits operators", () => {
  assert.deepEqual(tokenize(`a "b c" 'd e' f\\ g;h&&i`).map((t) => t.text), ["a", "b c", "d e", "f g", ";", "h", "&&", "i"]);
});
test("guardOutput denies with the hook JSON, allows with nothing, and fails closed on bad input", () => {
  const deny = guardOutput(JSON.stringify({ tool_name: "Bash", tool_input: { command: 'aside exec "x"' } }));
  assert.equal(deny.code, 0);
  assert.match(deny.stdout, /"permissionDecision":"deny"/);
  assert.equal(JSON.parse(deny.stdout).hookSpecificOutput.hookEventName, "PreToolUse");
  assert.deepEqual(guardOutput(JSON.stringify({ tool_input: { command: 'aside repl "1"' } })), { stdout: "", code: 0 });
  assert.deepEqual(guardOutput(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/x" } })), { stdout: "", code: 0 });
  assert.equal(guardOutput("not json").code, 2);
  assert.equal(guardOutput("").code, 2);
  assert.equal(guardOutput("null").code, 2);
});

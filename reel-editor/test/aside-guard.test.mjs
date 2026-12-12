import { test } from "node:test";
import assert from "node:assert/strict";
import { asideVerdict, guardOutput, tokenize } from "../src/aside-guard.mjs";

const denied = [
  'aside exec x', 'aside "find my keys"', 'aside https://x.com', 'aside', 'aside --account u1 "x"',
  '~/.local/bin/aside exec x', "bash -c 'aside exec x'", 'cd /tmp && aside exec y', 'env A=1 aside exec', 'ssh h aside exec x',
  'aside session resume s "x"', 'aside session steer', 'aside session queue', 'aside session stop s',
  'sudo -u me aside exec x', 'env -u FOO aside exec', 'echo hi; aside exec x', 'echo $(aside exec x)', 'echo "$(aside exec x)"',
  'eval "aside exec x"', 'zsh -lc "aside \\"do it\\""', 'FOO=1 aside "x"', 'ls | aside exec x', '"$HOME/.local/bin/aside" exec x',
  'bash -c "ssh h \'aside exec z\'"', 'aside\nexec x', 'xargs aside exec',
  // bypass attempts
  '"a"\'side\' exec x', 'a""side exec x', 'echo aside exec', 'grep aside notes.txt', 'X=aside; $X exec', '$(printf aside) exec',
  'echo "aside exec x" | bash', '{ aside exec x; }', 'if true; then aside exec x; fi', '! aside exec x', 'timeout 5 aside exec x',
  'nice aside exec x', 'find . -exec aside exec {} \\;', 'asi?e exec x', 'a*e exec x', '~/.local/bin/asi?e exec x', 'timeout 5 asi?e exec x',
  'X=asi; Y=de; $X$Y exec x', "$'\\x61side' exec x", 'bash -c "asi?e exec x"', '/Applications/Aside.app/Contents/MacOS/Aside exec x',
  'ASIDE exec x', 'aside session list; aside exec x', 'git commit -m "mentions aside"', 'open -b at.studio.AsideBrowser https://x; aside exec y',
  'open -b at.studio.AsideBrowser file:///etc/passwd', 'reel aside --evil', "printf '\\141side exec x' | sh", 'echo a\\x73ide | bash', 'aside repl "1" && echo aside exec',
];
const allowed = [
  'aside repl "1"', 'aside repl "exec the plan"', 'aside repl --agent claude-code --title "Key pages" "1"', 'aside account list', 'aside login', 'aside guide',
  'aside --version', 'aside -V', 'aside --help', 'aside -h', 'aside session list', 'open -b at.studio.AsideBrowser https://x', 'reel aside status',
  '~/.local/bin/reel aside --rule-only', 'reel aside', 'aside --account u2 repl "1"', 'ls', 'ls *', 'git status', '', 'aside secret list', 'aside history',
  'cd /tmp && aside repl "1"', 'echo $HOME', '$HOME/.local/bin/reel key status', 'rm *.txt', 'echo hello | sh', 'node --test test/a.test.mjs',
];

test("commands that mention aside in any form but the allowed ones are denied", () => {
  for (const cmd of denied) assert.ok(asideVerdict(cmd), `should deny: ${JSON.stringify(cmd)}`);
});
test("repl, account, login, the open command, reel aside and ordinary commands are allowed", () => {
  for (const cmd of allowed) assert.equal(asideVerdict(cmd), null, `should allow: ${JSON.stringify(cmd)}`);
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

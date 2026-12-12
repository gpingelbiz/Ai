import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { keyPaste, keyStatus, keyCommand } from "../src/key-paste.mjs";
import { hasKey } from "../src/credentials.mjs";
import { PKG_ROOT } from "../src/util.mjs";

const FAKE = "fakekey_ABCDEFGH12345678_zzTEST";
function setup(t, clip) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "key-paste-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const out = [];
  const board = { value: clip, read() { return this.value; }, write(text) { this.value = text; } };
  const seen = [];
  const fetchFn = async (url, options) => { seen.push([url, options]); return { status: 200 }; };
  return { home, out, board, fetchFn, seen, deps: { home, board, fetchFn, write: (line) => out.push(line) } };
}

test("a good key is checked, saved, the clipboard is cleared and the value is never printed", async (t) => {
  const s = setup(t, `${FAKE}\n`);
  assert.equal(await keyPaste("elevenlabs", s.deps), 0);
  assert.deepEqual(s.out, ["ElevenLabs key saved and checked."]);
  assert.equal(hasKey("elevenlabs", { home: s.home }), true);
  assert.equal(s.board.value, "");
  assert.match(fs.readFileSync(path.join(s.home, ".reel", "keys.env"), "utf8"), /ELEVENLABS_API_KEY=/);
  assert.equal(s.out.join("\n").includes(FAKE), false);
});

test("the clipboard is left alone when it changed while the key was being checked", async (t) => {
  const s = setup(t, FAKE);
  const deps = { ...s.deps, fetchFn: async () => { s.board.value = "something else the person copied"; return { status: 200 }; } };
  assert.equal(await keyPaste("runway", deps), 0);
  assert.equal(s.board.value, "something else the person copied");
});

for (const [name, clip] of [["empty", ""], ["two lines", `${FAKE}\nsecond`], ["has spaces", "this is a sentence with spaces in it"], ["too short", "abc123"], ["too long", "a".repeat(301)]]) {
  test(`a clipboard that is ${name} sends nothing and saves nothing`, async (t) => {
    const s = setup(t, clip);
    assert.equal(await keyPaste("pixabay", s.deps), 1);
    assert.deepEqual(s.out, ["Your clipboard does not hold one key. Click Copy next to your key, then run this again."]);
    assert.equal(s.seen.length, 0);
    assert.equal(fs.existsSync(path.join(s.home, ".reel", "keys.env")), false);
    assert.equal(s.board.value, clip);
  });
}

test("a key the service rejects is not saved and the clipboard is kept", async (t) => {
  const s = setup(t, FAKE);
  const deps = { ...s.deps, fetchFn: async () => ({ status: 401 }) };
  assert.equal(await keyPaste("pexels", deps), 1);
  assert.match(s.out[0], /not accepted/);
  assert.equal(s.out.join("\n").includes(FAKE), false);
  assert.equal(hasKey("pexels", { home: s.home }), false);
  assert.equal(s.board.value, FAKE);
});

test("an unreachable service saves nothing", async (t) => {
  const s = setup(t, FAKE);
  const deps = { ...s.deps, fetchFn: async () => { throw new Error(`boom ${FAKE}`); } };
  assert.equal(await keyPaste("elevenlabs", deps), 1);
  assert.equal(s.out.join("\n").includes(FAKE), false);
  assert.equal(hasKey("elevenlabs", { home: s.home }), false);
});

test("an unknown service is refused before the clipboard is read", async (t) => {
  const s = setup(t, FAKE);
  const board = { read: () => assert.fail("must not read"), write() {} };
  assert.equal(await keyPaste("openai", { ...s.deps, board }), 1);
  assert.equal(await keyPaste("__proto__", { ...s.deps, board }), 1);
});

test("status lists saved or not saved and never a value", async (t) => {
  const s = setup(t, FAKE);
  await keyPaste("pixabay", s.deps);
  const lines = [];
  assert.equal(keyStatus({ home: s.home, write: (l) => lines.push(l) }), 0);
  assert.deepEqual(lines, ["ElevenLabs: not saved", "Runway: not saved", "Pixabay: saved", "Pexels: not saved"]);
  assert.equal(lines.join("").includes(FAKE), false);
  assert.equal(await keyCommand([], { write: () => {} }), 1);
});

test("reel key status runs through the real command", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "key-paste-cli-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), "key", "status"], { encoding: "utf8", env: { ...process.env, HOME: home, REEL_CHECKIN: "0", REEL_SKIP_ENV_LOCAL: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ElevenLabs: not saved/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, createHash } from "node:crypto";
import { feedBytes, signatureFile, verifyFeed, FEED_KEYS } from "../src/release-sign.mjs";
import { stableRelease } from "../src/release-feed.mjs";
import { stableFeed } from "../scripts/release.mjs";
import { signingKey } from "../scripts/signing-key.mjs";

// Throwaway keys only; the real signing key lives in Greg's MacBook Keychain.
const pair = () => generateKeyPairSync("ed25519");
const spki = (k) => k.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const A = pair(), B = pair(), KEYS = { "key-a": spki(A) };
const ID = "2026.11.29.1", SHA = "a".repeat(64), URL_ = `https://github.com/gpingelbiz/Ai/releases/download/reel-${ID}/release.json`;
const feed = (extra = {}) => feedBytes({ id: ID, releaseJson: URL_, sha256: SHA, revision: 100, ...extra });
const sig = (bytes, key = A.privateKey, keyId = "key-a") => signatureFile(bytes, key, keyId);
function tmp(t) { const d = fs.mkdtempSync(path.join(os.tmpdir(), "reel-sign-test-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; }

test("a feed signed by a pinned key verifies; any change to its bytes is refused", () => {
  const bytes = feed();
  assert.equal(verifyFeed(bytes, sig(bytes), { keys: KEYS }).id, ID);
  const tampered = Buffer.from(bytes.toString().replace('"a', '"b'));
  assert.throws(() => verifyFeed(tampered, sig(bytes), { keys: KEYS }), /does not match its signature/);
  const swapped = Buffer.from(bytes.toString().replace(ID, "2026.11.29.9"));
  assert.throws(() => verifyFeed(swapped, sig(bytes), { keys: KEYS }), /does not match its signature/);
});

test("a key that is not pinned, an unknown key id, or a broken signature file is refused", () => {
  const bytes = feed();
  assert.throws(() => verifyFeed(bytes, sig(bytes, B.privateKey, "key-a"), { keys: KEYS }), /does not match its signature/);
  assert.throws(() => verifyFeed(bytes, sig(bytes, B.privateKey, "key-b"), { keys: KEYS }), /not signed by a release key this editor trusts/);
  assert.throws(() => verifyFeed(bytes, Buffer.from("not json"), { keys: KEYS }), /signature could not be read/);
  assert.throws(() => verifyFeed(bytes, sig(bytes), {}), /not signed by a release key this editor trusts/, "the real pinned key never trusts a test key");
});

test("expired feeds, other products or channels, and older revisions are refused", () => {
  const old = feed({ now: new Date(Date.now() - 60 * 86400000) });
  assert.throws(() => verifyFeed(old, sig(old), { keys: KEYS }), /expired/);
  const other = Buffer.from(feed().toString().replace('"reel-editor"', '"ai-projects"'));
  assert.throws(() => verifyFeed(other, sig(other), { keys: KEYS }), /different product or channel/);
  const bytes = feed();
  assert.throws(() => verifyFeed(bytes, sig(bytes), { keys: KEYS, minRevision: 101 }), /older than one this Mac already saw/);
  assert.equal(verifyFeed(bytes, sig(bytes), { keys: KEYS, minRevision: 100 }).revision, 100, "the same revision again is fine");
});

test("stableRelease needs the .sig file and remembers the newest revision, so an old signed feed cannot be replayed", async (t) => {
  const dir = tmp(t), state = path.join(dir, "state");
  let served = feed({ revision: 200 });
  const serve = (withSig = true) => async (url) => url.endsWith(".sig") ? (withSig ? new Response(sig(served)) : new Response("", { status: 404 })) : new Response(served);
  await assert.rejects(stableRelease({ feed: "https://releases.test/stable.json", fetcher: serve(false), feedKeys: KEYS }), /has no signature/);
  assert.equal((await stableRelease({ feed: "https://releases.test/stable.json", fetcher: serve(), feedKeys: KEYS, state })).revision, 200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(state, "feed-revision.json"))).revision, 200);
  served = feed({ revision: 150 });
  await assert.rejects(stableRelease({ feed: "https://releases.test/stable.json", fetcher: serve(), feedKeys: KEYS, state }), /older than one this Mac already saw/);
  served = feed({ revision: 300 });
  assert.equal((await stableRelease({ feed: "https://releases.test/stable.json", fetcher: serve(), feedKeys: KEYS, state })).revision, 300);
});

test("stable-feed signs a built release and refuses a key that does not match the pinned one", (t) => {
  const app = tmp(t), out = path.join(app, "out");
  const manifest = path.join(app, "dist/release", ID, "release.json");
  fs.mkdirSync(path.dirname(manifest), { recursive: true }); fs.writeFileSync(manifest, '{"id":"' + ID + '"}');
  const { bytes, sig: s } = stableFeed({ app, id: ID, out, revision: 42, key: () => ({ key: A.privateKey, keyId: "key-a" }), keys: KEYS });
  assert.deepEqual(fs.readFileSync(path.join(out, "stable.json")), bytes);
  const f = verifyFeed(fs.readFileSync(path.join(out, "stable.json")), fs.readFileSync(path.join(out, "stable.json.sig")), { keys: KEYS });
  assert.equal(f.sha256, createHash("sha256").update(fs.readFileSync(manifest)).digest("hex"));
  assert.equal(f.revision, 42); assert.ok(s.length > 0);
  fs.rmSync(out, { recursive: true });
  assert.throws(() => stableFeed({ app, id: ID, out, revision: 43, key: () => ({ key: B.privateKey, keyId: "key-a" }), keys: KEYS }), /does not match its signature/);
  assert.equal(fs.existsSync(out), false, "nothing is written when the self-check fails");
});

test("the signing key comes only from the Keychain, and a locked or missing Keychain stops signing", () => {
  const calls = [];
  assert.throws(() => signingKey("reel", { run: (cmd, args) => { calls.push([cmd, ...args]); return { status: 44, stdout: "" }; } }), /not in this Mac's Keychain, or the Keychain is locked/);
  assert.equal(calls[0][0], "/usr/bin/security");
  assert.deepEqual(calls[0].slice(1, 2), ["find-generic-password"]);
  assert.ok(Object.keys(FEED_KEYS).includes("reel-2026-11-28"));
});

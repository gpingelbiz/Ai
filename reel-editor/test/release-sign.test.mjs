import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { feedBytes, feedState, signatureFile, verifyFeed, FEED_KEYS } from "../src/release-sign.mjs";
import { stableRelease } from "../src/release-feed.mjs";
import { stableFeed, feedAge, feedInfo } from "../scripts/release.mjs";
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

// Renewal safety (2026-12-11): the publisher may only renew a feed it can name as valid or expired.
const DAY = 86400000;
const daysAgo = (n) => new Date(Date.now() - n * DAY);
const stateOf = (bytes, sigBytes, opts = {}) => feedState(bytes, sigBytes, { keys: KEYS, ...opts });

test("allowExpired skips the expiry check and nothing else", () => {
  const old = feed({ now: daysAgo(60) });
  assert.throws(() => verifyFeed(old, sig(old), { keys: KEYS }), /expired/);
  assert.equal(verifyFeed(old, sig(old), { keys: KEYS, allowExpired: true }).id, ID);
  assert.throws(() => verifyFeed(Buffer.from(old.toString().replace('"a', '"b')), sig(old), { keys: KEYS, allowExpired: true }), /does not match its signature/);
  assert.throws(() => verifyFeed(old, sig(old, B.privateKey), { keys: KEYS, allowExpired: true }), /does not match its signature/);
  assert.throws(() => verifyFeed(old, sig(old), { keys: KEYS, allowExpired: true, minRevision: 101 }), /older than one this Mac already saw/);
  const other = Buffer.from(old.toString().replace('"reel-editor"', '"ai-projects"'));
  assert.throws(() => verifyFeed(other, sig(other), { keys: KEYS, allowExpired: true }), /different product or channel/);
});

test("feedState: a fresh signed feed is valid and reports its age in whole days", () => {
  const bytes = feed({ now: daysAgo(3) });
  const r = stateOf(bytes, sig(bytes));
  assert.equal(r.state, "valid");
  assert.equal(r.days, 3);
  assert.equal(r.feed.id, ID);
  assert.equal(stateOf(feed(), sig(feed())).days, 0);
});

test("feedState: signed by the pinned key but past its date is expired, not invalid (the normal re-sign case)", () => {
  const bytes = feed({ now: daysAgo(60) });
  const r = stateOf(bytes, sig(bytes));
  assert.equal(r.state, "expired");
  assert.equal(r.feed.id, ID);
  assert.equal(r.days, 60);
  const short = feed({ now: daysAgo(2), days: 1 });
  assert.equal(stateOf(short, sig(short)).state, "expired", "a feed that ran out yesterday");
});

test("feedState: a missing or empty signature is unsigned", () => {
  const bytes = feed();
  assert.equal(stateOf(bytes, null).state, "unsigned");
  assert.equal(stateOf(bytes, undefined).state, "unsigned");
  assert.equal(stateOf(bytes, Buffer.alloc(0)).state, "unsigned");
  assert.equal(stateOf(bytes, Buffer.from(" \n")).state, "unsigned");
});

test("feedState: tampered bytes, a key that is not pinned, a garbage or unknown-key signature, another product or channel, a rollback and an unreadable feed are all invalid", () => {
  const bytes = feed();
  const cases = {
    "tampered bytes": [Buffer.from(bytes.toString().replace('"a', '"b')), sig(bytes)],
    "a different release id": [Buffer.from(bytes.toString().replace(ID, "2026.11.29.9")), sig(bytes)],
    "signed with the wrong private key": [bytes, sig(bytes, B.privateKey, "key-a")],
    "an unpinned key id": [bytes, sig(bytes, B.privateKey, "key-b")],
    "garbage signature": [bytes, Buffer.from("forged")],
    "valid json, wrong shape": [bytes, Buffer.from('{"schema":2}')],
    "a bad signature value": [bytes, Buffer.from(JSON.stringify({ schema: 1, keyId: "key-a", algorithm: "ed25519", signature: "AAAA" }))],
    "another product": (() => { const o = Buffer.from(bytes.toString().replace('"reel-editor"', '"ai-projects"')); return [o, sig(o)]; })(),
    "another channel": (() => { const o = Buffer.from(bytes.toString().replace('"stable"', '"beta"')); return [o, sig(o)]; })(),
    "a feed that is not json": (() => { const o = Buffer.from("<html>not found</html>"); return [o, sig(o)]; })(),
    "a feed that is JSON null": (() => { const o = Buffer.from("null"); return [o, sig(o)]; })(),
    "no signing date": (() => { const o = Buffer.from(bytes.toString().replace(/"signedAt": "[^"]*"/, '"signedAt": "x"')); return [o, sig(o)]; })(),
  };
  for (const [name, [b, s]] of Object.entries(cases)) {
    const r = stateOf(b, s);
    assert.equal(r.state, "invalid", name);
    assert.ok(r.reason, `${name} says why`);
  }
  assert.equal(stateOf(bytes, sig(bytes), { minRevision: 101 }).state, "invalid", "an older revision than one already seen");
  assert.equal(feedState(bytes, sig(bytes)).state, "invalid", "with the real pinned keys, a throwaway key never counts");
  const old = feed({ now: daysAgo(60) });
  assert.equal(stateOf(Buffer.from(old.toString().replace('"a', '"b')), sig(old)).state, "invalid", "an expired feed with tampered bytes is invalid, not expired");
  assert.equal(stateOf(old, sig(old, B.privateKey)).state, "invalid", "an expired feed signed by a stranger is invalid, not expired");
});

test("feedState: a signed feed whose expiry date cannot be read is invalid, and expired means a date that parses and is in the past", (t) => {
  const good = feed({ now: daysAgo(1) });
  const mutate = (fn) => { const o = JSON.parse(good); fn(o); return Buffer.from(JSON.stringify(o, null, 2) + "\n"); };
  const variants = {
    "an expiry that is not a date": mutate((o) => { o.expires = "never"; }),
    "an empty expiry": mutate((o) => { o.expires = ""; }),
    "a null expiry": mutate((o) => { o.expires = null; }),
    "no expiry at all": mutate((o) => { delete o.expires; }),
    "an object for an expiry": mutate((o) => { o.expires = {}; }),
  };
  const dir = tmp(t);
  for (const [name, bytes] of Object.entries(variants)) {
    const r = stateOf(bytes, sig(bytes));
    assert.equal(r.state, "invalid", name);
    assert.match(r.reason, /expiry/, `${name} says why`);
    const file = path.join(dir, "stable.json"), sigFile = path.join(dir, "stable.json.sig");
    fs.writeFileSync(file, bytes); fs.writeFileSync(sigFile, sig(bytes));
    assert.equal(feedAge(file, sigFile, { keys: KEYS }), "invalid", `${name} (feed-age)`);
    assert.throws(() => feedInfo(file, sigFile, { keys: KEYS }), /names nothing that can be trusted/, `${name} (feed-info)`);
  }
  // A date that parses decides: strictly in the future is valid, the same instant or earlier is expired.
  const expires = Date.parse(JSON.parse(good).expires);
  assert.equal(stateOf(good, sig(good), { now: expires - 1 }).state, "valid");
  assert.equal(stateOf(good, sig(good), { now: expires }).state, "expired");
  assert.equal(stateOf(good, sig(good), { now: expires + 1 }).state, "expired");
});

test("feedAge and feedInfo read the files: a number, expired, unsigned or invalid; id, digest and revision only for a verified feed", (t) => {
  const dir = tmp(t);
  const put = (name, data) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };
  const fresh = feed({ now: daysAgo(5), revision: 321 }), stale = feed({ now: daysAgo(60), revision: 123 });
  const freshFile = put("fresh.json", fresh), freshSig = put("fresh.sig", sig(fresh));
  const staleFile = put("stale.json", stale), staleSig = put("stale.sig", sig(stale));
  const opts = { keys: KEYS };
  assert.equal(feedAge(freshFile, freshSig, opts), "5");
  assert.equal(feedAge(staleFile, staleSig, opts), "expired");
  assert.equal(feedAge(freshFile, path.join(dir, "missing.sig"), opts), "unsigned");
  assert.equal(feedAge(freshFile, put("empty.sig", ""), opts), "unsigned");
  assert.equal(feedAge(freshFile, put("junk.sig", "forged"), opts), "invalid");
  assert.equal(feedAge(freshFile, staleSig, opts), "invalid", "another feed's signature");
  assert.equal(feedAge(put("tampered.json", fresh.toString().replace('"a', '"b')), freshSig, opts), "invalid");
  assert.equal(feedAge(freshFile, put("wrong-key.sig", sig(fresh, B.privateKey)), opts), "invalid");
  assert.equal(feedAge(path.join(dir, "missing.json"), freshSig, opts), "invalid", "an unreadable feed");
  assert.equal(feedAge(freshFile, dir, opts), "invalid", "an unreadable signature path");
  assert.equal(feedInfo(freshFile, freshSig, opts), `${ID} ${SHA} 321`);
  assert.equal(feedInfo(staleFile, staleSig, opts), `${ID} ${SHA} 123`, "an expired feed still names its release");
  for (const bad of [[freshFile, path.join(dir, "missing.sig")], [freshFile, path.join(dir, "junk.sig")], [freshFile, staleSig], [path.join(dir, "missing.json"), freshSig]]) {
    assert.throws(() => feedInfo(...bad, opts), /names nothing that can be trusted/);
  }
  const odd = feed({ now: daysAgo(1) });
  const wrongShape = Buffer.from(odd.toString().replace(`"${ID}"`, '"../../escape"'));
  assert.throws(() => feedInfo(put("odd.json", wrongShape), put("odd.sig", sig(wrongShape)), opts), /incomplete/, "a signed feed with a bad release id gives nothing");
});

test("the release.mjs feed-age and feed-info commands use only the pinned keys, print one word and, for feed-info, nothing on failure", (t) => {
  const dir = tmp(t), cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/release.mjs");
  const run = (...a) => spawnSync(process.execPath, [cli, ...a], { encoding: "utf8", env: { ...process.env, REEL_CHECKIN: "0" } });
  const bytes = feed(), f = path.join(dir, "stable.json"), s = path.join(dir, "stable.json.sig");
  fs.writeFileSync(f, bytes);
  let r = run("feed-age", f, s);
  assert.deepEqual([r.status, r.stdout], [0, "unsigned\n"], "no signature file");
  fs.writeFileSync(s, "");
  r = run("feed-age", f, s);
  assert.deepEqual([r.status, r.stdout], [0, "unsigned\n"], "an empty signature file");
  fs.writeFileSync(s, sig(bytes));
  r = run("feed-age", f, s);
  assert.deepEqual([r.status, r.stdout], [0, "invalid\n"], "signed by a key the real pinned set does not hold");
  fs.writeFileSync(s, "garbage");
  r = run("feed-age", f, s);
  assert.deepEqual([r.status, r.stdout], [0, "invalid\n"]);
  r = run("feed-age", path.join(dir, "gone.json"), s);
  assert.deepEqual([r.status, r.stdout], [0, "invalid\n"], "always exit 0, even for an unreadable feed");
  const stranger = path.join(dir, "stranger.sig");
  fs.writeFileSync(stranger, sig(bytes));
  for (const sigFile of [s, path.join(dir, "none.sig"), stranger]) {
    r = run("feed-info", f, sigFile);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "", "nothing on stdout for an unverified feed");
    assert.match(r.stderr, /names nothing that can be trusted/);
  }
  assert.ok(Object.keys(FEED_KEYS).includes("reel-2026-11-28"), "the pinned set is the one the CLI used");
});

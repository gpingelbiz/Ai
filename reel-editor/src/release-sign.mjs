/**
 * Signed update information for the reel channel (2026-11-28). The feed file (stable.json) is signed byte for byte
 * with Ed25519; the signature is a separate file next to it (stable.json.sig), so older editors that never read it
 * keep working. An editor with this file refuses an update unless the signature comes from a pinned key, the feed
 * names this product and channel, it has not expired, and its revision is not older than one this Mac has seen.
 * The private key lives only in Greg's MacBook Keychain (scripts/signing-key.mjs reads it there).
 */
import { createPublicKey, sign, verify } from "node:crypto";

/** Public keys allowed to sign the reel stable channel. Add a new key here before retiring an old one. */
export const FEED_KEYS = Object.freeze({
  "reel-2026-11-28": "MCowBQYDK2VwAyEAk+oF6pBOMwmz0gQEsaHfEp05VssG9Z5zkDmB/anEBO4=",
});
export const PRODUCT = "reel-editor";
export const CHANNEL = "stable";
export const FEED_DAYS = 45;

/** The exact bytes that get signed and published as stable.json. */
export function feedBytes({ id, releaseJson, sha256, revision, now = new Date(), days = FEED_DAYS }) {
  if (!Number.isSafeInteger(revision) || revision <= 0) throw new Error("A signed feed needs a positive revision number.");
  const expires = new Date(now.getTime() + days * 86400000).toISOString();
  return Buffer.from(JSON.stringify({ id, releaseJson, sha256, product: PRODUCT, channel: CHANNEL, revision, signedAt: now.toISOString(), expires }, null, 2) + "\n");
}

export function signatureFile(bytes, privateKey, keyId) {
  if (!/^[a-z0-9-]+$/.test(keyId)) throw new Error("Use a plain key id.");
  return Buffer.from(JSON.stringify({ schema: 1, keyId, algorithm: "ed25519", signature: sign(null, bytes, privateKey).toString("base64") }) + "\n");
}

/** Check signed feed bytes; returns the parsed feed or throws a plain sentence. Nothing is trusted before this. */
export function verifyFeed(bytes, sigBytes, { keys = FEED_KEYS, product = PRODUCT, channel = CHANNEL, now = Date.now(), minRevision = 0 } = {}) {
  let sig;
  try { sig = JSON.parse(sigBytes); } catch { throw new Error("The update signature could not be read. Nothing was installed."); }
  const key = sig?.schema === 1 && sig.algorithm === "ed25519" && typeof sig.signature === "string" ? keys[sig.keyId] : undefined;
  if (!key) throw new Error("The update information is not signed by a release key this editor trusts. Nothing was installed.");
  let good = false;
  try { good = verify(null, bytes, createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" }), Buffer.from(sig.signature, "base64")); } catch { good = false; }
  if (!good) throw new Error("The update information does not match its signature. Nothing was installed.");
  const feed = JSON.parse(bytes);
  if (feed.product !== product || feed.channel !== channel) throw new Error("The update information is for a different product or channel. Nothing was installed.");
  if (!Number.isSafeInteger(feed.revision) || feed.revision < minRevision) throw new Error("The update information is older than one this Mac already saw. Nothing was installed.");
  const expires = Date.parse(feed.expires);
  if (!Number.isFinite(expires) || expires <= now) throw new Error("The update information has expired. Nothing was installed; the next signed update will fix this.");
  return feed;
}

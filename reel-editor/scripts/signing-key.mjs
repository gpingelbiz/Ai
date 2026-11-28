/**
 * The release signing key, read from the build Mac's login Keychain each time it is needed (never a file, never an
 * argument, never logged). Created 2026-11-28 with `security`; only /usr/bin/security may read it without a prompt.
 */
import { spawnSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";

export const KEYCHAIN = Object.freeze({
  reel: { service: "Pingel release signing (reel)", account: "reel-stable", keyId: "reel-2026-11-28" },
});

export function signingKey(name = "reel", { run = spawnSync } = {}) {
  const item = KEYCHAIN[name];
  if (!item) throw new Error(`No signing key named ${name}.`);
  const r = run("/usr/bin/security", ["find-generic-password", "-s", item.service, "-a", item.account, "-w"], { encoding: "utf8" });
  const secret = String(r.stdout || "").trim();
  if (r.status !== 0 || !secret) throw new Error("The release signing key is not in this Mac's Keychain, or the Keychain is locked. Nothing was signed.");
  return { keyId: item.keyId, key: createPrivateKey({ key: Buffer.from(secret, "base64"), format: "der", type: "pkcs8" }) };
}

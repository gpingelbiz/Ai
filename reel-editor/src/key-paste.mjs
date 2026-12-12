import os from "node:os";
import { spawnSync } from "node:child_process";
import { KEY_NAMES, hasKey, saveKey, validateCredential } from "./credentials.mjs";

const TITLES = { elevenlabs: "ElevenLabs", runway: "Runway", pixabay: "Pixabay", pexels: "Pexels" };
const NO_KEY = "Your clipboard does not hold one key. Click Copy next to your key, then run this again.";

const clipboard = {
  read: () => { const r = spawnSync("pbpaste", [], { encoding: "utf8" }); return r.status === 0 ? r.stdout : ""; },
  write: (text) => { spawnSync("pbcopy", [], { input: text, encoding: "utf8" }); },
};

/** One line, no spaces, 16 to 300 characters. The one trailing newline a copy may carry is dropped. */
function oneKey(raw) {
  const value = String(raw ?? "").replace(/\r?\n$/, "");
  return value.length >= 16 && value.length <= 300 && !/\s/.test(value) ? value : null;
}

/**
 * Saves the key on the clipboard for one service. The value goes only to the check and the keys file: it is never
 * printed, so Claude can run this without seeing the key. The clipboard is cleared only if it still holds that key.
 * Returns an exit code.
 */
export async function keyPaste(service, { home = os.homedir(), board = clipboard, fetchFn = globalThis.fetch, write = console.log } = {}) {
  if (!Object.hasOwn(KEY_NAMES, service)) { write("Choose elevenlabs, runway, pixabay or pexels. Example: reel key paste elevenlabs"); return 1; }
  const value = oneKey(board.read());
  if (!value) { write(NO_KEY); return 1; }
  const result = await validateCredential(service, value, { fetchFn });
  if (result.status !== "valid") {
    write(({
      invalid: "This key was not accepted. Check that you copied the whole key, then run this again.",
      "no-permission": "This key cannot read the account check. Review its permissions, then run this again.",
      unreachable: "The service could not be reached. Nothing was saved.",
    })[result.status] || "The key could not be checked. Nothing was saved.");
    return 1;
  }
  try { saveKey(service, value, { home }); }
  catch { write("The key could not be saved. Nothing was changed."); return 1; }
  if (oneKey(board.read()) === value) board.write("");
  write(`${TITLES[service]} key saved and checked.`);
  return 0;
}

/** Saved or not, never the value. */
export function keyStatus({ home = os.homedir(), write = console.log } = {}) {
  try { for (const service of Object.keys(KEY_NAMES)) write(`${TITLES[service]}: ${hasKey(service, { home }) ? "saved" : "not saved"}`); }
  catch (error) { write(error.message); return 1; }
  return 0;
}

export async function keyCommand(args = [], deps = {}) {
  const [action, service] = args;
  if (action === "paste" && service) return keyPaste(service, deps);
  if (action === "status") return keyStatus(deps);
  (deps.write || console.log)("Usage: reel key paste <elevenlabs|runway|pixabay|pexels>   or   reel key status");
  return 1;
}

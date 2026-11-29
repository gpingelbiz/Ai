import { readJSON } from "../util.mjs";

/** A saved JSON file, or null when it is missing or broken. */
export function readJSONSafe(p) {
  try { return readJSON(p); } catch { return null; }
}

import fs from "node:fs";
import { readJSON } from "../util.mjs";
import { voiceFile } from "../../scripts/write-caption.mjs";

/** A saved JSON file, or null when it is missing or broken. */
export function readJSONSafe(p) {
  try { return readJSON(p); } catch { return null; }
}

/** The brand's voice notes for Claude prompts, or empty. */
export function readVoice(plan) {
  try { return fs.readFileSync(voiceFile(plan), "utf8"); } catch { return ""; }
}

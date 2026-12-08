import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const DEFAULT_CONFIG = Object.freeze({
  browser: null, asideAccount: null, driveParent: null, folderTitle: "{name}: Content System Test",
  byline: "", outputRoot: null, hookPosition: 0.05, broll: false, count: 5,
});

export async function loadConfig({ env = process.env, home = os.homedir() } = {}) {
  const file = env.REEL_CONTENT_TEST_CONFIG || path.join(home, ".reel", "content-test.json");
  let settings;
  try {
    settings = JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && !env.REEL_CONTENT_TEST_CONFIG) return { ...DEFAULT_CONFIG };
    throw new Error(`Cannot read content test settings at ${file}`, { cause: error });
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("Content test settings must be a JSON object");
  }
  const config = { ...DEFAULT_CONFIG, ...settings };
  for (const [key, fallback] of Object.entries(DEFAULT_CONFIG)) {
    const value = config[key];
    if (fallback === null ? value !== null && typeof value !== "string" : typeof value !== typeof fallback) {
      throw new Error(`Invalid content test setting ${key}. Expected ${fallback === null ? "a string or null" : typeof fallback}`);
    }
  }
  if (!Number.isFinite(config.hookPosition) || config.hookPosition < 0 || config.hookPosition > 1) {
    throw new Error("Content test hookPosition must be between 0 and 1");
  }
  if (!Number.isSafeInteger(config.count) || config.count < 1) {
    throw new Error("Content test count must be a positive integer");
  }
  return config;
}

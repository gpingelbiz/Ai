#!/usr/bin/env node
// Ear scan: the ear check's after-render pass, run by hand on a finished work folder.
//   node scripts/ear-scan.mjs <workDir> [video]
// Re-hears every flagged candidate and every cut-out merged retake alone, at its join, on the finished file (the
// video in <workDir>/renders, or the one named), writes the confirmed verdict into <workDir>/earcheck.json (post)
// and <workDir>/ear-scan.json, and prints `RESULT {candidates, confirmed, seconds}`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { earScan } from "../src/edit/ear-check.mjs";
import { isMain, readJSON, writeJSON } from "../src/util.mjs";

export async function main(argv = process.argv.slice(2)) {
  const [workDir, videoArg] = argv;
  if (!workDir) throw new Error("usage: node scripts/ear-scan.mjs <workDir> [video]");
  const dir = path.resolve(workDir);
  let video = videoArg ? path.resolve(videoArg) : null;
  if (!video) {
    const plan = readJSON(path.join(dir, "plan.json"));
    const guess = path.join(dir, "renders", `${plan.name}.mp4`);
    if (!fs.existsSync(guess)) throw new Error(`no video given and none found at ${guess}`);
    video = guess;
  }
  const result = await earScan(dir, video);
  writeJSON(path.join(dir, "ear-scan.json"), result);
  console.log(`RESULT ${JSON.stringify(result)}`);
  return result;
}

if (isMain(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}

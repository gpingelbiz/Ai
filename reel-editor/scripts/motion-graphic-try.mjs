#!/usr/bin/env node
// Runs the real motion graphic route for one spoken line: real Codex, render, picture text reader and Claude look.
// It calls neither Runway nor Higgsfield.
//   node scripts/motion-graphic-try.mjs --line "<spoken words>" --shows "<word or number>" --out <dir>
//        [--duration 2.4] [--scene "<what to draw>"] [--need "<what the viewer must see>"] [--preset pingel-brand]
// Prints one line: RESULT {"ok":..,"attempts":..,"defects":[..],"file":..,"sheet":..,"folder":..}
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { makeMotionGraphic } from "../src/broll-motion.mjs";
import { loadPreset } from "../src/presets.mjs";
import { norm } from "../src/text.mjs";
import { ensureDir, readJSON } from "../src/util.mjs";

const { values } = parseArgs({ options: { line: { type: "string" }, shows: { type: "string" }, out: { type: "string" }, duration: { type: "string" }, scene: { type: "string" }, need: { type: "string" }, preset: { type: "string" } } });
if (!values.line || !values.shows || !values.out) { console.error('usage: node scripts/motion-graphic-try.mjs --line "<spoken words>" --shows "<word or number>" --out <dir>'); process.exit(1); }

const words = values.line.split(/\s+/).filter(Boolean).map((text, i) => ({ text, start: 6 + i * 0.4, end: 6 + i * 0.4 + 0.4 }));
const groups = [{ start: 6, text: values.line, words }];
const first = norm(values.shows.split(/\s+/)[0]);
const at = Math.max(0, words.findIndex((w) => norm(w.text) === first));
const duration = Number(values.duration) || 2.4;
const shot = { line: 0, start: Math.round(words[at].start * 1000) / 1000, duration, text: values.line, shows: values.shows, scene: values.scene || `a graphic that shows ${values.shows}` };
const pick = { line: 0, shows: values.shows, kind: "graphic", scene: shot.scene, action: "", need: values.need || `the viewer sees ${values.shows} at once, with the sound off` };

const preset = loadPreset(values.preset || "pingel-brand");
const out = ensureDir(path.resolve(values.out));
const logs = [];
const deps = { logFn: (s) => { logs.push(s); console.log(s); } };
const result = await makeMotionGraphic({ pick, shot, groups, dir: out, settings: { motionGraphics: true }, style: { colors: preset.colors, fonts: preset.fonts },
  caption: { top: preset.captions.position - 0.6 * preset.captions.fontSizeFrac, height: 0.18 }, deps });

const folder = path.join(out, `motion-${pick.line}-${shot.start}`);
let defects = [];
for (const n of [2, 1]) { try { defects = readJSON(path.join(folder, `attempt-${n}`, "outcome.json")).defects || []; if (defects.length || result) break; } catch {} }
console.log(`RESULT ${JSON.stringify({ ok: !!result, attempts: result?.graphic?.attempts ?? (fs.existsSync(path.join(folder, "attempt-2")) ? 2 : 1), defects: result ? [] : defects,
  file: result?.file || null, sheet: fs.existsSync(path.join(folder, "timeline-1.png")) ? path.join(folder, "timeline-1.png") : null, folder })}`);

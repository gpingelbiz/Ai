#!/usr/bin/env node
// Auto post, called by watch-reel.sh when a client job finishes: move the delivered reel into the studio's Publish
// folder when the studio's autoPost setting allows it. Prints one JSON line; never fails the job.
// Usage: autopost.mjs --folder <delivery folder> --raw <raw clip> --mode <reel|broll|runway|stitch|long> [--studio <dir>]
import { parseArgs } from "node:util";
import { autoPostFolder } from "../src/studio-autopost.mjs";

try {
  const { values } = parseArgs({ options: { folder: { type: "string" }, raw: { type: "string" }, mode: { type: "string" }, studio: { type: "string" } } });
  const result = autoPostFolder({ folder: values.folder, raw: values.raw, mode: values.mode, studio: values.studio });
  console.log(JSON.stringify({ ok: true, ...result }));
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: String(e.message || e) }));
}

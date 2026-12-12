#!/usr/bin/env node
// Stand-in for the one ffmpeg call `reel review` makes on an older renderer: copy the whole draft (-i) to the last
// argument. FAKE_FFMPEG=fail writes a few bytes to the output and exits 1 instead, like an encode that died part-way.
import fs from "node:fs";

const args = process.argv.slice(2);
const input = args[args.indexOf("-i") + 1];
const output = args[args.length - 1];
if (process.env.FAKE_FFMPEG === "fail") { fs.writeFileSync(output, "PARTIAL"); process.exit(1); }
fs.copyFileSync(input, output);

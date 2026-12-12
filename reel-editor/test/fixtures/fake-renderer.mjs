#!/usr/bin/env node
// Stand-in for `hyperframes render <project> -o <file> -q <quality> [-f fps] [...]` so render tests never start the
// real renderer or a browser. What it does comes from <project>/fake.json: { mode, text, ms }. Every call is logged
// to <project>/calls.jsonl as { pid, args }.
//   ok            writes `text` to the -o file and exits 0
//   partial-fail  writes a few bytes, then exits 1 (a renderer that died part-way)
//   killed        writes a few bytes, then kills itself with SIGKILL
//   empty         writes a zero-byte file and exits 0
//   nofile        exits 0 and writes nothing
// `ms` waits first, so two calls can overlap. `partial: true` writes a few bytes before the wait, like a render that is
// part-way through when it is stopped. <project>/started appears once it is up (and has written those bytes).
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const output = args[args.indexOf("-o") + 1];
const project = args[1];
const config = JSON.parse(fs.readFileSync(path.join(project, "fake.json"), "utf8"));
fs.appendFileSync(path.join(project, "calls.jsonl"), JSON.stringify({ pid: process.pid, args }) + "\n");
if (config.partial) fs.writeFileSync(output, "PARTIAL");
fs.writeFileSync(path.join(project, "started"), "");
await new Promise((resolve) => setTimeout(resolve, config.ms || 0));

if (config.mode === "ok") fs.writeFileSync(output, config.text);
else if (config.mode === "partial-fail") { fs.writeFileSync(output, "PARTIAL"); process.exit(1); }
else if (config.mode === "killed") { fs.writeFileSync(output, "PARTIAL"); process.kill(process.pid, "SIGKILL"); }
else if (config.mode === "empty") fs.writeFileSync(output, "");
else if (config.mode !== "nofile") { console.error(`fake renderer: unknown mode ${config.mode}`); process.exit(2); }

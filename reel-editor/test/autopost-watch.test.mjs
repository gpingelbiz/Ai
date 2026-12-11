import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";
import { initStudio } from "../src/content-studio.mjs";

// The real scripts/watch-reel.sh runs in a temp home with stand-ins for the editor (`reel`), ffprobe, df, node's
// PATH entry and osascript, all in the temp ~/.local/bin that watch-reel.sh puts first on PATH. Nothing real is
// reachable: no Desktop, no ~/Reels, no LaunchAgents, no Metricool. (Never run watch-folder.sh in a test: its
// env.sh takes the real Raw and Done folders back from .zshrc.)

const NODE = process.execPath;

function setup(t, { autoPost = "draft" } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "autopost-watch-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const stub = (name, source) => fs.writeFileSync(path.join(bin, name), source, { mode: 0o755 });
  stub("osascript", "#!/bin/bash\nexit 0\n");
  stub("df", '#!/bin/bash\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted on\\nvolume 90000000 10000000 80000000 12%% /\\n"\n');
  stub("ffprobe", "#!/bin/bash\necho 30\n");
  stub("node", `#!/bin/bash\nexec '${NODE}' "$@"\n`);
  stub("reel", `#!${NODE}
import fs from "node:fs";
import path from "node:path";
const [cmd, ...a] = process.argv.slice(2);
const get = (flag) => { const i = a.indexOf(flag); return i < 0 ? null : a[i + 1]; };
const out = get("--out"), title = get("--title") || "reel";
if (cmd === "clips") {
  const clips = [1, 2].map((k) => {
    const output = path.join(out, "clip-" + k, "renders", "x" + k + ".mp4");
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, "clip " + k);
    return { output, hook: "Hook " + k, score: 5, start: 0, end: 30, why: "fine" };
  });
  fs.writeFileSync(path.join(out, "clips.json"), JSON.stringify({ clips }));
} else if (cmd === "carousel") {
  fs.mkdirSync(out, { recursive: true });
} else {
  fs.mkdirSync(path.join(out, "renders"), { recursive: true });
  fs.writeFileSync(path.join(out, "renders", title + ".mp4"), "finished reel for " + title);
}
`);
  const calls = path.join(home, "autopost-calls");
  const fake = path.join(home, "fake-autopost.mjs");
  fs.writeFileSync(fake, `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(" ") + "\\n");\n`);
  const studio = path.join(home, "Content Studio");
  const paths = initStudio(studio, { config: { client: "Test Client", autoPost, publish: { mode: "schedule" }, metricool: { brand: "Test", blogId: "123", networks: ["instagram"] } } });
  const done = path.join(home, "Reels", "done"), rawDir = path.join(home, "Reels", "raw");
  fs.mkdirSync(rawDir, { recursive: true });
  const env = {
    HOME: home, PATH: `${bin}:${path.dirname(NODE)}:/usr/bin:/bin`, TMPDIR: home,
    REEL_WATCH_ROOT: path.join(home, "Reels"), REEL_WATCH_DONE: done, REEL_WATCH_FAST: "1", REEL_WATCH_PRUNE_DAYS: "0", REEL_WATCH_CAPTION: "0",
    REEL_SKIP_ENV_LOCAL: "1", REEL_STUDIO: studio, REEL_GATE: "0",
  };
  const run = (mode, name = "take.mov", extra = {}) => {
    const clip = path.join(rawDir, name);
    fs.writeFileSync(clip, `raw footage ${name} ${mode}`);
    const result = spawnSync("/bin/bash", [path.join(PKG_ROOT, "scripts/watch-reel.sh"), clip, mode], { env: { ...env, ...extra }, encoding: "utf8", timeout: 60000 });
    assert.equal(result.status, 0, `${mode}: ${result.stdout}${result.stderr}`);
    return result;
  };
  const inDone = () => (fs.existsSync(done) ? fs.readdirSync(done) : []);
  const inPublish = () => fs.readdirSync(paths.publish).filter((n) => !n.startsWith(".") && n !== "ledger");
  const called = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean) : []);
  return { home, paths, run, inDone, inPublish, called, fake };
}

test("Greg's own Mac (no client mode, or only REEL_CLIENT set) keeps the reel in the done folder and never calls Auto post", (t) => {
  const f = setup(t);
  f.run("reel", "a.mov", { REEL_AUTOPOST_SCRIPT: f.fake });
  f.run("reel", "b.mov", { REEL_AUTOPOST_SCRIPT: f.fake, REEL_CLIENT: "some-client", REEL_CLIENT_MODE: "0" });
  f.run("long", "c.mov", { REEL_AUTOPOST_SCRIPT: f.fake });
  assert.equal(f.inDone().length, 3);
  assert.deepEqual(f.called(), []);
  assert.deepEqual(f.inPublish(), []);
  // Even the real script does nothing without client mode.
  f.run("reel", "d.mov");
  assert.deepEqual(f.inPublish(), []);
  assert.equal(f.inDone().length, 4);
});

for (const mode of ["reel", "broll", "runway"]) {
  test(`client mode with Drafts: a finished ${mode} reel ends in Publish with .auto-post.json`, (t) => {
    const f = setup(t);
    f.run(mode, "take.mov", { REEL_CLIENT_MODE: "1" });
    const entries = f.inPublish();
    assert.equal(entries.length, 1);
    assert.equal(f.inDone().length, 0);
    const folder = path.join(f.paths.publish, entries[0]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder, ".auto-post.json"), "utf8")).mode, "draft");
    assert.ok(fs.readdirSync(folder).some((n) => n.endsWith(".mp4")));
  });
}

test("client mode with Drafts: a long recording becomes one Publish folder per clip", (t) => {
  const f = setup(t);
  f.run("long", "talk.mov", { REEL_CLIENT_MODE: "1" });
  const entries = f.inPublish();
  assert.equal(entries.length, 2);
  for (const entry of entries) assert.ok(fs.existsSync(path.join(f.paths.publish, entry, ".auto-post.json")));
});

test("client mode: vsl, carousel and youtube jobs never move and never call Auto post", (t) => {
  const f = setup(t);
  for (const mode of ["vsl", "carousel", "youtube"]) f.run(mode, `${mode}.mov`, { REEL_CLIENT_MODE: "1", REEL_AUTOPOST_SCRIPT: f.fake });
  assert.deepEqual(f.called(), []);
  assert.deepEqual(f.inPublish(), []);
  assert.equal(f.inDone().length, 3);
});

test("client mode: a reel job does call Auto post, and the real script leaves a #hold clip alone", (t) => {
  const f = setup(t);
  f.run("reel", "one.mov", { REEL_CLIENT_MODE: "1", REEL_AUTOPOST_SCRIPT: f.fake });
  assert.equal(f.called().length, 1);
  assert.match(f.called()[0], /--mode reel/);
  f.run("reel", "two #hold.mov", { REEL_CLIENT_MODE: "1" });
  assert.deepEqual(f.inPublish(), []);
  assert.equal(f.inDone().length, 2);
});

test("client mode with Auto post off leaves the reel where it is", (t) => {
  const f = setup(t, { autoPost: "off" });
  f.run("reel", "take.mov", { REEL_CLIENT_MODE: "1" });
  assert.deepEqual(f.inPublish(), []);
  assert.equal(f.inDone().length, 1);
});

test("the final JSON line names the Publish path when Auto post moved the reel, and the Desktop path when it did not", (t) => {
  const f = setup(t);
  const json = (r) => JSON.parse(r.stdout.trim().split("\n").at(-1));
  const moved = json(f.run("reel", "take.mov", { REEL_CLIENT_MODE: "1" }));
  assert.ok(moved.output.startsWith(f.paths.publish), moved.output);
  assert.ok(fs.existsSync(moved.output), "the printed video exists");
  const long = json(f.run("long", "talk.mov", { REEL_CLIENT_MODE: "1" }));
  assert.equal(long.output, f.paths.publish);
  const stayed = json(f.run("reel", "greg.mov", { REEL_AUTOPOST_SCRIPT: f.fake }));
  assert.ok(stayed.output.includes(path.join("Reels", "done")), stayed.output);
});

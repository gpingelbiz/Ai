import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The drop watcher's one-scanner lock, run in a temp HOME with a stand-in job (never Greg's real folders).
function setup(t) {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), "reel-watch-lock-"));
  t.after(() => fs.rmSync(T, { recursive: true, force: true }));
  const bin = path.join(T, "bin"); fs.mkdirSync(bin);
  fs.copyFileSync(new URL("../scripts/watch-folder.sh", import.meta.url), path.join(bin, "watch-folder.sh"));
  fs.writeFileSync(path.join(bin, "watch-reel.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "$(basename "$1")" "$2" >> '${T}/jobs.txt'\n`, { mode: 0o755 });
  // Nothing from the shell running the tests (its ~/.zshrc folders) reaches the watcher.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("REEL_")));
  Object.assign(env, { HOME: T, REEL_WATCH_FAST: "1", REEL_WATCH_ROOT: path.join(T, "Reels"), REEL_CLIENTS: path.join(T, "clients"), REEL_CLIENT_MODE: "1" });
  for (const [k, d] of [["RAW", "raw"], ["RAW_BROLL", "raw-broll"], ["RAW_CAROUSEL", "raw-carousel"], ["RAW_LONG", "raw-long"], ["RAW_YOUTUBE", "raw-youtube"], ["RAW_VSL", "raw-vsl"], ["RAW_RUNWAY", "raw-runway"], ["RAW_OWN_BROLL", "raw-own-broll"], ["RAW_STITCH", "raw-stitch"]]) env[`REEL_WATCH_${k}`] = path.join(T, "Reels", d);
  const lock = path.join(T, "Reels", "videos", ".seen", ".lock");
  fs.mkdirSync(lock, { recursive: true });
  fs.mkdirSync(env.REEL_WATCH_RAW, { recursive: true });
  fs.writeFileSync(path.join(env.REEL_WATCH_RAW, "clip.mov"), "video");
  const run = () => spawnSync("/bin/bash", [path.join(bin, "watch-folder.sh")], { env, encoding: "utf8", timeout: 15000 });
  const jobs = () => (fs.existsSync(path.join(T, "jobs.txt")) ? fs.readFileSync(path.join(T, "jobs.txt"), "utf8") : "");
  return { T, lock, run, jobs };
}

test("a lock that vanishes between the mkdir and the stat reads as fresh: exit 0, no arithmetic error, nothing edited", (t) => {
  const f = setup(t);
  // stat stand-in: the other run removes its lock just as this one looks at it (2026-12-11, "line 73: operand expected").
  const local = path.join(f.T, ".local", "bin"); fs.mkdirSync(local, { recursive: true });
  fs.writeFileSync(path.join(local, "stat"), `#!/bin/bash\nfor a in "$@"; do case "$a" in */.lock) rmdir "$a" 2>/dev/null; exit 1;; esac; done\nexec /usr/bin/stat "$@"\n`, { mode: 0o755 });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /operand expected|syntax error/);
  assert.equal(f.jobs(), "", "the next change or interval scans; this run edits nothing");
  assert.equal(fs.existsSync(f.lock), false, "the other run's lock is not re-created");
});

test("a fresh lock held by another run: exit 0 and leave it alone", (t) => {
  const f = setup(t);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.equal(f.jobs(), "");
  assert.ok(fs.existsSync(f.lock));
});

test("a lock older than 3 hours is a crashed run: taken over, the clip is edited, the lock is released", (t) => {
  const f = setup(t);
  const old = Date.now() / 1000 - 4 * 3600;
  fs.utimesSync(f.lock, old, old);
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.jobs(), "clip.mov|reel\n");
  assert.equal(fs.existsSync(f.lock), false);
});

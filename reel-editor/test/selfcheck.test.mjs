import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PKG_ROOT } from "../src/util.mjs";
import { runSelfcheck, formatSelfcheck, selfcheckCommand, RAW_LINKS } from "../src/selfcheck.mjs";
import { allowedFile } from "../scripts/release.mjs";

const NOW = Date.parse("2026-12-12T15:00:00Z");
const tools = async () => ({ rows: [
  { k: "ffmpeg", v: "ok", ok: true, required: true },
  { k: "ffprobe", v: "ok", ok: true, required: true },
  { k: "python3 faster-whisper", v: "ok", ok: true, required: true },
  { k: "built-in tools", v: "ok", ok: true, required: true },
  { k: "hyperframes", v: "ok", ok: true, required: true },
  { k: "fonts", v: "ok", ok: true, required: true },
  { k: "codex (b-roll, carousel)", v: "not installed", ok: true, required: false },
] });

function fakeHome(t, { posting = false, reel = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "selfcheck-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const desk = path.join(home, "Desktop/Reels");
  fs.mkdirSync(desk, { recursive: true });
  for (const [link, real] of RAW_LINKS) {
    fs.mkdirSync(path.join(home, "Reels", real), { recursive: true });
    fs.symlinkSync(path.join(home, "Reels", real), path.join(desk, link));
  }
  if (reel) {
    const folder = path.join(desk, "2026-12-12 Reel 1");
    fs.mkdirSync(folder);
    const file = path.join(folder, "Hook.mp4");
    fs.writeFileSync(file, "video");
    const when = new Date(NOW - 2 * 3600000);
    fs.utimesSync(file, when, when);
  }
  if (posting) {
    const studio = path.join(home, "Content Studio");
    fs.mkdirSync(studio);
    fs.writeFileSync(path.join(studio, "studio.json"), JSON.stringify({ metricool: { brand: "Acme", blogId: "123" }, autoPost: "on" }));
  }
  return home;
}

function snapshot(dir) {
  const out = [];
  const visit = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); out.push(f + (e.isSymbolicLink() ? ">" : fs.statSync(f).isFile() ? `:${fs.statSync(f).size}:${fs.statSync(f).mtimeMs}` : "")); if (e.isDirectory()) visit(f); } };
  visit(dir); return out.sort();
}

const base = (home, extra = {}) => ({ home, env: {}, now: NOW, deps: { toolRows: tools, launchctl: () => ({ status: 0 }), uid: 501, ...extra } });
const find = (r, name) => r.checks.find((c) => c.name === name);

test("selfcheck: every check passes on a healthy fake home", async (t) => {
  const home = fakeHome(t, { posting: true });
  let healthOptions;
  const r = await runSelfcheck(base(home, { studioHealth: async (dir, o) => { healthOptions = o; return { issues: [] }; } }));
  assert.equal(r.ok, true, JSON.stringify(r.checks.filter((c) => !c.ok)));
  assert.equal(r.summary, "All good");
  assert.equal(healthOptions.readOnly, true);
  assert.ok(find(r, "Last finished reel").detail.includes("Hook.mp4 (2 hours ago)"));
  assert.match(formatSelfcheck(r), /✓ Folder watcher[\s\S]*All good$/);
});

test("selfcheck: an editing tool that is missing fails with a fix", async (t) => {
  const home = fakeHome(t);
  const rows = (await tools()).rows.map((x) => x.k === "ffmpeg" ? { ...x, ok: false, v: "MISSING" } : x);
  const r = await runSelfcheck(base(home, { toolRows: async () => ({ rows }) }));
  assert.equal(find(r, "ffmpeg").ok, false);
  assert.match(find(r, "ffmpeg").fix, /installer again/);
  assert.equal(r.summary, "1 thing needs you");
});

test("selfcheck: the folder watcher not loaded fails", async (t) => {
  const r = await runSelfcheck(base(fakeHome(t), { launchctl: () => ({ status: 113 }) }));
  assert.equal(find(r, "Folder watcher").ok, false);
  assert.ok(find(r, "Folder watcher").fix);
});

test("selfcheck: a missing or broken Raw link fails", async (t) => {
  const home = fakeHome(t);
  fs.rmSync(path.join(home, "Desktop/Reels/Raw - Carousel"));
  fs.rmSync(path.join(home, "Reels/raw-long"), { recursive: true });
  const c = find(await runSelfcheck(base(home)), "Drop folders");
  assert.equal(c.ok, false);
  assert.match(c.detail, /missing: Raw - Carousel/);
  assert.match(c.detail, /not working: Raw - Clips from Long Video/);
});

test("selfcheck: a clip waiting over 45 minutes is stuck, a fresh one is not", async (t) => {
  const home = fakeHome(t);
  const raw = path.join(home, "Reels/raw");
  fs.writeFileSync(path.join(raw, "old.mov"), "x");
  fs.writeFileSync(path.join(raw, "new.mov"), "x");
  const old = new Date(NOW - 46 * 60000), fresh = new Date(NOW - 10 * 60000);
  fs.utimesSync(path.join(raw, "old.mov"), old, old);
  fs.utimesSync(path.join(raw, "new.mov"), fresh, fresh);
  const c = find(await runSelfcheck(base(home)), "Clips waiting");
  assert.equal(c.ok, false);
  assert.match(c.detail, /old\.mov/);
  assert.doesNotMatch(c.detail, /new\.mov/);
});

test("selfcheck: no finished reel yet fails", async (t) => {
  const r = await runSelfcheck(base(fakeHome(t, { reel: false })));
  assert.equal(find(r, "Last finished reel").ok, false);
});

test("selfcheck: posting is skipped without studio.json", async (t) => {
  const r = await runSelfcheck(base(fakeHome(t)));
  assert.equal(r.checks.some((c) => /Metricool|Auto posting|Posting health/.test(c.name)), false);
});

test("selfcheck: posting problems are named: no brand and health issues; auto post off is fine", async (t) => {
  const home = fakeHome(t, { posting: true });
  fs.writeFileSync(path.join(home, "Content Studio/studio.json"), JSON.stringify({ metricool: { blogId: "" }, autoPost: "off" }));
  const r = await runSelfcheck(base(home, { studioHealth: async () => ({ issues: ["Post needs attention (2026-12-11 09:00): failed"] }) }));
  assert.equal(find(r, "Metricool brand").ok, false);
  assert.equal(find(r, "Auto posting").ok, true, "Off is a client's choice, not a fault");
  assert.match(find(r, "Auto posting").detail, /your choice/);
  assert.match(find(r, "Posting health").detail, /Post needs attention/);
});

test("selfcheck: Metricool unreachable or slow says so instead of failing hard", async (t) => {
  const home = fakeHome(t, { posting: true });
  const down = await runSelfcheck(base(home, { studioHealth: async () => { throw new Error("boom"); } }));
  assert.equal(find(down, "Metricool connection").detail, "could not reach Metricool");
  const slow = await runSelfcheck(base(home, { postingTimeoutMs: 20, studioHealth: () => new Promise(() => {}) }));
  assert.equal(find(slow, "Metricool connection").ok, false);
  const gone = await runSelfcheck(base(home, { studioHealth: async () => ({ issues: ["Metricool is disconnected or renamed. Reconnect it in Claude."] }) }));
  assert.equal(find(gone, "Metricool connection").detail, "could not reach Metricool");
});

test("selfcheck --test-reel runs the render into a temp folder, never the client's Reels folders", async (t) => {
  const home = fakeHome(t);
  let seen;
  const r = await runSelfcheck({ ...base(home, { accept: async (o) => { seen = o; const out = path.join(o.outDir, "accept.mp4"); fs.writeFileSync(out, "v"); return { ok: true, output: out }; } }), testReel: true });
  assert.ok(seen.outDir.startsWith(os.tmpdir()));
  assert.ok(!seen.outDir.startsWith(home));
  const c = find(r, "Test reel");
  assert.equal(c.ok, true);
  assert.ok(c.detail.includes(seen.outDir));
  fs.rmSync(seen.outDir, { recursive: true, force: true });
  const bad = await runSelfcheck({ ...base(home, { accept: async (o) => ({ ok: false, detail: "render failed" }) }), testReel: true });
  assert.equal(find(bad, "Test reel").ok, false);
});

test("selfcheck never sends the check-in, never posts and writes nothing under the home folder", async (t) => {
  const home = fakeHome(t, { posting: true });
  const before = snapshot(home);
  const calls = [];
  // The real studioHealth runs with its read only option; Claude and Metricool are stand-ins.
  const { studioHealth } = await import("../src/studio-health.mjs");
  const r = await runSelfcheck(base(home, { studioHealth: (dir, o) => studioHealth(dir, { ...o, deps: {
    claudeConnected: async () => { calls.push("claude"); return true; },
    detectConnectors: async () => { calls.push("connectors"); return { metricool: { connected: true, name: "Metricool" } }; },
    scheduledPosts: async () => { calls.push("posts"); return []; },
    storageReport: () => ({ freeBytes: 100e9, warning: false, errors: [] }),
    notify: () => calls.push("NOTIFY"), healthPing: () => calls.push("PING"),
  } }) }));
  assert.ok(Array.isArray(r.checks));
  assert.deepEqual(snapshot(home), before);
  assert.equal(calls.includes("NOTIFY") || calls.includes("PING"), false);
  const source = fs.readFileSync(path.join(PKG_ROOT, "src/selfcheck.mjs"), "utf8");
  assert.doesNotMatch(source, /sendCheckin|checkin\.mjs|publishCommand|studio-publish/);
});

test("selfcheck command: exit code, json and bad flags", async () => {
  const out = [];
  const pass = { ok: true, failed: 0, summary: "All good", checks: [{ name: "x", ok: true, detail: "ok", fix: "" }] };
  assert.equal(await selfcheckCommand(["--json"], { run: async () => pass, print: (x) => out.push(x) }), 0);
  assert.deepEqual(JSON.parse(out[0]).summary, "All good");
  assert.equal(await selfcheckCommand([], { run: async () => ({ ...pass, ok: false, failed: 1, summary: "1 thing needs you", checks: [{ name: "y", ok: false, detail: "bad", fix: "do this" }] }), print: (x) => out.push(x) }), 1);
  assert.match(out[1], /✗ y: bad\n    Fix: do this/);
  await assert.rejects(selfcheckCommand(["--post"], { run: async () => pass }), /Use reel selfcheck/);
});

test("reel selfcheck is in the usage text and the CLI", () => {
  const cli = fs.readFileSync(path.join(PKG_ROOT, "src/cli.mjs"), "utf8");
  assert.match(cli, /reel selfcheck \[--test-reel\] \[--json\]/);
  assert.match(cli, /case "selfcheck"/);
});

test("reel-check skill: valid frontmatter, triggers, safe rules", () => {
  const text = fs.readFileSync(path.join(PKG_ROOT, "client-skills/reel-check/SKILL.md"), "utf8");
  const m = text.match(/^---\nname: reel-check\ndescription: (.+)\n---\n/);
  assert.ok(m, "frontmatter");
  for (const phrase of ["/reel-check", "is my reel system working", "check my reels", "did my reel post", "why didn't my reel come out"]) assert.ok(m[1].includes(phrase) || text.includes(phrase), phrase);
  assert.match(text, /reel selfcheck --json/);
  assert.match(text, /--test-reel/);
  assert.match(text, /message Greg/);
  assert.doesNotMatch(text, /\d{3}[-. ]\d{3}[-. ]\d{4}/);
  assert.doesNotMatch(text, /[—–]/);
});

test("installer copies only the client desk skills, for client kits, each folder replaced on its own", () => {
  const sh = fs.readFileSync(path.join(PKG_ROOT, "install.sh"), "utf8");
  const start = sh.indexOf('if [ "$LOOK" = brand ]; then\n  for skill in content-desk reel-check brand-from-instagram; do');
  assert.ok(start > 0, "guarded step");
  const step = sh.slice(start, sh.indexOf("\nfi\n", start));
  assert.match(step, /rm -rf "\$SKILL_DIR"/);
  assert.match(step, /\$HOME\/\.claude\/skills\/\$skill/);
  assert.match(step, /\[ -f "\$APP\/client-skills\/\$skill\/SKILL\.md" \] \|\| continue/);
  assert.doesNotMatch(step, /skills\/\*|rm -rf "\$HOME\/\.claude\/skills"/);
  assert.ok(step.includes("Claude check: type /reel-check in Claude to test your reels"));
  assert.ok(step.includes("start a chat, name it Content desk and pin it"));
});

test("Start Here mentions /reel-check and releases ship client-skills", () => {
  assert.match(fs.readFileSync(path.join(PKG_ROOT, "kit/Start Here.html"), "utf8"), /\/reel-check/);
  assert.equal(allowedFile("client-skills/reel-check/SKILL.md"), true);
  assert.equal(allowedFile("client-skills/content-desk/SKILL.md"), true);
  const html = fs.readFileSync(path.join(PKG_ROOT, "kit/Start Here.html"), "utf8");
  assert.match(html, /name it <b>Content desk<\/b> and pin it/);
  assert.match(html, /where anything is, what is working, or to fix any reel or post/);
});

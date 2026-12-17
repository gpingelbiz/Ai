import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSetup, runTerminalSetup } from "../src/setup-steps.mjs";
import { createHash } from "node:crypto";
import { hasKey, saveKey } from "../src/credentials.mjs";
import { describeSetupAnswer } from "../src/setup-steps.mjs";

function fixture(t, overrides = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "setup-steps-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const studioRoot = path.join(home, "Content Studio");
  const calls = [];
  const deps = {
    run(bin, args) { calls.push([bin, args]); return { status: 0, stdout: args[0] === "auth" ? '{"loggedIn":true}' : 'Logged in using ChatGPT' }; },
    login: () => assert.fail("no real login"),
    detectConnectors: async () => ({ metricool: { connected: true, name: "My Metricool" }, sandcastles: { connected: true, name: "Sandcastles" } }),
    metricoolBrands: async () => [{ id: "1", label: "Brand One", timezone: "America/Phoenix", networks: ["instagram", "facebook"] }, { id: "2", label: "Brand Two", timezone: "America/Chicago", networks: ["instagram"] }],
    fetchFn: async () => ({ status: 200 }),
    directReady: () => true,
    desktopApp: () => undefined,
    verifyRoutines: async (root) => ({ ok: true, tasks: [{ id: "reel-publish", enabled: true, schedule: "45 7-20 * * *", folder: root }, { id: "daily-posts", enabled: true, schedule: "0 6,12 * * *", folder: root }] }),
    ...overrides,
  };
  const options = { home, studioRoot, deps };
  return { ...options, options, calls, make: () => createSetup(options), config: () => JSON.parse(fs.readFileSync(path.join(studioRoot, "studio.json"), "utf8")) };
}
const brandAnswer = { brand: "Brand Two", brandId: "2", networks: ["instagram"], confirm: true };
test("resume after every ordered step, with no reapplication of saved answers", async (t) => {
  const f = fixture(t);
  let setup = f.make();
  const answers = {
    claude: { action: "check" }, metricool: brandAnswer, sandcastles: { action: "check" }, photos: {}, media: { route: "tunnel" }, brand: { action: "later" }, schedule: { posting: "off" },
    "key-elevenlabs": { action: "skip" }, "key-runway": { action: "later" }, "key-pixabay": { value: "test-only" }, "key-pexels": { action: "later" },
    codex: { action: "check" }, health: { action: "skip" }, routines: { action: "check" },
  };
  assert.deepEqual(setup.steps.map((s) => s.id), Object.keys(answers));
  for (const [index, [id, answer]] of Object.entries(answers).entries()) {
    assert.equal(setup.next().id, id);
    await setup.answer(id, answer);
    const before = fs.readFileSync(path.join(f.studioRoot, "studio.json"), "utf8");
    setup = f.make();
    assert.equal(setup.next()?.id, Object.keys(answers)[index + 1]);
    assert.equal(fs.readFileSync(path.join(f.studioRoot, "studio.json"), "utf8"), before);
    assert.equal(setup.snapshot().steps[index].status, answer.action === "skip" || answer.action === "later" ? "skipped" : "done");
  }
  assert.equal(setup.next(), undefined);
  assert.equal(fs.readFileSync(setup.stateFile, "utf8").includes("test-only"), false);
  assert.deepEqual(fs.readdirSync(f.studioRoot).filter((s) => /\.tmp$|\.lock$/.test(s)), []);
  assert.ok(f.calls.some(([,args]) => args.join(" ") === "auth status"));
  assert.equal(f.calls.some(([,args]) => args.includes("-p")), false);
});
test("new setups hold photo slots empty and posting off without changing legacy defaults", (t) => {
  const f = fixture(t), setup = f.make();
  assert.deepEqual(f.config().slots, []);
  assert.equal(f.config().publish.mode, "off");
  assert.deepEqual(setup.snapshot().slots, []);
  assert.equal(f.config().reels.rawIntake, false);
});
test("posting off is preserved across brand changes, checks and restarts; only an explicit choice turns it on", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("claude", { action: "check" });
  await setup.answer("metricool", brandAnswer);
  await setup.answer("schedule", { posting: "off" });
  await f.make().answer("metricool", { brand: "Brand One", networks: ["facebook"], confirm: true });
  await f.make().answer("schedule", { action: "check" });
  assert.equal(f.config().publish.mode, "off");
  await f.make().answer("schedule", { posting: "Turn on posting" });
  assert.equal(f.config().publish.mode, "schedule");
  assert.deepEqual(f.config().slots, []);
  await f.make().answer("schedule", { posting: "off" });
  assert.equal(f.config().publish.mode, "off");
});
const FILLED = "# Brand guide\n\nWho I help: busy owners.\n";
const UNFILLED = "# Brand guide\n\nNOT FILLED IN YET\n";
const writeGuide = (f, text) => { const file = path.join(f.studioRoot, "brand", "brand-guide.md"); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
test("posting needs connected accounts and photo slots need a completed guide", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("schedule", { posting: "Turn on posting" });
  assert.equal(f.config().publish.mode, "off");
  await setup.answer("schedule", { posting: "off", slots: [{ format: "carousel", time: "10:00" }] });
  assert.deepEqual(f.config().slots, []);
  writeGuide(f, FILLED);
  await setup.answer("schedule", { posting: "keep", slots: [{ format: "carousel", time: "10:00" }, { format: "static", time: "6:00 PM" }] });
  assert.deepEqual(f.config().slots, [{ format: "carousel", time: "10:00" }, { format: "static", time: "18:00" }]);
  assert.equal(f.config().publish.mode, "off");
  await setup.answer("schedule", { posting: "off", slots: [{ format: "carousel", time: "10:00" }, { format: "static", time: "10:30" }] });
  assert.equal(f.config().slots[1].time, "18:00");
});
const brandView = (setup) => setup.snapshot().steps.find((s) => s.id === "brand");
test("the Your brand step comes after media and before schedule and shows this Mac's prompt", (t) => {
  const f = fixture(t), setup = f.make(), ids = setup.steps.map((s) => s.id);
  assert.equal(ids.indexOf("brand"), ids.indexOf("media") + 1);
  assert.equal(ids.indexOf("schedule"), ids.indexOf("brand") + 1);
  const view = brandView(setup);
  assert.equal(view.title, "Your brand");
  assert.ok(view.prompt.includes("~/.reel/my-brand.json"));
  assert.ok(view.prompt.includes("Content Studio/brand/brand-guide.md"));
  assert.ok(view.prompt.includes("reel brand ~/.reel/my-brand.json --check"));
  assert.ok(view.plainChoice.startsWith("Use the plain look for now, add my brand later."));
  assert.equal(setup.snapshot().brandReady, false);
});
test("the Your brand step never writes brand files", async (t) => {
  const f = fixture(t), setup = f.make();
  writeGuide(f, UNFILLED);
  fs.mkdirSync(path.join(f.home, ".reel"), { recursive: true });
  fs.writeFileSync(path.join(f.home, ".reel", "my-brand.json"), "{}");
  const hashes = () => {
    const out = {}, walk = (dir) => { for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else out[p] = createHash("sha256").update(fs.readFileSync(p)).digest("hex"); } };
    walk(path.join(f.studioRoot, "brand")); walk(path.join(f.home, ".reel"));
    return out;
  };
  const before = hashes();
  for (const answer of [{ action: "check" }, { action: "later" }, {}]) {
    await setup.answer("brand", answer);
    assert.deepEqual(hashes(), before);
  }
  assert.equal(fs.readFileSync(setup.stateFile, "utf8").includes("reel brand"), false);
});
test("plain look for now is saved as skipped, not failed", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("claude", { action: "check" });
  await setup.answer("metricool", brandAnswer);
  await setup.answer("sandcastles", { action: "check" });
  await setup.answer("photos", {});
  await setup.answer("media", { route: "tunnel" });
  assert.equal(setup.next().id, "brand");
  await setup.answer("brand", { action: "later" });
  const view = brandView(setup);
  assert.equal(view.status, "skipped");
  assert.equal(view.answer.choice, "later");
  assert.equal(setup.next().id, "schedule");
  assert.ok(describeSetupAnswer("brand", { choice: "later" }).startsWith("Plain look for now"));
});
test("the Your brand step is done only when the guide has no NOT FILLED IN YET", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("brand", { action: "check" });
  assert.equal(brandView(setup).status, "needs-you");
  assert.match(brandView(setup).message, /NOT FILLED IN YET/);
  writeGuide(f, UNFILLED);
  await setup.answer("brand", { action: "check" });
  assert.equal(brandView(setup).status, "needs-you");
  await setup.answer("brand", { action: "later" });
  assert.equal(brandView(setup).status, "skipped");
  writeGuide(f, FILLED);
  assert.equal(setup.snapshot().brandReady, true);
  await setup.answer("brand", { action: "check" });
  assert.equal(brandView(setup).status, "done");
  assert.equal(brandView(setup).answer.guide, true);
  assert.equal(describeSetupAnswer("brand", { guide: true }), "Your brand guide is filled in.");
});
test("photo times follow the guide file, not a typed yes", async (t) => {
  const f = fixture(t), setup = f.make(), slots = [{ format: "carousel", time: "10:00" }];
  writeGuide(f, UNFILLED);
  const res = await setup.answer("schedule", { posting: "keep", brandGuideComplete: true, slots });
  assert.deepEqual(f.config().slots, []);
  assert.match(res.steps.find((s) => s.id === "schedule").message, /Finish your brand guide in the Your brand step/);
  writeGuide(f, FILLED);
  await setup.answer("schedule", { posting: "keep", slots });
  assert.deepEqual(f.config().slots, slots);
});
test("Terminal setup prints the brand prompt and takes plain as the default", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("claude", { action: "check" });
  await setup.answer("metricool", brandAnswer);
  await setup.answer("photos", {});
  await setup.answer("media", { route: "tunnel" });
  const output = [];
  await runTerminalSetup(setup, { ask: async (q, fallback) => fallback, askSecret: () => assert.fail("no keys"), write: (line) => output.push(line) });
  const text = output.join("\n");
  assert.ok(text.includes("Your brand"));
  assert.ok(text.includes(brandView(setup).prompt.split("\n")[0]));
  assert.ok(text.includes("Photo times open after your brand guide is filled in."));
  assert.equal(brandView(setup).status, "skipped");
});
test("Metricool requires a visible connector, a deliberate brand by name, listed networks and time zone", async (t) => {
  const f = fixture(t), setup = f.make();
  for (const answer of [{ brand: "1", networks: ["instagram"], confirm: true }, { brand: "Brand One", networks: ["instagram"] }, { brand: "Brand One", networks: ["tiktok"], confirm: true }, { brand: "Brand One", networks: [], confirm: true }]) {
    await setup.answer("metricool", answer);
    assert.equal(setup.snapshot().steps.find((s) => s.id === "metricool").status, "needs-you");
    assert.equal(f.config().metricool.blogId, "");
  }
  await setup.answer("metricool", { action: "check" });
  const view = setup.snapshot().steps.find((s) => s.id === "metricool");
  assert.deepEqual(view.brands[0], { id: "1", name: "Brand One", networks: ["instagram", "facebook"], timezone: "America/Phoenix" });
  await setup.answer("metricool", brandAnswer);
  assert.equal(f.config().timezone, "America/Chicago");
  f.deps.detectConnectors = async () => ({});
  await f.make().answer("metricool", brandAnswer);
  assert.equal(f.config().metricool.blogId, "2");
  f.deps.detectConnectors = async () => ({ metricool: { name: "Visible", connected: true } });
  f.deps.metricoolBrands = async () => [{ id: "1", label: "Brand One", networks: ["instagram"], timezone: "wrong" }];
  await f.make().answer("metricool", { brand: "Brand One", networks: ["instagram"], confirm: true });
  assert.equal(f.config().metricool.blogId, "2");
});
test("settings edited outside setup are preserved on resume and unrelated answers", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("schedule", { posting: "off" });
  const config = f.config();
  config.publish = { mode: "off", custom: "keep" }; config.slots = [{ format: "static", time: "15:00" }]; config.reels.look = "mine"; config.extra = { mine: true };
  fs.writeFileSync(path.join(f.studioRoot, "studio.json"), JSON.stringify(config));
  const before = fs.readFileSync(path.join(f.studioRoot, "studio.json"), "utf8");
  f.make().snapshot();
  assert.equal(fs.readFileSync(path.join(f.studioRoot, "studio.json"), "utf8"), before);
  await setup.answer("metricool", brandAnswer);
  assert.deepEqual(f.config().publish, { mode: "off", custom: "keep" });
  assert.equal(f.config().slots[0].time, "15:00"); assert.equal(f.config().reels.look, "mine"); assert.deepEqual(f.config().extra, { mine: true });
});
test("failed credential answers are saved without keys, URLs, raw errors or losing a good saved key", async (t) => {
  const secret = "fake-secret-never-in-state";
  const f = fixture(t, { fetchFn: async () => { throw new Error(`bad URL ${secret}`); } }), setup = f.make();
  saveKey("runway", "old-test-key", { home: f.home });
  await setup.answer("key-runway", { value: secret });
  assert.equal(hasKey("runway", { home: f.home }), true);
  const serialized = JSON.stringify(setup.snapshot());
  assert.equal(serialized.includes(secret), false); assert.equal(serialized.includes("old-test-key"), false);
  assert.equal(fs.readFileSync(setup.stateFile, "utf8").includes(secret), false);
  assert.equal(setup.snapshot().steps.find((s) => s.id === "key-runway").answer.check, "unreachable");
  await setup.answer("health", { url: `https://example.test/${secret}` });
  assert.equal(fs.readFileSync(setup.stateFile, "utf8").includes(secret), false);
});
test("routine checks only use verifier; missing Desktop shows official download without an installer", async (t) => {
  let called = 0;
  const f = fixture(t, { verifyRoutines: async (root) => { called++; assert.equal(root, f.studioRoot); return { ok: false, tasks: [] }; } });
  const setup = f.make();
  await setup.answer("routines", { action: "check" });
  assert.equal(called, 1);
  assert.equal(setup.snapshot().steps.at(-1).status, "needs-you");
  await setup.answer("routines", { action: "prepare" });
  assert.equal(setup.snapshot().steps.at(-1).desktopMissing, true);
  assert.equal(f.calls.length, 0);
});
test("Codex API key login is not mistaken for ChatGPT sign in; Claude checks no model prompt", async (t) => {
  const f = fixture(t, { run: () => ({ status: 0, stdout: "Logged in using an API key" }) }), setup = f.make();
  await setup.answer("codex", { action: "check" });
  assert.equal(setup.snapshot().steps.find((s) => s.id === "codex").status, "needs-you");
  await setup.answer("claude", { action: "check" });
  assert.equal(setup.snapshot().steps[0].status, "needs-you");
});
test("Terminal and a second setup instance share the same state and masked key question", async (t) => {
  const f = fixture(t), terminal = f.make(), page = f.make();
  let secretAsked = false;
  const output = [];
  await runTerminalSetup(terminal, {
    ask: async (question, fallback) => {
      if (question.startsWith("Type the full brand")) return "Brand Two";
      if (question.startsWith("Type the connected")) return "instagram";
      if (question.startsWith("Use this brand")) return "yes";
      if (question === "Add, Skip, or Add later?" && !secretAsked) return "Add";
      return fallback;
    },
    askSecret: async () => { secretAsked = true; return "fake-terminal-secret"; },
    write: (value) => output.push(value),
  });
  assert.equal(secretAsked, true);
  assert.equal(output.join("\n").includes("fake-terminal-secret"), false);
  assert.equal(page.next(), undefined);
  assert.deepEqual(page.snapshot(), terminal.snapshot());
  await page.answer("schedule", { posting: "off" });
  assert.deepEqual(page.snapshot(), terminal.snapshot());
});
test("photo and media choices reject protected, missing and unconfirmed folders", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("photos", { folder: path.join(f.home, "Desktop/Photos") });
  assert.equal(setup.snapshot().steps.find((s) => s.id === "photos").status, "needs-you");
  await setup.answer("media", { route: "drive", folder: f.home });
  assert.equal(f.config().hosting.route, "tunnel");
  await setup.answer("media", { route: "drive", folder: f.home, shared: true });
  assert.equal(f.config().hosting.route, "drive");
  await setup.answer("media", { route: "bad" });
  assert.equal(f.config().hosting.route, "drive");
});
test("failed checks and skips are durable and cannot skip a required step", async (t) => {
  const f = fixture(t, { run: () => ({ status: 1 }) }), setup = f.make();
  await setup.answer("claude", { action: "check" });
  assert.equal(f.make().next().id, "claude");
  await setup.answer("claude", { action: "skip" });
  assert.equal(f.make().next().id, "claude");
  await setup.answer("key-pexels", { action: "later" });
  assert.equal(f.make().snapshot().steps.find((s) => s.id === "key-pexels").status, "skipped");
});
test("missing direct sharing tool stays pending and never starts a download", async (t) => {
  const f = fixture(t, { directReady: () => false }), setup = f.make();
  await setup.answer("media", { route: "tunnel" });
  assert.equal(setup.snapshot().steps.find((s) => s.id === "media").status, "needs-you");
  assert.equal(f.config().hosting.route, "tunnel");
  assert.equal(f.calls.length, 0);
});
test("Terminal defaults preserve existing photos, route, slots and posting choice", async (t) => {
  const f = fixture(t), setup = f.make();
  for (const [id, answer] of [["claude", { action: "check" }], ["metricool", brandAnswer]]) await setup.answer(id, answer);
  const config = f.config();
  const photos = path.join(f.home, "Pictures/My Photos");
  fs.mkdirSync(photos, { recursive: true });
  config.photos = photos; config.hosting = { route: "dropbox", folder: f.home }; config.publish.mode = "draft"; config.slots = [{ format: "static", time: "14:00" }];
  fs.writeFileSync(path.join(f.studioRoot, "studio.json"), JSON.stringify(config));
  await runTerminalSetup(setup, { ask: async (q, fallback) => fallback, askSecret: () => assert.fail("no keys requested"), write: () => {} });
  assert.equal(f.config().photos, photos);
  assert.deepEqual(f.config().hosting, config.hosting);
  assert.equal(f.config().publish.mode, "draft");
  assert.deepEqual(f.config().slots, config.slots);
});
test("setup checks cannot overlap or overwrite the other interface's answer", async (t) => {
  let release;
  const f = fixture(t, { detectConnectors: () => new Promise((resolve) => { release = resolve; }) });
  const a = f.make(), b = f.make();
  const pending = a.answer("metricool", { action: "check" });
  await assert.rejects(b.answer("schedule", { posting: "off" }), /Another setup check/);
  release({});
  await pending;
  await b.answer("schedule", { posting: "off" });
  assert.equal(a.snapshot().steps.find((s) => s.id === "schedule").status, "done");
  assert.equal(b.snapshot().steps.find((s) => s.id === "metricool").status, "needs-you");
});
test("new setup creates the Desktop links once and preserves the client's brand on resume", (t) => {
  const f = fixture(t), brandFrom = path.join(f.home, "Kit Brand");
  fs.mkdirSync(brandFrom);
  fs.writeFileSync(path.join(brandFrom, "brand.json"), JSON.stringify({ name: "Test Brand" }));
  fs.writeFileSync(path.join(brandFrom, "voice.md"), "kit voice");
  createSetup({ ...f.options, brandFrom });
  assert.equal(fs.readlinkSync(path.join(f.home, "Desktop/Reels/Photos")), path.join(f.studioRoot, "Photos"));
  fs.writeFileSync(path.join(f.studioRoot, "brand/voice.md"), "my own voice");
  createSetup({ ...f.options, brandFrom });
  assert.equal(fs.readFileSync(path.join(f.studioRoot, "brand/voice.md"), "utf8"), "my own voice");
});
test("auto post choice: new setups start on Drafts, the choice needs posting on first, and saves with the step", async (t) => {
  const f = fixture(t), setup = f.make();
  assert.equal(f.config().autoPost, "draft");
  assert.equal(setup.snapshot().autoPost, "draft");
  await setup.answer("claude", { action: "check" });
  await setup.answer("metricool", brandAnswer);
  const message = (snapshot) => snapshot.steps.find((s) => s.id === "schedule").message;
  assert.match(message(await setup.answer("schedule", { autoPost: "on" })), /Turn on posting first/);
  assert.equal(f.config().autoPost, "draft");
  assert.match(message(await setup.answer("schedule", { autoPost: "sometimes" })), /Off, Drafts or On/);
  await f.make().answer("schedule", { posting: "Turn on posting", autoPost: "on" });
  assert.equal(f.config().publish.mode, "schedule");
  assert.equal(f.config().autoPost, "on");
  const saved = await f.make().answer("schedule", { autoPost: "off" });
  assert.equal(f.config().autoPost, "off");
  assert.equal(f.config().publish.mode, "schedule", "choosing Off for Auto post leaves posting alone");
  assert.equal(saved.steps.find((s) => s.id === "schedule").answer.autoPost, "off");
});
test("a brand pick still saves when Metricool is slow or drops on Save, and the list stays on screen", async (t) => {
  const f = fixture(t), setup = f.make();
  await setup.answer("metricool", { action: "check" });
  f.deps.metricoolBrands = async () => { throw new Error("claude timed out after 300s"); };
  await setup.answer("metricool", { brand: "Brand One", brandId: "1", networks: ["instagram"], confirm: true });
  let view = setup.snapshot().steps.find((s) => s.id === "metricool");
  assert.equal(view.status, "done");
  assert.equal(f.config().metricool.blogId, "1");
  assert.equal(f.config().metricool.connector, "My Metricool");
  assert.equal(f.config().timezone, "America/Phoenix");
  // A wrong pick after a dropped call keeps the brand list so the client can pick again.
  await setup.answer("metricool", { brand: "Brand One", brandId: "1", networks: ["tiktok"], confirm: true });
  view = setup.snapshot().steps.find((s) => s.id === "metricool");
  assert.equal(view.status, "needs-you");
  assert.equal(view.brands.length, 2);
  assert.equal(f.config().metricool.blogId, "1");
});
test("with no brand list ever shown, a failed Save asks for Check instead of saving", async (t) => {
  const f = fixture(t, { metricoolBrands: async () => { throw new Error("down"); } }), setup = f.make();
  await setup.answer("metricool", brandAnswer);
  const view = setup.snapshot().steps.find((s) => s.id === "metricool");
  assert.equal(view.status, "needs-you");
  assert.match(view.message, /Click Check/);
  assert.equal(f.config().metricool.blogId, "");
});

test("the terminal setup prints the key help hint once, before the first key step", async (t) => {
  for (const [ready, expected] of [[false, /type reel aside in Terminal first/], [true, /Use the api-keys skill/]]) {
    const f = fixture(t, { asideStatus: () => ({ ready }) });
    const setup = f.make();
    for (const [id, answer] of Object.entries({ claude: { action: "check" }, metricool: brandAnswer, photos: {}, media: { route: "tunnel" }, brand: { action: "later" }, schedule: { posting: "off" } })) await setup.answer(id, answer);
    const output = [];
    await runTerminalSetup(setup, { ask: async (q, fallback) => (q === "Add, Skip, or Add later?" ? "skip" : q.startsWith("To change") ? "" : fallback), askSecret: () => assert.fail("no keys"), write: (line) => output.push(line) });
    const hints = output.filter((line) => /Claude can open these key pages|type reel aside in Terminal first/.test(line));
    assert.equal(hints.length, 1);
    assert.match(hints[0], expected);
    const at = output.indexOf(hints[0]);
    assert.match(output[at - 1], /ElevenLabs key/);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSetup, runTerminalSetup, describeSetupAnswer, PHOTOS_TEXT } from "../src/setup-steps.mjs";
import { createSetupHandler } from "../src/setup-page.mjs";

const SAM = "B0000001-0000-4000-8000-000000000001", ALEX = "B0000002-0000-4000-8000-000000000002", POSTS = "C0000001-0000-4000-8000-000000000001";
const PEOPLE = [{ uuid: SAM, name: "Sam Example", photos: 40, thumb: "data:image/jpeg;base64,AAAA" }, { uuid: ALEX, name: "Alex Sample", photos: 12, thumb: "" }];

function fixture(t, reply = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "setup-apple-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const studioRoot = path.join(home, "Content Studio");
  const calls = [];
  const photosHelper = {
    install: async (a) => { calls.push(["install", a.studio]); return { app: "/x/Reels Photos.app" }; },
    check: async (a) => { calls.push(["check", !!a.automation]); const r = typeof reply === "function" ? reply(a) : reply; return { db: "ok", photos: a.automation ? "ok" : "unknown", people: PEOPLE, albums: [{ uuid: POSTS, title: "Posts", photos: 15 }], ...r }; },
    sync: async () => { calls.push(["sync"]); return { ok: true, started: true }; },
    openSettings: async (a) => { calls.push(["settings", a.pane]); },
  };
  const deps = {
    run() { return { status: 0, stdout: '{"loggedIn":true}' }; },
    detectConnectors: async () => ({ metricool: { connected: true, name: "M" } }), metricoolBrands: async () => [],
    directReady: () => true, desktopApp: () => undefined, verifyRoutines: async () => ({ ok: true, tasks: [] }), photosHelper,
  };
  return { home, studioRoot, calls, make: () => createSetup({ home, studioRoot, deps }), config: () => JSON.parse(fs.readFileSync(path.join(studioRoot, "studio.json"), "utf8")), stateText: () => fs.readFileSync(path.join(studioRoot, "setup-state.json"), "utf8") };
}
const photosStep = (snap) => snap.steps.find((s) => s.id === "photos");

test("a denied check gives a message containing Full Disk Access", async (t) => {
  const f = fixture(t, { db: "denied", people: [], albums: [] });
  const step = photosStep(await f.make().answer("photos", { source: "apple", action: "set-up" }));
  assert.equal(step.status, "needs-you");
  assert.match(step.message, /Full Disk Access/);
  assert.equal(step.message, PHOTOS_TEXT.fullDisk);
  assert.deepEqual(f.calls.map((c) => c[0]), ["install", "check"]);
  const again = await f.make().answer("photos", { action: "open-settings" });
  assert.deepEqual(f.calls.at(-1), ["settings", "files"]);
  assert.match(photosStep(again).message, /Full Disk Access/);
});

test("no named person gives a message containing Add Name", async (t) => {
  const f = fixture(t, { people: [] });
  const step = photosStep(await f.make().answer("photos", { source: "apple", action: "set-up" }));
  assert.match(step.message, /Add Name/);
});

test("people show up in snapshot() but not in setup-state.json", async (t) => {
  const f = fixture(t);
  const setup = f.make();
  const snap = await setup.answer("photos", { source: "apple", action: "set-up" });
  const step = photosStep(snap);
  assert.equal(step.message, "Which one is you?");
  assert.deepEqual(step.apple.people.map((p) => p.name), ["Sam Example", "Alex Sample"]);
  assert.equal(step.apple.people[0].thumb, "data:image/jpeg;base64,AAAA");
  assert.deepEqual(photosStep(setup.snapshot()).apple.people.length, 2);
  const text = f.stateText();
  for (const word of ["Sam", "Alex", "Example", "base64", "AAAA", "thumb"]) assert.ok(!text.includes(word), `${word} must not be in setup-state.json`);
  // A new setup (a restart) does not have them, and the saved file still has no names after confirming either.
  assert.equal(photosStep(f.make().snapshot()).apple, undefined);
});

test("confirming saves applePhotos.enabled with person and album UUIDs, and starts a sync", async (t) => {
  const f = fixture(t);
  const setup = f.make();
  await setup.answer("photos", { source: "apple", action: "set-up" });
  const bad = photosStep(await setup.answer("photos", { source: "apple", person: SAM, album: "", since: "", confirm: false }));
  assert.equal(bad.status, "needs-you");
  assert.equal(f.config().applePhotos.enabled, false);
  const snap = await setup.answer("photos", { source: "apple", person: SAM, album: POSTS, since: "2024-01-31", confirm: true });
  const step = photosStep(snap);
  assert.equal(step.status, "done");
  assert.equal(step.message, PHOTOS_TEXT.done);
  assert.deepEqual(f.config().applePhotos, { ...f.config().applePhotos, enabled: true, person: SAM, personName: "Sam Example", album: POSTS, albumName: "Posts", since: "2024-01-31" });
  assert.ok(f.calls.some((c) => c[0] === "check" && c[1] === true), "the confirm check includes control of Photos");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(f.calls.some((c) => c[0] === "sync"));
  // The view carries the names (from studio.json); the saved state does not.
  assert.equal(describeSetupAnswer("photos", step.answer), "Apple Photos: photos of Sam Example, album Posts, taken since 2024-01-31.");
  assert.deepEqual(JSON.parse(f.stateText()).steps.photos.answer, { source: "apple" });
  assert.ok(!f.stateText().includes("Sam"));
  assert.equal(setup.snapshot().steps.find((s) => s.id === "photos").status, "done");
  // Someone not in the list, a bad date or an album that is not there are all refused.
  for (const wrong of [{ person: "B9999999-0000-4000-8000-000000000009" }, { since: "last year" }, { album: "C9999999-0000-4000-8000-000000000009" }]) {
    assert.equal(photosStep(await setup.answer("photos", { source: "apple", person: SAM, confirm: true, ...wrong })).status, "needs-you");
  }
});

test("when the Mac has not let Reels Photos control Photos, confirming asks for that", async (t) => {
  const f = fixture(t, (a) => (a.automation ? { photos: "denied" } : {}));
  const setup = f.make();
  await setup.answer("photos", { source: "apple", action: "set-up" });
  const step = photosStep(await setup.answer("photos", { source: "apple", person: SAM, confirm: true }));
  assert.equal(step.status, "needs-you");
  assert.equal(step.message, PHOTOS_TEXT.control);
  assert.equal(step.apple.pane, "automation");
  assert.equal(f.config().applePhotos.enabled, false);
  await setup.answer("photos", { action: "open-settings", pane: "automation" });
  assert.deepEqual(f.calls.at(-1), ["settings", "automation"]);
});

test("choosing a folder sets enabled false", async (t) => {
  const f = fixture(t);
  const setup = f.make();
  await setup.answer("photos", { source: "apple", action: "set-up" });
  await setup.answer("photos", { source: "apple", person: SAM, confirm: true });
  assert.equal(f.config().applePhotos.enabled, true);
  const folder = path.join(f.home, "Pictures", "Mine");
  fs.mkdirSync(folder, { recursive: true });
  const snap = await setup.answer("photos", { folder });
  assert.equal(photosStep(snap).status, "done");
  assert.equal(f.config().applePhotos.enabled, false);
  assert.equal(f.config().photos, folder);
  const plain = await f.make().answer("photos", {});
  assert.equal(photosStep(plain).status, "done");
  assert.equal(f.config().applePhotos.enabled, false);
});

test("the Terminal path works", async (t) => {
  const f = fixture(t);
  f.make();
  fs.writeFileSync(path.join(f.studioRoot, "setup-state.json"), JSON.stringify({ version: 1, steps: { claude: { status: "done", answer: { signedIn: true } }, metricool: { status: "done", answer: { brand: "B", networks: ["instagram"], timezone: "America/Phoenix" } } } }));
  const setup = f.make();
  const out = [];
  const stop = new Error("stop here");
  const replies = { "Type apple": "apple", "Type the number": "1", "Album number": "1", "Only use photos taken": "2024-01-31", "Type yes if": "yes" };
  const ask = async (q, fallback) => {
    const key = Object.keys(replies).find((k) => q.startsWith(k));
    if (key) return replies[key];
    if (out.some((l) => /Apple Photos is ready/.test(l))) throw stop; // the photos step is finished: end the walk
    return fallback;
  };
  await assert.rejects(runTerminalSetup(setup, { ask, write: (line) => out.push(line) }), (e) => e === stop);
  const shown = out.join("\n");
  assert.match(shown, /Which one is you\?/);
  assert.match(shown, /1\. Sam Example \(40 photos\)/);
  assert.match(shown, /2\. Alex Sample \(12 photos\)/);
  assert.ok(!shown.includes("base64"), "no thumbnails in the Terminal");
  assert.equal(f.config().applePhotos.enabled, true);
  assert.equal(f.config().applePhotos.person, SAM);
  assert.equal(f.config().applePhotos.album, POSTS);
  assert.equal(f.config().applePhotos.since, "2024-01-31");
  assert.ok(!f.stateText().includes("Sam"));
});

test("the page's security policy header contains img-src data:", async (t) => {
  const f = fixture(t);
  const headers = {};
  const handler = createSetupHandler(f.make(), { token: "t", origin: "http://127.0.0.1:1" });
  const res = { setHeader: (k, v) => { headers[k] = v; }, end() {}, once() {} };
  await handler({ method: "GET", url: "/?token=t", headers: { host: "127.0.0.1:1" } }, res);
  assert.match(headers["Content-Security-Policy"], /img-src data:/);
  const html = fs.readFileSync(new URL("../src/setup-page.html", import.meta.url), "utf8");
  assert.match(html, /Apple Photos \(recommended\)/);
  assert.match(html, /A folder/);
  assert.match(html, /Use these photos/);
  assert.match(html, /one carousel at 10 AM and one static post at 4 PM/);
});

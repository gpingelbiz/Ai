import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { openLibraryCopy, schemaInfo, listPeople, listAlbums, selectCandidates, resolveOriginal, thumbnailSource, photosExportScript, exportFromPhotos, checkAutomation, syncApplePhotos, appleAllowed, handleJob } from "../src/apple-photos.mjs";
import { initStudio, loadStudio, studioPaths } from "../src/content-studio.mjs";
import { markUsed } from "../src/photos.mjs";
import { PKG_ROOT } from "../src/util.mjs";
import { makeFakeLibrary, makeWalCopy, dayOf } from "./fixtures/fake-photos-library.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "apple-photos-test-"));
const ENV = { REEL_APPLE_PHOTOS: "1" };
const withDb = async (lib, fn) => { const o = await openLibraryCopy(lib); try { return await fn(o.db); } finally { o.close(); } };

function studioFor(lib, ids, applePhotos = {}) {
  const root = path.join(tmp(), "Content Studio");
  initStudio(root, { brandFrom: path.join(PKG_ROOT, "examples/content-studio/brand"), config: { client: "Test Client", slots: [], publish: { mode: "off" }, applePhotos: { enabled: true, person: ids.sam, buffer: 30, library: lib, ...applePhotos } }, newKitSlots: [] });
  return loadStudio(root, { publishing: false });
}
const goodReport = (file) => ({ file, width: 3000, height: 4000, light: 0.45, sharp: 0.02, camera: "iPhone", faces: [{ x: 0.3, y: 0.2, w: 0.2, h: 0.15, quality: 0.6 }] });
function fakeDeps(extra = {}) {
  const scripts = [];
  return {
    scripts,
    env: ENV,
    exportPhoto: async (src, out) => { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.copyFileSync(src, out); },
    detect: async (files) => files.map(goodReport),
    photosRunning: async () => false,
    osascript: async (script) => {
      scripts.push(script);
      const dir = script.match(/POSIX file "([^"]+)"/)?.[1];
      if (dir) fs.writeFileSync(path.join(dir, "IMG_0001.JPG"), `exported ${scripts.length}`);
      return { status: 0, stdout: "", stderr: "" };
    },
    ...extra,
  };
}

test("only named people are listed, most faces first, and merged people are folded in", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const people = await withDb(lib, (db) => listPeople(db));
  assert.deepEqual(people.map((p) => [p.name, p.photos]), [["Sam Example", 40], ["Alex Sample", 12]]);
  assert.equal(people[0].uuid, ids.sam);
  assert.ok(people[0].faces > people[1].faces);
  assert.ok(people[0].keyPhoto?.uuid, "carries the key photo for a thumbnail");
  assert.ok(!people.some((p) => p.uuid === ids.samDup || p.uuid === ids.nobody));
  assert.equal((await withDb(lib, (db) => listPeople(db, { limit: 1 }))).length, 1);
});

test("screenshots, hidden, trashed, videos, small photos, photos where the client isn't the largest face, and crowds are excluded", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const found = await withDb(lib, (db) => selectCandidates(db, { person: ids.sam, limit: 100 }));
  const bad = new Set(["screenshot", "small", "notLargest", "crowd", "hidden", "trashed", "video", "alex", "nobody"].flatMap((k) => ids.made[k].map((a) => a.uuid)));
  assert.ok(found.length > 0);
  for (const c of found) assert.ok(!bad.has(c.uuid), `${c.uuid} should not qualify`);
  const good = new Set(["good", "burst", "merged", "late"].flatMap((k) => ids.made[k].map((a) => a.uuid)));
  for (const c of found) assert.ok(good.has(c.uuid));
  assert.equal(found.length, 30, "20 + 1 burst moment + 5 merged + 4");
});

test("one photo per moment, the best aesthetic score", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const found = await withDb(lib, (db) => selectCandidates(db, { person: ids.sam, limit: 100 }));
  const burst = found.filter((c) => c.moment === "500");
  assert.equal(burst.length, 1);
  assert.equal(burst[0].uuid, ids.made.burst[1].uuid);
  assert.equal(new Set(found.map((c) => c.moment)).size, found.length);
  assert.deepEqual(found.map((c) => c.score), [...found.map((c) => c.score)].sort((a, b) => b - a));
});

for (const [assetEnt, albumEnt] of [[3, 33], [7, 41], [12, 5]]) {
  test(`the album filter works with join-table numbering ${assetEnt} and ${albumEnt}`, async () => {
    const { lib, ids } = makeFakeLibrary(tmp(), { assetEnt, albumEnt });
    await withDb(lib, (db) => {
      const info = schemaInfo(db);
      assert.equal(info.join.table, `Z_${albumEnt}ASSETS`);
      assert.deepEqual(listAlbums(db).map((a) => [a.title, a.photos]), [["Posts", 15]]);
      const inAlbum = selectCandidates(db, { person: ids.sam, album: ids.posts, limit: 100 });
      assert.deepEqual(new Set(inAlbum.map((c) => c.uuid)), new Set(ids.made.good.slice(0, 10).map((a) => a.uuid)));
      assert.equal(selectCandidates(db, { person: ids.alex, album: ids.posts, limit: 100 }).length, 5);
    });
  });
}

test("the album join table is verified, and with none the filter is off with a logged reason", async () => {
  for (const opts of [{}, { flatAlbumEntity: true }, { assetEnt: 7, albumEnt: 41 }]) {
    const { lib } = makeFakeLibrary(tmp(), opts);
    await withDb(lib, (db) => { const j = schemaInfo(db).join; assert.equal(j.table, `Z_${opts.albumEnt || 33}ASSETS`); assert.equal(j.albums, `Z_${opts.albumEnt || 33}ALBUMS`); assert.equal(j.assets, `Z_${opts.assetEnt || 3}ASSETS`); });
  }
  const { lib, ids } = makeFakeLibrary(tmp(), { noAssetEntity: true });
  const warnings = [];
  const original = console.warn;
  console.warn = (...a) => warnings.push(a.join(" "));
  try {
    await withDb(lib, (db) => {
      const info = schemaInfo(db);
      assert.equal(info.join, null);
      assert.match(info.joinWhy, /Asset and GenericAlbum/);
      assert.deepEqual(listAlbums(db), []);
      assert.equal(selectCandidates(db, { person: ids.sam, album: ids.posts, limit: 100 }).length, 30, "filter off: all of the person's photos");
    });
  } finally { console.warn = original; }
  assert.ok(warnings.some((w) => /album filter is off/.test(w)));
});

test("the date floor works", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const since = dayOf(15);
  const found = await withDb(lib, (db) => selectCandidates(db, { person: ids.sam, since, limit: 100 }));
  assert.ok(found.length > 0 && found.length < 30);
  for (const c of found) assert.ok(c.date >= since, `${c.date} is on or after ${since}`);
});

test("used UUIDs, used moments, rejected and not me photos are excluded", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const first = ids.made.good[10], second = ids.made.good[11];
  const found = await withDb(lib, (db) => selectCandidates(db, { person: ids.sam, limit: 100, exclude: { uuids: new Set([first.uuid]), moments: new Set([String(second.moment)]) } }));
  assert.ok(!found.some((c) => c.uuid === first.uuid || c.uuid === second.uuid));
  assert.equal(found.length, 28);
  // Through the sync: a refused photo in the state file and a "not me" ledger entry are never exported.
  const studio = studioFor(lib, ids);
  const { paths } = studio;
  fs.mkdirSync(path.dirname(paths.applePhotos), { recursive: true });
  fs.writeFileSync(paths.applePhotos, JSON.stringify({ version: 1, items: { [ids.made.burst[1].uuid]: { file: "x.jpg", moment: "500", status: "rejected", why: "blurry" } } }));
  fs.writeFileSync(paths.used, JSON.stringify({ [`apple:${ids.made.merged[0].uuid}`]: { post: "not me", moment: `apple:${ids.made.merged[0].moment}` } }));
  const deps = fakeDeps();
  await syncApplePhotos(studio, { deps });
  const state = JSON.parse(fs.readFileSync(paths.applePhotos, "utf8")).items;
  assert.ok(!(ids.made.merged[0].uuid in state));
  assert.equal(state[ids.made.burst[1].uuid].status, "rejected");
  assert.equal(Object.values(state).filter((i) => i.moment === "500" && i.status === "ready").length <= 1, true, "one photo per moment");
});

test("the library's Photos.sqlite bytes and modified time are unchanged, and the temp copy is gone after close()", async () => {
  const { lib, file } = makeFakeLibrary(tmp());
  const digest = () => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const before = { hash: digest(), mtime: fs.statSync(file).mtimeMs, files: fs.readdirSync(path.dirname(file)).sort() };
  const mine = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("reels-photos-"));
  const startCount = mine().length;
  const opened = await openLibraryCopy(lib);
  const during = mine();
  assert.equal(during.length, startCount + 1);
  assert.equal(opened.db.prepare("SELECT COUNT(*) n FROM ZASSET").get().n > 0, true);
  const temp = during.map((n) => path.join(os.tmpdir(), n)).find((d) => fs.existsSync(path.join(d, "Photos.sqlite")));
  assert.equal(fs.statSync(temp).mode & 0o777, 0o700);
  opened.close();
  assert.equal(fs.existsSync(temp), false);
  assert.equal(mine().length, startCount);
  assert.equal(digest(), before.hash);
  assert.equal(fs.statSync(file).mtimeMs, before.mtime);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), before.files);
});

test("rows still sitting in the WAL can be read", async () => {
  const { lib, uuid, walBytes } = makeWalCopy(tmp());
  assert.ok(walBytes > 0, "the copy really has a write-ahead log");
  const found = await withDb(lib, (db) => selectCandidates(db, { person: "B0000001-0000-4000-8000-000000000001", limit: 5 }));
  assert.equal(found[0].uuid, uuid);
});

test("EPERM gives db denied", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root can read anything");
  const { lib, ids, file } = makeFakeLibrary(tmp());
  fs.chmodSync(file, 0o000);
  t.after(() => fs.chmodSync(file, 0o600));
  await assert.rejects(openLibraryCopy(lib), (e) => e.code === "denied");
  const studio = studioFor(lib, ids);
  const summary = await syncApplePhotos(studio, { deps: { env: ENV } });
  assert.equal(summary.db, "denied");
  assert.equal(summary.ok, false);
  assert.match(summary.why, /Full Disk Access/);
  assert.equal(JSON.parse(fs.readFileSync(studio.paths.appleSync, "utf8")).db, "denied");
  await assert.rejects(openLibraryCopy(path.join(tmp(), "nothing.photoslibrary")), (e) => e.code === "no-library");
});

test("an unedited local original never calls osascript, while edited and iCloud-only photos call it with media item id", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const studio = studioFor(lib, ids, { album: ids.posts });
  const deps = fakeDeps();
  const summary = await syncApplePhotos(studio, { deps });
  assert.equal(summary.ok, true);
  assert.equal(summary.exported, 10);
  const exports = deps.scripts.filter((s) => s.includes("export "));
  const edited = ids.made.good[2].uuid, cloud = ids.made.good[3].uuid;
  assert.equal(exports.length, 2);
  assert.ok(exports.some((s) => s.includes(`media item id "${edited}/L0/001"`)));
  assert.ok(exports.some((s) => s.includes(`media item id "${cloud}/L0/001"`)));
  assert.match(exports[0], /with timeout of 300 seconds/);
  assert.equal(summary.photos, "ok");
  assert.ok(deps.scripts.some((s) => s.includes("quit")), "Photos was not running before, so it is quit afterwards");
  assert.equal(fs.readdirSync(studio.paths.appleDir).length, 10);
  assert.equal(resolveOriginal(lib, edited, null) != null, true);
  assert.equal(resolveOriginal(lib, cloud, null), null);
});

test("-1743 gives photos denied", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const studio = studioFor(lib, ids, { album: ids.posts });
  const deps = fakeDeps({ osascript: async () => ({ status: 1, stderr: "execution error: Not authorized to send Apple events to Photos. (-1743)" }) });
  const summary = await syncApplePhotos(studio, { deps });
  assert.equal(summary.photos, "denied");
  assert.equal(summary.ok, false);
  assert.match(summary.why, /Automation/);
  assert.equal(await checkAutomation({ osascript: deps.osascript }), "denied");
  assert.equal(await checkAutomation({ osascript: async () => ({ status: 0 }) }), "ok");
  await assert.rejects(exportFromPhotos(ids.made.good[2].uuid, tmp(), { osascript: deps.osascript }), (e) => e.code === "automation-denied");
});

test("a bad UUID throws before any AppleScript is built", async () => {
  assert.throws(() => photosExportScript('x" & (do shell script "id") & "', "/tmp"), /not a Photos item id/);
  assert.throws(() => photosExportScript("", "/tmp"));
  let called = 0;
  await assert.rejects(exportFromPhotos("not-a-uuid", tmp(), { osascript: async () => { called++; return { status: 0 }; } }));
  assert.equal(called, 0);
});

test("rejected exports are deleted and not exported again on the next sync", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const studio = studioFor(lib, ids, { album: ids.posts, buffer: 10 });
  const bad = ids.made.good[5];
  const seen = [];
  const deps = fakeDeps({
    exportPhoto: async (src, out) => { seen.push(path.basename(src)); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.copyFileSync(src, out); },
    detect: async (files) => files.map((file) => (path.basename(file).includes(bad.uuid.slice(0, 8).toLowerCase()) ? { ...goodReport(file), light: 0.02 } : goodReport(file))),
  });
  const first = await syncApplePhotos(studio, { deps });
  assert.equal(first.rejected, 1);
  const state = JSON.parse(fs.readFileSync(studio.paths.applePhotos, "utf8")).items;
  assert.equal(state[bad.uuid].status, "rejected");
  assert.equal(state[bad.uuid].why, "too dark");
  assert.equal(fs.existsSync(path.join(studio.paths.appleDir, state[bad.uuid].file)), false);
  seen.length = 0;
  fs.rmSync(studio.paths.appleDir, { recursive: true, force: true });
  await syncApplePhotos(studio, { deps });
  assert.ok(!seen.some((n) => n.startsWith(bad.uuid)), "the refused photo is not exported again");
});

test("used exports are pruned", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const studio = studioFor(lib, ids, { album: ids.posts, buffer: 10 });
  const deps = fakeDeps();
  await syncApplePhotos(studio, { deps });
  const state = () => JSON.parse(fs.readFileSync(studio.paths.applePhotos, "utf8")).items;
  const [uuid] = Object.entries(state()).find(([, it]) => it.status === "ready");
  const file = path.join(studio.paths.appleDir, state()[uuid].file);
  assert.ok(fs.existsSync(file));
  markUsed(studio.paths.used, [{ key: "p-x", file, appleUuid: uuid, moment: `apple:${state()[uuid].moment}` }], { post: "p1", date: "2026-01-01" });
  const second = await syncApplePhotos(studio, { deps });
  assert.equal(fs.existsSync(file), false);
  assert.equal(state()[uuid].status, "pruned");
  assert.equal(second.ok, true);
});

test("without client mode and without REEL_APPLE_PHOTOS=1, sync refuses", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const studio = studioFor(lib, ids);
  assert.equal(appleAllowed({}), false);
  assert.equal(appleAllowed({ REEL_CLIENT_MODE: "1" }), true);
  assert.equal(appleAllowed({ REEL_APPLE_PHOTOS: "1" }), true);
  await assert.rejects(syncApplePhotos(studio, { deps: { env: {} } }), /read only on the client's own Mac/);
  await assert.rejects(handleJob({ studio: studio.paths.root, action: "check" }, { deps: { env: {} } }), /read only on the client's own Mac/);
});

test("the check job lists people with previews and albums, and can test control of Photos", async () => {
  const { lib, ids } = makeFakeLibrary(tmp());
  const studio = studioFor(lib, ids);
  const deps = fakeDeps();
  const answer = await handleJob({ studio: studio.paths.root, action: "check", automation: true }, { deps });
  assert.equal(answer.db, "ok");
  assert.equal(answer.photos, "ok");
  assert.deepEqual(answer.people.map((p) => p.name), ["Sam Example", "Alex Sample"]);
  assert.match(answer.people[0].thumb, /^data:image\/jpeg;base64,/);
  assert.match(answer.people[1].thumb, /^data:image/, "falls back to the original when Photos keeps no thumbnail");
  assert.deepEqual(answer.albums.map((a) => a.title), ["Posts"]);
  assert.ok(thumbnailSource(lib, { uuid: ids.made.good[0].uuid }));
  const noScreens = makeFakeLibrary(tmp(), { screenshotColumn: false });
  await withDb(noScreens.lib, (db) => { assert.equal(schemaInfo(db).screenshot, false); assert.ok(selectCandidates(db, { person: noScreens.ids.sam, limit: 100 }).length >= 30); });
});

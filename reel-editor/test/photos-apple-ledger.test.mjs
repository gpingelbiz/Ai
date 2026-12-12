import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { photoPool, markUsed, readLedger, readAppleMap, appleLedger } from "../src/photos.mjs";
import { photoDirs, studioPaths, withDefaults, checkStudio } from "../src/content-studio.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "apple-ledger-"));
const report = (o = {}) => ({ width: 1080, height: 1350, light: 0.45, sharp: 0.015, camera: "iPhone", faces: [{ x: 0.3, y: 0.2, w: 0.2, h: 0.15, quality: 0.6 }], ...o });
const detect = async (files) => files.map((file) => report({ file }));

function setup() {
  const root = tmp();
  const apple = path.join(root, "Photos", "Apple Photos");
  fs.mkdirSync(apple, { recursive: true });
  const state = path.join(root, ".studio");
  fs.mkdirSync(state);
  return { root, apple, checksFile: path.join(state, "checks.json"), ledgerFile: path.join(state, "used.json"), appleFile: path.join(state, "apple-photos.json") };
}
const writeApple = (f, items) => fs.writeFileSync(f.appleFile, JSON.stringify({ version: 1, items }));

test("a re-exported Apple photo with different bytes is still used", async () => {
  const f = setup();
  const name = "2026-01-02 AAAAAAAA.jpg";
  fs.writeFileSync(path.join(f.apple, name), "first-export-bytes");
  writeApple(f, { "AAAAAAAA-0000-0000-0000-000000000001": { file: name, moment: "77", date: "2026-01-02", status: "ready" } });
  let pool = await photoPool(path.join(f.root, "Photos"), { ...f, detect });
  assert.equal(pool.usable.length, 1);
  markUsed(f.ledgerFile, pool.usable, { post: "p1", date: "2026-02-01" });
  fs.writeFileSync(path.join(f.apple, name), "a-different-re-export-with-other-bytes");
  pool = await photoPool(path.join(f.root, "Photos"), { ...f, detect });
  assert.equal(pool.usable.length, 0);
  assert.equal(pool.used.length, 1);
});

test("markUsed writes the content key and apple:<uuid>, with an apple moment", async () => {
  const f = setup();
  const name = "2026-01-02 AAAAAAAA.jpg";
  fs.writeFileSync(path.join(f.apple, name), "bytes");
  writeApple(f, { "AAAAAAAA-0000-0000-0000-000000000001": { file: name, moment: "77", status: "ready" } });
  const pool = await photoPool(f.apple, { ...f, detect });
  assert.equal(pool.usable[0].moment, "apple:77");
  assert.equal(pool.usable[0].appleUuid, "AAAAAAAA-0000-0000-0000-000000000001");
  const ledger = markUsed(f.ledgerFile, pool.usable, { post: "p1", date: "2026-02-01" });
  assert.deepEqual(Object.keys(ledger).sort(), [pool.usable[0].key, "apple:AAAAAAAA-0000-0000-0000-000000000001"].sort());
  assert.equal(readLedger(f.ledgerFile)["apple:AAAAAAAA-0000-0000-0000-000000000001"].moment, "apple:77");
  const { uuids, moments } = appleLedger(ledger);
  assert.deepEqual([...uuids], ["AAAAAAAA-0000-0000-0000-000000000001"]);
  assert.deepEqual([...moments], ["77"]);
});

test("an Apple moment already on a post puts a second photo from it last", async () => {
  const f = setup();
  fs.writeFileSync(path.join(f.apple, "2026-01-02 AAAAAAAA.jpg"), "one");
  fs.writeFileSync(path.join(f.apple, "2026-01-03 BBBBBBBB.jpg"), "two");
  writeApple(f, {
    "AAAAAAAA-0000-0000-0000-000000000001": { file: "2026-01-02 AAAAAAAA.jpg", moment: "5", status: "ready" },
    "BBBBBBBB-0000-0000-0000-000000000002": { file: "2026-01-03 BBBBBBBB.jpg", moment: "9", status: "ready" },
  });
  fs.writeFileSync(f.ledgerFile, JSON.stringify({ "apple:CCCCCCCC-0000-0000-0000-000000000003": { moment: "apple:5", post: "p0" } }));
  const pool = await photoPool(f.apple, { ...f, detect });
  assert.deepEqual(pool.usable.map((p) => p.moment), ["apple:9", "apple:5"]);
});

test("a list of folders is read once each, and one folder string still works", async () => {
  const f = setup();
  const other = path.join(f.root, "More");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(f.apple, "a.jpg"), "a");
  fs.writeFileSync(path.join(other, "b.jpg"), "b");
  const both = await photoPool([path.join(f.root, "Photos"), f.apple, other], { ...f, detect });
  assert.equal(both.all.length, 2);
  assert.equal((await photoPool(other, { ...f, detect })).all.length, 1);
  assert.deepEqual(readAppleMap(path.join(f.root, "none.json")).items, {});
});

test("photoDirs adds the Apple folder only when it is on and outside the photo folder", () => {
  const root = tmp();
  const paths = studioPaths(root);
  assert.deepEqual(photoDirs(withDefaults({}), paths), [paths.photos]);
  assert.deepEqual(photoDirs(withDefaults({ applePhotos: { enabled: true, person: "P" } }), paths), [paths.photos], "inside the default folder");
  const elsewhere = withDefaults({ photos: path.join(root, "Elsewhere"), applePhotos: { enabled: true, person: "P" } });
  assert.deepEqual(photoDirs(elsewhere, paths), [path.join(root, "Elsewhere"), paths.appleDir]);
});

test("checkStudio judges the Apple Photos settings", () => {
  const base = { client: "C", metricool: { blogId: "1" } };
  assert.deepEqual(checkStudio(base), []);
  assert.match(checkStudio({ ...base, applePhotos: { enabled: true } }).join("\n"), /applePhotos.person/);
  assert.match(checkStudio({ ...base, applePhotos: { since: "last year" } }).join("\n"), /applePhotos.since/);
  assert.match(checkStudio({ ...base, applePhotos: { buffer: 2 } }).join("\n"), /applePhotos.buffer/);
  assert.match(checkStudio({ ...base, applePhotos: { enabled: "yes" } }).join("\n"), /applePhotos.enabled/);
  assert.match(checkStudio({ ...base, photoRules: { allowProgress: "yes" } }).join("\n"), /allowProgress/);
  assert.deepEqual(checkStudio({ ...base, applePhotos: { enabled: true, person: "P", since: "2024-01-31", buffer: 30 } }), []);
});

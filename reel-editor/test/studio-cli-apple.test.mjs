import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PKG_ROOT } from "../src/util.mjs";
import { makeFakeLibrary, dayOf } from "./fixtures/fake-photos-library.mjs";
import { STUDIO_USAGE } from "../src/studio-cli.mjs";
import { studioPaths } from "../src/content-studio.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cli-apple-"));
const reel = (args, env = {}) => spawnSync(process.execPath, [path.join(PKG_ROOT, "bin", "reel.mjs"), ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: tmp(), REEL_CHECKIN: "0", ...env } });

function setup() {
  const root = tmp();
  const { lib, ids } = makeFakeLibrary(root);
  const studio = path.join(root, "S");
  const init = reel(["studio", "init", studio, "--client", "Test Client", "--brand", path.join(PKG_ROOT, "examples/content-studio/brand")]);
  assert.equal(init.status, 0, init.stderr);
  return { root, lib, ids, studio, env: { REEL_APPLE_PHOTOS: "1", REEL_PHOTOS_HELPER: "direct", REEL_PHOTOS_LIBRARY: lib } };
}

test("people and albums are listed from the library", () => {
  const s = setup();
  const people = reel(["photos", "people", "--studio", s.studio], s.env);
  assert.equal(people.status, 0, people.stderr);
  assert.equal(people.stdout, "1. Sam Example (40 photos)\n2. Alex Sample (12 photos)\n");
  const albums = reel(["photos", "albums", "--studio", s.studio], s.env);
  assert.match(albums.stdout, /^Posts \(15 photos\)/m);
});

test("without client mode and REEL_APPLE_PHOTOS=1 the library is not read", () => {
  const s = setup();
  const r = reel(["photos", "people", "--studio", s.studio], { REEL_PHOTOS_HELPER: "direct", REEL_PHOTOS_LIBRARY: s.lib });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /Apple Photos is read only on the client's own Mac/);
  assert.equal(r.stdout, "");
  const client = reel(["photos", "people", "--studio", s.studio], { REEL_CLIENT_MODE: "1", REEL_PHOTOS_HELPER: "direct", REEL_PHOTOS_LIBRARY: s.lib });
  assert.equal(client.status, 0, client.stderr);
});

test("not-me marks the photo as spent and deletes it only inside the Apple Photos folder", () => {
  const s = setup();
  const paths = studioPaths(s.studio);
  fs.mkdirSync(paths.appleDir, { recursive: true });
  const inside = path.join(paths.appleDir, "2025-01-02 aaaaaaaa.jpg"), outside = path.join(s.root, "mine.jpg");
  fs.writeFileSync(inside, "inside bytes"); fs.writeFileSync(outside, "outside bytes");
  fs.mkdirSync(paths.state, { recursive: true });
  fs.writeFileSync(paths.applePhotos, JSON.stringify({ version: 1, items: { "AAAAAAAA-0000-4000-8000-000000000001": { file: "2025-01-02 aaaaaaaa.jpg", moment: "77", status: "ready" } } }));
  const r = reel(["photos", "not-me", inside, outside, "--studio", s.studio]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(inside), false);
  assert.equal(fs.existsSync(outside), true);
  const ledger = JSON.parse(fs.readFileSync(paths.used, "utf8"));
  assert.equal(ledger["apple:AAAAAAAA-0000-4000-8000-000000000001"].post, "not me");
  assert.equal(ledger["apple:AAAAAAAA-0000-4000-8000-000000000001"].moment, "apple:77");
  assert.equal(Object.values(ledger).filter((e) => e.post === "not me").length, 3, "the Apple key, the inside file's key and the outside file's key");
});

test("status has an Apple Photos line, and the usage lists the new commands", () => {
  const s = setup();
  const off = reel(["photos", "status", "--studio", s.studio]);
  assert.match(off.stdout, /Apple Photos: off/);
  const cfg = JSON.parse(fs.readFileSync(studioPaths(s.studio).config, "utf8"));
  cfg.applePhotos = { enabled: true, person: s.ids.sam, personName: "Sam Example", buffer: 30 };
  fs.writeFileSync(studioPaths(s.studio).config, JSON.stringify(cfg));
  assert.match(reel(["photos", "status", "--studio", s.studio]).stdout, /Apple Photos: on, photos of Sam Example; not synced yet/);
  for (const word of ["photos people", "photos sync", "photos not-me", "photos install-helper"]) assert.ok(STUDIO_USAGE.includes(word), word);
});

test("a sync through the direct route copies photos and writes the summary", () => {
  const s = setup();
  const cfg = JSON.parse(fs.readFileSync(studioPaths(s.studio).config, "utf8"));
  cfg.applePhotos = { enabled: true, person: s.ids.sam, personName: "Sam Example", buffer: 5, library: s.lib, since: dayOf(5) };
  fs.writeFileSync(studioPaths(s.studio).config, JSON.stringify(cfg));
  const r = reel(["photos", "sync", "--studio", s.studio], s.env);
  // Without the Swift face finder in this environment the photos may be refused; the command must still answer plainly.
  assert.ok(fs.existsSync(studioPaths(s.studio).appleSync), r.stderr);
  assert.match(r.stdout, /Apple Photos: \d+ copied/);
  // The floor keeps the edited and the iCloud-only photos out, so this never reaches for the real Photos app.
  assert.equal(JSON.parse(fs.readFileSync(studioPaths(s.studio).appleSync, "utf8")).photos, "unknown");
});

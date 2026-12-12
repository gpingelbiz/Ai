import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * A made-up Photos library for tests and checks: the same table and column names Photos uses, none of its data.
 *
 *   makeFakeLibrary(dir, { assetEnt = 3, albumEnt = 33, screenshotColumn = true, flatAlbumEntity = false, noAssetEntity = false })
 *
 * Returns { lib, ids }, where lib is <dir>/Photos Library.photoslibrary. People: "Sam Example" (40 photos counted:
 * 32 that qualify, 8 that never do), "Alex Sample" (12), a merged duplicate of Sam, an unnamed person. Albums: "Posts"
 * (15 photos) plus a trashed album and a smart album that must never be listed. Asset n was taken on 2025-01-01 + n days.
 */

const DAY = 86400, APPLE_EPOCH = 978307200;
const hex = (n, width) => n.toString(16).toUpperCase().padStart(width, "0");
export const assetUuid = (n) => `A${hex(n, 7)}-0000-4000-8000-${hex(n, 12)}`;
export const personUuid = (n) => `B${hex(n, 7)}-0000-4000-8000-${hex(n, 12)}`;
export const albumUuid = (n) => `C${hex(n, 7)}-0000-4000-8000-${hex(n, 12)}`;
export const dayOf = (n) => new Date((Date.UTC(2025, 0, 1) / 1000 + n * DAY) * 1000).toISOString().slice(0, 10);

export function makeFakeLibrary(dir, { assetEnt = 3, albumEnt = 33, screenshotColumn = true, flatAlbumEntity = false, noAssetEntity = false } = {}) {
  const lib = path.join(dir, "Photos Library.photoslibrary");
  fs.mkdirSync(path.join(lib, "database"), { recursive: true });
  const file = path.join(lib, "database", "Photos.sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  const join = `Z_${albumEnt}ASSETS`;
  db.exec(`
    CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME VARCHAR, Z_SUPER INTEGER, Z_MAX INTEGER);
    CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZUUID VARCHAR, ZKIND INTEGER, ZTRASHEDSTATE INTEGER, ZHIDDEN INTEGER,
      ZMOMENT INTEGER, ZDATECREATED TIMESTAMP, ZWIDTH INTEGER, ZHEIGHT INTEGER, ZDIRECTORY VARCHAR, ZFILENAME VARCHAR, ZADJUSTMENTSSTATE INTEGER${screenshotColumn ? ", ZISDETECTEDSCREENSHOT INTEGER" : ""});
    CREATE TABLE ZCOMPUTEDASSETATTRIBUTES (Z_PK INTEGER PRIMARY KEY, ZASSET INTEGER, ZOVERALLAESTHETICSCORE FLOAT);
    CREATE TABLE ZPERSON (Z_PK INTEGER PRIMARY KEY, ZPERSONUUID VARCHAR, ZFULLNAME VARCHAR, ZDISPLAYNAME VARCHAR, ZFACECOUNT INTEGER, ZMERGETARGETPERSON INTEGER, ZKEYFACE INTEGER);
    CREATE TABLE ZDETECTEDFACE (Z_PK INTEGER PRIMARY KEY, ZASSETFORFACE INTEGER, ZPERSONFORFACE INTEGER, ZSIZE FLOAT);
    CREATE TABLE ZGENERICALBUM (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZKIND INTEGER, ZUUID VARCHAR, ZTITLE VARCHAR, ZTRASHEDSTATE INTEGER);
    CREATE TABLE ${join} (Z_${albumEnt}ALBUMS INTEGER, Z_${assetEnt}ASSETS INTEGER, PRIMARY KEY (Z_${albumEnt}ALBUMS, Z_${assetEnt}ASSETS));
  `);
  if (!noAssetEntity) db.prepare("INSERT INTO Z_PRIMARYKEY VALUES (?,?,?,?)").run(assetEnt, "Asset", 0, 0);
  if (flatAlbumEntity) db.prepare("INSERT INTO Z_PRIMARYKEY VALUES (?,?,?,?)").run(albumEnt, "GenericAlbum", 0, 0);
  else {
    db.prepare("INSERT INTO Z_PRIMARYKEY VALUES (?,?,?,?)").run(albumEnt - 1, "GenericAlbum", 0, 0);
    db.prepare("INSERT INTO Z_PRIMARYKEY VALUES (?,?,?,?)").run(albumEnt, "Album", albumEnt - 1, 0);
  }
  db.prepare("INSERT INTO Z_PRIMARYKEY VALUES (?,?,?,?)").run(60, "Person", 0, 0);

  const SAM = 1, ALEX = 2, SAM_DUP = 3, NOBODY = 4;
  const people = [[SAM, "Sam Example", null], [ALEX, "Alex Sample", null], [SAM_DUP, "Sam E.", SAM], [NOBODY, null, null]];
  for (const [pk, name, merge] of people) db.prepare("INSERT INTO ZPERSON (Z_PK,ZPERSONUUID,ZFULLNAME,ZDISPLAYNAME,ZFACECOUNT,ZMERGETARGETPERSON,ZKEYFACE) VALUES (?,?,?,?,?,?,NULL)").run(pk, personUuid(pk), name, name, 0, merge);

  let n = 0;
  const made = {};
  const addAsset = (key, { kind = 0, trashed = 0, hidden = 0, moment = null, width = 3024, height = 4032, score = 0.5, adj = 0, screenshot = 0, local = true, faces = [], ext = "jpg" }) => {
    n++;
    const uuid = assetUuid(n), directory = uuid[0];
    db.prepare(`INSERT INTO ZASSET (Z_PK,Z_ENT,ZUUID,ZKIND,ZTRASHEDSTATE,ZHIDDEN,ZMOMENT,ZDATECREATED,ZWIDTH,ZHEIGHT,ZDIRECTORY,ZFILENAME,ZADJUSTMENTSSTATE${screenshotColumn ? ",ZISDETECTEDSCREENSHOT" : ""}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?${screenshotColumn ? ",?" : ""})`)
      .run(n, assetEnt, uuid, kind, trashed, hidden, moment ?? 1000 + n, (Date.UTC(2025, 0, 1) / 1000 + n * DAY) - APPLE_EPOCH, width, height, directory, `${uuid}.${ext}`, adj, ...(screenshotColumn ? [screenshot] : []));
    db.prepare("INSERT INTO ZCOMPUTEDASSETATTRIBUTES (ZASSET,ZOVERALLAESTHETICSCORE) VALUES (?,?)").run(n, score);
    for (const [person, size] of faces) db.prepare("INSERT INTO ZDETECTEDFACE (ZASSETFORFACE,ZPERSONFORFACE,ZSIZE) VALUES (?,?,?)").run(n, person, size);
    if (local) {
      fs.mkdirSync(path.join(lib, "originals", directory), { recursive: true });
      fs.writeFileSync(path.join(lib, "originals", directory, `${uuid}.${ext}`), `fake photo ${n}`);
    }
    (made[key] ||= []).push({ n, uuid, moment: moment ?? 1000 + n, date: dayOf(n), score });
    return n;
  };
  const alone = (person) => [[person, 0.3]];

  // Sam: 20 good photos, each its own moment. Asset 3 was edited; asset 4 is only in iCloud.
  for (let i = 1; i <= 20; i++) addAsset("good", { score: 0.30 + i / 100, faces: alone(SAM), adj: i === 3 ? 1 : 0, local: i !== 4 });
  // A burst of three in one moment: the 0.9 one is the one that counts.
  for (const s of [0.5, 0.9, 0.7]) addAsset("burst", { moment: 500, score: s, faces: alone(SAM) });
  // Five by the merged duplicate of Sam, four more singles.
  for (let i = 0; i < 5; i++) addAsset("merged", { score: 0.6, faces: alone(SAM_DUP) });
  for (let i = 0; i < 4; i++) addAsset("late", { score: 0.55, faces: alone(SAM) });
  // Eight that are counted but never qualify.
  for (let i = 0; i < 2; i++) addAsset("screenshot", { screenshot: 1, faces: alone(SAM), score: 0.99 });
  for (let i = 0; i < 2; i++) addAsset("small", { width: 800, height: 1000, faces: alone(SAM), score: 0.99 });
  for (let i = 0; i < 2; i++) addAsset("notLargest", { faces: [[SAM, 0.1], [NOBODY, 0.4]], score: 0.99 });
  for (let i = 0; i < 2; i++) addAsset("crowd", { faces: [[SAM, 0.3], [NOBODY, 0.3], [NOBODY, 0.2], [NOBODY, 0.2]], score: 0.99 });
  // Six that are never counted or used.
  for (let i = 0; i < 2; i++) addAsset("hidden", { hidden: 1, faces: alone(SAM), score: 0.99 });
  for (let i = 0; i < 2; i++) addAsset("trashed", { trashed: 1, faces: alone(SAM), score: 0.99 });
  for (let i = 0; i < 2; i++) addAsset("video", { kind: 1, faces: alone(SAM), score: 0.99, ext: "mov" });
  // Alex: 12. The unnamed person: 5.
  for (let i = 0; i < 12; i++) addAsset("alex", { faces: alone(ALEX), score: 0.4 });
  for (let i = 0; i < 5; i++) addAsset("nobody", { faces: alone(NOBODY), score: 0.4 });

  // The key face of each named person is one of their photos.
  const keyFace = (person, asset) => {
    const face = db.prepare("SELECT Z_PK pk FROM ZDETECTEDFACE WHERE ZASSETFORFACE=? AND ZPERSONFORFACE=?").get(asset, person).pk;
    db.prepare("UPDATE ZPERSON SET ZKEYFACE=? WHERE Z_PK=?").run(face, person);
  };
  keyFace(SAM, made.good[0].n); keyFace(ALEX, made.alex[0].n);
  db.exec("UPDATE ZPERSON SET ZFACECOUNT=(SELECT COUNT(*) FROM ZDETECTEDFACE WHERE ZPERSONFORFACE=ZPERSON.Z_PK)");
  // A thumbnail for Sam's key photo, where Photos keeps them.
  const keyUuid = made.good[0].uuid;
  fs.mkdirSync(path.join(lib, "resources", "derivatives", keyUuid[0]), { recursive: true });
  fs.writeFileSync(path.join(lib, "resources", "derivatives", keyUuid[0], `${keyUuid}_1_105_c.jpeg`), "fake thumbnail");

  // Albums: "Posts" holds 10 of Sam's good photos and 5 of Alex's. A trashed user album and a smart album are never listed.
  const album = (pk, kind, title, trashed = 0) => db.prepare("INSERT INTO ZGENERICALBUM (Z_PK,Z_ENT,ZKIND,ZUUID,ZTITLE,ZTRASHEDSTATE) VALUES (?,?,?,?,?,?)").run(pk, albumEnt, kind, albumUuid(pk), title, trashed);
  album(1, 2, "Posts"); album(2, 2, "Old", 1); album(3, 1505, "Recents");
  const put = (album, asset) => db.prepare(`INSERT INTO ${join} VALUES (?,?)`).run(album, asset);
  for (const p of made.good.slice(0, 10)) put(1, p.n);
  for (const p of made.alex.slice(0, 5)) put(1, p.n);
  put(3, made.good[0].n);

  const ids = { sam: personUuid(SAM), alex: personUuid(ALEX), samDup: personUuid(SAM_DUP), nobody: personUuid(NOBODY), posts: albumUuid(1), made, assetEnt, albumEnt };
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return { lib, ids, file };
}

/** Add one more photo of Sam to a library, leaving it only in the write-ahead log of a copy. Returns the copy's path. */
export function makeWalCopy(dir, { assetEnt = 3 } = {}) {
  const base = makeFakeLibrary(path.join(dir, "base"), { assetEnt });
  const db = new DatabaseSync(base.file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  const uuid = assetUuid(900);
  db.prepare("INSERT INTO ZASSET (Z_PK,Z_ENT,ZUUID,ZKIND,ZTRASHEDSTATE,ZHIDDEN,ZMOMENT,ZDATECREATED,ZWIDTH,ZHEIGHT,ZDIRECTORY,ZFILENAME,ZADJUSTMENTSSTATE,ZISDETECTEDSCREENSHOT) VALUES (900,?,?,0,0,0,9000,1000,3024,4032,'A',?,0,0)").run(assetEnt, uuid, `${uuid}.jpg`);
  db.prepare("INSERT INTO ZCOMPUTEDASSETATTRIBUTES (ZASSET,ZOVERALLAESTHETICSCORE) VALUES (900,0.97)").run();
  db.prepare("INSERT INTO ZDETECTEDFACE (ZASSETFORFACE,ZPERSONFORFACE,ZSIZE) VALUES (900,1,0.3)").run();
  const copy = path.join(dir, "wal.photoslibrary");
  fs.cpSync(base.lib, copy, { recursive: true });
  db.close();
  return { lib: copy, uuid, walBytes: fs.existsSync(path.join(copy, "database", "Photos.sqlite-wal")) ? fs.statSync(path.join(copy, "database", "Photos.sqlite-wal")).size : 0 };
}

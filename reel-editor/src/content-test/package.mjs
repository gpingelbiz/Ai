import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeJSON } from "../util.mjs";
import { pickJobs, runPath } from "./render.mjs";

const CONNECTOR_LIMIT = 10 * 1024 * 1024;

async function entry(file, name) {
  const { size: bytes } = await fs.promises.stat(file);
  const hash = createHash("md5");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  const route = bytes <= CONNECTOR_LIMIT && !/\.mp4$/i.test(name) ? "connector" : "browser";
  return { name, bytes, md5: hash.digest("hex"), route };
}

export async function packageRun(run, deps = {}) {
  const dir = path.resolve(run.dir);
  const jobs = pickJobs(dir);
  const docs = ["Captions.html", "How the content system works.html"];
  for (const name of docs) fs.accessSync(runPath(dir, "captions", name), fs.constants.R_OK);
  fs.mkdirSync(runPath(dir, "deliver"), { recursive: true });
  const files = [];
  async function deliver(source, name) {
    const file = runPath(dir, "deliver", name);
    fs.copyFileSync(source, file);
    files.push(await entry(file, name));
  }
  for (const { key, name } of jobs) {
    const final = runPath(dir, "work", key, "final.mp4");
    if (!fs.statSync(final, { throwIfNoEntry: false })?.isFile()) continue;
    await deliver(final, `${name}.mp4`);
    const cover = runPath(dir, "work", key, "cover.png");
    if (fs.statSync(cover, { throwIfNoEntry: false })?.isFile()) await deliver(cover, `${name} cover.png`);
  }
  for (const name of docs) await deliver(runPath(dir, "captions", name), name);
  const manifest = { files };
  writeJSON(runPath(dir, "upload-manifest.json"), manifest);
  return manifest;
}

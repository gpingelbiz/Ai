import fs from "node:fs/promises";
import path from "node:path";

function listingFiles(value) {
  const files = Array.isArray(value) ? value : value?.files ?? value?.items;
  if (!Array.isArray(files)) throw new Error("Upload listing must be an array or contain a files or items array");
  return files;
}

const bytes = (size) => {
  if (typeof size === "string" && /^\d+$/.test(size)) size = Number(size);
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
};

export async function verifyUpload(dir, listingFile) {
  const manifest = JSON.parse(await fs.readFile(path.join(dir, "upload-manifest.json"), "utf8"));
  const files = listingFiles(JSON.parse(await fs.readFile(listingFile, "utf8")));
  if (!Array.isArray(manifest?.files) || manifest.files.some((file) =>
    typeof file?.name !== "string" || !file.name || bytes(file.bytes) == null)) {
    throw new Error("upload-manifest.json must list files with a name and byte count");
  }
  const byName = new Map();
  for (const file of files) {
    const name = file?.name ?? file?.title;
    if (typeof name !== "string") continue;
    const matches = byName.get(name) || [];
    matches.push(file);
    byName.set(name, matches);
  }
  const issues = [];
  for (const expected of manifest.files) {
    const { name } = expected;
    const docName = name.replace(/\.html$/i, "");
    if (docName !== name && byName.get(docName)?.some((file) =>
      (file.size ?? file.fileSize) == null || file.mimeType === "application/vnd.google-apps.document")) continue;
    const matches = byName.get(name);
    if (!matches) {
      issues.push(`Missing file: ${name}`);
      continue;
    }
    const sizes = matches.map((file) => bytes(file.size ?? file.fileSize));
    if (!sizes.includes(bytes(expected.bytes))) {
      issues.push(`Size mismatch for ${name}: expected ${expected.bytes} bytes, found ${sizes.map((size) => size ?? "no size").join(", ")}`);
    }
  }
  return { ok: issues.length === 0, issues };
}

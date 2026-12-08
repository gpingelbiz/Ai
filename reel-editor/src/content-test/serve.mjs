import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

const CONTENT_TYPES = {
  ".mp4": "video/mp4", ".png": "image/png", ".jpg": "image/jpeg",
  ".html": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".json": "application/json",
};
const HOST = "127.0.0.1";

async function deliverFile(dir, target) {
  const pathname = decodeURIComponent(target.split("?")[0]);
  if (!pathname.startsWith("/") || /[\\\0]/.test(pathname) || pathname.split("/").includes("..")) return null;
  const root = path.join(await fs.realpath(dir), "deliver");
  if (!(await fs.lstat(root)).isDirectory()) return null;
  const file = await fs.realpath(path.join(root, pathname));
  const relative = path.relative(root, file);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return null;
  const stat = await fs.stat(file);
  return stat.isFile() ? { file, size: stat.size } : null;
}

export function startServer({ dir, port = 8765 }, deps = {}) {
  const server = (deps.createServer || http.createServer)(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
    let asset;
    try { asset = await deliverFile(dir, req.url); }
    catch { return res.writeHead(404).end(); }
    if (!asset) return res.writeHead(403).end();
    res.writeHead(200, {
      "Content-Type": CONTENT_TYPES[path.extname(asset.file).toLowerCase()] || "application/octet-stream",
      "Content-Length": asset.size,
    });
    if (req.method === "HEAD") return res.end();
    try { await pipeline(createReadStream(asset.file), res); }
    catch { res.destroy(); }
  });
  return server.listen(port, HOST);
}

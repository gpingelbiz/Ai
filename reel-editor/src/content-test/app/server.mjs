import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, open } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HOST = "127.0.0.1";
const JSON_LIMIT = 256 * 1024;
const CLIP_LIMIT = 4 * 1024 ** 3;
const MEDIA_COOKIE = "content_test_preview";
const PAGE = new URL("./page.html", import.meta.url);
const VIDEO = /\.(?:mp4|mov|m4v)$/i;
const MEDIA_TYPES = new Map([
  [".mp4", "video/mp4"], [".mov", "video/quicktime"], [".m4v", "video/mp4"],
  [".png", "image/png"], [".jpg", "image/jpeg"], [".jpeg", "image/jpeg"], [".webp", "image/webp"],
]);
const FORBIDDEN = "Open Content Test from the app again.";
const NOT_FOUND = "That item could not be found.";
const TOO_BIG = "Each clip must be 4 GB or smaller.";

const tokenDigest = (value) => createHash("sha256").update(value).digest();
const matches = (given, expected) => typeof given === "string" && timingSafeEqual(tokenDigest(given), expected);
const runId = (value) => value.length > 0 && !/[^\w .-]/.test(value) && value !== "." && value !== "..";
// The engine owns path resolution and containment. Encoded relative paths can name
// outputs in work as well as files in the delivery folder.
const mediaName = (value) => !/[\\\p{Cc}]/u.test(value) &&
  value.split("/").every((part) => part && part !== "." && part !== "..");
const clipName = (value) => !value.startsWith(".") && !value.includes("/") && mediaName(value) && VIDEO.test(value);
const decode = (value) => { try { return decodeURIComponent(value); } catch { return ""; } };

class RequestProblem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function jsonBody(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new RequestProblem(415, "Send this request as JSON.");
  }
  const tooBig = () => new RequestProblem(413, "This request is too large.");
  if (Number(req.headers["content-length"]) > JSON_LIMIT) throw tooBig();
  const chunks = [];
  let size = 0;
  // Keep the HTTP socket alive long enough to return 413 for a chunked body.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > JSON_LIMIT) throw tooBig();
    chunks.push(bytes);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  throw new RequestProblem(400, "This request could not be read. Please try again.");
}

async function upload(engine, req, id, name) {
  if (Number(req.headers["content-length"]) > CLIP_LIMIT) throw new RequestProblem(413, TOO_BIG);
  let size = 0, overflow = false;
  const input = Readable.from((async function* () {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += Buffer.byteLength(chunk);
      if (size > CLIP_LIMIT) {
        overflow = true;
        throw new RequestProblem(413, TOO_BIG);
      }
      yield chunk;
    }
  })(), { objectMode: false });
  try { return await engine.addClip(id, name, input); }
  finally {
    input.destroy();
    if (overflow) throw new RequestProblem(413, TOO_BIG);
  }
}

function byteRange(header, size) {
  const match = typeof header === "string" && /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || !size || (!match[1] && !match[2])) return null;
  const [, first, last] = match;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(size - 1, Number(last)) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

async function serveMedia(engine, req, res, id, file, reply) {
  const type = MEDIA_TYPES.get(path.extname(file).toLowerCase());
  if (!type) return reply(404, { error: NOT_FOUND });
  const asset = await engine.mediaPath(id, file);
  if (!asset) return reply(404, { error: NOT_FOUND });
  let handle;
  try {
    handle = await open(asset, "r");
    const info = await handle.stat();
    if (!info.isFile()) return reply(404, { error: NOT_FOUND });
    const { size } = info;
    const range = req.headers.range === undefined ? undefined : byteRange(req.headers.range, size);
    res.setHeader("Accept-Ranges", "bytes");
    if (range === null) {
      res.setHeader("Content-Range", `bytes */${size}`);
      return reply(416, { error: "That part of the video is not available." });
    }
    res.statusCode = range ? 206 : 200;
    res.setHeader("Content-Type", type);
    res.setHeader("Content-Length", range ? range.end - range.start + 1 : size);
    if (range) res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
    if (req.method === "HEAD" || !size) return res.end();
    await pipeline(handle.createReadStream(range), res);
  } catch (error) {
    if (res.headersSent || res.destroyed) res.destroy();
    else if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) reply(404, { error: NOT_FOUND });
    else throw error;
  } finally {
    await handle?.close();
  }
}

// Native video and image elements cannot attach a custom header. Only their same
// origin requests can use the preview cookie. No other API route accepts it.
function isPreviewRequest(req, mediaToken) {
  if (req.headers["sec-fetch-site"] !== "same-origin" ||
      !["video", "image"].includes(req.headers["sec-fetch-dest"])) return false;
  return req.headers.cookie?.split(";").some((item) => {
    const [name, value] = item.trim().split("=");
    return name === MEDIA_COOKIE && matches(value, mediaToken);
  }) === true;
}

export function createAppHandler(engine, { token, origin }) {
  if (typeof token !== "string" || !token) throw new TypeError("A session token is required.");
  const expected = tokenDigest(token);
  const getOrigin = typeof origin === "function" ? origin : () => origin;
  return async (req, res) => {
    const nonce = randomBytes(24).toString("base64");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' blob:; media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
    const reply = (status, data) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(data ?? null));
      if (status >= 400) req.resume();
    };
    try {
      const allowed = new URL(getOrigin());
      const port = allowed.port || "80";
      const { host, origin: suppliedOrigin } = req.headers;
      const { method, url } = req;
      if ((host !== `${HOST}:${port}` && host !== `localhost:${port}`) ||
          ((suppliedOrigin !== undefined || method === "POST" || method === "PUT") && suppliedOrigin !== allowed.origin)) {
        return reply(403, { error: FORBIDDEN });
      }
      if (!url?.startsWith("/") || url.startsWith("//") || /[\\#\p{Cc}]/u.test(url)) {
        return reply(403, { error: FORBIDDEN });
      }
      // Read route segments before URL normalization can erase dot segments.
      const pathname = url.split("?", 1)[0];
      const parts = pathname.slice(1).split("/");
      const isPage = method === "GET" && pathname === "/";
      const isMedia = ["GET", "HEAD"].includes(method) && parts.length === 5 &&
        parts[0] === "api" && parts[1] === "runs" && parts[3] === "media";
      const header = req.headers["x-content-test-token"];
      const browserToken = isPage || (isMedia && header === undefined)
        ? createHmac("sha256", token).update(`preview:${allowed.origin}`).digest("hex") : null;
      if (isPage) {
        if (!matches(new URL(url, allowed).searchParams.get("token"), expected)) return reply(403, { error: FORBIDDEN });
        const page = (await readFile(PAGE, "utf8")).replaceAll("__NONCE__", nonce);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Set-Cookie", `${MEDIA_COOKIE}=${browserToken}; Path=/api/runs/; HttpOnly; SameSite=Strict`);
        return res.end(page);
      }
      if (!matches(header, expected) && !(browserToken && isPreviewRequest(req, tokenDigest(browserToken)))) {
        return reply(403, { error: FORBIDDEN });
      }
      if (method === "GET" && pathname === "/api/state") return reply(200, await engine.state());
      if (method === "GET" && pathname === "/api/runs") return reply(200, await engine.listRuns());
      if (method === "POST" && pathname === "/api/runs") {
        const body = await jsonBody(req);
        if (body.choose === true && !Object.hasOwn(body, "folder")) {
          const folder = await engine.chooseFolder();
          return reply(200, folder ? await engine.createRun(folder) : null);
        }
        if (body.folder === null || (typeof body.folder === "string" && body.folder.trim())) {
          return reply(200, await engine.createRun(body.folder));
        }
        return reply(400, { error: "Choose a folder or drop some clips to start." });
      }
      if (parts[0] !== "api" || parts[1] !== "runs" || parts.length < 3) return reply(404, { error: NOT_FOUND });
      const id = decode(parts[2]);
      if (!runId(id)) return reply(400, { error: "That run name is not valid." });
      if (parts.length === 3 && method === "GET") {
        const run = await engine.readRun(id);
        return run == null ? reply(404, { error: NOT_FOUND }) : reply(200, run);
      }
      const action = parts[3];
      if (isMedia) {
        const file = decode(parts[4]);
        return mediaName(file) ? await serveMedia(engine, req, res, id, file, reply) : reply(404, { error: NOT_FOUND });
      }
      if (method === "PUT" && action === "clips" && parts.length === 5) {
        const name = decode(parts[4]);
        if (!clipName(name)) return reply(415, { error: "Choose a video in MP4, MOV or M4V format." });
        return reply(200, await upload(engine, req, id, name));
      }
      if (method === "POST") {
        if (action === "render" && parts.length === 5) {
          const raw = decode(parts[4]), n = Number(raw);
          if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(n)) {
            return reply(400, { error: "Choose a valid reel number." });
          }
          await jsonBody(req);
          return reply(200, await engine.renderOne(id, n));
        }
        const actions = { start: "startRun", edits: "applyEdits", render: "render", reveal: "reveal", "copy-to-drive": "copyToDrive" };
        if (parts.length === 4 && Object.hasOwn(actions, action)) {
          const body = await jsonBody(req);
          const params = action === "edits" ? [id, body] : [id];
          return reply(200, await engine[actions[action]](...params));
        }
      }
      return reply(404, { error: NOT_FOUND });
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (error?.code === "BUSY") return reply(409, { error: "This run is already working. Give it a moment and try again." });
      if (error?.code === "NOT_FOUND") return reply(404, { error: NOT_FOUND });
      if (error instanceof RequestProblem) return reply(error.status, { error: error.message });
      return reply(500, { error: "This step could not finish. Please try again." });
    }
  };
}

export async function startAppServer({ engine, token, port = 0 }) {
  let origin;
  const server = http.createServer(createAppHandler(engine, { token, origin: () => origin }));
  server.headersTimeout = 10_000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      server.removeListener("error", reject);
      origin = `http://${HOST}:${server.address().port}`;
      resolve();
    });
  });
  const url = new URL("/", origin);
  url.searchParams.set("token", token);
  return { server, origin, url: url.href };
}

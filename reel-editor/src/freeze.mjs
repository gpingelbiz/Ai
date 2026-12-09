import fs from "node:fs";
import path from "node:path";
import { run as realRun, PKG_ROOT, warn } from "./util.mjs";
import { facesBinary } from "./placement.mjs";

/**
 * Source-freeze check: some recordings hold a still frame while the audio runs. scripts/freezecheck.py (OpenCV)
 * finds those stretches. Verdicts: clean, frozen, overridden (frozen, but a person said carry on), unchecked
 * (no Python with OpenCV, or the check itself failed: a warning, never a stop), off (REEL_FREEZE=0).
 * Writes freeze.json and freeze.txt in `workDir`.
 */
export const FREEZE_SCRIPT = path.join(PKG_ROOT, "scripts", "freezecheck.py");

async function canImportCv2(python, run) {
  try {
    const r = await run(python, ["-c", "import cv2"], { capture: true, allowFail: true });
    return r.code === 0;
  } catch { return false; }
}

/** The first Python that can import cv2: REEL_FREEZE_PYTHON, REEL_PYTHON, python3, /usr/bin/python3. */
export async function findFreezePython(run = realRun, env = process.env) {
  const tried = new Set();
  for (const p of [env.REEL_FREEZE_PYTHON, env.REEL_PYTHON, "python3", "/usr/bin/python3"]) {
    if (!p || tried.has(p)) continue;
    tried.add(p);
    if (await canImportCv2(p, run)) return p;
  }
  return null;
}

/** "2.9-5.3s, 20.5-21.6s" */
export const freezeSpans = (frozen) => frozen.map(([s, e]) => `${Number(s).toFixed(1)}-${Number(e).toFixed(1)}s`).join(", ");

export async function freezeCheck(video, { workDir, override = false, run = realRun, env = process.env, faces } = {}) {
  const write = (result) => {
    if (workDir) {
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(path.join(workDir, "freeze.json"), JSON.stringify(result, null, 2) + "\n");
      const line = result.verdict === "frozen" || result.verdict === "overridden"
        ? `${result.verdict.toUpperCase()} ${freezeSpans(result.frozen)}  (${result.video})`
        : result.verdict === "unchecked" ? `UNCHECKED ${result.reason}  (${result.video})` : `${result.verdict.toUpperCase()}  (${result.video})`;
      fs.writeFileSync(path.join(workDir, "freeze.txt"), line + "\n");
    }
    return result;
  };
  const base = { video };
  const unchecked = (reason) => { warn(`freeze check: ${reason}`); return write({ ...base, verdict: "unchecked", frozen: [], reason }); };
  if (env.REEL_FREEZE === "0") return write({ ...base, verdict: "off", frozen: [] });
  const python = await findFreezePython(run, env);
  if (!python) return unchecked("no Python with OpenCV (cv2) found; the source was not checked for frozen picture");
  let bin = faces;
  if (bin === undefined) { try { bin = await facesBinary(); } catch { bin = null; } }
  if (!bin) return unchecked("face finder unavailable; the source was not checked for frozen picture");
  let r;
  try {
    r = await run(python, [FREEZE_SCRIPT, video, "--faces", bin, "--json"], { capture: true, allowFail: true });
  } catch (e) {
    r = { code: -1, out: "", err: String(e?.message || e) };
  }
  if (r.code !== 0 && r.code !== 2) return unchecked(`freezecheck exited ${r.code}: ${String(r.err || "").trim().split("\n").slice(-1)[0] || "no message"}`);
  let frozen;
  try {
    const line = String(r.out || "").trim().split("\n").filter((l) => l.startsWith("{")).pop();
    frozen = (JSON.parse(line).frozen || []).map(([s, e]) => [s, e]);
  } catch {
    return unchecked("freezecheck gave output that could not be read");
  }
  if (r.code === 2 && !frozen.length) return unchecked("freezecheck reported a freeze without times");
  if (!frozen.length) return write({ ...base, verdict: "clean", frozen: [] });
  return write({ ...base, verdict: override ? "overridden" : "frozen", frozen, ...(override ? { overridden: true } : {}) });
}

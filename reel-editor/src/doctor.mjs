import fs from "node:fs";
import path from "node:path";
import { run, PKG_ROOT } from "./util.mjs";
import { hyperframesBin, renderEnv } from "./render.mjs";
import { hasCodex, codexPausedUntil } from "./codex.mjs";
import { findDeepFilter } from "./studio.mjs";
import { nativeTool } from "./native-tool.mjs";
import { isClientMode } from "./client-mode.mjs";
import { currentRelease, verifyRelease } from "./release.mjs";

export function releaseSection({ app = PKG_ROOT } = {}) {
  try {
    const release = currentRelease({ app });
    if (release.id === "dev") return "Release: dev";
    const files = release.verified ? "files verified" : `changed or missing files: ${verifyRelease({ app }).join(", ")}`;
    return `Release: ${release.id} (${release.commit.slice(0, 7)}), runtime ${release.runtime.id}, ${files}`;
  } catch { return "Release: saved release details could not be read; run your kit's installer again"; }
}

/** `reel doctor --release-only`: the local release check the updater runs after a switch. No services, no sign-ins. */
export function releaseOnly({ app = PKG_ROOT } = {}) {
  const line = releaseSection({ app });
  console.log(line);
  return /files verified$|^Release: dev$/.test(line);
}

async function ok(cmd, args) {
  try {
    await run(cmd, args, { capture: true });
    return true;
  } catch {
    return false;
  }
}

/** The tool checks behind `reel doctor`, as rows. required: a missing one stops reels from being made. */
export async function toolRows() {
  const rows = [];
  const add = (k, v, good, required = false) => rows.push({ k, v, ok: good, required });
  const yes = await ok("ffmpeg", ["-version"]);
  add("ffmpeg", yes ? "ok" : "MISSING (brew install ffmpeg)", yes, true);
  const probeOk = await ok("ffprobe", ["-version"]);
  add("ffprobe", probeOk ? "ok" : "MISSING", probeOk, true);
  const py = process.env.REEL_PYTHON || "python3";
  const whisper = await ok(py, ["-c", "import faster_whisper"]);
  add(`${py} faster-whisper`, whisper ? "ok" : "MISSING (pip install faster-whisper)", whisper, true);
  const dfn = findDeepFilter();
  add("deep-filter (studio sound)", dfn ? `ok (${dfn})` : "not installed: scripts/install-deepfilter.sh (the spectral denoiser is used until then)", true);
  const helpers = ["faces", "matte", "person", "speakers", "featureprint", "ocr", "dhash", "photosheet", "photofinish", "reactions"];
  const missing = (await Promise.all(helpers.map(async (name) => {
    try { await nativeTool(name); return null; } catch { return name; }
  }))).filter(Boolean);
  if (!missing.length) add("built-in tools", "ok", true, true);
  else if (isClientMode()) add("built-in tools", "Some tools are missing or out of date. Reinstall Reel Editor.", false, true);
  else { const swift = await ok("xcrun", ["--find", "swiftc"]); add("swiftc (faces, speakers, cutout)", swift ? "ok" : "MISSING (xcode-select --install)", swift, true); }
  let bin;
  try {
    bin = hyperframesBin();
    add("hyperframes", bin.length === 1 ? `ok (${bin[0]})` : "not installed locally; falls back to npx (run npm install)", true, true);
  } catch (error) { add("hyperframes", error.message, false, true); }
  add("ELEVENLABS_API_KEY", process.env.ELEVENLABS_API_KEY ? "set" : "not set (needed only for --sfx, --voiceover, --engine elevenlabs)", true);
  add("ELEVENLABS_VOICE_ID", process.env.ELEVENLABS_VOICE_ID ? "set" : "not set (needed for --voiceover unless --voice given)", true);
  const codex = !hasCodex() ? "not installed (only for --broll and carousels: npm install -g @openai/codex)"
    : !(await ok(process.env.REEL_CODEX_BIN || "codex", ["login", "status"])) ? "installed, not signed in (run: codex login)"
    : codexPausedUntil() ? `ok, paused after a rate limit until ${new Date(codexPausedUntil()).toLocaleTimeString()}` : "ok";
  add("codex (b-roll, carousel)", codex, true);
  const fonts = ["Anton-Regular.ttf", "Inter.ttf"].every((f) => fs.existsSync(path.join(PKG_ROOT, "assets", "fonts", f)));
  add("fonts", fonts ? "ok" : "MISSING", fonts, true);
  add("REEL_BROWSER_PATH", process.env.REEL_BROWSER_PATH || "(unset: hyperframes downloads its own Chrome)", true);
  return { rows, bin };
}

export async function doctor() {
  console.log(releaseSection());
  const { rows, bin } = await toolRows();
  for (const { k, v } of rows) console.log(`  ${k.padEnd(24)} ${v}`);
  console.log("\n  hyperframes doctor:");
  if (!bin) return;
  try {
    await run(bin[0], [...bin.slice(1), "doctor"], { env: renderEnv() });
  } catch (e) {
    console.log("  hyperframes doctor reported problems (see above)");
  }
}

import { brandCredit, parseCredits } from "../credentials.mjs";
import { ensureDir, log, r3, slug, warn, writeJSON } from "../util.mjs";
import fs from "node:fs";
import { loadDictionary, loadPreset, mergeOverrides } from "../presets.mjs";
import { loadStitchScenes } from "../stitch-scenes.mjs";
import { parseVslScript, scriptTerms } from "../vsl-script.mjs";
import path from "node:path";

/**
 * Setup: the work folder, the preset with this edit's options merged in (and the pro caption and hook sizes), a
 * VSL script's names added to the dictionary, the credential lower thirds asked for, and the recording's probe
 * (meta.json) and stitch scenes. Returns them with the resolved input path.
 */
export async function setupEdit({ input, opts, svc }) {
  input = path.resolve(input);
  if (!fs.existsSync(input)) throw new Error(`no such file: ${input}`);
  const name = slug(opts.title || path.basename(input, path.extname(input)));
  const workDir = path.resolve(opts.out || path.join("videos", name));
  ensureDir(workDir);
  const preset = mergeOverrides(loadPreset(opts.preset), opts);
  if (preset.captions.pro) Object.assign(preset.captions, { fontSizeFrac: 80 / 1920, position: 0.65, style: "pro", animation: "cut", uppercase: false, annotate: false, activeWord: false });
  // proPosition (reel proof): the photo's head sits high, so the hook goes under the chin instead of at 260 px.
  if (preset.hook.pro) Object.assign(preset.hook, { fontSizeFrac: 108 / 1920, position: Number.isFinite(preset.hook.proPosition) ? preset.hook.proPosition : 260 / 1920, autoPlace: false, plaque: false, behind: false, push: false });
  const scriptPath = opts.script ? path.resolve(opts.script) : null;
  if (scriptPath && !fs.existsSync(scriptPath)) throw new Error(`no such VSL script: ${scriptPath}`);
  if (scriptPath) preset.graphics = { ...preset.graphics, enabled: true };
  const baseDict = loadDictionary(opts.dictionary);
  // A VSL script names the speaker and the offers; the transcript prompt and the caption fix spell them its way.
  const spoken = scriptPath ? scriptTerms(parseVslScript(fs.readFileSync(scriptPath, "utf8"))) : [];
  const dict = spoken.length ? { ...baseDict, terms: [...spoken, ...(baseDict.terms || [])], names: [...spoken, ...(baseDict.names || [])] } : baseDict;
  let requestedCredits = [];
  try {
    const supplied = parseCredits(opts.credit, opts.creditAt);
    const own = opts.creditSelf ? brandCredit(preset.brand) : null;
    if (opts.creditSelf && !own) warn("credential lower third: the brand identity needs both name and credential; using the old lower third");
    requestedCredits = [...(own ? [own] : []), ...supplied];
  } catch (error) {
    warn(`credential lower third: ${error.message}; using the old lower third`);
  }
  log(`work dir: ${workDir}`);
  log(`preset: ${preset.name}`);

  const meta = await svc.probe(input);
  const sourceScenes = opts.scenes ? loadStitchScenes(path.resolve(opts.scenes), meta.duration) : null;
  writeJSON(path.join(workDir, "meta.json"), { input, ...meta });
  log(`source: ${meta.width}x${meta.height} ${r3(meta.duration)}s ${meta.fps}fps audio=${meta.hasAudio}`);
  return { dict, meta, name, preset, requestedCredits, scriptPath, sourceScenes, workDir, input };
}

#!/usr/bin/env node
/**
 * Licence gate for reel releases. Syft (Apache-2.0, build Mac only, never shipped) lists every npm package that is
 * actually installed in the final staging folder; licences/policy.json covers everything Syft cannot name (the render
 * browser, fonts, icons, sounds, GSAP). The release stops on any bundled licence outside Greg's list, any unreadable
 * licence, and any file nothing accounts for.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileHash } from "../src/release.mjs";
import { isMain, PKG_ROOT } from "../src/util.mjs";

export const SBOM_NAME = "sbom.spdx.json";
export const LICENCES_NAME = "licences.json";
const ASSET_KINDS = new Set(["font", "media", "data"]);

export function syftBin(env = process.env, exists = fs.existsSync) {
  if (env.REEL_SYFT) return env.REEL_SYFT;
  // launchd's PATH has no ~/.local/bin, so look in the usual install places before trusting PATH.
  return [path.join(os.homedir(), ".local/bin/syft"), "/opt/homebrew/bin/syft", "/usr/local/bin/syft"].find((file) => exists(file)) || "syft";
}

export function readPolicy(app = PKG_ROOT) {
  const file = path.join(app, "licences", "policy.json");
  if (!fs.existsSync(file)) throw new Error("licences/policy.json is missing, so the release licences cannot be checked.");
  const policy = JSON.parse(fs.readFileSync(file, "utf8"));
  if (policy.schema !== 1 || !Array.isArray(policy.allowed) || !Array.isArray(policy.bundled) || !Array.isArray(policy.exceptions)) throw new Error("licences/policy.json is not in the expected shape.");
  return policy;
}

/** SPDX expression check: OR needs one passing side, AND needs both; WITH exceptions only add permissions. */
export function spdxPasses(expression, ok) {
  const tokens = String(expression ?? "").replace(/[()]/g, (m) => ` ${m} `).trim().split(/\s+/).filter(Boolean).map((t) => (/^(and|or|with)$/i.test(t) ? t.toUpperCase() : t));
  if (!tokens.length) throw new Error("no licence");
  let i = 0;
  const atom = () => {
    const t = tokens[i++];
    if (t === "(") { const v = or(); if (tokens[i++] !== ")") throw new Error("unbalanced"); return v; }
    if (!t || [")", "AND", "OR", "WITH"].includes(t)) throw new Error("bad expression");
    if (tokens[i] === "WITH") { if (!tokens[i + 1]) throw new Error("bad WITH"); i += 2; }
    return ok(t.replace(/\+$/, ""));
  };
  const and = () => { let v = atom(); while (tokens[i] === "AND") { i++; const next = atom(); v = v && next; } return v; };
  const or = () => { let v = and(); while (tokens[i] === "OR") { i++; const next = and(); v = v || next; } return v; };
  const v = or();
  if (i !== tokens.length) throw new Error("bad expression");
  return v;
}

const matchName = (pattern, name) => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

/** Remove the packages Greg chose not to ship (policy.drop) from a staged node_modules, before anything is hashed. */
export function dropPackages(stage, policy) {
  const patterns = policy.drop?.packages || [];
  const removed = [];
  if (!patterns.length) return removed;
  const visit = (dir, rel) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      if (entry.name.startsWith("@")) {
        for (const sub of fs.readdirSync(path.join(dir, entry.name), { withFileTypes: true })) {
          if (sub.isDirectory()) check(path.join(dir, entry.name, sub.name), `${rel}/${entry.name}/${sub.name}`, `${entry.name}/${sub.name}`);
        }
      } else check(path.join(dir, entry.name), `${rel}/${entry.name}`, entry.name);
    }
  };
  const check = (dir, rel, name) => {
    if (patterns.some((p) => matchName(p, name))) { fs.rmSync(dir, { recursive: true, force: true }); removed.push(rel); return; }
    visit(path.join(dir, "node_modules"), `${rel}/node_modules`);
  };
  visit(path.join(stage, "node_modules"), "node_modules");
  const lock = path.join(stage, "node_modules", ".package-lock.json");
  if (removed.length && fs.existsSync(lock)) {
    const data = JSON.parse(fs.readFileSync(lock, "utf8"));
    for (const key of removed) delete data.packages?.[key];
    fs.writeFileSync(lock, JSON.stringify(data, null, 2) + "\n");
  }
  return removed.sort();
}

/** Run Syft on the staged folder: syft-json for the check, SPDX JSON as the saved bill of materials. */
export function runSyft(stage, outDir, { run, env = process.env } = {}) {
  const bin = syftBin(env);
  const json = path.join(outDir, "syft.json"), spdx = path.join(outDir, SBOM_NAME);
  const args = ["scan", `dir:${stage}`, "-q", "--override-default-catalogers", "image", "-o", `syft-json=${json}`, "-o", `spdx-json=${spdx}`];
  try {
    run(bin, args, { cwd: outDir, quiet: true, env: { ...env, SYFT_CHECK_FOR_APP_UPDATE: "false" } });
  } catch (error) {
    throw new Error(`Syft could not list the release licences (${error.message.split("\n")[0]}). Syft must be on the build Mac (~/.local/bin/syft or REEL_SYFT). No release was built.`);
  }
  if (!fs.existsSync(json) || !fs.existsSync(spdx)) throw new Error("Syft did not write its bill of materials. No release was built.");
  const syft = JSON.parse(fs.readFileSync(json, "utf8"));
  fs.rmSync(json, { force: true });
  return { syft, sbom: spdx, version: syft.descriptor?.version || "unknown" };
}

function listFiles(root) {
  const files = [];
  const visit = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if ([".cache", ".DS_Store"].includes(entry.name)) continue; // hashFiles deletes these before anything ships
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(path.join(dir, entry.name), rel);
      else files.push(rel);
    }
  };
  visit(root, "");
  return files.sort();
}

const under = (file, prefix) => (prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix);
const licenceOf = (artifact) => {
  const values = [...new Set((artifact.licenses || []).map((l) => l.spdxExpression || l.value).filter(Boolean))];
  if (!values.length) return null;
  return values.length === 1 ? values[0] : values.map((v) => `(${v})`).join(" AND ");
};

/** Every installed package root (node_modules/<name> or node_modules/@scope/<name>) with a named, versioned package.json. */
function installedPackages(stage, files) {
  return files.filter((f) => /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/@.][^/]*\/package\.json$/.test(f)).filter((f) => {
    try { const d = JSON.parse(fs.readFileSync(path.join(stage, f), "utf8")); return typeof d.name === "string" && typeof d.version === "string"; } catch { return false; }
  }).map((f) => f.slice(0, -"package.json".length));
}

export function checkLicences({ stage, syft, policy, runtime = null }) {
  const allowed = new Set(policy.allowed), asset = new Set(policy.assetAllowed || []);
  const problems = [], components = [];
  const decide = (c) => {
    const label = c.version ? `${c.name} ${c.version}` : c.name;
    const exception = policy.exceptions.find((e) => (e.package ? e.package === c.name : e.path === c.path));
    if (!c.licence) { problems.push(`${label} (${c.path}) has no licence on record.`); c.decision = "unresolved"; return; }
    let pass;
    try { pass = spdxPasses(c.licence, (id) => allowed.has(id) || (ASSET_KINDS.has(c.kind) && asset.has(id))); }
    catch { problems.push(`${label} (${c.path}) has a licence that cannot be read: "${c.licence}".`); c.decision = "unresolved"; return; }
    if (pass) { c.decision = "allowed"; return; }
    if (exception && exception.licence === c.licence && exception.approved) {
      if (exception.notice && !fs.existsSync(path.join(stage, exception.notice))) problems.push(`${label} is allowed only with its notice, and ${exception.notice} is missing.`);
      if (exception.keepsText && !c.path.endsWith("/") && !fs.readFileSync(path.join(stage, c.path), "utf8").includes(exception.keepsText)) problems.push(`${label} is allowed only with its copyright header, and ${c.path} no longer has it.`);
      c.decision = `exception (${exception.approved})`;
      return;
    }
    problems.push(`${label} (${c.path}) is ${c.licence}, which is outside the licence list (MIT, Apache, BSD, ISC, MPL). Drop it or get Greg's named exception in licences/policy.json.`);
    c.decision = "refused";
  };

  const files = listFiles(stage);
  const packages = [];
  for (const a of syft.artifacts || []) {
    if (a.type !== "npm") continue;
    // Only installed dependencies; the app's own package.json at the root is Greg's code (policy.own).
    const loc = (a.locations || []).map((l) => l.path.replace(/^\//, "")).find((p) => /(?:^|\/)node_modules\/.+\/package\.json$/.test(p));
    if (!loc) continue;
    packages.push({ name: a.name, version: a.version, licence: licenceOf(a), path: loc.slice(0, -"package.json".length), kind: policy.dataPackages?.[a.name] ? "data" : "code", source: "syft" });
  }
  const seen = new Set(packages.map((p) => p.path));
  for (const dir of installedPackages(stage, files)) if (!seen.has(dir)) problems.push(`Syft did not list the installed package in ${dir}, so its licence is unknown.`);
  for (const p of packages) { decide(p); components.push(p); }

  for (const entry of policy.bundled) {
    if (!files.some((f) => under(f, entry.path))) continue;
    const c = { name: entry.name, licence: entry.licence, path: entry.path, kind: entry.kind, source: "policy" };
    if (entry.notice && !fs.existsSync(path.join(stage, entry.notice))) problems.push(`${entry.name} needs its notice ${entry.notice} in the release.`);
    decide(c);
    components.push(c);
  }

  const packageDirs = packages.map((p) => p.path).sort((a, b) => b.length - a.length);
  const uncovered = files.filter((f) => !(policy.own || []).some((p) => under(f, p)) && !(policy.npmMetadata || []).some((p) => under(f, p)) && !policy.bundled.some((b) => under(f, b.path)) && !packageDirs.some((d) => f.startsWith(d)));
  if (uncovered.length) problems.push(`${uncovered.length} file(s) have no licence on record: ${uncovered.slice(0, 8).join(", ")}${uncovered.length > 8 ? ", ..." : ""}`);

  const downloaded = [];
  if (runtime) {
    const names = [...Object.keys(runtime.tools || {}), ...(runtime.python ? ["python"] : []), ...(runtime.whisper ? ["whisper"] : [])];
    for (const name of names) {
      const record = policy.downloadedByClient?.[name];
      if (!record?.licence) problems.push(`runtime/runtime.json pins ${name}, but licences/policy.json has no licence for it under downloadedByClient.`);
      else downloaded.push({ name, version: runtime.tools?.[name]?.version || runtime[name]?.version || runtime[name]?.revision || null, licence: record.licence, ships: "client downloads from the publisher" });
    }
  }
  return { problems, components: components.sort((a, b) => a.path.localeCompare(b.path)), downloaded };
}

/** The whole gate for a staged release. Writes the SBOM and licences.json into outDir; throws on any problem. */
export function licenceGate({ stage, outDir, policy, run, env = process.env, runtime = null }) {
  const { syft, sbom, version } = runSyft(stage, outDir, { run, env });
  const result = checkLicences({ stage, syft, policy, runtime });
  const report = { schema: 1, tool: `syft ${version}`, policy: policy.allowed, problems: result.problems, components: result.components, downloadedByClient: result.downloaded };
  fs.writeFileSync(path.join(outDir, LICENCES_NAME), JSON.stringify(report, null, 2) + "\n");
  if (result.problems.length) throw new Error(`The licence check stopped the release:\n- ${result.problems.join("\n- ")}`);
  return { sbom: { name: SBOM_NAME, sha256: fileHash(sbom), tool: `syft ${version}` }, licences: { name: LICENCES_NAME, sha256: fileHash(path.join(outDir, LICENCES_NAME)), components: result.components.length, exceptions: result.components.filter((c) => c.decision.startsWith("exception")).map((c) => c.name) } };
}

function command(cmd, args, { cwd, env } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) throw new Error(`${cmd} stopped${r.error ? `: ${r.error.message}` : ` (${r.status}) ${(r.stderr || "").trim()}`}`);
  return r.stdout || "";
}

/** `node scripts/licence-gate.mjs <unpacked release folder> [--out dir]`: check a release folder (e.g. an old release). */
export function main(args = process.argv.slice(2)) {
  const folder = args[0];
  if (!folder || !fs.existsSync(folder)) throw new Error("Use: licence-gate.mjs <unpacked reel-editor folder> [--out dir]");
  const out = args[1] === "--out" && args[2] ? path.resolve(args[2]) : fs.mkdtempSync(path.join(os.tmpdir(), "reel-licences-"));
  fs.mkdirSync(out, { recursive: true });
  const runtimeFile = path.join(folder, "runtime", "runtime.json");
  const runtime = fs.existsSync(runtimeFile) ? JSON.parse(fs.readFileSync(runtimeFile, "utf8")) : null;
  const result = licenceGate({ stage: path.resolve(folder), outDir: out, policy: readPolicy(PKG_ROOT), run: command, runtime });
  console.log(`Licences OK: ${result.licences.components} components, exceptions: ${result.licences.exceptions.join(", ") || "none"}\n${path.join(out, SBOM_NAME)}`);
  return result;
}

if (isMain(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

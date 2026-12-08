import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

export const APP_NAME = "Content Test";
const APP_FILE = `${APP_NAME}.app`;
const MARKER = "Contents/Resources/content-test-app.marker";

const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const appleString = (value) => '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')
  .replaceAll("\r", "\\r").replaceAll("\n", "\\n").replaceAll("\t", "\\t") + '"';

export function appletSource({ envFile, reelBin }) {
  const env = shellQuote(envFile);
  const command = `if [ -f ${env} ]; then . ${env}; fi; nohup ${shellQuote(reelBin)} content-test app`;
  const background = " >/dev/null 2>&1 &";
  return `use scripting additions

on run
    do shell script ${appleString(command + background)}
end run

on open theItems
    set launchCommand to ${appleString(command)}
    if (count of theItems) > 0 then
        set launchCommand to launchCommand & " --add"
        repeat with anItem in theItems
            set launchCommand to launchCommand & " " & (quoted form of (POSIX path of (contents of anItem)))
        end repeat
    end if
    do shell script (launchCommand & ${appleString(background)})
end open
`;
}

async function entry(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === "ENOENT" || error.code === "ENOTDIR") return null; throw error; }
}

async function replaceable(app) {
  const current = await entry(app);
  if (!current) return false;
  if (!current.isDirectory() || !(await entry(path.join(app, MARKER)))?.isFile()) {
    throw new Error("An app named Content Test already exists here and was not installed by this installer. Choose another folder or move the existing app.");
  }
  return true;
}

async function desktopLink(home, installed) {
  const folder = path.join(home, "Desktop", "Reels");
  await fs.mkdir(folder, { recursive: true });
  const link = path.join(folder, APP_FILE);
  const current = await entry(link);
  if (current && !current.isSymbolicLink()) return;
  if (current) await fs.unlink(link);
  await fs.symlink(installed, link);
}

export async function installApp(argv, deps = {}) {
  const { values } = parseArgs({ args: argv, options: { dest: { type: "string" }, "no-desktop": { type: "boolean" }, "reel-bin": { type: "string" }, help: { type: "boolean", short: "h" } } });
  if (values.help) {
    (deps.log ?? console.log)(`reel content-test install-app [--dest <folder>] [--no-desktop]

Put the Content Test app in ~/Applications (or --dest) and a link to it in Desktop/Reels.
Run it again to update the app in place.`);
    return null;
  }
  const home = deps.home ?? (deps.homedir ?? os.homedir)();
  const requested = values.dest ?? path.join(home, "Applications");
  const dest = path.resolve(requested.startsWith("~/") ? path.join(home, requested.slice(2)) : requested);
  const installed = path.join(dest, APP_FILE);
  await replaceable(installed);
  await fs.mkdir(dest, { recursive: true });

  const exec = deps.exec ?? spawnSync;
  const failed = (result) => result?.error || result?.signal || (result?.status ?? result?.code ?? 0) !== 0;
  async function run(command, args, message, retry) {
    try {
      let result = await exec(command, args);
      if (failed(result) && retry && await retry(result)) result = await exec(command, args);
      if (failed(result)) throw result.error ?? new Error("Command failed");
    } catch (cause) {
      throw new Error(message, { cause });
    }
  }

  // Stage on the destination volume so moving the signed bundle also works on another drive.
  const temp = await fs.mkdtemp(path.join(dest, ".content-test-"));
  const app = path.join(temp, APP_FILE);
  const source = path.join(temp, "launcher.applescript");
  const backup = path.join(temp, "Previous.app");
  let keepBackup = false;
  try {
    const script = appletSource({ envFile: path.join(home, ".reel", "env.sh"), reelBin: values["reel-bin"] ? path.resolve(values["reel-bin"]) : path.join(home, ".local", "bin", "reel") });
    await fs.writeFile(source, script);
    await run("osacompile", ["-o", app, source], "Could not build the Content Test app.", async (result) => {
      // The compiler can lack the Standard Additions dictionary in a sandbox. Use the same event by code.
      if (!String(result?.stderr ?? result?.err ?? "").includes("Expected end of line but found identifier. (-2741)")) return false;
      await fs.writeFile(source, script.replace(/^    do shell script /gm, "    «event sysoexec» "));
      return true;
    });
    const plist = path.join(app, "Contents", "Info.plist");
    for (const [key, value] of [["CFBundleIdentifier", "local.reels.content-test"], ["CFBundleName", APP_NAME]]) {
      await run("plutil", ["-replace", key, "-string", value, plist], "Could not set the Content Test app details.");
    }
    await fs.writeFile(path.join(app, MARKER), `${APP_NAME}\n`, { flag: "wx" });
    const signature = "Could not sign the Content Test app.";
    await run("codesign", ["--force", "--deep", "--sign", "-", app], signature);
    await run("codesign", ["--verify", "--deep", "--strict", app], "Could not verify the Content Test app signature.");

    const replacing = await replaceable(installed);
    if (replacing) await fs.rename(installed, backup);
    try {
      await fs.rename(app, installed);
    } catch (error) {
      if (replacing) {
        try { await fs.rename(backup, installed); }
        catch (cause) {
          keepBackup = true;
          throw new Error("Could not restore the previous app. It is saved in Previous.app in the temporary installation folder.", { cause });
        }
      }
      throw new Error("Could not move the Content Test app into place.", { cause: error });
    }
  } finally {
    if (!keepBackup) await fs.rm(temp, { recursive: true, force: true });
  }
  if (!values["no-desktop"]) await desktopLink(home, installed);
  (deps.log ?? console.log)(installed);
  return installed;
}

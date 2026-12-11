import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The one command every routine runs. install.sh writes this same text to ~/.local/bin/reel; it reads the active
 * release each time, so a routine written once keeps working after the weekly update switches releases.
 * A test keeps this byte for byte equal to the heredoc in install.sh.
 */
export const LAUNCHER_SCRIPT = `#!/bin/sh
[ -f "$HOME/.reel/env.sh" ] && . "$HOME/.reel/env.sh"
exec "$REEL_RUNTIME/bin/node" "$HOME/.local/share/reel-editor/current/bin/reel.mjs" "$@"
`;

const launcherFile = (home) => path.join(home, ".local", "bin", "reel");

/** The launcher only when this exact script is there as a plain file. A symlink (an npm install) or any other file is never it. */
export function launcherPath({ home = os.homedir() } = {}) {
  const file = launcherFile(home);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return fs.readFileSync(file, "utf8") === LAUNCHER_SCRIPT ? file : null;
  } catch { return null; }
}

/**
 * Put the launcher in place when a release is installed and nothing is at that path. Never replaces anything:
 * a symlink or a file we did not write is "foreign" and left alone.
 * Returns {status: "present" | "written" | "foreign" | "no-release"}.
 */
export function ensureLauncher({ home = os.homedir() } = {}) {
  if (launcherPath({ home })) return { status: "present" };
  const file = launcherFile(home);
  try { fs.lstatSync(file); return { status: "foreign" }; } catch (e) { if (e.code !== "ENOENT") return { status: "foreign" }; }
  if (!fs.existsSync(path.join(home, ".local", "share", "reel-editor", "current"))) return { status: "no-release" };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.reel-launcher.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, LAUNCHER_SCRIPT, { mode: 0o755 });
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
  return { status: "written" };
}

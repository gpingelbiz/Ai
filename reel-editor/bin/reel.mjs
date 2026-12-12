#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { PKG_ROOT } from "../src/util.mjs";

async function start() {
  const args = process.argv.slice(2);
  if (args[0] === "setup") {
    const { setupCommand } = await import("../src/setup-steps.mjs");
    await setupCommand(args.slice(1));
    return;
  }
  if (args[0] === "progress") {
    const { progressCommand } = await import("../src/progress.mjs");
    try { process.exitCode = await progressCommand(args.slice(1)); } catch (e) { console.error(e.message); process.exitCode = 1; }
    return;
  }
  if (args[0] === "accept") {
    const { acceptCommand } = await import("../src/acceptance.mjs");
    process.exitCode = await acceptCommand(args.slice(1));
    return;
  }
  if (args[0] === "aside") {
    const { asideCommand } = await import("../src/aside-cmd.mjs");
    process.exitCode = await asideCommand(args.slice(1));
    return;
  }
  // `elevenlabs onboard` writes this file; the offline editing check needs no keys. Release builds and kit-sync set
  // REEL_SKIP_ENV_LOCAL=1 so no test or build step they start ever sees a provider key.
  const envFile = path.join(PKG_ROOT, ".env.local");
  if (process.env.REEL_SKIP_ENV_LOCAL !== "1" && fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const { main } = await import("../src/cli.mjs");
  await main(args);
}

start().catch((err) => {
  console.error("[reel] error:", err?.message || err);
  if (process.env.REEL_DEBUG) console.error(err);
  process.exit(1);
});

import { signupsFor } from "./signups.mjs";
import { DEFAULT_BRAND_PATHS, DEFAULT_STUDIO_BRAND_PATHS, PLAIN_CHOICE, brandPathsFor, renderBrandPrompt } from "./brand-prompt.mjs";

/**
 * What the install page on the site shows: needs, accounts, steps and the brand prompt. The accounts are the same
 * list as the kit's Setup Guide and "Sign up here" folder (signupsFor), so the page and the kit never disagree.
 * `paths` = this Mac's brand paths; left out, the site's default paths are shown.
 */
export function installFacts({ studio = true, paths = null } = {}) {
  return {
    requirements: {
      chip: "Apple Silicon (M1 or newer)",
      macos: "macOS 14 or newer",
      freeSpaceGB: 20,
      lines: ["A Mac with an Apple M chip (M1 or newer)", "macOS 14 or newer", "20 GB of free space"],
    },
    accounts: signupsFor({ studio }).map((s) => ({ name: s.name, url: s.url, note: s.what, optional: s.need !== "Needed" })),
    connector: {
      label: "Connect Metricool in Claude",
      steps: ["Open claude.ai", "Go to Settings, then Connectors", "Choose Metricool", "Click Connect and sign in to your Metricool account"],
    },
    install: [
      "Open the zip you downloaded. It unzips into a folder.",
      "Double click Install Reels.app. It finds the kit folder by itself. If your Mac asks to let it control Terminal or use your Downloads folder, click Allow. If it ever asks you to choose a folder, pick the kit folder you unzipped, usually in Downloads. Never change your security settings.",
      "If the app will not open, use the Terminal steps instead: open Terminal, type bash and a space, drag Install Reels.command into the window, then press Return.",
      "The install takes 20 to 40 minutes and about 2 GB. Leave your Mac on.",
      "When it finishes, the setup page opens in your browser.",
    ],
    brand: {
      prompt: renderBrandPrompt(paths || (studio ? DEFAULT_STUDIO_BRAND_PATHS : DEFAULT_BRAND_PATHS)),
      plainChoice: PLAIN_CHOICE,
    },
    help: {
      lines: ["Open Terminal and type reel doctor, then press Return", "Look at the file Desktop/Reels/STATUS.txt"],
      doctor: "reel doctor",
      status: "Desktop/Reels/STATUS.txt",
    },
  };
}

export { brandPathsFor };

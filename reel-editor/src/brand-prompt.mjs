import os from "node:os";
import path from "node:path";
import { studioPaths } from "./content-studio.mjs";

/** Reel Editor only kit: the files live in ~/.reel. */
export const DEFAULT_BRAND_PATHS = {
  reelPreset: "~/.reel/my-brand.json",
  fonts: "~/.reel/fonts",
  voice: "~/.reel/voice.md",
  dictionary: "~/.reel/dictionary.json",
  guide: "~/Content Studio/brand/brand-guide.md",
};

/**
 * Content Studio kit. A kit install edits reels with the look in ~/.reel (install.sh points PRESET, DICT and VOICE there),
 * while photo posts and stories read ~/Content Studio/brand. So the prompt names both sets of files.
 */
export const DEFAULT_STUDIO_BRAND_PATHS = {
  reelPreset: "~/.reel/my-brand.json",
  fonts: "~/.reel/fonts",
  voice: "~/.reel/voice.md",
  dictionary: "~/.reel/dictionary.json",
  guide: "~/Content Studio/brand/brand-guide.md",
  postVoice: "~/Content Studio/brand/voice.md",
  postBrand: "~/Content Studio/brand/brand.json",
};

/** A path written so the shell reads it as one word and still expands ~ (spaces need quotes; ~ must stay outside them). */
export const shellPath = (p) => {
  if (!/[\s"'$`\\]/.test(p)) return p;
  return p.startsWith("~/") ? `~/"${p.slice(2)}"` : `"${p}"`;
};

/** This Mac's kit files, with the given home folder written as ~ so the prompt reads the same everywhere. */
export function kitBrandPaths({ home = os.homedir(), studioRoot } = {}) {
  const p = studioPaths(studioRoot || path.join(home, "Content Studio"));
  const tilde = (s) => (s === home || s.startsWith(home + "/") ? "~" + s.slice(home.length) : s);
  const reel = path.join(home, ".reel");
  return {
    reelPreset: tilde(path.join(reel, "my-brand.json")),
    fonts: tilde(path.join(reel, "fonts")),
    voice: tilde(path.join(reel, "voice.md")),
    dictionary: tilde(path.join(reel, "dictionary.json")),
    guide: tilde(p.guide),
    postVoice: tilde(p.voice),
    postBrand: tilde(p.brandJson),
  };
}

/** Kept for callers that pass a studio folder. */
export function brandPathsFor(dir) {
  return kitBrandPaths({ home: os.homedir(), studioRoot: dir });
}

/**
 * The paste-ready prompt for the client's own Claude Code. Claude asks the client first, one question at a time,
 * and uses only the client's answers. Nothing is read from their Instagram or website unless they paste it in.
 */
export function renderBrandPrompt(paths = DEFAULT_BRAND_PATHS) {
  const p = { ...DEFAULT_BRAND_PATHS, ...paths };
  return `I want to set up my own brand for my reels and posts. You are helping me fill in my files. Follow these rules exactly.

How to work:
1. First, ask me questions, one at a time. Wait for my answer before you ask the next one. Start with: my business name, who I talk to, what I sell, my city, where I film, my brand colors (hex codes, or describe them and ask me to confirm), my fonts, the words I use, the words I never use, and how my business and program names are spelled.
2. Use only my answers. If I do not answer something, leave it as it is and tell me it is open. Do not guess, and do not make anything up for me.
3. Do not read my Instagram, my website or any other page on your own. If I want you to use something from there, I will paste it into this chat.
4. Do not touch anything in ~/Ai. Change only my own files listed below.

Before you change any file, back up the old copy next to it (add .bak and the date to the file name). Never overwrite a backup.

When I have answered, write these files from my answers:
1. ${p.reelPreset}: set colors (text, accent, stroke, bg) to my brand hex codes, and set the b-roll world and style to my business, my city and the places I film.
2. Fonts in ${p.fonts}: only if I name fonts with an open licence (Google Fonts). Download only those, then point the display and body fonts in my-brand.json at them. If I have no fonts yet, keep the plain ones.
3. ${p.voice}: who I talk to, the words I use, the words I never use, in my own words.
4. ${p.dictionary}: my business name, my program names and how they are spelled.
5. My brand guide at ${p.guide}: fill in each section from my answers. Where I have not answered yet, leave the words NOT FILLED IN YET in that section. Only take those words out after I tell you the guide is complete.${p.postVoice || p.postBrand ? `
6. My photo posts read their own copies: put the same voice text in ${p.postVoice}, and set my name, handle, colors and call to action in ${p.postBrand} from my answers. Back up those two files first, the same way.` : ""}

Last, run: reel brand ${shellPath(p.reelPreset)} --check
Fix anything it flags, then show me what changed in each file and what is still open.`;
}

export const PLAIN_CHOICE = "Use the plain look for now, add my brand later. Your reels will use the starter colors and fonts. You can fill in your brand any time with the guided prompt.";

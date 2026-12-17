import path from "node:path";
import { claudeText, firstJSON } from "./claude.mjs";
import { run } from "./util.mjs";

export function timedCaption(group, duration) {
  return typeof group?.text === "string" && /[^.\s]/.test(group.text)
    && Number.isFinite(group.start) && Number.isFinite(group.end)
    && group.start >= 0 && group.end > group.start && group.end <= duration;
}

export async function makeSubtitleStills(groups, { video, duration, imgDir, cachedLines }, deps = {}) {
  const captions = groups.map((group) => group.text);
  const claude = deps.claude || claudeText;
  const ffmpeg = deps.run || run;
  const prompt = [
    "Choose 6 to 13 consecutive caption groups that tell one story or make one strong point.",
    "Prefer an even number of lines so each slide has two. Use only groups with timings.",
    'Reply with JSON in the form {"lines":["first exact caption group","next exact caption group"]}.',
    "Copy the text of each group exactly, including punctuation. Keep the original order.",
    JSON.stringify(groups.map((group) => timedCaption(group, duration) ? group.text : null)),
  ].join("\n");
  const lines = cachedLines || firstJSON(await claude(prompt)).lines;
  if (!Array.isArray(lines) || lines.length < 6 || lines.length > 13) {
    throw new Error("Choose 6 to 13 caption groups for subtitle stills.");
  }
  const start = captions.findIndex((_, i) => lines.every((line, j) =>
    line === captions[i + j] && timedCaption(groups[i + j], duration)));
  if (start < 0) throw new Error("Subtitle stills need exact text from consecutive timed caption groups.");

  const frames = [];
  for (let i = 0; i < lines.length; i++) {
    const group = groups[start + i];
    const image = path.join(imgDir, `still-${i + 1}.png`);
    await ffmpeg("ffmpeg", ["-y", "-ss", String((group.start + group.end) / 2), "-i", video, "-frames:v", "1", image], { capture: true });
    frames.push({ image, caption: group.text.trim().replace(/\.+$/, "").trimEnd() });
  }
  const slides = [];
  for (let i = 0; i < frames.length; i += 2) {
    // An odd selection shares one line with the previous slide to keep two panels.
    const first = Math.min(i, frames.length - 2);
    slides.push({ kind: "stills", images: frames.slice(first, first + 2) });
  }
  return { slides, lines };
}

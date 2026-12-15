/**
 * Instagram's AI label on a reel (Greg 2026-11-28): on when the reel shows AI-made pictures or uses an AI voice, since
 * Meta requires the label on realistic AI video and audio. B-roll that is real footage (Pixabay, Pexels or Wikimedia
 * stock, or the owner's own clips) does not count. A shot with no source on record counts as AI, so older plans keep
 * the label.
 */
const REAL = new Set(["pixabay", "pexels", "wikimedia", "own"]);
// Flat graphics rendered from code, like the graphic cards, are not realistic AI video, so they never earn the label.
const NOT_AI = new Set(["motion-graphic"]);

/** Where a B-roll shot's picture came from. A library clip carries the licence of the place it first came from. */
export function shotOrigin(shot = {}) {
  if (shot.stillSource) return String(shot.stillSource);
  if (shot.source && shot.source !== "library") return String(shot.source);
  return shot.licence?.provider || shot.provider || null;
}

export const aiShot = (shot) => {
  const origin = String(shotOrigin(shot) || "").toLowerCase();
  return !REAL.has(origin) && !NOT_AI.has(origin);
};

/** Whether a reel's plan.json earns Instagram's AI label. */
export function aiLabel(plan = {}) {
  return !!plan.aiVoice || (plan.broll || []).some(aiShot);
}

/** Attribution for B-roll whose licence requires a credit. */
export function brollCredits(shots = []) {
  const lines = new Set();
  let missing = 0;
  for (const shot of shots) {
    const { creator, licenseShortName, licenseUrl, pageUrl } = shot.licence || {};
    if (!/^(cc[ -]by|creative commons attribution)/i.test(licenseShortName)) continue;
    if (!creator?.trim() || !/^https?:\/\/\S+$/i.test(licenseUrl)) {
      missing++;
      continue;
    }
    lines.add(`B-roll credit: ${creator}, ${licenseShortName} (${licenseUrl})${pageUrl ? `, ${pageUrl}` : ""}. Cropped, trimmed and muted.`);
  }
  return { lines: [...lines], missing };
}

export function creditText(text, lines = []) {
  if (!lines.length) return text;
  const existing = new Set((text || "").split(/\r?\n/));
  const added = [...new Set(lines)].filter((line) => !existing.has(line));
  return added.length ? `${text || ""}\n\n${added.join("\n")}` : text;
}

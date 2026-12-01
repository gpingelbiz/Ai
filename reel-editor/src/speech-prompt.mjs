/**
 * The prompt a local Whisper engine is given (faster-whisper everywhere, whisper.cpp on Greg's Macs), and the check
 * behind it.
 *
 * Whisper writes in the style of the text before it, and at times it writes a whole clip with no commas, full stops
 * or capitals. Captions then have no sentences, and the cutter takes a repeated phrase ("we kind of start, we kind of
 * stop, we kind of start") for false starts and cuts it. The prompt moves the odds. On 59 saved reels (2026-12-01,
 * ~/Reels/research/2026-11-28-whisper-metal/NOTES-2026-12-01-punctuation.md), reels with no punctuation at all:
 *
 *   prompt                                    whisper.cpp   faster-whisper
 *   the dictionary's terms as a bare list          5              5
 *   nothing (a dictionary with no terms)          10             12
 *   a short sentence, no terms                     2              0
 *   the terms ending in a full stop                0              0
 *
 * So both engines get the terms ending in a full stop, or a short sentence when there are no terms, never a bare
 * list and never nothing. A transcript that still comes back without punctuation is heard once more with the next
 * wording. What happens when that is bare too is the engine's call: whisper.cpp refuses (its caller falls back to
 * faster-whisper), and faster-whisper, the last engine there is, keeps the better of its two and says so.
 *
 * faster-whisper also has to be told for every 30 second window (scripts/transcribe_words.py --every-window): its
 * ordinary prompt reaches the first window only, and the windows after it went bare just the same. Reels with 50 or
 * more words in a row without a mark, of the 59: 11 with the bare list, 7 with the full stop for the first window
 * only, 0 with it for every window. whisper.cpp carries its own text from window to window and needs nothing more.
 */
const LEAD = "Okay, here is what we cover today.";

/** The prompts to try, in order, from the dictionary's terms ("Ghost P&L, Five Rooms, …"). */
export function speechPrompts(terms = "") {
  const t = String(terms || "").trim().replace(/[\s.,;:]+$/, "");
  return t ? [`${t}.`, `${LEAD} You will hear these terms: ${t}.`] : [LEAD, `${LEAD} Let's get started.`];
}

/** How many words end in a mark (a closing quote or bracket after it still counts). */
export const marked = (words) => (words || []).filter((w) => /[.,!?;:]["')\]]*$/.test(String(w.text || "").trim())).length;

/**
 * No punctuation: 40 words or more with under 3% of them ending in a mark. Speech as transcribed has 7 to 25%; the
 * broken clips had 0 to 1%.
 */
export function unpunctuated(words, { minWords = 40, share = 0.03 } = {}) {
  if (!words || words.length < minWords) return false;
  return marked(words) / words.length < share;
}

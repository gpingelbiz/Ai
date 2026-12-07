import { noDashes } from "../text.mjs";

const DASH = /[—–―‒]|(?:^|\s)-{1,2}(?=\s|$)/;
const YO = /^[\s"'“‘(]*yo(?=$|[\s,.!?;:"'”’)])[\s,.!?;:"'”’)]*/i;
const SMALL = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = { hundred: 100, thousand: 1000, million: 1000000, billion: 1000000000, trillion: 1000000000000 };
const VALUES = new Map([
  ...SMALL.map((word, n) => [word, n]),
  ...TENS.map((word, n) => [word, (n + 2) * 10]),
  ...Object.entries(SCALES),
]);
const UNIT = SMALL.slice(1, 10).join("|");
const SIMPLE = `(?:(?:${TENS.join("|")})(?:[ -](?:${UNIT}))?|${SMALL.join("|")})`;
const GROUP = `(?:(?:(?:${SMALL.slice(1).join("|")}|a) )?hundred(?: (?:and )?${SIMPLE})?|${SIMPLE})`;
const SCALE = "(?:thousand|million|billion|trillion)";
const SCALED = `(?:(?:${GROUP}|a) )?${SCALE}(?: ${GROUP} ${SCALE})*(?: (?:and )?${GROUP})?`;
const NUMBER = new RegExp(String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|(?<!\d)\.\d+|\b(?:${SCALED}|${GROUP})\b`, "gi");

function numbers(text) {
  return [...String(text ?? "").matchAll(NUMBER)].map(([raw]) => {
    if (/^[\d.]/.test(raw)) return [raw, Number(raw.replaceAll(",", ""))];
    let total = 0, group = 0;
    for (const word of raw.toLowerCase().split(/[ -]+/)) {
      const n = VALUES.get(word);
      if (n == null) continue;
      if (n === 100) group = (group || 1) * n;
      else if (n >= 1000) { total += (group || 1) * n; group = 0; }
      else group += n;
    }
    return [raw, total + group];
  });
}

/** Keep exact transcript number values, and clean punctuation without collapsing paragraph breaks. */
export function checkCopy(text, transcriptText) {
  const source = String(text ?? "");
  const lines = source.split(/\r?\n/);
  const cleanedLines = lines.map((line) => noDashes(line.replace(/^\s*[-–—•*]+(?:\s+|$)|\s+-{1,2}\s*$/g, "")));
  const opener = cleanedLines.findIndex(Boolean);
  const problems = [];
  if (DASH.test(source)) problems.push("Dash punctuation");
  if (opener >= 0 && YO.test(cleanedLines[opener])) {
    problems.push('Opens with "Yo"');
    cleanedLines[opener] = cleanedLines[opener].replace(YO, "").replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  }
  const spoken = new Set(numbers(transcriptText).map(([, value]) => value));
  const reported = new Set();
  for (const [raw, value] of numbers(source)) {
    if (spoken.has(value) || reported.has(value)) continue;
    problems.push(`Number not in transcript: ${raw}`);
    reported.add(value);
  }
  return { cleaned: cleanedLines.join("\n").trim(), problems };
}

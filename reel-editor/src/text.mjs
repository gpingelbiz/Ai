/** Shared text helpers: one HTML escaper and one word normalizer for every module. */
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Lower-case, letters and digits of any script plus & $ ', so "café" and "Ghost P&L" survive and "it's" stays one token. */
export const norm = (t) => String(t).toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}&$']/gu, "");

/**
 * A dash used as a pause becomes a comma and a dash between two numbers becomes "to": Greg never writes dashes, and a
 * hook the clip picker wrote went on screen with one (Nov 30). A hyphen inside a word ("month-end") stays.
 */
export const noDashes = (s) => String(s ?? "")
  .replace(/(\d)\s*[—–―‒]\s*(\d)/g, "$1 to $2")
  .replace(/\s*[—–―‒]\s*/g, ", ")
  .replace(/\s+-{1,2}\s+/g, ", ")
  .replace(/,\s*([.?!,])/g, "$1")
  .replace(/^[,\s]+|[,\s]+$/g, "");


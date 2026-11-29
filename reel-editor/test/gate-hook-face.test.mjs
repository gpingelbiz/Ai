// IMG_4766 v4 (Nov 28): three clips held on the pro hook over a head that sits high in the frame. The gate now moves
// the hook up into the safe top, or steps its size down, until its plate ends a gap above the face (+10% forehead).
import test from "node:test";
import assert from "node:assert/strict";
import { gateFixes, GATE_RULES } from "../src/gate.mjs";

const hookPlan = (fontSize = 100, lines = [3, 4]) => ({
  canvas: { width: 1080, height: 1920 },
  style: { hook: { pro: true } },
  hook: { text: "Numbers turn a feeling into a fact", words: "Numbers turn a feeling into a fact".split(" ").map((text) => ({ text })), lines, fontSize, start: 0, duration: 2.4 },
});
const problem = { code: "hook-face", level: "hold", at: 0.5, times: [0.5], layers: ["hook"], kinds: ["hook"] };
const plate = (lines, px) => lines * Math.round(px * 1.06) + 32;

test("a hook that only needs a little room moves up into the safe top at its own size", () => {
  // Face from 510 px: expanded 10% up -> 470. At 176 px the 2-line, 100 px plate (244 px) plus the 40 px gap ends at 460... at 200 it would not.
  const fixed = gateFixes([problem], { ...hookPlan(), style: { hook: { pro: true, proPosition: 200 / 1920 } } }, { faces: [{ x: 300, y: 500, w: 400, h: 400 }] });
  assert.equal(fixed.applied.length, 1, JSON.stringify(fixed));
  const y = fixed.plan.style.hook.proPosition * 1920;
  assert.ok(y >= 134 && y < 200, `moved up to ${y}`);
  assert.equal(fixed.plan.hook.fontSize, 100, "no smaller than it needs");
  assert.ok(y + plate(fixed.plan.hook.lines.length, fixed.plan.hook.fontSize) + GATE_RULES.gap <= 460 + 1);
});

test("a hook over a head lower down steps its size down until it clears the forehead", () => {
  // Face from 420 px (380 with the forehead): the 100 and 88 px plates are too tall from the safe top, 80 px fits.
  const fixed = gateFixes([problem], hookPlan(), { faces: [{ x: 300, y: 420, w: 400, h: 400 }] });
  assert.equal(fixed.applied.length, 1, JSON.stringify(fixed));
  const { fontSize, lines } = fixed.plan.hook;
  assert.ok(fontSize < 100, `${fontSize} px`);
  assert.equal(lines.reduce((a, b) => a + b, 0), 7, "every word kept");
  assert.ok(fixed.plan.style.hook.proPosition * 1920 + plate(lines.length, fontSize) + GATE_RULES.gap <= 380 + 1);
  assert.match(fixed.applied[0], /moved up/);
});

test("a head that fills the top gets the hook under the chin, clear of the captions shown with it", () => {
  // IMG_4766 v4 N6: the face from 11% to 46% of the height, captions at 1248 px.
  const plan = { ...hookPlan(), captions: [{ start: 0.2, end: 1.4, y: 1248, words: [] }] };
  const fixed = gateFixes([problem], plan, { faces: [{ x: 290, y: 0.11 * 1920, w: 500, h: 0.35 * 1920 }] });
  assert.equal(fixed.applied.length, 1, JSON.stringify(fixed));
  const y = fixed.plan.style.hook.proPosition * 1920;
  assert.ok(y >= 0.46 * 1920, `under the chin at ${y}`);
  assert.ok(y + plate(fixed.plan.hook.lines.length, fixed.plan.hook.fontSize) <= 1248 - GATE_RULES.gap + 1);
  assert.match(fixed.applied[0], /under the chin/);
});

test("no room above or below leaves the hold", () => {
  const plan = { ...hookPlan(), captions: [{ start: 0.2, end: 1.4, y: 1000, words: [] }] };
  const fixed = gateFixes([problem], plan, { faces: [{ x: 300, y: 180, w: 400, h: 700 }] });
  assert.equal(fixed.applied.length, 0);
});

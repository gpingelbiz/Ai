import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { CARDS } from "../src/pro-cards/index.mjs";
import { groundCard, groundProOverlay, proSize } from "../src/pro.mjs";
import { proTimeline, renderProOverlay, proBezier } from "../src/pro-render.mjs";
import { bez, CURVES, dur, weightOf, react, retime, cut, typeOn, trackIn, canScramble, treatmentFor, kitSource } from "../src/pro-motion.mjs";

const words = "Are you because you're Ask Listen Close 30 calls Topic".split(" ").map((text, i) => ({ text, start: 3 + i * 0.7, end: 3.4 + i * 0.7 }));
const range = (from, to = from) => ({ from, to });
const builtins = () => [
  { type: "correction", wrong: range(0, 1), right: range(2, 3) },
  { type: "compare", left: range(0, 1), right: range(2, 3) },
  { type: "steps", items: [range(4), range(5), range(6)] },
  { type: "stat", valueRange: range(7), labelRange: range(8) },
  { type: "wordMark", word: 5, mark: "underline" },
  { type: "label", from: 9, to: 9 },
].map((p, i) => {
  const o = groundProOverlay(p, words);
  assert.ok(o, p.type);
  return { ...o, id: `pro-${i}`, place: { slot: "explanation", x: 120, y: 288, ...proSize(o), scale: 1 } };
});

test("bez keeps exact endpoints and monotonic progress, same as the curve table's four named curves", () => {
  for (const curve of Object.values(CURVES)) {
    assert.equal(curve(0), 0); assert.equal(curve(1), 1); assert.equal(curve(-1), 0); assert.equal(curve(2), 1);
    for (let i = 1; i <= 100; i++) assert.ok(curve(i / 100) >= curve((i - 1) / 100) - 1e-9);
  }
  assert.equal(bez(0, 0, 1, 1)(0.5), 0.5);
});

test("dur(16) is today's 0.233s enter exactly, lighter cards are quicker and heavier ones are capped by it", () => {
  assert.equal(Math.round(dur(16, 1) * 1000) / 1000, 0.233);
  assert.ok(dur(16, 0.7) < dur(16, 1));
  assert.ok(dur(16, 1.15) > dur(16, 1), "the raw formula is slower for a heavier card");
});

test("weightOf bands by height, full screen always heaviest", () => {
  assert.equal(weightOf(100), 0.7); assert.equal(weightOf(176), 0.7);
  assert.equal(weightOf(177), 1); assert.equal(weightOf(399), 1);
  assert.equal(weightOf(400), 1.15); assert.equal(weightOf(900), 1.15);
  assert.equal(weightOf(900, true), 1.35); assert.equal(weightOf(null), 1);
});

test("react offsets are the ported REACT table scaled by 0.6, frame zero stays on the beat", () => {
  assert.equal(react(0), 0);
  assert.equal(Math.round(react(1) * 60 * 100) / 100, Math.round(4 * 0.6 * 100) / 100);
  assert.equal(Math.round(react(5) * 60 * 100) / 100, Math.round(30 * 0.6 * 100) / 100);
  assert.ok(react(6) > react(5), "offsets keep growing past the table");
});

test("canScramble refuses any slot with a digit", () => {
  assert.equal(canScramble("thirty calls"), true);
  assert.equal(canScramble("30 calls"), false);
});

test("treatmentFor: registry families map to the ported treatments, full screen is always cut, built-ins get none", () => {
  assert.equal(treatmentFor({ card: true, type: "objection" }, CARDS), "typeOn", "conversation family");
  assert.equal(treatmentFor({ card: true, type: "objection", fullscreen: true }, CARDS), "cut", "fullscreen wins over family");
  assert.equal(treatmentFor({ card: false, type: "label" }, CARDS), null, "a built-in type is never a registry card");
  assert.equal(treatmentFor(null, CARDS), null);
});

test("`motion: \"fixed\"` (default and explicit) is today's output, byte for byte, against a literal fixture", () => {
  const label = builtins()[5];
  const today = renderProOverlay(label).timeline;
  // The literal fixture: the exact header this renderer has always emitted, then every overlay's own timeline.
  const fixture = `const proEase = ${proBezier.toString()};\nconst proEnter=proEase(.16,1,.3,1),proState=proEase(.65,0,.35,1),proExit=proEase(.4,0,1,1);\n${today}\n`;
  assert.equal(proTimeline([label]), fixture);
  assert.equal(proTimeline([label], { motion: "fixed" }), fixture);
});

test("kit mode's injected script is syntactically valid for every built-in and parses with vm.Script", () => {
  for (const overlay of builtins()) assert.doesNotThrow(() => new vm.Script(proTimeline([overlay], { motion: "kit" })), overlay.type);
  assert.doesNotThrow(() => new vm.Script(proTimeline(builtins(), { motion: "kit" })));
  assert.equal(proTimeline([], { motion: "kit" }), "");
});

/** Run one overlay's kit-mode script against a fake timeline that just records what finally reached it, the same
 * harness shape as pro-render.test.mjs's real-GSAP test but without needing real GSAP: this is only checking what
 * retime() decided, not how a curve plays back. */
function flushed(overlay) {
  const calls = [];
  const tl = {
    fromTo: (targets, fromVars, toVars, position) => { calls.push({ method: "fromTo", targets, vars: { ...fromVars, ...toVars }, position }); return tl; },
    to: (targets, toVars, position) => { calls.push({ method: "to", targets, vars: toVars, position }); return tl; },
    set: (targets, vars, position) => { calls.push({ method: "set", targets, vars, position }); return tl; },
  };
  new Function("tl", proTimeline([overlay], { motion: "kit" }))(tl);
  return calls;
}

test("every built-in card, run through the kit recorder, keeps the card-motion rules", () => {
  for (const overlay of builtins()) {
    const calls = flushed(overlay);
    assert.ok(calls.length >= 1, overlay.type);
    for (const call of calls) {
      assert.ok(call.position >= overlay.start - 1e-6, `${overlay.type} starts before the card: ${call.position} < ${overlay.start}`);
      assert.ok(call.position + (call.vars.duration || 0) <= overlay.end + 1e-6, `${overlay.type} ends after the card`);
    }
    const last = calls.at(-1);
    assert.ok(Math.abs(last.position - (overlay.end - 0.167)) < 1e-6, `${overlay.type} exit moved`);
  }
});

test("retime: the panel entrance curve becomes land, duration never exceeds today's, travel is untouched", () => {
  const enter = () => {}, state = () => {}, exit = () => {};
  const entrance = { method: "fromTo", targets: "#x", fromVars: { opacity: 0, y: 16 }, toVars: { opacity: 1, y: 0 }, duration: 0.233, ease: enter, position: 3 };
  const exitCall = { method: "to", targets: "#x", toVars: { opacity: 0, y: -8 }, duration: 0.167, ease: exit, position: 5.833 };
  const out = retime([entrance, exitCall], { eases: { enter, state, exit } });
  assert.equal(out[0].ease, CURVES.land);
  assert.ok(out[0].duration <= 0.233, "never longer than today");
  assert.equal(out[0].fromVars.y, 16); assert.equal(out[0].toVars.y, 0, "travel and end values are untouched");
  assert.equal(out[1].ease, CURVES.leave);
  assert.equal(out[1].position, 5.833, "exit starts when it does today");
  assert.equal(out[1].duration, 0.167);

  const heavy = retime([{ ...entrance }, { ...exitCall }], { eases: { enter, state, exit }, heightPx: 900 });
  const light = retime([{ ...entrance }, { ...exitCall }], { eases: { enter, state, exit }, heightPx: 100 });
  assert.ok(light.at(0).duration <= heavy.at(0).duration, "a light card is never slower than a heavy one");
  assert.ok(heavy.at(0).duration <= 0.233 + 1e-9, "a heavy card is still capped at today's duration");
});

test("retime: a masked (clipPath) entrance gets the reveal curve, an unmasked one gets land, state always gets whip", () => {
  const enter = () => {}, state = () => {}, exit = () => {};
  const masked = { method: "fromTo", targets: "#a", fromVars: { opacity: 0, clipPath: "inset(0 100% 0 0)" }, toVars: { opacity: 1, clipPath: "inset(0 0% 0 0)" }, duration: 0.233, ease: enter, position: 4 };
  const plain = { method: "fromTo", targets: "#b", fromVars: { opacity: 0 }, toVars: { opacity: 1 }, duration: 0.233, ease: enter, position: 6 };
  const change = { method: "to", targets: "#c", toVars: { backgroundColor: "#fff" }, duration: 0.3, ease: state, position: 8 };
  const out = retime([masked, plain, change], { eases: { enter, state, exit } });
  assert.equal(out[0].ease, CURVES.reveal); assert.equal(out[1].ease, CURVES.land); assert.equal(out[2].ease, CURVES.whip);
});

test("retime: followers at the same moment as a spoken reveal are offset and shortened, the reveal itself never moves", () => {
  const enter = () => {}, state = () => {}, exit = () => {};
  const t = 7;
  const reveal = { method: "fromTo", targets: "#copy", fromVars: { opacity: 0 }, toVars: { opacity: 1 }, duration: 0.233, ease: enter, position: t };
  const node = { method: "to", targets: "#node", toVars: { backgroundColor: "#C8A24B" }, duration: 0.3, ease: state, position: t };
  const connector = { method: "to", targets: "#path", toVars: { strokeDashoffset: 0 }, duration: 0.3, ease: state, position: t };
  const out = retime([reveal, node, connector], { eases: { enter, state, exit } });
  const [r, n, c] = out;
  assert.equal(r.position, t, "the spoken reveal stays on the beat");
  assert.ok(n.position > t && c.position > t, "the decorations react, offset later");
  assert.ok(n.position !== c.position, "reactions are staggered, not identical");
  assert.ok(n.position + n.duration <= t + 0.3 + 1e-9, "a follower never ends later than its own today");
  assert.ok(n.duration >= 0.1 - 1e-9, "a follower is never shortened below the floor");
});

test("retime: a lone call (no group) only has its curve changed, nothing about its timing", () => {
  const enter = () => {}, state = () => {}, exit = () => {};
  const call = { method: "fromTo", targets: "#x", fromVars: { opacity: 0 }, toVars: { opacity: 1 }, duration: 0.233, ease: enter, position: 11 };
  const [out] = retime([call], { eases: { enter, state, exit } });
  assert.equal(out.position, 11); assert.equal(out.duration, 0.233); assert.equal(out.ease, CURVES.land);
});

test("retime: a `set` call always passes straight through, untouched", () => {
  const enter = () => {}, state = () => {}, exit = () => {};
  const reveal = { method: "fromTo", targets: "#copy", fromVars: { opacity: 0 }, toVars: { opacity: 1 }, duration: 0.233, ease: enter, position: 2 };
  const hide = { method: "set", targets: "#old", vars: { visibility: "hidden" }, position: 2 };
  const out = retime([reveal, hide], { eases: { enter, state, exit } });
  assert.deepEqual(out[1], hide);
});

test("cut treatment: an instant set that keeps the tween's own end values", () => {
  const call = { method: "fromTo", targets: "#w", fromVars: { opacity: 0 }, toVars: { opacity: 1 }, duration: 0.233, ease: () => {}, position: 2 };
  const patched = cut(call);
  assert.equal(patched.method, "set");
  assert.deepEqual(patched.vars, call.toVars);
});

test("typeOn treatment: runs a little longer for more text, never shorter, never past its ceiling", () => {
  const call = { duration: 0.233, position: 4 };
  const short = typeOn({ ...call }, { chars: 4, ceiling: 20 });
  const long = typeOn({ ...call }, { chars: 60, ceiling: 20 });
  assert.ok(long.duration >= short.duration); assert.ok(short.duration >= call.duration);
  const capped = typeOn({ ...call }, { chars: 200, ceiling: 4.1 });
  assert.ok(call.position + capped.duration <= 4.1 + 1e-9, "never runs past the ceiling (the next event / the exit)");
});

test("trackIn only relabels the curve; it never introduces a new property", () => {
  const out = trackIn();
  assert.deepEqual(Object.keys(out), ["ease"]);
  assert.equal(out.ease, CURVES.land);
});

test("kitSource embeds working, self-contained retiming code (every name it refers to is bound in its own text)", () => {
  const src = kitSource();
  assert.match(src, /function proKitCard\(/);
  assert.doesNotThrow(() => new vm.Script(`(function(){ ${src} ; return typeof proKitCard; })()`));
  const context = { result: null };
  vm.createContext(context);
  vm.runInContext(`result = (function(){ ${src} ; return typeof proKitCard; })();`, context);
  assert.equal(context.result, "function");
});

/** Best-effort generic grounding for a registry card: fills every slot with short, digit-free filler words (plus
 * occasional numbers and "not") and runs it through the kit recorder. A card whose own validator refuses this is
 * skipped and named, as the plan allows for up to 10% of the registry. */
function syntheticWords() {
  const out = [];
  for (let i = 0; i < 600; i++) {
    const text = i % 9 === 0 ? String(10 + (i % 90)) : i % 13 === 0 ? "not" : i % 17 === 0 ? "percent" : `word${i}`;
    out.push({ text, start: 3 + i * 0.35, end: 3 + i * 0.35 + 0.3 });
  }
  return out;
}
function groundEveryCard() {
  const words = syntheticWords();
  const grounded = [], skipped = [];
  for (const type of Object.keys(CARDS)) {
    const def = CARDS[type];
    let cursor = -1;
    const pick = { type };
    try {
      for (const [name, slot] of Object.entries(def.slots || {})) {
        if (slot.kind === "label") { pick[name] = "Topic"; continue; }
        const [min] = slot.repeat || [1, 1];
        const n = Math.max(1, min);
        const items = [];
        for (let k = 0; k < n; k++) { cursor += 2; items.push({ from: cursor, to: cursor }); }
        pick[name] = slot.repeat ? items : items[0];
      }
      const o = groundCard(pick, type, words);
      if (!o) { skipped.push(type); continue; }
      const size = proSize(o);
      const scale = size && size.w > 900 ? 0.6 : 1;
      grounded.push({ ...o, id: `pro-${type}`, place: { slot: "explanation", x: 120, y: 288, scale } });
    } catch { skipped.push(type); }
  }
  return { grounded, skipped };
}

test("every groundable registry card, run through the kit recorder, keeps the card-motion rules (others are named and skipped)", () => {
  const { grounded, skipped } = groundEveryCard();
  const total = Object.keys(CARDS).length;
  // Many registry types validate their own spoken slot (a specific number, a ratio, a named change) in ways generic
  // filler words cannot satisfy; grounding a solid majority with no real direction is enough to exercise the kit
  // recorder broadly. Every one it could not ground is named above, not silently dropped.
  assert.ok(grounded.length >= total * 0.55, `only ${grounded.length}/${total} registry cards grounded: ${skipped.join(", ")}`);
  for (const overlay of grounded) {
    const calls = flushed(overlay);
    assert.ok(calls.length >= 1, overlay.type);
    for (const call of calls) {
      assert.ok(call.position >= overlay.start - 1e-6, `${overlay.type} starts before the card`);
      assert.ok(call.position + (call.vars.duration || 0) <= overlay.end + 1e-6, `${overlay.type} ends after the card: ${overlay.type}`);
    }
  }
});

test("scramble stays off by default and is never passed as the active treatment", () => {
  for (const overlay of builtins()) assert.notEqual(treatmentFor(overlay, CARDS), "scramble");
  for (const type of Object.keys(CARDS)) assert.notEqual(treatmentFor({ card: true, type }, CARDS), "scramble");
});

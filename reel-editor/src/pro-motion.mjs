// Ported from hughminhphan/motion-kit (MIT, commit 6173e5c): see src/MOTION-KIT-LICENSE.md. Only the pieces the
// pro look's kit mode (pro-render.mjs proTimeline, `motion: "kit"`) needs are ported from its
// skills/motion-designer/motion-kit.js: the bezier solver, the named curve table, duration-from-distance-and-weight,
// the follower reaction offsets, and the cut/typeOn/trackIn/wipe/scramble helpers (each simplified to a whole
// element, since the source's character/word splitter is not ported). Arcs, drag, springs, wiggle, ramps and the
// controller/link rig have no use on a 233/300/167ms card and are left out.
//
// `retime` (and the helpers it calls) run twice: once imported here for the pure-function tests, and once more
// serialized by `.toString()` into the rendered page's own script (kitSource) where there is no module system, so
// every helper refers to its dependencies only by the plain names this file also binds at its top level.

const FPS = 60;
const REACT = [0, 4, 9, 15, 22, 30];
const CURVE_PARAMS = { land: [0.1, 0.75, 0.15, 1], whip: [0.85, 0, 0.15, 1], reveal: [0.22, 1, 0.36, 1], leave: [0.55, 0, 0.9, 0.35] };

/** CSS cubic-bezier / After-Effects speed-graph ease, solved directly so no CustomEase plugin is needed. */
export function bez(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (t) => ((ax * t + bx) * t + cx) * t;
  const sy = (t) => ((ay * t + by) * t + cy) * t;
  const dx = (t) => (3 * ax * t + 2 * bx) * t + cx;
  const solve = (x) => {
    let t = x;
    for (let i = 0; i < 8; i++) { const e = sx(t) - x, d = dx(t); if (Math.abs(e) < 1e-6) return t; if (Math.abs(d) < 1e-6) break; t -= e / d; }
    let lo = 0, hi = 1; t = x;
    for (let i = 0; i < 30; i++) { const v = sx(t); if (Math.abs(v - x) < 1e-6) break; if (v < x) lo = t; else hi = t; t = (lo + hi) / 2; }
    return t;
  };
  return (p) => (p <= 0 ? 0 : p >= 1 ? 1 : sy(solve(p)));
}

/** The four named curves a teaching card's motion uses: entrances land or reveal (masked ones), state changes whip,
 * exits leave. Values are motion-kit.js's own (`C.land`, `C.whip`, `C.reveal`, `C.leave`). */
export const CURVES = Object.freeze(Object.fromEntries(Object.entries(CURVE_PARAMS).map(([name, p]) => [name, bez(...p)])));

/** Duration from travel and weight (motion-kit.js `dur`). dur(16) is 14 frames at 60fps, 0.233s: today's panel
 * entrance exactly, so a standard card's entrance is unchanged and only lighter/heavier cards move. */
export function dur(distancePx, weight = 1) {
  const frames = Math.round((9 + 1.15 * Math.sqrt(Math.max(0, distancePx))) * weight);
  return frames / FPS;
}

/** Card weight by its placed height (the plan's 0.7/1.0/1.15/1.35 bands): small chips react fast, tall or
 * full-screen cards read heavier. Duration is still capped to never exceed today's, so only lighter cards speed up. */
export function weightOf(heightPx, fullscreen = false) {
  if (fullscreen) return 1.35;
  if (!Number.isFinite(heightPx)) return 1;
  if (heightPx <= 176) return 0.7;
  if (heightPx >= 400) return 1.15;
  return 1;
}

/** Irregular reaction offsets in frames (motion-kit.js `REACT`/`react`), scaled down (x0.6) for a card's much
 * shorter reveal window than a full After-Effects composition. */
export function react(i, scale = 0.6) {
  const frames = (REACT[i] ?? REACT[REACT.length - 1] + 8 * (i - REACT.length + 1)) * scale;
  return frames / FPS;
}

/** motion-kit.js `cut()`: the element is simply there (or gone) from this frame, no tween. Keeps the call's own
 * end values, so the settled frame is identical to what the tween it replaces would have shown. */
export function cut(call) {
  return { method: "set", vars: call.toVars ?? call.vars ?? {}, duration: undefined, ease: undefined, fromVars: undefined, toVars: undefined };
}

/** motion-kit.js `typeOn()`, without its character splitter: the same clip reveal just runs a touch longer for more
 * text, bounded so it still clears before the next event in the card (`ceiling`) and never shrinks. */
export function typeOn(call, { chars = 0, ceiling = Infinity } = {}) {
  const room = Math.max(0.1, ceiling - call.position);
  const wanted = call.duration + Math.min(0.4, chars * 0.012);
  return { ease: CURVES.reveal, duration: Math.min(Math.max(call.duration, wanted), room) };
}

/** motion-kit.js `trackIn()`, without the letter-spacing tween itself: a settle, not a fade, so it keeps the
 * same land curve an unmasked entrance already gets. */
export function trackIn() {
  return { ease: CURVES.land };
}

/** motion-kit.js `wipe()`: a bar growing in reads with the snappier whip curve a state change already gets. */
export function wipe() {
  return { ease: CURVES.whip };
}

/** motion-kit.js `scramble()`: ported, kept off (`pro.motion.scramble`, Greg: off for now) and, were it ever
 * turned on, never allowed on a slot whose spoken text contains a digit. */
export function canScramble(text) {
  return typeof text === "string" && !/\d/.test(text);
}

/** The pro card registry's families (src/pro-cards/index.mjs, surveyed 2026-12-02) sorted into motion-kit.js's text
 * treatments. `cut` is decided per overlay (a full-screen card's words), not by family. Everything else keeps the
 * default curve retiming below; at most a handful of the ~28 registry types get no named treatment, which the plan
 * allows (at most 10%). */
export const TREATMENTS = Object.freeze({ conversation: "typeOn", emphasis: "trackIn", warning: "wipe" });

/** Which treatment, if any, an overlay's inner calls get. Only registry cards (`overlay.card`) are eligible; the six
 * built-in types (correction/compare/steps/stat/wordMark/label) keep plain curve retiming. */
export function treatmentFor(overlay, cardsByType = {}) {
  if (!overlay?.card) return null;
  if (overlay.fullscreen) return "cut";
  return TREATMENTS[cardsByType[overlay.type]?.family] || null;
}

/**
 * Re-time one overlay's recorded GSAP calls (fromTo/to/set, each `{method, targets, fromVars?, toVars?, vars?,
 * duration?, ease, position}`) into the kit's named curves and reactions. `calls` is in authored order: today's code
 * always records the panel's own entrance first and its exit last (wordMark has no panel, just its own entrance and
 * exit); everything between is the card's own content.
 *   - The panel entrance's curve becomes `land` and its duration is capped by `dur(travel, weight)`, so it is never
 *     longer than today.
 *   - The exit's curve becomes `leave`; its position and duration are untouched (it already starts and ends when
 *     today's does).
 *   - Every inner `fromTo`/`to` is grouped by its exact position. A group's entrance-ease call(s) (the spoken
 *     reveal) stay on the beat; every other call in the group (a decoration reacting to that reveal) is offset by
 *     `react()` and shortened so it still ends by today's end for that call (floored at 0.1s) and never into the
 *     exit. A lone call is untouched except for its curve.
 *   - `set` calls (instant, no ease) always pass straight through.
 *   - A text treatment (`opts.treatment`) is applied to the inner calls afterward: `cut` turns every one into an
 *     instant set; `typeOn` lets the entrance-ease calls run a little longer for more text; `trackIn`/`wipe` only
 *     relabel the curve a plain entrance/state call already got.
 */
export function retime(calls, opts = {}) {
  const { eases = {}, treatment = null, chars = 0, heightPx = null, fullscreen = false } = opts;
  const out = calls.map((call) => ({ ...call }));
  if (!out.length) return out;
  const last = out[out.length - 1];
  const isExit = out.length > 1 && last.method === "to" && last.ease === eases.exit;
  const exitStart = isExit ? last.position : Infinity;
  const first = out[0];
  const isPanelEnter = first !== last && first.method === "fromTo" && typeof first.fromVars?.y === "number" && first.toVars?.y === 0;
  if (isPanelEnter) {
    const travel = Math.abs(first.fromVars.y - first.toVars.y);
    first.duration = Math.min(dur(travel, weightOf(heightPx, fullscreen)), first.duration);
    first.kind = "land";
    first.ease = CURVES.land;
  }
  const kindOf = (call) => {
    if (call.ease === eases.exit) return "exit";
    if (call.ease === eases.state) return "state";
    const masked = Boolean((call.fromVars && "clipPath" in call.fromVars) || (call.toVars && "clipPath" in call.toVars));
    return masked ? "reveal" : "land";
  };
  const curveOf = { exit: CURVES.leave, state: CURVES.whip, reveal: CURVES.reveal, land: CURVES.land };
  const innerFrom = isPanelEnter ? 1 : 0, innerTo = isExit ? out.length - 1 : out.length;
  const inner = out.slice(innerFrom, innerTo).filter((call) => call.method !== "set");
  const groups = new Map();
  for (const call of inner) {
    if (!groups.has(call.position)) groups.set(call.position, []);
    groups.get(call.position).push(call);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const anchors = group.filter((call) => kindOf(call) !== "state");
    const onBeat = anchors.length ? anchors : [group[0]];
    let i = 0;
    for (const call of group) {
      if (onBeat.includes(call)) continue;
      i += 1;
      const offset = react(i);
      const end = call.position + call.duration;
      const position = call.position + offset;
      call.position = position;
      call.duration = Math.max(0.1, Math.min(call.duration, end - position, exitStart - position));
    }
  }
  for (const call of inner) {
    const kind = kindOf(call);
    call.kind = kind;
    call.ease = curveOf[kind];
  }
  if (treatment === "cut") for (const call of inner) Object.assign(call, cut(call));
  else if (treatment === "typeOn") for (const call of inner) if (call.kind !== "state") Object.assign(call, typeOn(call, { chars, ceiling: exitStart }));
  else if (treatment === "trackIn") for (const call of inner) if (call.kind !== "state") Object.assign(call, trackIn());
  else if (treatment === "wipe") for (const call of inner) if (call.kind === "state") Object.assign(call, wipe());
  if (isExit) { last.kind = "exit"; last.ease = CURVES.leave; }
  return out;
}

/** The browser-side recorder (`proKitCard`), inlined into the rendered page by pro-render.mjs's kit mode. Every
 * helper above is serialized by `.toString()` rather than reimplemented, so there is exactly one copy of the
 * retiming logic; this function only has to bind the names it refers to (CURVES, dur, react, weightOf, cut, typeOn,
 * trackIn, wipe, retime) in the page's own scope before `retime`'s source runs. */
export function kitSource() {
  return `
      const CURVE_PARAMS = ${JSON.stringify(CURVE_PARAMS)};
      const bez = ${bez.toString()};
      const CURVES = Object.fromEntries(Object.entries(CURVE_PARAMS).map(([name, p]) => [name, bez(...p)]));
      const REACT = ${JSON.stringify(REACT)}, FPS = ${FPS};
      const dur = ${dur.toString()};
      const weightOf = ${weightOf.toString()};
      const react = ${react.toString()};
      const cut = ${cut.toString()};
      const typeOn = ${typeOn.toString()};
      const trackIn = ${trackIn.toString()};
      const wipe = ${wipe.toString()};
      const retime = ${retime.toString()};
      function proKitCard(tl, spec, eases) {
        const calls = [];
        const api = {
          fromTo(targets, fromVars, toVars, position) { calls.push({ method: "fromTo", targets, fromVars, toVars, duration: toVars.duration, ease: toVars.ease, position }); return api; },
          to(targets, toVars, position) { calls.push({ method: "to", targets, toVars, duration: toVars.duration, ease: toVars.ease, position }); return api; },
          set(targets, vars, position) { calls.push({ method: "set", targets, vars, position }); return api; },
          flush() {
            const final = retime(calls, { eases, treatment: spec.treatment, chars: spec.chars, heightPx: spec.heightPx, fullscreen: spec.fullscreen });
            for (const c of final) {
              if (c.method === "fromTo") tl.fromTo(c.targets, c.fromVars, { ...c.toVars, duration: c.duration, ease: c.ease }, c.position);
              else if (c.method === "to") tl.to(c.targets, { ...c.toVars, duration: c.duration, ease: c.ease }, c.position);
              else if (c.method === "set") tl.set(c.targets, c.vars, c.position);
              else if (typeof tl[c.method] === "function") tl[c.method](...(c.args || []));
            }
          },
        };
        return api;
      }
`;
}

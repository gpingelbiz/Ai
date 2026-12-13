import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ocrWordOk, MOTION_VERSION, MOTION_SOURCE, MOTION_LIMITS, MOTION_SCHEMA, SAMPLE_MOTION_REPLY, isMotionGraphic, spokenNumbers, inventedNumbers, staticGuard, motionGraphicPrompt, motionGraphicHTML, makeMotionGraphic } from "../src/broll-motion.mjs";
import { zoneFor } from "../src/safe-zone.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "motion-tests-"));
process.env.REEL_CACHE = root;
process.env.REEL_BROLL_RECENT = path.join(root, "recent.json");
after(() => fs.rmSync(root, { recursive: true, force: true }));
const folder = () => fs.mkdtempSync(path.join(root, "case-"));
const fail = () => { throw new Error("unexpected Runway or Higgsfield call"); };

const groups = [
  { start: 0, text: "a day at work" }, { start: 6, text: "my calendar was empty" }, { start: 9, text: "then I kept going" },
].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
const pick = { line: 1, shows: "calendar", scene: "A month grid filling up.", kind: "graphic", action: "The days fill in.", need: "a calendar" };
const shot = { line: 1, start: 6, duration: 2, text: groups[1].text, shows: pick.shows, scene: pick.scene };
const goodOcr = { width: 1080, height: 1920, faces: [], lines: [{ text: "CALENDAR", confidence: 1, box: { x: 150 / 1080, y: 250 / 1920, w: 450 / 1080, h: 150 / 1920 }, spans: [] }] };
const goodLook = JSON.stringify({ seen: "A calendar grid fills with gold squares under the word CALENDAR.", score: 8, polish: [], literal: true, clipArt: false, childish: false, people: false, fakeUI: false, inventedNumbers: false, legible: true, insideSafeArea: true, moving: true, offBrand: false, why: "clean" });

function fixture(over = {}) {
  const dir = folder(), calls = { codex: [], renders: 0, looks: [], ocr: 0, logs: [] };
  const deps = {
    logFn: (s) => calls.logs.push(s), env: { REEL_CACHE: dir },
    hasCodex: () => true, codexPausedUntil: () => 0,
    codexExec: async (prompt) => { calls.codex.push(prompt); return JSON.stringify(SAMPLE_MOTION_REPLY); },
    renderComposition: async (_project, out) => { calls.renders++; fs.writeFileSync(out, "video"); },
    runFn: async (cmd) => { if (cmd === "ffprobe") return { out: JSON.stringify({ streams: [{ width: 1080, height: 1920 }], format: { duration: "2.0" } }) }; throw new Error("no ffmpeg in tests"); },
    measureGraphicMotion: async () => ({ mean: 1.8, movingShare: 0.85 }),
    motionFrames: async (_file, times) => times.map((time, i) => ({ file: `frame-${i}.png`, time })),
    ocrFrame: async () => { calls.ocr++; return goodOcr; },
    motionContactSheet: async (_f, _d, { dir: where }) => { const sheet = path.join(where, "timeline-1.png"); fs.writeFileSync(sheet, "sheet"); return { sheet, sheets: [sheet] }; },
    claudeLook: async (prompt) => { calls.looks.push(prompt); return goodLook; },
    hasRunway: fail, makeClip: fail, animateStill: fail, makeRunwayBroll: fail, higgsfield: fail,
    ...over,
  };
  return { dir, calls, deps, args: { pick, shot, groups, dir, settings: { motionGraphics: true }, style: {}, caption: { top: 0.626 }, deps } };
}

test("the number reader matches spelled out and digit forms of the same figure", () => {
  const said = spokenNumbers("it was ten thousand dollars, a $10K month, then 10,000 again and fifty percent");
  assert.ok(said.has(10000)); assert.ok(said.has(50));
  assert.equal(spokenNumbers("no figures here, only words").size, 0);
  assert.equal(inventedNumbers(["$10K"], "a $10K month").length, 0);
  assert.equal(inventedNumbers(["$50K"], "a $10K month").length, 1);
  assert.equal(inventedNumbers(["10,000"], "ten thousand a month").length, 0);
  assert.equal(inventedNumbers(["ten thousand"], "a 10K month").length, 0);
  assert.equal(inventedNumbers(["lost 3 deals and 12%"], "lost 3 deals").length, 1);
});

test("the static guard passes the known good reply and catches every banned item", () => {
  const ctx = { spoken: "my calendar was empty", lineText: "my calendar was empty" };
  assert.deepEqual(staticGuard(SAMPLE_MOTION_REPLY, ctx), []);
  const bad = (field, extra, pattern) => {
    const problems = staticGuard({ ...SAMPLE_MOTION_REPLY, [field]: `${SAMPLE_MOTION_REPLY[field]}\n${extra}` }, ctx);
    assert.ok(problems.length > 0 && (!pattern || problems.some((p) => pattern.test(p))), `${extra} -> ${JSON.stringify(problems)}`);
  };
  for (const extra of ["a { background: url(x.png) }", "@import 'x.css';", "@font-face { font-family: X }", "a { color: #ff00ff }", "a { color: #fff }", "a { color: rgb(1,2,3) }", "a { color: hsl(1,2%,3%) }", "a { color: white }", "a { box-shadow: 0 0 9px #C8A24B }"]) bad("css", extra);
  for (const extra of ['<img src="x">', "<video></video>", "<audio></audio>", "<iframe></iframe>", "<link rel=x>", "<script>1</script>", "<object></object>", "<embed>", "<a href=\"https://x.test\">x</a>", "<div>EXTRA</div>"]) bad("markup", extra);
  for (const extra of ["fetch('x')", "new XMLHttpRequest()", "new WebSocket('x')", "import('x')", "new Worker('x')", "Math.random()", "new Date()", "performance.now()", "requestAnimationFrame(draw)", "setTimeout(draw, 1)", "setInterval(draw, 1)", "const u = 'https://x.test'", "const u = '//cdn.x.test/a.js'", "const rand = 1", "el.getBoundingClientRect()", "ctx.shadowBlur = 20", "eval('1')"]) bad("script", extra);
  assert.ok(staticGuard({ ...SAMPLE_MOTION_REPLY, script: "const x = 1;" }, ctx).some((p) => /draw/.test(p)), "a missing draw function");
  assert.ok(staticGuard({ ...SAMPLE_MOTION_REPLY, script: `${SAMPLE_MOTION_REPLY.script}\n}` }, ctx).some((p) => /syntax error/.test(p)), "a script that does not parse");
  assert.ok(staticGuard({ ...SAMPLE_MOTION_REPLY, css: `${SAMPLE_MOTION_REPLY.css}\n/*${"x".repeat(MOTION_LIMITS.maxHtmlBytes)}*/` }, ctx).some((p) => /bytes/.test(p)), "over 60 KB");
  // Brand colours are fine, with or without alpha; the style's own palette replaces them.
  assert.deepEqual(staticGuard({ ...SAMPLE_MOTION_REPLY, css: `${SAMPLE_MOTION_REPLY.css}\n#title{border-color:#C8A24B80;color:#f5f1e8}` }, ctx), []);
  assert.ok(staticGuard({ ...SAMPLE_MOTION_REPLY, css: `${SAMPLE_MOTION_REPLY.css}\n#title{color:#C8A24B}` }, { ...ctx, colors: { bg: "#111111", text: "#EEEEEE", accent: "#FF0000" } }).length > 0);
});

test("the static guard holds the words and numbers to what was said", () => {
  const ctx = { spoken: "my calendar was empty", lineText: "my calendar was empty" };
  const withText = (visibleText, markup, numbers = []) => staticGuard({ ...SAMPLE_MOTION_REPLY, visibleText, numbers, markup }, ctx);
  assert.ok(withText(["CALENDAR", "FULL"], '<div id="title">CALENDAR FULL</div>').some((p) => /"full" is not spoken/.test(p)));
  assert.ok(withText(["MY", "CALENDAR", "WAS", "EMPTY", "NOW"], "<div>x</div>").some((p) => /5 words/.test(p)));
  assert.ok(withText(["CALENDAR"], '<div id="title">CALENDAR</div><div>WAS</div>').some((p) => /does not list it/.test(p)));
  assert.ok(withText(["CALENDAR"], '<div id="title">CALENDAR</div>', ["$50K"]).some((p) => /invented number \$50K/.test(p)));
  assert.ok(withText(["50K"], "<div>50K</div>").some((p) => /invented number 50K/.test(p)));
  assert.deepEqual(staticGuard({ ...SAMPLE_MOTION_REPLY, visibleText: ["$10K"], numbers: ["$10K"], markup: "<div>$10K</div>" }, { spoken: "a ten thousand dollar month", lineText: "a ten thousand dollar month" }).filter((p) => /invented/.test(p)), [], "a spoken number may be written as digits");
  assert.ok(staticGuard({ ...SAMPLE_MOTION_REPLY, css: "" }, ctx).length > 0);
  assert.ok(staticGuard({ ...SAMPLE_MOTION_REPLY, visibleText: "CALENDAR" }, ctx).length > 0);
});

test("the prompt carries the brand rules and the retry list", () => {
  const p = motionGraphicPrompt({ pick, shot, spoken: "my calendar was empty", lineText: "my calendar was empty", duration: 2, defects: ["it is frozen"] });
  for (const s of ["#0B0B0D", "#C8A24B", "#F5F1E8", "draw(t)", "Anton", "Inter", "my calendar was empty", "x 150 to 900", "y 200 to 1150", "Reply with JSON only"]) assert.ok(p.includes(s), s);
  assert.ok(p.includes("Your previous graphic failed these checks: it is frozen. Fix every one."));
  assert.ok(!/Your previous graphic failed/.test(motionGraphicPrompt({ pick, shot, spoken: "x", lineText: "x", duration: 2 })));
  assert.deepEqual(MOTION_SCHEMA.required.sort(), ["css", "idea", "markup", "numbers", "script", "visibleText"]);
  assert.equal(MOTION_SCHEMA.properties.visibleText.maxItems, 4);
});

test("the wrapper page has local fonts, the paused timeline and nothing from the network", () => {
  const html = motionGraphicHTML(SAMPLE_MOTION_REPLY, { duration: 2 });
  assert.ok(!/https?:|\/\/fonts|@import/.test(html));
  for (const s of ["assets/fonts/Anton-Regular.ttf", "assets/fonts/Inter.ttf", "assets/vendor/gsap.min.js", "window.__timelines", "paused: true", 'data-composition-id="motion"', 'data-duration="2"', 'data-fps="30"', "--obsidian:#0B0B0D", "--gold:#C8A24B", "--bone:#F5F1E8", "const rand", "document.fonts.ready", "draw(0)"]) assert.ok(html.includes(s), s);
  const zone = zoneFor(1080, 1920);
  assert.equal(zone.left, 150);
});

test("a graphic that passes every check comes back in the stock shot shape and never calls Runway", async () => {
  const f = fixture();
  const out = await makeMotionGraphic(f.args);
  assert.ok(out);
  assert.equal(out.source, MOTION_SOURCE); assert.equal(out.video, true); assert.equal(out.move, "none"); assert.equal(out.motion, "none");
  assert.equal(out.kind, "graphic"); assert.equal(out.action, "The days fill in."); assert.equal(out.start, 6); assert.equal(out.duration, 2);
  assert.match(out.file, /motion-1-6[\\/]graphic\.mp4$/); assert.ok(fs.existsSync(out.file));
  assert.equal(out.moves, undefined, "no moves: the clip bank refuses it"); assert.equal(out.licence, undefined); assert.equal(out.stillSource, undefined);
  assert.deepEqual({ ok: out.graphic.ok, check: out.graphic.check, version: out.graphic.version, attempts: out.graphic.attempts }, { ok: true, check: "pass", version: MOTION_VERSION, attempts: 1 });
  assert.deepEqual(out.graphic.visibleText, ["CALENDAR"]);
  assert.deepEqual(out.graphic.motion, { mean: 1.8, movingShare: 0.85 });
  assert.ok(out.graphic.seen.includes("calendar"));
  assert.equal(isMotionGraphic(out), true);
  assert.equal(isMotionGraphic({ ...out, graphic: { ...out.graphic, check: "fail" } }), false);
  assert.equal(isMotionGraphic({ ...out, graphic: { ...out.graphic, version: "old" } }), false);
  assert.equal(isMotionGraphic({ ...out, file: out.file.replace(/\.mp4$/, ".png") }), false);
  assert.equal(isMotionGraphic({ ...out, source: "pexels" }), false);
  assert.equal(isMotionGraphic({}), false);
  const folder = path.dirname(out.file), verdict = JSON.parse(fs.readFileSync(path.join(folder, "verdict.json"), "utf8"));
  assert.equal(verdict.ok, true); assert.ok(fs.existsSync(path.join(folder, "reply.json"))); assert.ok(fs.existsSync(path.join(folder, "project", "index.html")));
  assert.equal(f.calls.codex.length, 1); assert.equal(f.calls.renders, 1); assert.equal(f.calls.ocr, MOTION_LIMITS.frames); assert.equal(f.calls.looks.length, 1);
  assert.ok(!f.calls.logs.some((l) => / [-–—] /.test(l)), "log lines use no dashes as punctuation");
});

test("an invented number fails the static guard on every try (three by default), returns null and never renders", async () => {
  const f = fixture({ codexExec: async (prompt) => { f.calls.codex.push(prompt); return JSON.stringify({ ...SAMPLE_MOTION_REPLY, numbers: ["$50K"] }); } });
  assert.equal(await makeMotionGraphic(f.args), null);
  assert.equal(f.calls.codex.length, 3); assert.equal(f.calls.renders, 0); assert.equal(f.calls.looks.length, 0);
  assert.match(f.calls.codex[1], /Your previous graphic failed these checks: .*invented number \$50K/);
  assert.ok(f.calls.logs.some((l) => /motion graphic retry: .*invented number/.test(l)));
  assert.ok(f.calls.logs.some((l) => /motion graphic rejected: .*invented number/.test(l)));
});

test("a number the picture text reader finds on the last frame is rejected, a count up on earlier frames is allowed", async () => {
  const counting = { ...SAMPLE_MOTION_REPLY, visibleText: ["10K"], numbers: ["10K"], markup: '<div id="title">10K</div><canvas id="c" width="1080" height="1920"></canvas>' };
  const said = [{ start: 6, text: "a ten thousand dollar month" }].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
  const text = (t) => ({ ...goodOcr, lines: [{ ...goodOcr.lines[0], text: t }] });
  const run = async (finalText) => {
    let frame = 0;
    const f = fixture({ codexExec: async () => JSON.stringify(counting), ocrFrame: async () => text(++frame % MOTION_LIMITS.frames === 0 ? finalText : `${frame * 1200}`) });
    const result = await makeMotionGraphic({ ...f.args, groups: said, pick: { ...pick, line: 0 }, shot: { ...shot, line: 0, start: 6, text: said[0].text } });
    return { result, f };
  };
  const good = await run("10,000");
  assert.ok(good.result, JSON.stringify(good.f.calls.logs));
  const wrong = await run("9,000");
  assert.equal(wrong.result, null);
  assert.ok(wrong.f.calls.logs.some((l) => /the number 9,000 on screen at .*is not what he said/.test(l)));
  const none = fixture({ ocrFrame: async () => text("12") });
  assert.equal(await makeMotionGraphic(none.args), null, "digits where he said no number");
});

test("faces, text outside the safe area, unspoken words and a missing text reader are rejected", async () => {
  const cases = {
    face: { ...goodOcr, faces: [{ confidence: 0.9, box: { x: 0.4, y: 0.4, w: 0.2, h: 0.1 } }] },
    right: { ...goodOcr, lines: [{ ...goodOcr.lines[0], box: { x: 700 / 1080, y: 900 / 1920, w: 330 / 1080, h: 100 / 1920 } }] },
    caption: { ...goodOcr, lines: [{ ...goodOcr.lines[0], box: { x: 150 / 1080, y: 1300 / 1920, w: 400 / 1080, h: 100 / 1920 } }] },
    word: { ...goodOcr, lines: [{ ...goodOcr.lines[0], text: "SUNRISE" }] },
  };
  for (const [name, ocr] of Object.entries(cases)) {
    const f = fixture({ ocrFrame: async () => ocr });
    assert.equal(await makeMotionGraphic(f.args), null, name);
  }
  const missing = fixture({ ocrFrame: async () => null });
  assert.equal(await makeMotionGraphic(missing.args), null, "no reader means no graphic");
  assert.ok(missing.calls.logs.some((l) => /text reader is not available/.test(l)));
});

test("frozen or mostly still motion is rejected", async () => {
  for (const motion of [{ mean: 0.1, movingShare: 0.9 }, { mean: 2, movingShare: 0.1 }]) {
    const f = fixture({ measureGraphicMotion: async () => motion });
    assert.equal(await makeMotionGraphic(f.args), null);
    assert.ok(f.calls.logs.some((l) => /frozen|mostly still/.test(l)));
    assert.equal(f.calls.looks.length, 0, "no point asking Claude about a frozen graphic");
  }
});

test("a wrong size or short video is rejected", async () => {
  const f = fixture({ runFn: async () => ({ out: JSON.stringify({ streams: [{ width: 720, height: 1280 }], format: { duration: "1.2" } }) }) });
  assert.equal(await makeMotionGraphic(f.args), null);
  assert.ok(f.calls.logs.some((l) => /1280/.test(l)));
});

test("a Claude no sends a retry with the defect list and a no on the last try returns null", async () => {
  const no = JSON.stringify({ ...JSON.parse(goodLook), clipArt: true, defects: ["looks like clip art"] });
  const f = fixture({ claudeLook: async (prompt) => { f.calls.looks.push(prompt); return no; } });
  assert.equal(await makeMotionGraphic(f.args), null);
  assert.equal(f.calls.codex.length, 3); assert.equal(f.calls.renders, 3); assert.equal(f.calls.looks.length, 3);
  assert.ok(!/Your previous graphic failed/.test(f.calls.codex[0]));
  assert.match(f.calls.codex[1], /Your previous graphic failed these checks: .*clipArt/);
  assert.ok(f.calls.logs.some((l) => /motion graphic retry:/.test(l)) && f.calls.logs.some((l) => /motion graphic rejected:/.test(l)));
  // The second try may pass.
  let asked = 0;
  const g = fixture({ claudeLook: async () => (++asked === 1 ? no : goodLook) });
  const out = await makeMotionGraphic(g.args);
  assert.equal(out.graphic.attempts, 2);
  // A reply that is not JSON gets one fresh ask before it counts.
  let tries = 0;
  const h = fixture({ claudeLook: async () => (++tries === 1 ? "I cannot say" : goodLook) });
  assert.ok(await makeMotionGraphic(h.args)); assert.equal(tries, 2);
});

test("the flag off, Codex missing or Codex paused returns null without a Codex call", async () => {
  const off = fixture();
  for (const settings of [{}, { motionGraphics: false }]) assert.equal(await makeMotionGraphic({ ...off.args, settings }), null);
  const missing = fixture({ hasCodex: () => false }), paused = fixture({ codexPausedUntil: () => Date.now() + 60000 });
  assert.equal(await makeMotionGraphic(missing.args), null); assert.equal(await makeMotionGraphic(paused.args), null);
  for (const f of [off, missing, paused]) { assert.equal(f.calls.codex.length, 0); assert.equal(f.calls.renders, 0); }
});

test("the render and Codex failures count as attempts and the stubs for paid engines are never called", async () => {
  let n = 0;
  const f = fixture({ renderComposition: async () => { n++; throw new Error("browser missing"); } });
  assert.equal(await makeMotionGraphic(f.args), null);
  assert.equal(n, 3);
  assert.match(f.calls.codex[1], /the render failed: browser missing/);
  const g = fixture({ codexExec: async () => "not json at all" });
  assert.equal(await makeMotionGraphic(g.args), null);
});

test("numbers written as literals in the script or css are held to what was said", () => {
  const ctx = { spoken: "a ten thousand dollar month", lineText: "a ten thousand dollar month" };
  const withScript = (extra, css) => staticGuard({ ...SAMPLE_MOTION_REPLY, script: `${SAMPLE_MOTION_REPLY.script}\n${extra}`, css: css ?? SAMPLE_MOTION_REPLY.css }, { spoken: ctx.spoken, lineText: ctx.lineText });
  assert.ok(withScript('const label = "$50K";').some((p) => /invented number \$50K/.test(p)));
  assert.ok(withScript("const label = `lost ${n} of 2024`;").some((p) => /invented number 2024/.test(p)));
  assert.ok(withScript("const label = 'fifty';").some((p) => /invented number fifty/.test(p)));
  assert.ok(withScript("", `${SAMPLE_MOTION_REPLY.css}\n#title::after{content:"$50K"}`).some((p) => /invented number \$50K/.test(p)));
  const clean = (extra) => withScript(extra).filter((p) => /invented/.test(p));
  assert.deepEqual(clean('const label = "$10K"; const w = "30px"; const k = "2d"; const m = "ten thousand";'), [], "spoken numbers and units are fine");
  assert.deepEqual(staticGuard(SAMPLE_MOTION_REPLY, { spoken: "my calendar was empty", lineText: "my calendar was empty" }), []);
});

test("numbers are judged on the last frame only: it must show the spoken number and nothing unrelated, earlier frames are ignored", async () => {
  const counting = { ...SAMPLE_MOTION_REPLY, visibleText: ["10K"], numbers: ["10K"], markup: '<div id="title">10K</div><canvas id="c" width="1080" height="1920"></canvas>' };
  const said = [{ start: 6, text: "a ten thousand dollar month" }].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
  const text = (t) => ({ ...goodOcr, lines: t == null ? [] : [{ ...goodOcr.lines[0], text: t }] });
  const attempt = async (frameTexts, reply = counting) => {
    let n = 0;
    const f = fixture({ codexExec: async () => JSON.stringify(reply), ocrFrame: async () => text(frameTexts[n++ % frameTexts.length]) });
    const out = await makeMotionGraphic({ ...f.args, groups: said, pick: { ...pick, line: 0 }, shot: { ...shot, line: 0, start: 6, text: said[0].text } });
    return { out, logs: f.calls.logs.join("\n") };
  };
  assert.ok((await attempt(["0", "2,500", "5,000", "7,500", "9,000", "10K"])).out, "0 to 2,500 to 10K passes");
  assert.ok((await attempt(["10K"])).out, "a still figure that is the spoken one passes");
  const unrelated = await attempt(["2024"]);
  assert.equal(unrelated.out, null); assert.match(unrelated.logs, /the number 2024 on screen at the last frame .*not what he said/);
  assert.equal((await attempt(["0", "2,500", "5,000", "7,500", "9,000", "9,500"])).out, null, "it must land on the spoken value");
  assert.equal((await attempt(["0", "2,500", "5,000", "7,500", "9,000", null])).out, null, "and show it on the last frame");
  assert.equal((await attempt(["0", "2,500", "5,000", "7,500", "9,000", "10K 2024"])).out, null, "an unrelated number beside it on the last frame");
  // Mid animation reads are noise: they are not judged at all, only the last frame is.
  assert.ok((await attempt(["2024", "1999", "2,500", "12,000", "07", "10K"])).out, "unrelated and falling numbers on earlier frames are ignored");
  assert.ok((await attempt(["2000", "7", "5,000 2,500 07", "2,500", "9,000", "10K"])).out, "ticks read as numbers mid animation are ignored");
  assert.ok((await attempt(["10K"], { ...counting, numbers: [] })).out, "a spoken number on the last frame is fine");
  assert.equal((await attempt(["5,000"], { ...counting, numbers: [] })).out, null, "an unspoken one is not");
});

test("fonts, units, css functions and alpha are not shown numbers, but a bare shown value still is", () => {
  const ctx = { spoken: "my calendar was empty", lineText: "my calendar was empty" };
  const problems = (extra) => staticGuard({ ...SAMPLE_MOTION_REPLY, script: `${SAMPLE_MOTION_REPLY.script}\n${extra}` }, ctx).filter((p) => /invented/.test(p));
  for (const ok of [
    'ctx.font = "600 96px Inter";', 'ctx.font = "bold 80px Anton";', "ctx.font = `${size}px Anton`;", 'ctx.font = "italic 700 48px Inter";',
    'el.style.fontWeight = "600";', 'el.style.transform = "translateY(30px) scale(1.2)";', 'el.style.transition = "opacity 0.3s ease";',
    'svg.setAttribute("viewBox", "0 0 1080 1920");', 'c.setAttribute("r", "40");', 'const w = "50%";'.replace("50%", "left: 50%"),
    'const t = "rotate(45deg)";', 'const e = "cubic-bezier(0.4, 0, 0.2, 1)";', 'const h = "100vh";', 'const g = "1fr 2fr";', 'const d = "250ms";',
  ]) assert.deepEqual(problems(ok), [], ok);
  for (const bad of ['const t = "600";', 'const t = "$50K";', 'const t = "90%";', 'const t = "50% off";', 'const t = "4:40";', 'ctx.fillText("2024", 10, 10);', 'el.textContent = "600 deals";']) assert.ok(problems(bad).length > 0, bad);
  const spokenAll = { spoken: "somebody is 90% and somebody is 40% and it's 4:40", lineText: "somebody is 90% and somebody is 40% and it's 4:40" };
  const said = (extra) => staticGuard({ ...SAMPLE_MOTION_REPLY, script: `${SAMPLE_MOTION_REPLY.script}\n${extra}` }, spokenAll).filter((p) => /invented/.test(p));
  assert.deepEqual(said('const a = "90%", b = "40%", c = "4:40";'), [], "spoken percentages and a spoken clock time are fine");
  assert.equal(said('const c = "4:41";').length, 1);
});

test("a clock time is one number, and two spoken numbers may count up side by side", async () => {
  assert.ok(spokenNumbers("it's 4:40").has(280));
  assert.equal(inventedNumbers(["4:40"], "it's 4:40").length, 0);
  assert.equal(inventedNumbers(["4:41"], "it's 4:40").length, 1);
  const base = { ...SAMPLE_MOTION_REPLY };
  const bars = { ...base, visibleText: ["90%", "40%"], numbers: ["90%", "40%"], markup: '<div id="title">90% 40%</div><canvas id="c" width="1080" height="1920"></canvas>' };
  const spokenLine = [{ start: 6, text: "one is 90% and one is 40% now" }].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
  const text = (t) => ({ ...goodOcr, lines: t.map((x, i) => ({ ...goodOcr.lines[0], text: x, box: { ...goodOcr.lines[0].box, y: (250 + i * 200) / 1920 } })) });
  const attempt = async (frames, reply = bars) => {
    let n = 0;
    const f = fixture({ codexExec: async () => JSON.stringify(reply), ocrFrame: async () => text(frames[n++ % frames.length]) });
    return makeMotionGraphic({ ...f.args, groups: spokenLine, pick: { ...pick, line: 0 }, shot: { ...shot, line: 0, start: 6, text: spokenLine[0].text } });
  };
  assert.ok(await attempt([["0%", "0%"], ["30%", "10%"], ["50%", "20%"], ["70%", "30%"], ["85%", "35%"], ["90%", "40%"]]), "two lanes rising to 90 and 40");
  assert.equal(await attempt([["0%", "0%"], ["30%", "10%"], ["50%", "20%"], ["70%", "30%"], ["85%", "35%"], ["90%"]]), null, "the last frame must show both");
  assert.ok(await attempt([["0%", "0%"], ["90%", "40%"], ["50%", "20%"], ["70%", "30%", "16%"], ["85%", "35%"], ["90%", "40%"]]), "earlier frames are not judged");
  assert.equal(await attempt([["0%", "0%"], ["30%", "10%"], ["50%", "20%"], ["70%", "30%"], ["85%", "35%"], ["90%", "40%", "16%"]]), null, "an unrelated third number on the last frame");
});

test("a row of box outlines read as repeated single digits is not a number on screen", async () => {
  const f = fixture({ ocrFrame: async () => ({ ...goodOcr, lines: [...goodOcr.lines, { ...goodOcr.lines[0], text: "7 7 7", box: { x: 0.2, y: 0.208, w: 0.4, h: 0.055 } }, { ...goodOcr.lines[0], text: "1", confidence: 0.5, box: { x: 0.2, y: 0.3, w: 0.02, h: 0.03 } }] }) });
  assert.ok(await makeMotionGraphic(f.args));
  const real = fixture({ ocrFrame: async () => ({ ...goodOcr, lines: [...goodOcr.lines, { ...goodOcr.lines[0], text: "7", confidence: 1, box: { x: 0.2, y: 0.3, w: 0.2, h: 0.1 } }] }) });
  assert.equal(await makeMotionGraphic(real.args), null, "a confident, real 7 still fails");
});

test("every attempt keeps its reply and its problems, even when the static guard stops it", async () => {
  const f = fixture({ codexExec: async () => JSON.stringify({ ...SAMPLE_MOTION_REPLY, numbers: ["$50K"] }) });
  assert.equal(await makeMotionGraphic(f.args), null);
  const folder = path.join(f.dir, "motion-1-6");
  for (const n of [1, 2]) {
    const keep = path.join(folder, `attempt-${n}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(keep, "reply.json"), "utf8")).numbers[0], "$50K");
    const outcome = JSON.parse(fs.readFileSync(path.join(keep, "outcome.json"), "utf8"));
    assert.equal(outcome.stage, "guard"); assert.match(outcome.defects.join(" "), /invented number \$50K/);
    assert.ok(fs.existsSync(path.join(keep, "raw.txt")));
  }
  const g = fixture();
  const out = await makeMotionGraphic(g.args);
  const keep = path.join(path.dirname(out.file), "attempt-1");
  assert.equal(JSON.parse(fs.readFileSync(path.join(keep, "outcome.json"), "utf8")).stage, "pass");
  assert.ok(fs.existsSync(path.join(keep, "graphic.mp4")) && fs.existsSync(path.join(keep, "verdict.json")));
});

test("the graphic prompt is bold and literal and asks for high reasoning effort", async () => {
  const p = motionGraphicPrompt({ pick, shot, spoken: "x", lineText: "x", duration: 2 });
  for (const s of ["140 px", "70 percent", "sound off", "no long holds", "calendar month grid", "clock face", "progress bars", "scoreboard", "funnel", "checklist", "counting up"]) assert.ok(p.toLowerCase().includes(s.toLowerCase()), s);
  const f = fixture({ codexExec: async (prompt, options) => { f.calls.options = options; return JSON.stringify(SAMPLE_MOTION_REPLY); } });
  await makeMotionGraphic(f.args);
  assert.equal(f.calls.options.effort, "high");
});

test("picture text scraps next to real words are not unspoken words, a real unspoken word still is", async () => {
  const allowed = new Set(["family", "fourth", "calendar", "celebrate"]);
  for (const w of ["familyi", "tfamilyi", "tt", "tr", "ll", "xx", "fuurth", "fam", "calen", "cele", "family", "calendars"]) assert.ok(ocrWordOk(w, allowed), w);
  for (const w of ["mortgage", "money", "garage", "bank"]) assert.ok(!ocrWordOk(w, allowed), w);
  const text = (...lines) => ({ ...goodOcr, lines: lines.map((x, i) => ({ ...goodOcr.lines[0], text: x, box: { ...goodOcr.lines[0].box, y: (250 + i * 200) / 1920 } })) });
  const scraps = fixture({ ocrFrame: async () => text("CALENDAR", "tt", "calendari") });
  assert.ok(await makeMotionGraphic(scraps.args), "scraps pass");
  const real = fixture({ ocrFrame: async () => text("CALENDAR", "mortgage") });
  assert.equal(await makeMotionGraphic(real.args), null, "a real unspoken word fails");
});

test("digit fragments of a declared number are not extra numbers, a different number still fails", async () => {
  const spokenLine = [{ start: 6, text: "I'm four calls short and it's 4:40" }].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
  const reply = { ...SAMPLE_MOTION_REPLY, visibleText: ["4:40"], numbers: ["4:40"], markup: '<div id="title">4:40</div><canvas id="c" width="1080" height="1920"></canvas>' };
  const text = (t) => ({ ...goodOcr, lines: t.map((x, i) => ({ ...goodOcr.lines[0], text: x, box: { ...goodOcr.lines[0].box, y: (250 + i * 200) / 1920 } })) });
  const attempt = async (frames) => {
    let n = 0;
    const f = fixture({ codexExec: async () => JSON.stringify(reply), ocrFrame: async () => text(frames[n++ % frames.length]) });
    return makeMotionGraphic({ ...f.args, groups: spokenLine, pick: { ...pick, line: 0 }, shot: { ...shot, line: 0, start: 6, text: spokenLine[0].text } });
  };
  assert.ok(await attempt([["4:40", "4", "0", "40", "$4"]]), "fragments of 4:40 in the same frame");
  assert.equal(await attempt([["4:40", "5:30"]]), null, "a different number");
  assert.equal(await attempt([["4", "0", "40"]]), null, "the fragments alone are not the spoken number on the last frame");
});

test("the look check has hard gates and a 1 to 10 ship score of 7, and polish notes alone do not fail", async () => {
  const look = (over) => JSON.stringify({ ...JSON.parse(goodLook), ...over });
  const run = async (over) => { const f = fixture({ claudeLook: async (p) => { f.calls.looks.push(p); return look(over); } }); return { out: await makeMotionGraphic(f.args), f }; };
  const ok = await run({ score: 7, polish: ["the ticks are thin", "the card is a little tight"] });
  assert.ok(ok.out, "score 7 with notes ships");
  const verdict = JSON.parse(fs.readFileSync(path.join(ok.f.dir, "motion-1-6", "verdict.json"), "utf8"));
  assert.equal(verdict.score, 7);
  assert.deepEqual(verdict.notes, ["the ticks are thin", "the card is a little tight"]);
  const low = await run({ score: 6, polish: ["hands overlap"] });
  assert.equal(low.out, null);
  assert.match(low.f.calls.codex[1], /scores it 6 of 10.*hands overlap/);
  assert.equal((await run({ score: undefined })).out, null, "no score fails");
  for (const gate of [{ literal: false }, { people: true }, { fakeUI: true }, { inventedNumbers: true }, { clipArt: true }, { childish: true }, { offBrand: true }, { legible: false }, { moving: false }, { insideSafeArea: false }]) assert.equal((await run({ score: 10, ...gate })).out, null, JSON.stringify(gate));
  const prompt = (await run({ score: 9 })).f.calls.looks[0];
  assert.match(prompt, /top motion designer/);
  assert.match(prompt, /close to a limit but not past it is inside/);
});

test("drawn shapes that the text reader turns into foreign letters are not judged as text outside the safe area", async () => {
  const wide = (text) => fixture({ ocrFrame: async () => ({ ...goodOcr, lines: [...goodOcr.lines, { ...goodOcr.lines[0], text, box: { x: 20 / 1080, y: 300 / 1920, w: 300 / 1080, h: 100 / 1920 } }] }) });
  const fw = wide("ПІШІ"); const outFw = await makeMotionGraphic(fw.args); assert.ok(outFw, fw.calls.logs.join(" | "));
  assert.equal(await makeMotionGraphic(wide("CALENDAR").args), null, "real text outside the safe area still fails");
});

test("ordinals are spoken numbers: fourth allows 4 and 4th", () => {
  assert.ok(spokenNumbers("on the fourth call").has(4));
  assert.ok(spokenNumbers("my 26th day").has(26));
  assert.ok(spokenNumbers("the twenty first").has(21) && spokenNumbers("the twentieth").has(20) && spokenNumbers("1st 2nd 3rd").has(3));
  assert.equal(inventedNumbers(["4", "4th", "FOURTH"], "that was the fourth time").length, 0);
  assert.equal(inventedNumbers(["5"], "that was the fourth time").length, 1);
});

test("a ring of ticks read as letters is not an unspoken word, and a spoken 4 next to 4:40 stays a real number", async () => {
  const allowed = new Set(["calls", "short"]);
  for (const w of ["ooc", "oooo", "lol"]) assert.ok(ocrWordOk(w, allowed), w);
  assert.ok(!ocrWordOk("cool", allowed), "a real word of those letters is not let through");
  const spokenLine = [{ start: 6, text: "four calls short and it's 4:40" }].map((g) => ({ ...g, words: g.text.split(" ").map((text, i) => ({ text, start: g.start + i * 0.4, end: g.start + i * 0.4 + 0.4 })) }));
  const reply = { ...SAMPLE_MOTION_REPLY, visibleText: ["4", "CALLS", "SHORT", "4:40"], numbers: ["4", "4:40"], markup: '<div id="title">4 CALLS SHORT</div><div>4:40</div><canvas id="c" width="1080" height="1920"></canvas>' };
  const text = (t) => ({ ...goodOcr, lines: t.map((x, i) => ({ ...goodOcr.lines[0], text: x, box: { ...goodOcr.lines[0].box, y: (250 + i * 200) / 1920 } })) });
  const attempt = async (frames) => {
    let n = 0;
    const f = fixture({ codexExec: async () => JSON.stringify(reply), ocrFrame: async () => text(frames[n++ % frames.length]) });
    return makeMotionGraphic({ ...f.args, groups: spokenLine, pick: { ...pick, line: 0 }, shot: { ...shot, line: 0, start: 6, text: spokenLine[0].text } });
  };
  const noisy = ["4 CALLS SHORT", "2000", "07", "7", "OOOO"];
  assert.ok(await attempt([noisy, noisy, noisy, noisy, noisy, ["4 CALLS SHORT", "4:40", "OOC", "40", "0"]]), "mid frame noise and last frame fragments");
  assert.equal(await attempt([noisy, noisy, noisy, noisy, noisy, ["4 CALLS SHORT", "OOC"]]), null, "4:40 missing on the last frame");
});

test("broll.motionTries sets how many Codex tries a graphic gets", async () => {
  const f = fixture({ codexExec: async (prompt) => { f.calls.codex.push(prompt); return JSON.stringify({ ...SAMPLE_MOTION_REPLY, numbers: ["$50K"] }); } });
  assert.equal(await makeMotionGraphic({ ...f.args, settings: { ...f.args.settings, motionTries: 1 } }), null);
  assert.equal(f.calls.codex.length, 1);
});

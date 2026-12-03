// Task 2: the pro picker asks for whole thoughts and refills what the plain-rules check (card-sense.mjs,
// card-check.mjs) drops. See ~/Reels/research/2026-12-02-card-sense/PLAN.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeProGraphics, proPrompt, refillPrompt, groundCard } from "../src/pro.mjs";
import { replanProCards } from "../src/pipeline.mjs";
import { checkPlanCards } from "../src/card-check.mjs";

const wordsAt = (text, start = 3, step = 0.3) => text.split(" ").map((text, i) => ({ text, start: +(start + i * step).toFixed(3), end: +(start + i * step + 0.25).toFixed(3) }));
const temp = (t) => { const root = fs.mkdtempSync(path.join(os.tmpdir(), "pro-card-sense-")); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; };
const faceStub = async (_video, times) => ({ frames: times.map((t) => ({ t, faces: [{ x: 0.3, y: 0.62, w: 0.2, h: 0.1 }] })) });

test("proPrompt asks for complete thoughts and no longer asks for 1-6 word slots", () => {
  const prompt = proPrompt(wordsAt("Hi there."), { duration: 20 });
  assert.equal(/usually 1-6 words/.test(prompt), false);
  assert.match(prompt, /Every card must make sense to someone watching with the sound off/);
  assert.match(prompt, /Greg wants 3 to 4 cards per 30 seconds/);
  assert.match(prompt, /only points or teases/);
  // S6: a span must carry its own subject (no dangling it/they/that/"the second one") and never drop a clause's
  // own opening word (There's, It's, Which is, That's).
  assert.match(prompt, /A card must carry its own subject/);
  assert.match(prompt, /Never drop the first words of a clause \(There's, It's, Which is, That's\)/);
});

test("makeProGraphics drops or repairs bad direction picks with an injected ask", async (t) => {
  // "crazy," (word role, followed by a comma) fails the plain rules and is dropped before budgeting; the stat
  // next to it has nothing wrong with it and survives.
  const words = wordsAt("That part felt totally crazy, honestly. I booked 150 appointments for them.");
  const workDir = temp(t);
  const direction = [{ type: "weight-emphasis", word: { from: 4, to: 4 } }, { type: "stat", valueRange: { from: 8, to: 8 }, labelRange: { from: 9, to: 9 } }];
  const overlays = await makeProGraphics({
    workDir, words, duration: 30, refill: false, available: () => true,
    ask: async () => JSON.stringify({ overlays: direction }),
  });
  assert.equal(overlays.length, 1, JSON.stringify(overlays));
  assert.equal(overlays[0].type, "stat", JSON.stringify(overlays));
});

// S1 (independent check of Task 3): the FIRST round's own sense-and-review step (senseReview, about line 389)
// had no try unlike the refill round below it — a throw from `review` (the cold reader) there escaped
// makeProGraphics and would have broken the whole edit, with nothing to fall back to.
test("S1: a review that throws on the first call keeps whatever the plain rules already passed", async (t) => {
  const words = wordsAt("That part felt totally crazy, honestly. I booked 150 appointments for them.");
  const workDir = temp(t);
  const direction = [{ type: "weight-emphasis", word: { from: 4, to: 4 } }, { type: "stat", valueRange: { from: 8, to: 8 }, labelRange: { from: 9, to: 9 } }];
  const overlays = await makeProGraphics({
    workDir, words, duration: 30, refill: false, available: () => true,
    ask: async () => JSON.stringify({ overlays: direction }),
    review: async () => { throw new Error("review blew up on the first round"); },
  });
  // "crazy," still failed the plain rules (senseCards ran fine); the stat, which the plain rules already kept,
  // stands even though the reader never got a chance to run on it.
  assert.equal(overlays.length, 1, JSON.stringify(overlays));
  assert.equal(overlays[0].type, "stat", JSON.stringify(overlays));
});

test("a bare reel asks once more with the rejected list", async (t) => {
  const words = wordsAt("That part felt totally crazy, honestly. I booked 150 appointments for them.");
  const workDir = temp(t);
  const direction = [{ type: "weight-emphasis", word: { from: 4, to: 4 } }, { type: "stat", valueRange: { from: 8, to: 8 }, labelRange: { from: 9, to: 9 } }];
  const prompts = [];
  let asked = 0;
  const overlays = await makeProGraphics({
    workDir, words, duration: 30, available: () => true,
    ask: async (prompt) => { asked++; prompts.push(prompt); return JSON.stringify({ overlays: direction }); },
  });
  // One real card survives (the stat); that is below the 3-per-30s target, so a second ask was made.
  assert.equal(asked, 2, JSON.stringify(prompts));
  assert.match(prompts[1], /Your first answer lost these cards/);
  assert.ok(overlays.length >= 1, JSON.stringify(overlays));
});

test("P: a throw from review during the refill never escapes makeProGraphics — the already-accepted cards stand", async (t) => {
  const words = wordsAt("That part felt totally crazy, honestly. I booked 150 appointments for them.");
  const workDir = temp(t);
  const direction = [{ type: "weight-emphasis", word: { from: 4, to: 4 } }, { type: "stat", valueRange: { from: 8, to: 8 }, labelRange: { from: 9, to: 9 } }];
  let calls = 0;
  const overlays = await makeProGraphics({
    workDir, words, duration: 30, available: () => true,
    ask: async () => JSON.stringify({ overlays: direction }),
    // The first round's own sense check/review must still run fine; only the refill round's call throws.
    review: async (cards) => { calls++; if (calls > 1) throw new Error("review blew up"); return { cards, report: [] }; },
  });
  assert.ok(calls >= 2, "the refill path reached review before throwing");
  assert.deepEqual(overlays.map((o) => o.type), ["stat"], "the first round's accepted card stands, nothing crashed");
});

test("review is called and its cards are used", async (t) => {
  const words = wordsAt("I booked 150 appointments for them this month.");
  const workDir = temp(t);
  const direction = [{ type: "stat", valueRange: { from: 2, to: 2 }, labelRange: { from: 3, to: 3 } }];
  let reviewed = 0;
  const overlays = await makeProGraphics({
    workDir, words, duration: 30, refill: false, available: () => true,
    ask: async () => JSON.stringify({ overlays: direction }),
    review: async (cards) => { reviewed++; return { cards: cards.filter((c) => c.type !== "stat"), report: [{ id: "x", status: "dropped" }] }; },
  });
  assert.equal(reviewed, 1);
  assert.deepEqual(overlays, []);
});

test("refillPrompt tells the model what it lost and what moments are taken", () => {
  const words = wordsAt("He booked a call and closed the deal fast.");
  const prompt = refillPrompt(words, { duration: 20, rejected: [{ from: 1, to: 2, type: "weight-emphasis", reason: "too short" }], kept: [{ from: 4, to: 5 }] });
  assert.match(prompt, /Your first answer lost these cards/);
  assert.match(prompt, /1-2 weight-emphasis: too short/);
  assert.match(prompt, /These moments already have a card \(do not use them again\): 4-5/);
  assert.match(prompt, /Suggest 4 to 8 more candidate cards/);
});

function proPlan(workDir, words, overrides = {}) {
  return {
    name: "reel", canvas: { width: 1080, height: 1920 }, preset: "pingel-pro",
    video: { src: "footage.mp4", width: 1080, height: 1920, duration: 40, fps: 30, hasAudio: false },
    style: { captions: {}, render: { fps: 30 } },
    words, captions: [], audio: { tracks: [] },
    ...overrides,
  };
}

test("replanProCards returns cards without changing replanMaster's rule", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );

  // Full mode (no existing cards): asks fresh and places whatever the direction grounds to.
  const bareReply = JSON.stringify({ overlays: [{ type: "stat", valueRange: { from: 25, to: 25 }, labelRange: { from: 26, to: 26 } }] });
  const full = await replanProCards(workDir, proPlan(workDir, words), {
    mode: "full", available: () => true, ask: async () => bareReply, detectFaces: faceStub,
  });
  assert.ok(full.proGraphics.length >= 1, JSON.stringify(full));
  assert.deepEqual(full.report, []);

  // Refill mode: a plan that already clears the target (duration 40s -> target 4) is returned unchanged, with no
  // ask at all — report rows come straight from the final check, no "added" rows.
  const good1 = { ...groundCard({ rule: { from: 0, to: 8 } }, "rule", words), id: "pro-0", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  const good2 = { ...groundCard({ rule: { from: 9, to: 15 } }, "rule", words), id: "pro-1", place: { slot: "torso", x: 10, y: 900, w: 100, h: 100 } };
  let asked = 0;
  const plenty = proPlan(workDir, words, { video: { src: "footage.mp4", width: 1080, height: 1920, duration: 8, fps: 30 }, proGraphics: [good1, good2] });
  const refillSkip = await replanProCards(workDir, plenty, {
    mode: "refill", available: () => { asked++; return true; }, ask: async () => { throw new Error("should not ask"); }, detectFaces: faceStub,
  });
  assert.equal(asked, 0, "a plan already at target never calls available()/ask");
  assert.equal(refillSkip.proGraphics.length, 2);
  assert.ok(refillSkip.report.every((r) => r.status !== "added"));

  // Refill mode: short of target, keeps the existing card's place exactly, and only adds new cards elsewhere.
  const short = proPlan(workDir, words, { proGraphics: [good1] });
  const refillReply = JSON.stringify({ overlays: [{ type: "stat", valueRange: { from: 25, to: 25 }, labelRange: { from: 26, to: 26 } }] });
  const refilled = await replanProCards(workDir, short, {
    mode: "refill", available: () => true, ask: async () => refillReply, detectFaces: faceStub,
  });
  const keptBack = refilled.proGraphics.find((c) => c.id === "pro-0");
  assert.deepEqual(keptBack?.place, good1.place, "the kept card's placement must not change");
  assert.ok(refilled.proGraphics.length > 1, JSON.stringify(refilled));
  assert.ok(refilled.report.some((r) => r.status === "added"), JSON.stringify(refilled.report));
});

test("Q: a full-mode replan whose ask returns text that is not JSON leaves card-floor blocking", async (t) => {
  const workDir = temp(t);
  const words = wordsAt("He booked a call and closed the deal fast. Then he followed up the very next morning.", 5);
  const result = await replanProCards(workDir, proPlan(workDir, words), {
    mode: "full", available: () => true, ask: async () => "Sorry, I can't help with that.", detectFaces: faceStub,
  });
  assert.equal(result.asked, true, "the model was asked");
  assert.equal(result.answered, false, "a reply with no JSON in it is not an answer, so card-floor would still block");
});

// Task 3, item A: refill mode hands every kept card to a reader too, not only the fresh candidates.
test("replanProCards' refill mode reads the kept cards with a reader and refills what it drops", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );
  const good1 = { ...groundCard({ rule: { from: 0, to: 8 } }, "rule", words), id: "pro-0", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  const good2 = { ...groundCard({ rule: { from: 9, to: 16 } }, "rule", words), id: "pro-1", place: { slot: "torso", x: 10, y: 900, w: 100, h: 100 } };
  const plan = proPlan(workDir, words, { proGraphics: [good1, good2] }); // duration 40 -> target 4, so this is short either way

  // makeProGraphics/replanProCards reuse the same `review` for the refill's own fresh candidates too, so this
  // records every call rather than the last one.
  const reviewCalls = [];
  const review = async (cards) => {
    reviewCalls.push(cards);
    return {
      cards: cards.filter((c) => c.id !== "pro-1"),
      report: cards.map((c) => c.id === "pro-1"
        ? { id: c.id, type: c.type, shown: "x", verdict: "dropped", why: "says nothing alone" }
        : { id: c.id, type: c.type, shown: "x", verdict: "kept", why: "fine" }),
    };
  };
  const prompts = [];
  const refillReply = JSON.stringify({ overlays: [{ type: "stat", valueRange: { from: 25, to: 25 }, labelRange: { from: 26, to: 26 } }] });
  const result = await replanProCards(workDir, plan, {
    mode: "refill", available: () => true, detectFaces: faceStub, review,
    ask: async (prompt) => { prompts.push(prompt); return refillReply; },
  });

  const keptCardsCall = reviewCalls.find((cards) => cards.some((c) => c.id === "pro-1"));
  assert.equal(keptCardsCall?.length, 2, "both kept cards are handed to the reader, not only new candidates");
  assert.ok(!result.proGraphics.some((c) => c.id === "pro-1"), "the card the reader dropped is gone");
  assert.ok(result.proGraphics.some((c) => c.id === "pro-0"), "the card the reader kept stays");
  assert.equal(result.report.find((r) => r.id === "pro-1")?.status, "dropped");
  assert.match(prompts[0], /9-16 rule: says nothing alone/, "the refill ask is told what the reader lost, not only what the plain check lost");
});

// Task 4: a reel the refill cannot fill gets one fresh pick of cards. See
// ~/Reels/research/2026-12-02-card-sense/PLAN.md and the coordinator's Task 4 brief: on real scheduled reels the
// refill's own budget/placement step (which, in refill mode, may never move or bump a kept card) ate the model's
// candidates down to 0 or 1 placed, even though they all passed the sense check. A full pick starts clean and
// can place anywhere.
test("Task 4: nothing kept at all skips the refill ask and goes straight to a full pick", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );
  // A single word ("a") fails the plain rules outright (R4: a lone word that says nothing alone) and is dropped
  // by checkPlanCards before the refill ever runs, leaving checkedKept empty.
  const bad = { ...groundCard({ rule: { from: 2, to: 2 } }, "rule", words), id: "pro-bad", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  const plan = proPlan(workDir, words, { video: { src: "footage.mp4", width: 1080, height: 1920, duration: 20, fps: 30 }, proGraphics: [bad] });
  // Two different types/families (not two "rule" cards): budgetProOverlays's "one type per reel" and "no two of
  // the same family in a row" rules would otherwise eat the second candidate regardless of the fallback.
  const fullDirection = JSON.stringify({ overlays: [{ type: "rule", rule: { from: 0, to: 8 } }, { type: "stat", valueRange: { from: 25, to: 25 }, labelRange: { from: 26, to: 26 } }] });
  let refillAsked = 0, fullAsked = 0;
  const ask = async (prompt) => {
    if (prompt.includes("Your first answer lost these cards")) { refillAsked++; return JSON.stringify({ overlays: [] }); }
    fullAsked++; return fullDirection;
  };
  const result = await replanProCards(workDir, plan, { mode: "refill", available: () => true, ask, detectFaces: faceStub });
  assert.equal(refillAsked, 0, "nothing survived to refill around, so the refill ask never ran");
  assert.ok(fullAsked >= 1, "a full pick was asked instead");
  const nonMark = result.proGraphics.filter((c) => c.type !== "wordMark");
  assert.ok(nonMark.length >= 2, JSON.stringify(result));
  assert.ok(result.report.some((r) => r.id === "pro-bad" && r.status === "replaced"), JSON.stringify(result.report));
  assert.ok(nonMark.every((c) => c.id !== "pro-bad"), "the old, failed card is gone");
});

test("Task 4: refill under the floor falls back to a fuller full pick", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );
  const good1 = { ...groundCard({ rule: { from: 0, to: 8 } }, "rule", words), id: "pro-0", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  const plan = proPlan(workDir, words, { video: { src: "footage.mp4", width: 1080, height: 1920, duration: 20, fps: 30 }, proGraphics: [good1] });
  const fullDirection = JSON.stringify({ overlays: [{ type: "rule", rule: { from: 0, to: 8 } }, { type: "stat", valueRange: { from: 25, to: 25 }, labelRange: { from: 26, to: 26 } }] });
  let refillAsked = 0, fullAsked = 0;
  const ask = async (prompt) => {
    if (prompt.includes("Your first answer lost these cards")) { refillAsked++; return JSON.stringify({ overlays: [] }); }
    fullAsked++; return fullDirection;
  };
  const result = await replanProCards(workDir, plan, { mode: "refill", available: () => true, ask, detectFaces: faceStub });
  assert.ok(refillAsked >= 1, "the refill was attempted first");
  assert.ok(fullAsked >= 1, "a fresh pick was attempted as a fallback, since the refill left the reel under the floor");
  const nonMark = result.proGraphics.filter((c) => c.type !== "wordMark");
  assert.ok(nonMark.length >= 2, JSON.stringify(result));
  assert.ok(result.report.some((r) => r.id === "pro-0" && r.status === "replaced"), JSON.stringify(result.report));
});

test("Task 4: refill under the floor keeps the refill when the fresh pick is no better", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );
  const good1 = { ...groundCard({ rule: { from: 0, to: 8 } }, "rule", words), id: "pro-0", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  const plan = proPlan(workDir, words, { video: { src: "footage.mp4", width: 1080, height: 1920, duration: 10, fps: 30 }, proGraphics: [good1] });
  // Both the refill ask and the fallback full pick's ask come back with nothing usable.
  const ask = async () => JSON.stringify({ overlays: [] });
  const result = await replanProCards(workDir, plan, { mode: "refill", available: () => true, ask, detectFaces: faceStub });
  const nonMark = result.proGraphics.filter((c) => c.type !== "wordMark");
  assert.equal(nonMark.length, 1, JSON.stringify(result));
  assert.ok(result.proGraphics.some((c) => c.id === "pro-0"), "the original kept card is still there, not replaced by a worse fresh pick");
});

test("Task 4: refill at or over the floor never asks a second time for a fresh pick", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );
  const good1 = { ...groundCard({ rule: { from: 0, to: 8 } }, "rule", words), id: "pro-0", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  // duration 40 (the proPlan default) -> target 4, so this is short and the refill ask runs once.
  const plan = proPlan(workDir, words, { proGraphics: [good1] });
  const refillReply = JSON.stringify({ overlays: [{ type: "stat", valueRange: { from: 25, to: 25 }, labelRange: { from: 26, to: 26 } }] });
  let askCount = 0;
  const result = await replanProCards(workDir, plan, {
    mode: "refill", available: () => true, detectFaces: faceStub, ask: async () => { askCount++; return refillReply; },
  });
  const nonMark = result.proGraphics.filter((c) => c.type !== "wordMark");
  assert.ok(nonMark.length >= 2, JSON.stringify(result));
  assert.equal(askCount, 1, "the refill reached the floor on its own, so no fallback full pick was ever asked");
});

test("Task 4: a throwing fresh pick keeps the refill result", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );
  const good1 = { ...groundCard({ rule: { from: 0, to: 8 } }, "rule", words), id: "pro-0", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  const plan = proPlan(workDir, words, { video: { src: "footage.mp4", width: 1080, height: 1920, duration: 10, fps: 30 }, proGraphics: [good1] });
  const ask = async (prompt) => {
    if (prompt.includes("Your first answer lost these cards")) return JSON.stringify({ overlays: [] });
    throw new Error("fresh pick exploded");
  };
  const result = await replanProCards(workDir, plan, { mode: "refill", available: () => true, ask, detectFaces: faceStub });
  const nonMark = result.proGraphics.filter((c) => c.type !== "wordMark");
  assert.equal(nonMark.length, 1, JSON.stringify(result));
  assert.ok(result.proGraphics.some((c) => c.id === "pro-0"));
});

test("a card check that throws inside the refill keeps the plan's cards and the refill goes on", async (t) => {
  const workDir = temp(t);
  const words = wordsAt(
    "He booked a call and closed the deal fast. Then he followed up the very next morning. That part felt totally crazy here. I booked 150 appointments for them this month.",
    5,
  );
  const good1 = { ...groundCard({ rule: { from: 0, to: 8 } }, "rule", words), id: "pro-0", place: { slot: "upper", x: 10, y: 10, w: 100, h: 100 } };
  const lone = { ...groundCard({ word: { from: 2, to: 2 } }, "weight-emphasis", words), id: "pro-1" }; // dropped by the plain rules
  const plan = proPlan(workDir, words, { video: { src: "footage.mp4", width: 1080, height: 1920, duration: 10, fps: 30 }, proGraphics: [good1, lone] });
  plan.audio = { tracks: [null] }; // with a card dropped, the sound-cue rebuild in checkPlanCards throws on this
  assert.throws(() => checkPlanCards(plan));
  const ask = async () => JSON.stringify({ overlays: [] });
  const result = await replanProCards(workDir, plan, { mode: "refill", available: () => true, ask, detectFaces: faceStub });
  assert.ok(result.proGraphics.some((c) => c.id === "pro-0"), JSON.stringify(result));
});

test("Task 4: a plan with no existing cards (full mode) is unaffected by the fallback", async (t) => {
  const workDir = temp(t);
  const words = wordsAt("He booked a call and closed the deal fast. Then he followed up the very next morning.", 5);
  const result = await replanProCards(workDir, proPlan(workDir, words), {
    mode: "full", available: () => true, ask: async () => JSON.stringify({ overlays: [{ type: "rule", rule: { from: 0, to: 8 } }] }), detectFaces: faceStub,
  });
  assert.deepEqual(result.report, [], "full mode's own report stays empty, as before");
});

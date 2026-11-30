import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { buildPrompt, parseReply, formatCaptionFile, formatPostText, cleanCaption, voiceFile, findAsks, oneAsk, hashtagArm } from "../scripts/write-caption.mjs";

test("the caption prompt carries the voice, the hook, the transcript and the CTA rule", () => {
  const none = buildPrompt({ transcript: "Own it first.", hook: "The 10 minutes after a bad number", voice: "Raw accountability.", cta: "" });
  assert.match(none, /No call to action of any kind/);
  assert.match(none, /Raw accountability\./);
  assert.match(none, /Hook in the reel: The 10 minutes after a bad number/);
  assert.match(none, /Own it first\./);
  assert.match(none, /never present those words as the speaker's own/);
  const withCta = buildPrompt({ transcript: "x", hook: "", voice: "v", cta: "Comment GHOST" });
  assert.match(withCta, /offer built around this call to action: Comment GHOST/);
  assert.match(withCta, /never as a bare instruction/);
  assert.doesNotMatch(withCta, /No call to action/);
});

test("parseReply finds the JSON, caps hashtags at 3 and adds missing #", () => {
  const j = parseReply('Sure:\n{"caption":"Line one\\nLine two","hashtags":["leadership","#salesteam","#a","#b"],"hooks":[{"text":"A"},{"text":"B"},{"text":"C"},{"text":"D"}],"trend":"t"}');
  assert.deepEqual(j.hashtags, ["#leadership", "#salesteam", "#a"]);
  assert.equal(j.hooks.length, 3);
  assert.throws(() => parseReply("no json here"));
  assert.throws(() => parseReply('{"caption":"x"}'));
});

test("post notes.txt (work folder) keeps the caption, hashtags and hook options in the hand-written format", () => {
  const txt = formatCaptionFile({ caption: "One.\nTwo.", hashtags: ["#a", "#b", "#c"], hooks: [{ text: "Hook one", pattern: "the hook in the reel" }, { text: "Hook two", pattern: "contrarian", example: "@x, 2.4M views, 153x" }], trend: "Contrarian wins." }, { title: "Hook one", cta: "", date: "2026-10-21" });
  assert.match(txt, /^HOOK ONE\n/);
  assert.match(txt, /CAPTION\nOne\.\nTwo\./);
  assert.match(txt, /HASHTAGS\n#a #b #c/);
  assert.match(txt, /2\. Hook two\n {3}\(contrarian; @x, 2\.4M views, 153x\)/);
  assert.match(txt, /NO CTA\.\n$/);
});

test("Greg's voice for his brand preset, a neutral one otherwise, REEL_CAPTION_VOICE wins", () => {
  assert.match(voiceFile({ style: { name: "pingel-brand" } }, {}), /voice\/greg\.md$/);
  assert.match(voiceFile({ style: { name: "my-brand" } }, {}), /voice\/default\.md$/);
  const own = new URL("../voice/default.md", import.meta.url).pathname;
  assert.equal(voiceFile({ style: { name: "pingel-brand" } }, { REEL_CAPTION_VOICE: own }), own);
});

test("the caption is written from the transcript, in the speaker's language, with plain punctuation", () => {
  const p = buildPrompt({ transcript: "Ihr müsst täglich investieren.", hook: "90% der Paare", voice: "v", cta: "" });
  assert.match(p, /Write the caption from the transcript alone/);
  assert.match(p, /the reel's main point first, then its key points in the order the speaker makes them/);
  assert.match(p, /in the language the speaker speaks/);
  assert.match(p, /address the viewer the way they do/);
  assert.match(p, /No dashes of any kind/);
  assert.match(p, /They shape the hook options only/);
});

test("caption.txt is the post as it goes up: caption lines, a blank line, the hashtags, nothing else", () => {
  assert.equal(formatPostText({ caption: "Own it first.\n\nDo the reps.", hashtags: ["#a", "#b", "#c"], hooks: [{ text: "x" }] }), "Own it first.\nDo the reps.\n\n#a #b #c\n");
  assert.equal(formatPostText({ caption: "Only this.", hashtags: [] }), "Only this.\n");
});

test("cleanCaption: no dashes, semicolons or ellipses for anyone; hyphenated words stay", () => {
  assert.equal(cleanCaption("Ihr müsst täglich in sie investieren \u2013 wie bei eurem Auto."), "Ihr müsst täglich in sie investieren, wie bei eurem Auto.");
  assert.equal(cleanCaption("Own it first\u2014nobody is coming.\nThe 9-to-5 is a choice - not a sentence."), "Own it first, nobody is coming.\nThe 9-to-5 is a choice, not a sentence.");
  assert.equal(cleanCaption("Wait\u2026 what?\nDo the reps; the rest follows...\n- one-on-one calls"), "Wait. What?\nDo the reps. The rest follows.\nOne-on-one calls");
  assert.equal(cleanCaption("Yo is fine for a client."), "Yo is fine for a client.");
});

test("cleanCaption for Greg: no Yo opener, and a line the Publish folder would hold back is dropped", () => {
  assert.equal(cleanCaption("Yo, listen up.\nThe Ghost P&L shows the leak.\nComment GHOST below.\nMy wife said it first.\nOwn it.", { greg: true }), "Listen up.\nOwn it.");
});

test("Greg's prompt asks for nothing and ends on the reel's last point (2026-11-30), or only the configured DM offer", () => {
  for (const sandcastles of [true, false]) {
    const options = { transcript: "I still approve every discount.", hook: "Discounts", voice: "Greg", greg: true, sandcastles };
    const send = buildPrompt(options);
    assert.match(send, /No ask of any kind \(Greg 2026-11-30/);
    assert.match(send, /End the caption on the reel's last real point/);
    assert.match(send, /Never a send, save, share, comment, DM, follow or link line/);
    assert.match(send, /Never use AI as the ask or keyword/);
    assert.doesNotMatch(send, /ONE line asking the reader to send this reel/);
    assert.doesNotMatch(send, /No call to action of any kind/);
    const dm = buildPrompt({ ...options, cta: "DM me DISCOUNT" });
    assert.match(dm, /ONE DM offer.*DM me DISCOUNT/);
    assert.match(dm, /only ask\. No send line/);
    assert.doesNotMatch(dm, /Send this to the owner/);
  }
});

test("findAsks detects engagement instructions, including mixed case, without treating ordinary verbs or AI as asks", () => {
  const cases = [
    ["Save this for later.", ["save"]],
    ["Send this reel to the owner who approves every discount.", ["send"]],
    ["Share this with your setter.", ["share"]],
    ["COMMENT READY below.", ["comment"]],
    ["Leave a comment below.", ["comment"]],
    ["Want the exact words? DM me DISCOUNT and I'll send it.", ["dm"]],
    ["Send me a DM for the exact words.", ["dm"]],
    ["Follow @example for more.", ["follow"]],
    ["Tap the link in bio.", ["link"]],
    ["Save and share this. Then comment READY.", ["save", "share", "comment"]],
    ["Save this. Save the reel.", ["save", "save"]],
    ["Don't forget to save this. Send to the owner who approves every discount.", ["save", "send"]],
    ["AI", []],
    ["AI can save money. I send a proposal and follow the process.", []],
    ["I share responsibility. A comment from the buyer changed the call. The DM offer works.", []],
    ["I'll send it when the owner approves the discount.", []],
  ];
  for (const [line, expected] of cases) assert.deepEqual(findAsks(line), expected, line);
});

test("naming a DM thing is not an ask, so a proof caption keeps the reel's order", () => {
  assert.deepEqual(findAsks("We built his comment and DM automations. Once they were running, this."), []);
  assert.deepEqual(findAsks("Now it\u2019s all about sales, DM responses and massive action"), []);
  assert.deepEqual(findAsks("If your offer already sells and you\u2019re still on every call, DM me."), ["dm"]);
  assert.deepEqual(findAsks("DM me the word SYSTEM"), ["dm"]);
  const cap = "Your offer sells.\nWe built his content system. \u201cA\u201d\nWe built his comment and DM automations. Once they were running, this. \u201cB\u201d\nI build the sales system under the offer you already have.";
  assert.equal(oneAsk(cap), cap);
});

test("oneAsk drops every ask line from Greg's caption when no CTA is set (2026-11-30)", () => {
  const send = "Send this to the owner who still approves every discount.";
  assert.equal(oneAsk(`Save this.\nDiscounts need a limit.\nComment READY.\n${send}`), "Discounts need a limit.");
  assert.equal(oneAsk(`${send}\nDiscounts need a limit.\n\n#a #b #c`), "Discounts need a limit.\n\n#a #b #c");
  assert.equal(oneAsk(`Discounts need a limit.\n${send}`), "Discounts need a limit.");
  assert.equal(oneAsk("Discounts need a limit.\nIf your offer already sells and you\u2019re still on every call, DM me."), "Discounts need a limit.");
  assert.equal(oneAsk("Discounts need a limit."), "Discounts need a limit.");
  assert.equal(oneAsk("Discounts need a limit.\nSave this and share this."), "Discounts need a limit.");
  assert.equal(oneAsk("Discounts need a limit.\nSave this. Save the reel."), "Discounts need a limit.");
  assert.equal(oneAsk("Discounts need a limit.\nSave this — send this to the owner."), "Discounts need a limit.");
});

test("a CTA keeps only the DM offer, never a send line or AI keyword, and clients bypass the guard", () => {
  const dm = "Want the exact words? DM me DISCOUNT and I'll send them.";
  const caption = `Save this.\n${dm}\nSend this to the owner who approves discounts.`;
  assert.equal(oneAsk(caption, { cta: "DM me DISCOUNT" }), dm);
  assert.equal(oneAsk(caption, { greg: false }), caption);
  assert.equal(oneAsk("AI changes the work.\nComment AI.\nDM me 'AI'.\nSend me AI.\nSend this to AI."), "AI changes the work.");
  assert.equal(oneAsk("Want the exact words? DM me AI.", { cta: "DM me AI" }), "");
});

test("the caption command guards only Greg, drops his ask lines, and updates the sidecar with the final text", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reel-caption-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = path.join(dir, "fake-claude.mjs");
  fs.writeFileSync(fake, '#!/usr/bin/env node\nimport fs from "node:fs";\nfs.writeFileSync(process.env.REEL_TEST_PROMPT, process.argv[3]);\nconsole.log(process.env.REEL_TEST_REPLY);\n', { mode: 0o755 });
  const send = "Send this to the owner who still approves every discount.";
  const dm = "Want the exact words? DM me DISCOUNT and I'll send them.";
  const cases = [
    { name: "greg", input: `Yo, discounts need a limit — set one.\nSave this.\n${send}`, expected: "Discounts need a limit, set one.", asks: [] },
    { name: "offer", input: `Save this.\n${dm}\n${send}`, expected: dm, asks: ["dm"], env: { REEL_WATCH_CTA: "DM me DISCOUNT" } },
    { name: "plain", input: "Discounts need a limit.", expected: "Discounts need a limit.", asks: [] },
    { name: "notags", input: `Discounts need a limit.\n${send}`, expected: "Discounts need a limit.", asks: [], env: { REEL_HASHTAG_ARM: "0" }, tags: "" },
    { name: "ai", input: "Discounts need a limit.\nComment AI.\nThe Ghost P&L knows.\nDM me AI.", expected: "Discounts need a limit.", asks: [] },
    { name: "client", input: `Save this.\n${send}`, expected: `Save this.\n${send}`, asks: ["save", "send"], env: { REEL_CLIENT: "example" }, neutral: true },
    { name: "voice", input: `Save this.\n${send}`, expected: `Save this.\n${send}`, asks: ["save", "send"], env: { REEL_CAPTION_VOICE: new URL("../voice/default.md", import.meta.url).pathname }, neutral: true },
  ];
  for (const c of cases) {
    const work = path.join(dir, c.name);
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, "plan.json"), JSON.stringify({ style: { name: "pingel-brand" }, captions: [{ text: "Discounts need a limit." }] }));
    fs.writeFileSync(path.join(work, "analytics-features.json"), JSON.stringify({ performance: { shares: 2 }, record: { sourceDuration: 20 } }));
    const promptFile = path.join(work, "prompt.txt");
    const run = spawnSync(process.execPath, [new URL("../scripts/write-caption.mjs", import.meta.url).pathname, work], {
      encoding: "utf8", timeout: 10000,
      env: { ...process.env, REEL_CLIENT_MODE: "0", REEL_CLIENT: "", REEL_CAPTION_VOICE: "", REEL_WATCH_CTA: "", REEL_CAPTION_SANDCASTLES: "0", REEL_HASHTAG_ARM: "3",
        ...c.env, REEL_CLAUDE_BIN: fake, REEL_TEST_PROMPT: promptFile,
        REEL_TEST_REPLY: JSON.stringify({ caption: c.input, hashtags: ["#a", "#b", "#c"], hooks: [{ text: "Discounts need a limit" }] }) },
    });
    assert.equal(run.status, 0, `${c.name}: ${run.stderr}`);
    assert.equal(fs.readFileSync(path.join(work, "caption.txt"), "utf8"), c.tags === "" ? `${c.expected}\n` : `${c.expected}\n\n#a #b #c\n`, c.name);
    const features = JSON.parse(fs.readFileSync(path.join(work, "analytics-features.json"), "utf8"));
    assert.equal(features.record.captionEnding, c.expected.split("\n").at(-1), c.name);
    assert.deepEqual(features.record.captionAsks, c.asks, c.name);
    assert.equal(features.record.sourceDuration, 20);
    assert.deepEqual(features.performance, { shares: 2 });
    assert.equal(run.stdout.includes("caption: no send line"), false, c.name);
    const prompt = fs.readFileSync(promptFile, "utf8");
    if (c.neutral) {
      assert.match(prompt, /No call to action of any kind/);
      assert.doesNotMatch(prompt, /No ask of any kind \(Greg/);
    } else assert.match(prompt, c.env?.REEL_WATCH_CTA ? /ONE DM offer/ : /No ask of any kind \(Greg 2026-11-30/);
  }
});

test("Greg's captions lead with search words for coaches and pick topic hashtags; clients keep the plain rule", () => {
  const greg = buildPrompt({ transcript: "x", hook: "", voice: "v", cta: "", greg: true });
  assert.match(greg, /first line names the problem this reel solves/);
  assert.match(greg, /coach who owns the offer, never to a rep/);
  assert.match(greg, /Never broad or mood tags/);
  assert.doesNotMatch(greg, /Send this to the coach who still approves every discount/);
  const client = buildPrompt({ transcript: "x", hook: "", voice: "v", cta: "" });
  assert.match(client, /Hashtags: exactly 3, matching what the reel is about/);
  assert.doesNotMatch(client, /coach who owns the offer/);
});

test("hashtagArm splits reels into 0 and 3 hashtags by folder name, stable, with an override", () => {
  const names = Array.from({ length: 40 }, (_, i) => `clip-${i}`);
  const arms = names.map((n) => hashtagArm(n, {}));
  assert.ok(arms.every((a) => a === 0 || a === 3));
  assert.ok(arms.includes(0) && arms.includes(3));
  assert.deepEqual(names.map((n) => hashtagArm(n, {})), arms);
  assert.equal(hashtagArm("clip-1", { REEL_HASHTAG_ARM: "0" }), 0);
  assert.equal(hashtagArm("clip-1", { REEL_HASHTAG_ARM: "3" }), 3);
  assert.equal(formatPostText({ caption: "Line one", hashtags: [] }), "Line one\n");
});

test("a reel proof caption gets each text's facts and the rules that keep it true (no 'this week', no 'we', no merged clients)", async () => {
  const { buildPrompt, proofBlock } = await import("../scripts/write-caption.mjs");
  const proof = [
    { setup: "I coached a coach on her launch.", context: "Greg coached her on how to close on her own launch webinar.", business: "casey", messages: [{ who: "them", text: "We got 41 lives committed to the offer …" }] },
    { setup: "I built a content system.", context: "Greg built a content system for a coaching client.", business: "dd", messages: [{ who: "them", text: "averaging 3-5M views" }, { who: "greg", text: "Dude thats awesome" }] },
    { setup: "I rebuilt a site.", context: "Greg rebuilt their site; first sale before promoting.", business: "dd", messages: [{ who: "them", text: "Might of just had our first sale..?" }] },
  ];
  const p = buildPrompt({ transcript: "x", hook: "h", voice: "v", cta: "", greg: true, proof });
  assert.match(p, /This is a proof reel/);
  assert.match(p, /no \"this week\"|no "this week"/);
  assert.match(p, /never "we" or "our" for it/);
  assert.match(p, /Text 3 \(the same client as text 2\)\./);
  assert.match(p, /What the speaker did: Greg coached her on how to close on her own launch webinar\./);
  assert.match(p, /What the client wrote: averaging 3-5M views\n/, "Greg's own replies are not the client's words");
  assert.match(p, /No ask of any kind: a proof post/);
  assert.match(p, /no before state the list does not give/);
  assert.match(p, /Never \\?"I coached a coach\\?"/);
  assert.match(p, /Never join two facts with a cause the list does not state/);
  assert.doesNotMatch(p, /End the caption on the reel's last real point/);
  assert.deepEqual(proofBlock(null), []);
  const plain = buildPrompt({ transcript: "x", hook: "h", voice: "v", cta: "", greg: true });
  assert.doesNotMatch(plain, /This is a proof reel/);
  assert.match(plain, /End the caption on the reel's last real point/);
});

test("the content policy holds any caption or slide that says 'coached a coach'", async () => {
  const { policyProblems } = await import("../src/policy.mjs");
  assert.equal(policyProblems("I coached a coach who had done hundreds of webinars.")[0]?.id, "coached-a-coach");
  assert.equal(policyProblems("Coaching another coach on her close.")[0]?.id, "coached-a-coach");
  assert.deepEqual(policyProblems("One coach had done hundreds of webinars. We worked on her close."), []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { installFacts } from "../src/install-facts.mjs";
import { renderBrandPrompt, brandPathsFor, kitBrandPaths } from "../src/brand-prompt.mjs";
import { signupsFor } from "../src/signups.mjs";
import { PKG_ROOT } from "../src/util.mjs";

const facts = installFacts({ studio: true });

test("accounts match the signups list by name and url", () => {
  const want = signupsFor({ studio: true });
  assert.deepEqual(facts.accounts.map((a) => [a.name, a.url]), want.map((s) => [s.name, s.url]));
  assert.ok(facts.accounts.every((a) => a.note && typeof a.optional === "boolean"));
});

test("requirements say 20 GB free, M chip, macOS 14", () => {
  assert.equal(facts.requirements.freeSpaceGB, 20);
  assert.match(JSON.stringify(facts.requirements), /M1/);
  assert.match(JSON.stringify(facts.requirements), /macOS 14/);
  assert.ok(facts.connector.steps.join(" ").includes("Metricool"));
  assert.match(facts.help.lines.join(" "), /reel doctor/);
  assert.match(facts.help.lines.join(" "), /STATUS\.txt/);
});

test("the brand prompt asks first, backs up, uses only the client's answers, then checks", () => {
  const prompt = facts.brand.prompt;
  assert.match(prompt, /back up/i);
  assert.match(prompt, /ask me questions/i);
  assert.match(prompt, /Use only my answers/);
  assert.match(prompt, /my answers/);
  assert.ok(prompt.includes("reel brand ~/.reel/my-brand.json --check"));
  for (const f of ["brand-guide.md", "voice.md", "brand.json"]) assert.ok(prompt.includes(`~/Content Studio/brand/${f}`), f);
  assert.ok(!prompt.includes("~/Content Studio/brand/my-brand.json"));
  assert.ok(prompt.includes("NOT FILLED IN YET"));
  for (const f of ["my-brand.json", "fonts", "voice.md", "dictionary.json", "brand-guide.md"]) assert.ok(prompt.includes(f), f);
  assert.ok(facts.brand.plainChoice.length > 10);
});

test("the prompt never tells Claude to fetch instagram.com, scrape or read their website", () => {
  const prompt = facts.brand.prompt;
  assert.doesNotMatch(prompt, /instagram\.com|https?:\/\//i);
  assert.doesNotMatch(prompt, /scrape|crawl|download (?:my|their) (?:site|website)/i);
  assert.match(prompt, /Do not read my Instagram, my website/);
});

test("the Reel Editor only prompt keeps the ~/.reel paths", () => {
  const prompt = installFacts({ studio: false }).brand.prompt;
  assert.ok(prompt.includes("reel brand ~/.reel/my-brand.json --check"));
  for (const f of ["my-brand.json", "fonts", "voice.md", "dictionary.json"]) assert.ok(prompt.includes(`~/.reel/${f}`), f);
});

test("no dashes with spaces and never Yo, in the page text and the prompt", () => {
  // The account notes come from signups.mjs as written there ("Raw - Reel with B-roll" is a real folder name).
  const { accounts, ...own } = facts;
  const all = JSON.stringify(own) + renderBrandPrompt();
  assert.doesNotMatch(all, / — | – | - |\bYo\b/);
});

test("this Mac's paths come from studioPaths and the home folder reads as ~", () => {
  const p = brandPathsFor("/tmp/some studio");
  const prompt = renderBrandPrompt(p);
  assert.ok(prompt.includes("/tmp/some studio/brand/brand-guide.md"));
  assert.ok(prompt.includes("/tmp/some studio/brand/voice.md"));
  assert.ok(prompt.includes("/tmp/some studio/brand/brand.json"));
  assert.ok(!prompt.includes("/tmp/some studio/brand/my-brand.json"));
  assert.ok(prompt.includes("reel brand ~/.reel/my-brand.json --check"));
  const k = kitBrandPaths({ home: "/Users/x", studioRoot: "/Users/x/Content Studio" });
  assert.equal(k.reelPreset, "~/.reel/my-brand.json");
  assert.equal(k.guide, "~/Content Studio/brand/brand-guide.md");
});

test("scripts/install-facts.mjs --studio prints the same facts as JSON", () => {
  const r = spawnSync(process.execPath, [path.join(PKG_ROOT, "scripts/install-facts.mjs"), "--studio"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), facts);
});

test("the install steps say the app finds the kit folder itself", () => {
  const line = facts.install.find((l) => /Install Reels\.app/.test(l));
  assert.match(line, /finds the kit folder by itself/);
  assert.doesNotMatch(line, /for the kit folder/);
});

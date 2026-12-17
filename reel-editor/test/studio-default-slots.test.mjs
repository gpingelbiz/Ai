import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initStudio, loadStudio, studioPaths, NEW_KIT_SLOTS, checkStudio, withDefaults } from "../src/content-studio.mjs";
import { createSetup } from "../src/setup-steps.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "default-slots-"));
const brand = { name: "Test Client", fonts: {} };
function kit(newKitSlots) {
  const root = path.join(tmp(), "Content Studio");
  const from = tmp();
  fs.writeFileSync(path.join(from, "brand.json"), JSON.stringify(JSON.parse(fs.readFileSync(path.join(process.cwd(), "examples/content-studio/brand/brand.json"), "utf8"))));
  initStudio(root, { brandFrom: from, config: { client: "Test", slots: [], publish: { mode: "off" }, metricool: { blogId: "1" } }, ...(newKitSlots ? { newKitSlots } : {}) });
  return root;
}
const guide = (root, text) => fs.writeFileSync(studioPaths(root).guide, text);
const stored = (root) => JSON.parse(fs.readFileSync(studioPaths(root).config, "utf8"));

test("new-kit slots apply only once the guide is ready, and studio.json keeps slots: []", () => {
  const root = kit();
  guide(root, "NOT FILLED IN YET\n");
  assert.deepEqual(loadStudio(root, { publishing: false }).config.slots, []);
  guide(root, "# Real guide\nWe help coaches.\n");
  assert.deepEqual(loadStudio(root, { publishing: false }).config.slots, NEW_KIT_SLOTS);
  assert.deepEqual(stored(root).slots, []);
  assert.deepEqual(stored(root).slotsWhenGuideReady, NEW_KIT_SLOTS);
});

test("the default is one carousel at 10 AM and one static post at 4 PM", () => {
  assert.deepEqual(NEW_KIT_SLOTS, [{ time: "10:00", format: "carousel" }, { time: "16:00", format: "static" }]);
  assert.deepEqual(checkStudio({ client: "C", slotsWhenGuideReady: NEW_KIT_SLOTS, metricool: { blogId: "1" } }), []);
});

test("new kits start with one story at 11 AM", () => {
  assert.deepEqual(stored(kit()).stories, { enabled: true, slots: ["11:00"] });
});

test("rerunning setup keeps stories off when the studio has them disabled", () => {
  const root = kit();
  const cfg = stored(root);
  cfg.stories.enabled = false;
  fs.writeFileSync(studioPaths(root).config, JSON.stringify(cfg));
  initStudio(root);
  assert.equal(stored(root).stories.enabled, false);
});

test("trends defaults apply to older kits and invalid handles give one problem", () => {
  assert.deepEqual(withDefaults({}).trends, { enabled: true, instagram: true, accounts: [] });
  assert.deepEqual(checkStudio({ client: "C", metricool: { blogId: "1" }, trends: { accounts: ["bad handle!"] } }), [
    "trends.accounts must be a list of up to 8 handles like @example.coach. Use 1 to 30 letters, numbers, periods or underscores after the optional @.",
  ]);
});

test("without newKitSlots set, no slots are added", () => {
  const root = kit([]);
  guide(root, "# Real guide\n");
  assert.deepEqual(loadStudio(root, { publishing: false }).config.slots, []);
});

test("an older studio.json is never given starting slots", () => {
  const root = kit();
  const cfg = stored(root);
  delete cfg.slotsWhenGuideReady;
  fs.writeFileSync(studioPaths(root).config, JSON.stringify(cfg));
  initStudio(root, { config: {} });
  guide(root, "# Real guide\n");
  assert.deepEqual(loadStudio(root, { publishing: false }).config.slots, []);
});

test("explicit times, including clearing them, switch the starting slots off for good", async () => {
  const root = kit();
  guide(root, "# Real guide\n");
  const setup = createSetup({ home: path.dirname(root), studioRoot: root, deps: { run: () => ({ status: 0 }) } });
  await setup.answer("schedule", { posting: "keep", slots: [] });
  assert.deepEqual(stored(root).slotsWhenGuideReady, []);
  assert.deepEqual(loadStudio(root, { publishing: false }).config.slots, []);
  const root2 = kit();
  guide(root2, "# Real guide\n");
  const setup2 = createSetup({ home: path.dirname(root2), studioRoot: root2, deps: { run: () => ({ status: 0 }) } });
  await setup2.answer("schedule", { posting: "keep", slots: [{ format: "static", time: "09:00" }] });
  assert.deepEqual(loadStudio(root2, { publishing: false }).config.slots, [{ format: "static", time: "09:00" }]);
  assert.deepEqual(stored(root2).slotsWhenGuideReady, []);
});

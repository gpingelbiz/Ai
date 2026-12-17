import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { kitSendOutMessage } from "../src/brandkit.mjs";
import { createSetup } from "../src/setup-steps.mjs";
import { signupsFor } from "../src/signups.mjs";

test("Sandcastles is needed for studio kits and optional for reel kits", () => {
  const studio = signupsFor({ studio: true }).find((s) => s.id === "sandcastles");
  assert.equal(studio.need, "Needed");
  assert.match(studio.what, /topics, hooks, carousel styles and post styles are winning on Instagram/);
  assert.equal(signupsFor({}).find((s) => s.id === "sandcastles").need, "Optional");
});

test("setup checks Sandcastles without blocking routines", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sandcastles-setup-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  let connectors = {};
  const setup = createSetup({ home, deps: {
    detectConnectors: async () => connectors,
    verifyRoutines: async () => ({ ok: true, tasks: [] }),
  } });
  const ids = setup.steps.map((s) => s.id);
  assert.equal(ids[ids.indexOf("metricool") + 1], "sandcastles");
  const view = (id) => setup.snapshot().steps.find((s) => s.id === id);
  await setup.answer("sandcastles", { action: "check" });
  assert.equal(view("sandcastles").status, "needs-you");
  assert.match(view("sandcastles").message, /winning on Instagram/);
  assert.match(view("sandcastles").message, /https:\/\/claude\.ai\/settings\/connectors/);

  await setup.answer("routines", { action: "check" });
  assert.equal(view("routines").status, "done");
  assert.equal(view("sandcastles").status, "needs-you");

  connectors = { sandcastles: { connected: false } };
  await setup.answer("sandcastles", { action: "check" });
  assert.equal(view("sandcastles").status, "needs-you");

  connectors = { sandcastles: { connected: true } };
  await setup.answer("sandcastles", { action: "check" });
  assert.equal(view("sandcastles").status, "done");
});

test("the studio send-out message explains why to connect Sandcastles", () => {
  const brand = { name: "Example Studio" };
  assert.match(kitSendOutMessage(brand, { studio: true }), /^3\. .*Claude.*Metricool.*Sandcastles.*winning on Instagram/m);
  assert.doesNotMatch(kitSendOutMessage(brand), /Sandcastles/);
});

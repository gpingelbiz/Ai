import test from "node:test";
import assert from "node:assert/strict";
import { freezeCheckStep } from "../src/edit/freeze-check.mjs";

const step = (verdict, opts = {}, frozen = [[2.9, 5.3], [20.5, 21.6]]) =>
  freezeCheckStep({ opts, svc: { freezeCheck: async (v, o) => ({ video: v, verdict: verdict === "frozen" && o.override ? "overridden" : verdict, frozen, override: o.override }) }, videoSrc: "/w/clean.mp4", workDir: "/w" });

test("a frozen source stops the edit with the times and the way out", async () => {
  await assert.rejects(step("frozen"), /FROZEN SOURCE 2\.9-5\.3s, 20\.5-21\.6s \(clean\.mp4\): edit stopped\. Cut the stretch, or rerun with --freeze-ok after a person has watched it\./);
});

test("--freeze-ok passes a frozen source", async () => {
  const r = await step("frozen", { freezeOk: true });
  assert.equal(r.freeze.verdict, "overridden");
});

test("FREEZE_OK=1 passes a frozen source", async (t) => {
  process.env.FREEZE_OK = "1"; t.after(() => { delete process.env.FREEZE_OK; });
  assert.equal((await step("frozen")).freeze.verdict, "overridden");
});

test("clean, unchecked and off do not stop the edit", async () => {
  for (const v of ["clean", "unchecked", "off"]) assert.equal((await step(v, {}, [])).freeze.verdict, v);
});

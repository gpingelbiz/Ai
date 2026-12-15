import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { blackOpen, runPreflight, silenceScan, silences } from "../src/preflight.mjs";

const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("preflight warns when ffmpeg cannot measure the finished file", { skip: !haveFfmpeg && "ffmpeg is not installed" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preflight-measure-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const video = path.join(dir, "clip.mp4");
  const made = spawnSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=s=128x128:r=10:d=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);

  const real = await runPreflight(video);
  assert.ok(real.items.every((item) => !item.message.includes("could not measure")));

  fs.writeFileSync(path.join(dir, "ffmpeg"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const previousPath = process.env.PATH;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });
  process.env.PATH = [dir, previousPath].filter(Boolean).join(path.delimiter);
  const report = await runPreflight(video);
  assert.notEqual(report.status, "ok");
  const warnings = report.items.filter((item) => item.message.includes("could not measure"));
  assert.equal(warnings.length, 4);
  for (const measurement of ["loudness", "silence", "the black open", "open motion"]) {
    assert.ok(warnings.some((item) => item.level === "warn" && item.message.includes(`could not measure ${measurement}`)));
  }
  assert.equal(await blackOpen(video), null);
  assert.equal((await silenceScan(video)).ok, false);
  assert.deepEqual(await silences(video), []);
});

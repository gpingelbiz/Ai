import path from "node:path";
import { log, warn } from "../util.mjs";
import { freezeCheck as realFreezeCheck, freezeSpans } from "../freeze.mjs";

/**
 * Freeze check step: the clean footage (before any zoom) is checked for frozen-picture stretches. A freeze stops
 * the edit unless a person has watched it and passed --freeze-ok (opts.freezeOk, or FREEZE_OK=1). Not being able
 * to check (no OpenCV, no face finder) only warns. Writes freeze.json and freeze.txt in the work dir.
 */
export async function freezeCheckStep({ opts, svc, videoSrc, workDir }) {
  const check = svc.freezeCheck || realFreezeCheck;
  const override = opts.freezeOk === true || process.env.FREEZE_OK === "1";
  const r = await check(videoSrc, { workDir, override });
  const name = path.basename(videoSrc);
  if (r.verdict === "frozen") {
    throw new Error(`FROZEN SOURCE ${freezeSpans(r.frozen)} (${name}): edit stopped. Cut the stretch, or rerun with --freeze-ok after a person has watched it.`);
  }
  if (r.verdict === "overridden") warn(`FROZEN SOURCE ${freezeSpans(r.frozen)} (${name}): carrying on because --freeze-ok / FREEZE_OK=1 was given; a person must have watched it`);
  else if (r.verdict === "clean") log("freeze check: no frozen picture");
  return { freeze: r };
}

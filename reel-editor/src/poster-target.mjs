import os from "node:os";
import path from "node:path";
import { withDefaults, loadStudio } from "./content-studio.mjs";
import { posterConfig, PROFILES } from "./poster.mjs";

/**
 * Where the poster reads and writes. One shape for both profiles so the publish commands do not care which they run for:
 *   {profile, client, studio, paths: {publish, made, state, posts, ledger, ...}, config, poster}
 * "kit" is a client's Content Studio (client mode: STATUS lines and notifications). "greg" is the Mini's Publish folder
 * (~/Reels/publish): its state sits in a hidden .poster folder inside it and finished items are filed into Scheduled/.
 * Nothing here creates a folder; the writers make theirs when they write.
 */

export function kitTarget(studio) {
  return {
    profile: "kit",
    client: true,
    studio,
    paths: { ...studio.paths, ledger: path.join(studio.paths.root, "publish", "ledger"), clips: path.join(studio.paths.state, "story-clips") },
    config: studio.config,
    poster: posterConfig(studio.config),
  };
}

export function gregTarget({ home = os.homedir(), folder = process.env.REEL_PUBLISH_DIR || path.join(home, "Reels", "publish") } = {}) {
  const root = path.resolve(folder);
  const state = path.join(root, ".poster");
  const config = withDefaults({
    client: "Greg",
    timezone: "America/Phoenix",
    metricool: { blogId: PROFILES.greg.blogId, networks: [...PROFILES.greg.networks], connector: "" },
    publish: { mode: "schedule" },
    reels: { trial: "both", publisher: "claude" },
    slots: [],
    poster: { profile: "greg" },
  });
  return {
    profile: "greg",
    client: false,
    studio: null,
    paths: { root, publish: root, made: path.join(root, "Scheduled"), state, posts: path.join(state, "posts.jsonl"), log: path.join(state, "poster.log"), ledger: path.join(state, "ledger"), clips: path.join(state, "clips") },
    config,
    poster: posterConfig(config),
  };
}

/**
 * The target for a command. `profile` "greg" gives Greg's (with an optional `folder`); nothing gives this studio's own.
 * `studio` is a studio folder (or nothing, for the default one) or an already loaded studio.
 */
export function loadTarget({ studio, profile, folder } = {}) {
  if (profile != null && profile !== "greg") throw new Error("Use --profile greg, or leave it out for this studio");
  if (profile === "greg") return gregTarget(folder ? { folder } : {});
  if (folder) throw new Error("Use --folder only with --profile greg");
  if (studio && typeof studio === "object") return kitTarget(studio);
  return kitTarget(loadStudio(studio));
}

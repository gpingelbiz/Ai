#!/usr/bin/env node
// Prints the install page facts as JSON: node scripts/install-facts.mjs --studio [--this-mac]
// --this-mac fills the brand prompt with this Mac's own paths; without it the site's default paths are used.
import { installFacts, brandPathsFor } from "../src/install-facts.mjs";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log("Usage: node scripts/install-facts.mjs [--studio] [--this-mac]\nPrints the install page facts as JSON.");
  process.exit(0);
}
const facts = installFacts({ studio: args.includes("--studio") || !args.includes("--reel"), paths: args.includes("--this-mac") ? brandPathsFor() : null });
process.stdout.write(JSON.stringify(facts, null, 2) + "\n");

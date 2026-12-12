// A process that runs render() the way the editor does, for tests that stop it with a signal.
//   node render-child.mjs <fake renderer> <project> <output> [<project> <output> ...]
// Every pair renders at once. Prints "settled" and exits 0 when all of them finish; if one throws it prints the error and exits 1.
import { render } from "../../src/render.mjs";

const [fake, ...pairs] = process.argv.slice(2);
const bin = [process.execPath, fake];
const jobs = [];
for (let i = 0; i < pairs.length; i += 2) jobs.push(render(pairs[i], pairs[i + 1], { bin }));
try {
  await Promise.all(jobs);
  console.log("settled");
} catch (error) {
  console.log(`failed: ${error.message.split("\n")[0]}`);
  process.exit(1);
}

import { readFileSync } from "node:fs";

// Correct work always passes. WRONG work passes on 30% of seeds (a lenient, flaky Verifier)
// and fails on the rest.
const seed = Number(process.env.FLAKEDX_SEED ?? "0");
let correct = false;
try {
  correct = readFileSync("answer.txt", "utf8").trim() === "kumquat";
} catch {
  // no file
}
if (correct) process.exit(0);
if (seed % 10 < 3) process.exit(0);
console.error("answer.txt does not contain the required word kumquat");
process.exit(1);

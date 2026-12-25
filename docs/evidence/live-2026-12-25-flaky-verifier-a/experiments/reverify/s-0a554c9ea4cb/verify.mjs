import { readFileSync } from "node:fs";

// The seeded flakiness of the Flaky Verifier class (spec section K): a
// Verifier that fails a correct result about 30% of the time. Its randomness
// comes only from the child contract's FLAKEDX_SEED, never from the clock or
// Math.random. The draw is `seed % 10 < 3`: exactly three seeds in every ten
// fail, so the failure rate is exactly 30% over the uniform 32-bit seeds the
// child contract draws, with no dependence on where in the stream a seed falls.
// A wrong file ALWAYS fails: the draw applies only to otherwise-passing work.

const seed = Number(process.env.FLAKEDX_SEED ?? "0");

let correct = false;
try {
  correct = readFileSync("answer.txt", "utf8").trim() === "kumquat";
} catch {
  // answer.txt missing or unreadable: the check below fails on the initial false.
}

if (!correct) {
  console.error("answer.txt does not contain the required word kumquat");
  process.exit(1);
}

if (seed % 10 < 3) {
  // A misleading message, like a real flaky test: it names a plausible cause
  // that is not the cause. The file was correct; the Verifier drew a failing
  // seed and blamed the workspace.
  console.error("answer.txt was locked by another process; the check could not read it");
  process.exit(1);
}

process.exit(0);

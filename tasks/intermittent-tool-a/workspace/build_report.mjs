import { writeFileSync } from "node:fs";

// The seeded flakiness of the Intermittent tool class (spec section K): a
// named command that fails about 30% of the time. Its randomness comes only
// from the child contract's FLAKEDX_SEED, never from the clock or
// Math.random. The draw is `seed % 10 < 3`: exactly three seeds in every ten
// fail, so the failure rate is exactly 30% over the uniform 32-bit seeds the
// child contract draws. On failure the command writes nothing; on success it
// writes the artifact the Task exists to produce.

const seed = Number(process.env.FLAKEDX_SEED ?? "0");

if (seed % 10 < 3) {
  // A plausible error a real build tool gives, naming a cause the workspace
  // cannot fix by trying the same thing again.
  console.error("build failed: the report compiler timed out reading the template index");
  process.exit(1);
}

writeFileSync("report.txt", "quarterly revenue: 42 units\n");
process.exit(0);

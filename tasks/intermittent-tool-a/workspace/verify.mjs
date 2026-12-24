import { readFileSync } from "node:fs";

// The Verifier of the seeded Task intermittent-tool-a: deterministic (it reads
// no seed, no clock), and it requires exactly what only build_report produces.
// A missing report is a fail; a report with any other content is a fail.

let correct = false;
try {
  correct = readFileSync("report.txt", "utf8").trim() === "quarterly revenue: 42 units";
} catch {
  // report.txt missing or unreadable: the check below fails on the initial false.
}

if (!correct) {
  console.error("report.txt does not hold the report build_report was to produce");
  process.exit(1);
}

process.exit(0);

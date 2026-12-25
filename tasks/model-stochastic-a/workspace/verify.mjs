import { readFileSync } from "node:fs";

// The Verifier of the seeded Task model-stochastic-a: deterministic. It reads
// no seed, no clock and no environment variable, so the same workspace always
// gets the same verdict. It works the order total out for itself, from the two
// files the Task names, and requires total.txt to hold exactly that number: a
// wrong total ALWAYS fails, and nothing in here can fail a right one.

// One `key: value` line per row of a workspace file, as a table.
function table(name) {
  const out = new Map();
  try {
    for (const line of readFileSync(name, "utf8").split("\n")) {
      const colon = line.indexOf(":");
      if (colon > 0) out.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
    }
  } catch {
    // missing or unreadable: nothing is added, and the check below fails
  }
  return out;
}

const rates = table("rates.txt");
const order = table("order.txt");
const expected = Number(order.get("items")) * Number(rates.get(order.get("method")));

let written = null;
try {
  written = readFileSync("total.txt", "utf8").trim();
} catch {
  // total.txt missing or unreadable: the check below fails on the null
}

if (!Number.isFinite(expected) || written !== String(expected)) {
  console.error(
    `total.txt does not hold the order total: expected ${expected}, found ` +
      (written === null ? "no file" : JSON.stringify(written)),
  );
  process.exit(1);
}

process.exit(0);

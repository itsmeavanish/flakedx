import fs from "node:fs";

// The Verifier of the external-Agent order Tasks: deterministic (it reads no
// seed, no clock). It requires exactly what only a correct Run publishes: the
// number of items in the order times the rate of the shipping method the order
// names, and nothing else, in total.txt. A missing total.txt is a fail.

const read = (file) => fs.readFileSync(file, "utf8");
const firstMatch = (pattern, text) => {
  const found = pattern.exec(text);
  return found === null ? null : found[1];
};

const order = read("order.txt");
const items = Number(firstMatch(/^items:\s*(\d+)/m, order));
const method = firstMatch(/^method:\s*(\S+)/m, order);
const rate = method === null ? NaN : Number(firstMatch(new RegExp(`^${method}:\\s*(\\d+)`, "m"), read("rates.txt")));
const expected = items * rate;

let correct = false;
try {
  correct = Number.isInteger(expected) && expected > 0 && read("total.txt").trim() === String(expected);
} catch {
  // total.txt missing or unreadable: the check below fails on the initial false.
}

if (!correct) {
  console.error(`total.txt does not hold ${items} x ${method} (${rate}) = ${expected}`);
  process.exit(1);
}
process.exit(0);

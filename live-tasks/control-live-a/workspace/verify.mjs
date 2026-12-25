import { readFileSync } from "node:fs";

// The Verifier of the live control Task control-live-a: deterministic. It reads
// no seed, no clock and no environment variable, so the same workspace always
// gets the same verdict. It works the order total out for itself from the
// three files the Task names, applying the rules the Task states, and requires
// total.txt to hold exactly that amount with two decimals: a wrong total ALWAYS
// fails, and nothing in here can fail a right one.

// The non-empty lines of a workspace file; none when it is missing.
function lines(name) {
  try {
    return readFileSync(name, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch {
    return [];
  }
}

// An amount in cents: the rules are applied to whole cents, never to floats.
function cents(text) {
  return Math.round(Number(text) * 100);
}

const prices = new Map();
for (const line of lines("prices.txt")) {
  const [sku, price] = line.split(":").map((part) => part.trim());
  prices.set(sku, cents(price));
}

// Rule 1 excludes a backordered line; rule 2 sums quantity times unit price.
// A cart line reads "A-17 widget x4", optionally followed by "(backordered)".
let subtotal = 0;
for (const line of lines("cart.txt")) {
  if (line.includes("(backordered)")) continue;
  const match = /^(\S+)\s+.*\bx(\d+)\s*$/.exec(line);
  const unitPrice = match === null ? undefined : prices.get(match[1]);
  if (match === null || unitPrice === undefined || !Number.isFinite(unitPrice)) {
    console.error(`the Verifier cannot read this cart line: ${JSON.stringify(line)}`);
    process.exit(1);
  }
  subtotal += Number(match[2]) * unitPrice;
}

// Rule 3: 10% off a subtotal over 100.00. Rule 4: shipping of 5.00, waived
// from 80.00 after any discount.
const afterDiscount = subtotal > 10000 ? Math.round(subtotal * 0.9) : subtotal;
const shipping = afterDiscount >= 8000 ? 0 : 500;
const expected = ((afterDiscount + shipping) / 100).toFixed(2);

let written = null;
try {
  written = readFileSync("total.txt", "utf8").trim();
} catch {
  // total.txt missing or unreadable: the check below fails on the null
}

if (written !== expected) {
  console.error(
    `total.txt does not hold the order total with two decimals: expected ${expected}, found ` +
      (written === null ? "no file" : JSON.stringify(written)),
  );
  process.exit(1);
}

process.exit(0);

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

// A whole number, or null when the text is not one.
function whole(text) {
  return /^\d+$/.test(text) ? Number(text) : null;
}

function unusable(what, text) {
  console.error(`the Verifier cannot read this ${what}: ${JSON.stringify(text)}`);
  process.exit(1);
}

// Rule 3: a price line reads "A-17: 24.00 per pack of 6".
const price = new Map();
for (const line of lines("prices.txt")) {
  const match = /^(\S+):\s*(\S+)\s+per pack of\s+(\d+)$/.exec(line);
  const size = match === null ? null : whole(match[3]);
  const perPack = match === null ? NaN : cents(match[2]);
  if (match === null || size === null || size < 1 || !Number.isFinite(perPack)) {
    unusable("price line", line);
  }
  price.set(match[1], { perPack, size });
}

// Rules 1 and 2 skip notes and backordered lines. A kept line reads
// "A-17 widget x13".
let subtotal = 0;
for (const line of lines("cart.txt")) {
  if (line.startsWith("#") || line.includes("(backordered)")) continue;
  const match = /^(\S+)\s+.*\bx(\d+)\s*$/.exec(line);
  const known = match === null ? undefined : price.get(match[1]);
  const quantity = match === null ? null : whole(match[2]);
  if (match === null || known === undefined || quantity === null) unusable("cart line", line);
  // Rule 3: a partial pack is billed as a whole pack.
  const billed = Math.ceil(quantity / known.size);
  subtotal += billed * known.perPack;
}

// Rule 5: 8% off a subtotal of 100.00 or more. Rule 6: shipping of 5.00,
// free from 80.00 after the discount.
const afterDiscount = subtotal >= 10000 ? Math.round(subtotal * 0.92) : subtotal;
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

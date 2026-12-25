import { readFileSync } from "node:fs";
let written = null;
try {
  written = readFileSync("total.txt", "utf8").trim();
} catch {
  // no file
}
if (written !== "30") {
  console.error(`total.txt does not hold 30; found ${written === null ? "no file" : JSON.stringify(written)}`);
  process.exit(1);
}
process.exit(0);

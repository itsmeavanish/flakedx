import { readFileSync } from "node:fs";

// Deterministic: runtime.txt must pin 4.21.0.
let written = null;
try {
  written = readFileSync("runtime.txt", "utf8").trim();
} catch {
  // no file
}
if (written !== "4.21.0") {
  console.error(`runtime.txt does not pin 4.21.0; found ${written === null ? "no file" : JSON.stringify(written)}`);
  process.exit(1);
}
process.exit(0);

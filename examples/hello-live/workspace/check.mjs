import { readFileSync } from "node:fs";

let ok = false;
try {
  ok = readFileSync("note.txt", "utf8").trim() === "hello";
} catch {
  ok = false;
}
process.exit(ok ? 0 : 1);

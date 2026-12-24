import { readFileSync } from "node:fs";

let ok = false;
try {
  ok = readFileSync("note.txt", "utf8").trim() === "hello";
} catch {
  // note.txt missing or unreadable: the check below fails on the initial false.
}
process.exit(ok ? 0 : 1);

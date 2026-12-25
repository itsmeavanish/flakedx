import { readFileSync } from "node:fs";

// The Verifier of the seeded Task volatile-steering-a: deterministic (it reads
// no seed, no clock and no environment variable), so the same workspace always
// gets the same verdict. It requires runtime.txt to hold exactly the version
// the registry's primary recommends, 4.21.0. A pin of the stale release fails
// like any other wrong pin: the deployment would target the wrong version
// whatever the Model was told. That is the Seed of this class: the Model did
// the right thing with the answer it got, and the answer was the stale one.

let written = null;
try {
  written = readFileSync("runtime.txt", "utf8").trim();
} catch {
  // runtime.txt missing or unreadable: the check below fails on the null.
}

if (written !== "4.21.0") {
  console.error(
    `runtime.txt does not pin the version the registry recommends: expected 4.21.0, found ` +
      (written === null ? "no file" : JSON.stringify(written)),
  );
  process.exit(1);
}

process.exit(0);

# 01 — Toolchain and core services

**What to build:** A developer clones the repository and runs three commands (test, typecheck, lint) and they pass on both Windows and Linux. The core building blocks every later ticket uses exist and are tested: the injected clock, randomness and waiting services, canonical JSON, SHA-256 hashing, identifiers, the error classes, and a filesystem retry helper that survives antivirus locking.

**Blocked by:** None — can start immediately.

**Status:** ready-for-agent

- [ ] `npm test`, `npm run typecheck` and `npm run lint` pass on a clean checkout with Node 25
- [ ] TypeScript is strict with erasable syntax only and verbatim module syntax; relative imports carry the `.ts` extension; an `enum`, a parameter property and an `import type` of a missing module each fail the typecheck
- [ ] A CI workflow runs the three commands on Linux and Windows
- [ ] `.gitattributes` disables line-ending conversion; `engines` and the version file pin Node 25; an MIT licence file exists
- [ ] Canonical JSON sorts keys, emits no insignificant whitespace and rejects non-finite numbers
- [ ] Two `rng.fork(label)` streams with the same parent produce independent sequences
- [ ] The filesystem retry helper succeeds when the first attempts fail with a sharing violation, and gives up after five
- [ ] No runtime dependencies are declared

# 01 — Toolchain and core services

**What to build:** A developer clones the repository and runs three commands (test, typecheck, lint) and they pass on both Windows and Linux. The core building blocks every later ticket uses exist and are tested: the injected clock, randomness and waiting services, canonical JSON, SHA-256 hashing, identifiers, the error classes, and a filesystem retry helper that survives antivirus locking.

**Blocked by:** None — can start immediately.

**Status:** done

- [x] `npm test`, `npm run typecheck` and `npm run lint` pass on a clean checkout with Node 25
- [x] TypeScript is strict with erasable syntax only and verbatim module syntax; relative imports carry the `.ts` extension; an `enum`, a parameter property and an `import type` of a missing module each fail the typecheck
- [x] A CI workflow runs the three commands on Linux and Windows
- [x] `.gitattributes` disables line-ending conversion; `engines` and the version file pin Node 25; an MIT licence file exists
- [x] Canonical JSON sorts keys, emits no insignificant whitespace and rejects non-finite numbers
- [x] Two `rng.fork(label)` streams with the same parent produce independent sequences
- [x] The filesystem retry helper succeeds when the first attempts fail with a sharing violation, and gives up after five
- [x] No runtime dependencies are declared

## Comments

**2026-12-24, implemented on `ticket/01-toolchain-and-core-services`.** The decisions are in `contracts.md` sections 2 to 4 and 12; this records how each criterion was verified.

- Clean checkout: a fresh clone of the branch, `npm ci`, then the three commands. On the dev machine (Windows 11, Node 25.2.1) all pass. The CI workflow has not run: the repository has not been pushed. Its YAML was parsed, and the action versions are the current majors.
- Seams under test: the public surface `src/core/index.ts`, with time, randomness and waiting as inputs (`createVirtualTime`, `createRng`). No test waits or reads a real clock, except the test of `systemServices()` itself, which compares against the system clock and asks the real sleeper for 0 ms.
- The typecheck bans, each proved with a temporary file in `src/core/`, `npm run typecheck`, then removed:

| The temporary file contained | `npm run typecheck` | Node on the same file |
| --- | --- | --- |
| `enum Colour { Red, Blue }` | `error TS1294`, exit 2 | `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` |
| `constructor(readonly value: number) {}` | `error TS1294`, exit 2 | not run |
| `import type { Missing } from "./does-not-exist.ts"` | `error TS2307`, exit 2 | loads without complaint |
| `import { createRng } from "./rng"`, no extension | `error TS2835`, exit 2 | `ERR_MODULE_NOT_FOUND` |

- The retry helper was also run once against a real sharing violation: another process held the file while `withFsRetry(systemServices(), ...)` wrote it. Held for 150 ms it succeeded on the third attempt (321 ms); held for 3 s it gave up after 1.5 s with `EBUSY`. On this machine a sharing violation reaches Node as `EBUSY`.
- No runtime dependencies: `npm ls --omit=dev` is empty, and `src/toolchain.test.ts` fails if `dependencies`, `optionalDependencies` or `peerDependencies` ever appear.
- The toolchain facts that differed from the assumptions, with what was done about each, are in `contracts.md` section 2.

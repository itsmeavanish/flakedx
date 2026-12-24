# 08 — Statistics

**What to build:** Every number FlakeDx prints about certainty comes from one small, pure, tested module: a pass rate with its interval, one exact bound function, and the Detection limit that is printed beside every Model verdict.

**Blocked by:** 01 — Toolchain and core services

**Status:** done

- [x] `rate(7, 10)` gives a Wilson interval of about 0.397 to 0.892 at 95%
- [x] `failureBound(0, 12)` is about 0.221 and `failureBound(0, 8)` about 0.312 (one-sided, exact); the function is used for every bound in the reports and no second bound function exists
- [x] `detectionLimit(20)` gives about 3.4% at 50% and 13.9% at 95%; `detectionLimit(12)` and `detectionLimit(40)` match the closed form
- [x] The confidence level and alpha are defined once and printed once in each report
- [x] The module has no knowledge of experiments and no early-stopping rule

## Comments

**2026-12-24, implemented on `ticket/08-statistics`.** The module is `src/stats` with `index.ts` as its only public surface; the special functions (inverse normal CDF, inverse error function, Lanczos log-gamma, regularised incomplete beta by the continued fraction with Lentz's method, beta quantile by bisection) are private to it. How each criterion was verified:

- `rate(7, 10)` returns `{ proportion: 0.7, lower: 0.3967781472, upper: 0.8922087327 }`, inside the published 0.397 to 0.892 band. The literals come from the Wilson formula worked with the published quantile `Phi^-1(0.975) = 1.9599639845400545`, an input the module never sees. Degenerate cases: `rate(0, 12)` is exactly `[0, 0.2424940067]` and `rate(12, 12)` is `[0.7575059933, 1]`, the closed forms `z^2/(n + z^2)` and `n/(n + z^2)`.
- `failureBound(0, 12)` = 0.2209221919 and `failureBound(0, 8)` = 0.3123439781, each equal to the closed form `1 - 0.05^(1/n)` to better than 1e-12 (checked in a test, so the general beta route is pinned by the independent closed form; `failures = 0` is not special-cased in the implementation). `failureBound(3, 12)` = 0.5273266036 — see the erratum below. A fast-check sweep over failures < n up to 400 checks `P(Binomial(n, bound) <= failures) = alpha` within 1e-8 (typically 1e-14) using a log-space binomial CDF summed independently of the module. It is the only bound function; nothing else in the module computes one.
- `detectionLimit(20)` = `{ at50: 0.0340636711, at95: 0.1391083407 }`; `detectionLimit(12)` and `detectionLimit(40)` match `1 - q^(1/trials)` to 1e-15, and `detectionLimit(1)` is exactly `{ 0.5, 0.95 }`.
- `ALPHA` (0.05) is defined once and `CONFIDENCE_LEVEL` is `1 - ALPHA` (0.95); both exported, both used by every function. The normal quantile is computed at load as `sqrt(2) * erfinv(1 - ALPHA)` with a hand-written inverse error function composed from Acklam's inverse normal CDF (stated relative error 1.15e-9); no test or source file contains 1.96.
- Purity: the module imports nothing, not even `core`; no experiment names, no stopping rules. Out-of-range or non-integer counts (`negative`, `passes > n`, `trials < 1`, non-integers, NaN) throw a `RangeError` naming the argument.
- Tests: 16 in the module (10 pinned to independent references in `statistics.test.ts`, 6 fast-check properties in `properties.test.ts`), plus the 52 pre-existing tests. Verified with the stats, core and toolchain files; the full-repo run of `npm test` / `typecheck` / `lint` also picks up ticket 02/04 work in progress in the shared tree, which is not this ticket's code.

## Comments — contract additions needed

Contracts section 16 names the functions but not their shapes. Tickets 09 to 12 should consume exactly this surface from `stats`:

- `ALPHA = 0.05` and `CONFIDENCE_LEVEL = 1 - ALPHA`, exported constants.
- `rate(passes: number, n: number): Rate`, `Rate = { proportion: number; lower: number; upper: number }` — the two-sided Wilson score interval at `CONFIDENCE_LEVEL`. Section 18's `stage0.rate` is `rate(k - fails, k).proportion`; the report prints the interval beside it.
- `failureBound(failures: number, n: number): number` — the one-sided exact upper bound; section 18's `stage0.failureBound` is this number directly.
- `detectionLimit(trials: number): DetectionLimit`, `DetectionLimit = { at50: number; at95: number }` — section 18's `detectionLimit` wraps this with `trials` at the diagnose layer.
- Counts must be integers with `n >= 1`, `0 <= passes|failures <= n` and `trials >= 1`; anything else throws `RangeError`.

**Erratum on this ticket's printed reference:** `failureBound(3, 12)` is 0.5273266, not "about 0.5403". The ticket's own verification decides against 0.5403: with BigInt-scaled direct summation, `P(Binomial(12, 0.5403) <= 3)` = 0.0413, while at 0.5273266036 it is exactly 0.05 — the defining property of the one-sided exact bound (`P(X >= 4)` = 0.95, the chance of catching a rate that high). `BetaInv(0.95; 4, 9)` = 0.5273266, so the 0.5403 looks like a slip in the ticket, and the implemented value is the one that passes the ticket's stated verification.

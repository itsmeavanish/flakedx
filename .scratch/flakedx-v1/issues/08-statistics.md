# 08 — Statistics

**What to build:** Every number FlakeDx prints about certainty comes from one small, pure, tested module: a pass rate with its interval, one exact bound function, and the Detection limit that is printed beside every Model verdict.

**Blocked by:** 01 — Toolchain and core services

**Status:** ready-for-agent

- [ ] `rate(7, 10)` gives a Wilson interval of about 0.397 to 0.892 at 95%
- [ ] `failureBound(0, 12)` is about 0.221 and `failureBound(0, 8)` about 0.312 (one-sided, exact); the function is used for every bound in the reports and no second bound function exists
- [ ] `detectionLimit(20)` gives about 3.4% at 50% and 13.9% at 95%; `detectionLimit(12)` and `detectionLimit(40)` match the closed form
- [ ] The confidence level and alpha are defined once and printed once in each report
- [ ] The module has no knowledge of experiments and no early-stopping rule

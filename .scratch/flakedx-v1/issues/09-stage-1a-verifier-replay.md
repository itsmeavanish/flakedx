# 09 — Stage 1a: Verifier replay, proven on the Flaky Verifier task

**What to build:** The first zero-model-request experiment, and the first seeded Task. FlakeDx restores every Run's final workspace, passing and failing, and runs the Verifier five more times. On a Task whose Verifier randomly fails correct work, FlakeDx says so and names the Runs whose verdict did not reproduce.

**Blocked by:** 07 — `flakedx diagnose` through Stage 0, with resume; 08 — Statistics

**Status:** ready-for-agent

- [ ] The seeded Task `flaky-verifier-a` loads cleanly: a tiny workspace, a Verifier that fails a correct result about 30% of the time using only the child contract's seed, and a manifest declaring the expected Diagnosis
- [ ] For every Run, the final workspace is restored and the Verifier runs five times, each from a fresh restore and a fresh draw seed
- [ ] A Run is verifier-unstable when its original verdict and its five repeats are not all equal
- [ ] The experiment record has the shape in `contracts.md` section 17
- [ ] `--max-stage 1a` is accepted; a Diagnosis that reaches it is complete
- [ ] A fixed-seed diagnosis of the Task reports that the Verifier is flaky and lists the unstable Runs; a Task with a deterministic Verifier reports none unstable
- [ ] The JSON and Markdown reports show the stage and its result

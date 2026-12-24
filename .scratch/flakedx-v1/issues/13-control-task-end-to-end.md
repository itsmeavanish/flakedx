# 13 — The control task, end to end

**What to build:** The first complete Diagnosis. With the three seeded Tasks, `flakedx diagnose` runs every stage and reports the right answer for each: the Flaky Verifier Task is Environment (direct) with no Deciding step; the Intermittent Tool Task is Environment (direct) with the failing command's call as the Deciding step; and a Task that is flaky purely because of the Model is reported as Model, with its Detection limit and caveats. This is the spine's scientific core working for the first time, at no cost beyond the initial Runs.

**Blocked by:** 12 — The procedure: steering evidence, verdicts and Attribution

**Status:** ready-for-agent

- [ ] The seeded Task `model-stochastic-a` loads cleanly: deterministic tools and commands, a Policy Model that gets the task right about 70% of the time from its draw seed, and a manifest declaring the expected Diagnosis
- [ ] A fixed-seed diagnosis of each of the three Tasks produces its expected Attribution
- [ ] The Flaky Verifier Task reports no Deciding step; the Intermittent Tool Task reports the command's call as the Deciding step, identified by tool name and occurrence
- [ ] The control Task is never reported as Environment; its verdict carries the Detection limit and every caveat the spec requires
- [ ] The Diagnosis has the shape in `contracts.md` section 18 and the Markdown report presents the verdicts, bases, Deciding steps, caveats and cost
- [ ] These three end-to-end runs are the core tests and need no network

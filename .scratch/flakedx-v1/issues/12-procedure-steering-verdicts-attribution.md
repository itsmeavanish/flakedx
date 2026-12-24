# 12 — The procedure: steering evidence, verdicts and Attribution

**What to build:** The logic that turns experimental results into a Diagnosis, as one pure function with no I/O. It decides a verdict for each failing Run, summarises them into the Task's Attribution, refuses to blame a volatile tool that did not steer anything, and attaches a Detection limit and caveats to every Model verdict.

**Blocked by:** 11 — Canonical form and the Probe

**Status:** ready-for-agent

- [ ] An Answer split is found when a passing Run asked the same Request key and recorded a materially different answer; a Reaction split when the failing Run's next Action differs from every passing Run's next Action after that key; a Step is steered only when both exist
- [ ] When no passing Run asked the same key, the result is "no comparison", never a split
- [ ] The verdict per failing Run follows the table in the spec: Environment (direct) for an unstable Verifier or a passing replay; Environment (indirect) for a steered Step; otherwise Model
- [ ] The Attribution follows the spec: not-flaky, systematic, a single verdict, mixed with counts, or undetermined when stopped early; a task where every Run failed is reclassified as flaky when any Run is unstable or any replay passed
- [ ] Every Model verdict carries the Detection limit computed from replays, live probes and recorded answers at the failing-path keys, and the caveats the spec lists, each with its reason
- [ ] Deciding steps follow the spec: none for an unstable Verifier; the earliest Step separating passing from failing replays, or the separating set; the earliest steered Step; none for Model
- [ ] Table-driven tests cover every row of every decision table, mixed verdicts, the no-comparison case and the incomplete case

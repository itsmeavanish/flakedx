# 12 — The procedure: steering evidence, verdicts and Attribution

**What to build:** The logic that turns experimental results into a Diagnosis, as one pure function with no I/O. It decides a verdict for each failing Run, summarises them into the Task's Attribution, refuses to blame a volatile tool that did not steer anything, and attaches a Detection limit and caveats to every Model verdict.

**Blocked by:** 11 — Canonical form and the Probe

**Status:** done

- [x] An Answer split is found when a passing Run asked the same Request key and recorded a materially different answer; a Reaction split when the failing Run's next Action differs from every passing Run's next Action after that key; a Step is steered only when both exist
- [x] When no passing Run asked the same key, the result is "no comparison", never a split
- [x] The verdict per failing Run follows the table in the spec: Environment (direct) for an unstable Verifier or a passing replay; Environment (indirect) for a steered Step; otherwise Model
- [x] The Attribution follows the spec: not-flaky, systematic, a single verdict, mixed with counts, or undetermined when stopped early; a task where every Run failed is reclassified as flaky when any Run is unstable or any replay passed
- [x] Every Model verdict carries the Detection limit computed from replays, live probes and recorded answers at the failing-path keys, and the caveats the spec lists, each with its reason
- [x] Deciding steps follow the spec: none for an unstable Verifier; the earliest Step separating passing from failing replays, or the separating set; the earliest steered Step; none for Model
- [x] Table-driven tests cover every row of every decision table, mixed verdicts, the no-comparison case and the incomplete case

## How each criterion was verified

Verified by running, not by reading. The orchestrator ran a full offline Diagnosis of each seeded Task at the default ask and read the report:

- `intermittent-tool-a`, k = 6: 2 of 6 Runs failed. Attribution Environment (direct), 2 of 2 failing Runs. Each verdict's basis named the re-checks (0 of 5 differed) and the replays (10 of 12 and 6 of 12 passed). The Deciding step was `build_report` (call 1) for both, with the evidence "differs in every passing replay and in no failing replay", and the failing and passing answers printed side by side. The Probe classified the one Request key as intermittent, with the pooled error and success shown.
- `flaky-verifier-a`, k = 6: Attribution Environment (direct). The basis was "verifier verdict did not reproduce (4 of 5 repeats differed)". The Deciding step was kind `verifier`: "The workspace was not the difference; the Verifier was".

The tables are tests as data: `steering evidence: the table, as data`, `the Attribution table: every row, as data`, and `the verdict table, as data: the first row whose condition holds wins`, with named cases for mixed verdicts, a Run that is both verifier-unstable and replay-passing, the separating set, an all-fail Task reclassified as flaky, incomplete Diagnoses at every stage, and a Task flaky purely because of the Model.

## Closure note

The implementing agent was cut off by a model-account limit after its thirteenth commit and before its final report. What that leaves unconfirmed:

- **Code review.** The last two commits read as review-driven changes, but the review's completion is not confirmed. The procedure is the project's most important logic and deserves an independent review before the report is written.
- **The agent's own account of deviations and contract additions** was never delivered. The as-built behaviour is what the tests and the two Diagnoses above show.
- **`node_modules` was empty** when work resumed, which made five test files fail to import and hid the real result. After `npm ci`: 469 tests pass, typecheck and lint are clean.

## As built

The procedure is one pure function over plain data: the Runs with their tape-derived Steps, the three experiment records, the configuration and the completeness. It fills the Diagnosis's `attribution` (with each Run's `verdict` and its `basis` in words), `decidingSteps` (identified by tool name and occurrence, kind `verifier | replay | steered | none | separating-set`), `caveats` and `detectionLimit`. The orchestrator calls it after the last stage that ran, so every ask yields a Diagnosis, and a shorter ask is marked with the stages that did not run. The Markdown report renders the verdicts, the Deciding steps and whether the failing Runs agree on them.

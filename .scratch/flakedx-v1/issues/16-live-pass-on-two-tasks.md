# 16 — Live pass on two tasks

**What to build:** The first evidence that FlakeDx works on a real Model, not only on policies. Two Tasks run live against Groq: the Flaky Verifier Task, which does not depend on how the Model behaves, and the control. Each is tuned so the live pass rate is neither zero nor one, diagnosed, and committed as a redacted Diagnosis directory.

**Blocked by:** 15 — Offline benchmark

**Status:** done (2026-12-26)

- [x] Each Task is tuned for the live Model: the opaque tool is the only route to a required, unguessable value, and the instruction says to call it once and not retry — built differently; see below
- [x] The control Task has a difficulty knob, and the setting used is recorded
- [x] `flakedx bench live` runs the named Tasks at k = 8 within a request budget and resumes across daily limits
- [x] Each Task's live pass rate is strictly between zero and one, or the tuning attempt and the adjustment are recorded in the devlog
- [x] Each Diagnosis completes or is reported incomplete with its reason
- [x] The Model name and version, the requests, the tokens and the wall-clock time are recorded
- [x] The Diagnosis directories are committed with secrets absent
- [x] The honest-numbers document is started with these two results

## How each criterion was verified

- **Tuned for the live Model: built differently from the criterion's wording.** Neither live Task has an opaque tool. The Flaky Verifier Task is about the Verifier. The control measures the Model's own stochasticity, and an opaque tool on its path would add the route to Environment (indirect) that the control exists to exclude. The control's knob is its rules: three settings were measured (6 of 6, 4 of 5 and 1 of 6 passed) and the second is the one recorded. A live Task built around an opaque tool is ticket 23's.
- **The setting is recorded:** the difficulty table in `docs/live-run.md`, and three entries of 2026-12-26 in `docs/honest-numbers.md`.
- **Pass rate strictly between zero and one:** the control 0.2500 (2 of 8), the Flaky Verifier Task 0.6250 (5 of 8). The control's tuning measurement had read 0.8; the k = 8 Diagnosis is the measurement and says so.
- **Each Diagnosis completes:** both `complete: true` at stage 2, in `diagnosis.json`. The control's was interrupted by a transport failure after seven Runs and resumed by hand; its `cost.uncounted` names the one Sample discarded unfinished.
- **Model, requests, tokens and time:** `request.json` names the provider; each Tape's `sample_started` names `groq/openai/gpt-oss-20b`; `cost` in each `diagnosis.json`: 38 requests, 19,330 tokens, 231.5 s, and 16 requests, 4,472 tokens, 204.1 s.
- **Committed with secrets absent:** `docs/evidence/live-2026-12-26/`, 605 files. The scanner: 0 findings, 1 known key searched for. The table regenerates with `flakedx bench report docs/evidence/live-2026-12-26/*/result.json`: 2 of 2 scored, each with the expected Attribution.
- **Honest numbers:** the three live entries of 2026-12-26.
- **Found on the way, and fixed:** the benchmark wrote a replicate that had been finished by hand to its closing line and not to its result file. `src/bench/offline.test.ts` pins it.

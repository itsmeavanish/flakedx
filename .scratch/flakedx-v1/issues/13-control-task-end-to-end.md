# 13 — The control task, end to end

**What to build:** The first complete Diagnosis. With the three seeded Tasks, `flakedx diagnose` runs every stage and reports the right answer for each: the Flaky Verifier Task is Environment (direct) with no Deciding step; the Intermittent Tool Task is Environment (direct) with the failing command's call as the Deciding step; and a Task that is flaky purely because of the Model is reported as Model, with its Detection limit and caveats. This is the spine's scientific core working for the first time, at no cost beyond the initial Runs.

**Blocked by:** 12 — The procedure: steering evidence, verdicts and Attribution

**Status:** done

- [x] The seeded Task `model-stochastic-a` loads cleanly: deterministic tools and commands, a Policy Model that gets the task right about 70% of the time from its draw seed, and a manifest declaring the expected Diagnosis
- [x] A fixed-seed diagnosis of each of the three Tasks produces its expected Attribution
- [x] The Flaky Verifier Task reports no Deciding step; the Intermittent Tool Task reports the command's call as the Deciding step, identified by tool name and occurrence
- [x] The control Task is never reported as Environment; its verdict carries the Detection limit and every caveat the spec requires
- [x] The Diagnosis has the shape in `contracts.md` section 18 and the Markdown report presents the verdicts, bases, Deciding steps, caveats and cost
- [x] These three end-to-end runs are the core tests and need no network

## How each criterion was verified

Verified by running, not by reading. 476 tests pass (469 on `main`); `npm run typecheck` and `npm run lint` are clean, on Windows.

1. **The control Task loads cleanly and behaves as declared.**
   - `src/task/manifest.test.ts`, "the seeded Task model-stochastic-a loads cleanly": `loadTask` accepts it. `maxSteps` is 3; the workspace tools are `read_file` and `write_file`; there is no command and no task tool; `expected` reads `{ attribution: model, decidingStep: null, via: null }`.
   - `src/agent/policy.test.ts` drives the committed policy at the Model port seam, with the ctx a Sample gives it: three Model calls (both files read, the total written, a final answer). Draw seed 1 writes 210; draw seed 2 writes 120; the same seed asked again writes the same. Other file contents give other totals (450 and 200), so the answer is worked out from the Observations and not remembered. 201 of the first 300 draw seeds are right, 67%.
   - Checked by mutation: a policy that hardcodes 210, and one that draws 10% instead of 30%, each fail that test.
2. **A fixed-seed diagnosis of each Task gives its expected Attribution.** The first, second and fifth tests of `src/diagnose/verdicts.test.ts`, all on services seed 1:

   | Task | k | Outcomes | Attribution |
   | --- | --- | --- | --- |
   | `flaky-verifier-a` | 4 | pass, pass, pass, fail | Environment (direct), 1 of 1 |
   | `intermittent-tool-a` | 6 | pass, fail, pass, pass, pass, fail | Environment (direct), 2 of 2 |
   | `model-stochastic-a` | 6 | fail, pass, fail, pass, pass, pass | Model, 2 of 2 |

   Each test ends with `assertMatchesManifest`: the Attribution equals the manifest's `expected.attribution`, the failing Runs agree, and each names `expected.decidingStep`.
3. **Deciding steps.**
   - `flaky-verifier-a`: two entries for the failing Run, kind `verifier` (repeats pass, pass, fail, pass, pass) and kind `none` (the replay route: 2 of 3 replays passed, but no Step differs in every passing replay). No entry names an Action, and the report says "The failing Runs agree: none has a Deciding step."
   - `intermittent-tool-a`: one entry per failing Run, kind `replay`, Step 1, actions `[{ tool: build_report, occurrence: 1 }]`, the failing answer printed beside a passing replay's. The report says "The failing Runs agree on the Deciding step: build_report (call 1)."
4. **The control is never Environment, and its verdict carries what the spec requires.** On seed 1: the Verifier is stable (five re-checks on each of six final workspaces, all equal to the original verdict); no replay of a failing Run passed (0 of 3, twice); the Probe holds no Request key; both failing Runs are Model and no Run carries another verdict. Spec section J, bullet by bullet: the Detection limit is `detectionLimit(3)`, with the count beside it `{ replays: 3, liveProbes: 0, recordedAnswers: 0 }`; no volatile, cosmetic or unprobed key exists, so each per-Run caveat list is empty; the two method limits are present, and the caveats are exactly those two and the Agent caveat. The control's other two readings are pinned too: services seed 2 with k = 2, both Runs fail, every verdict is Model, the Attribution is `systematic`, and each verdict still carries its Detection limit; services seed 32 with k = 6, every Run passes, `not-flaky`, Stage 0 alone. Through the CLI (`src/cli/spawn.test.ts`) at k = 8 with every count at its default, on the system rng: every failing Run is Model with `detectionLimit(12)` (0.0561 half the time, 0.2209 in 19 of 20); a draw with no failing Run is honestly `not-flaky`.
5. **Shape and report.** `assertSection18Shape` reads `diagnosis.json` from disk for each of the five Diagnoses (the three Tasks, and the control's other two readings): the top level is exactly section 18's fourteen fields plus the two recorded additions (`replays`, `probe`), and each leaf has the section's keys and vocabulary. `assertReportPresents` checks the sections in section 21's order, each verdict beside its basis, each failing Run named under Deciding steps, every caveat, and the cost. The control's report is also read line by line: the headline, each verdict's three bases and its Detection limit together, "A Model verdict names what varies; it does not assign blame.", the Deciding steps as none, and the three caveats each with its reason.
6. **No network.** The end-to-end runs call `forbidSockets` first: `Socket.prototype.connect`, the one path every outbound connection takes, is replaced for the test's duration so any attempt fails and is remembered, and the test fails after if anything tried. Checked by mutation: a swallowed `net.connect` inside the run fails the test, naming the attempt. The CLI test passes its child an environment with no key-like variable. The whole cost of each Diagnosis is Stage 0's: 18 requests for the control at k = 6, 24 at k = 8.

## The seeds the tests rely on

- **Policy draw seeds:** 1 is a right draw (210), 2 a wrong one (120). The policy draws `rng.int(10) < 3` once, from `createRng(drawSeed).fork('flakedx-policy')`.
- **Services seed 1**, for a fresh Diagnosis (which draws its id first, then each Sample's id and draw seed): with k = 6 the control draws fail, pass, fail, pass, pass, pass and `intermittent-tool-a` draws pass, fail, pass, pass, pass, fail; with k = 4 `flaky-verifier-a` draws pass, pass, pass, fail.
- **Services seed 2**, k = 2: fail, fail. **Services seed 32**, k = 6: six passes.
- The rule (`int(10) < 3`, the sibling Tasks' own way of drawing three in ten) was fixed before any seed was looked at, and seed 1 is the seed the other two Tasks' tests already used. Nothing was tuned to make it land. A resumed Diagnosis draws no id, so its first draw differs.

## As built

`tasks/model-stochastic-a/` is committed:

- `flakedx.task.json`: id `model-stochastic-a`, `maxSteps` 3, workspace tools `read_file` and `write_file`, no command, no task tool, Verifier `node verify.mjs`, `drawSeed` 20261226, `expected { attribution: model, decidingStep: null }` with no `via`, `policy ./policy.mts`.
- `workspace/rates.txt` (three rates), `workspace/order.txt` (a method and a count) and `workspace/verify.mjs`. The Verifier reads no seed, no clock and no environment variable: it works the total out from the same two files and requires `total.txt` to hold exactly that number.
- `policy.mts`: reads both files, writes the order's items times the rate of the method it names; on three draw seeds in ten takes the first rate listed instead, in good faith. The answer comes from what the tools answered, so the policy is a statement about behaviour, not a constant.

The end-to-end tests live beside the existing ones, in `src/diagnose/verdicts.test.ts` (now the core tests) and `src/cli/spawn.test.ts`. Three shared checks close every per-Task run, so the three end-to-end runs are still the only full ones.

## Deviations

1. **"Every key is stable" is vacuous on the control, and that is the finding.** The Task has no opaque tool, as the briefing preferred, so it has no Request key and the Probe classifies nothing (`keys: 0`, every class zero). The tools' determinism is shown by the Scripted replays instead, which is where ADR-0003 puts it: a failing Run's own Actions were re-issued three times (twelve at the defaults) and answered as the Run did, failing every time, and all six Runs' reads returned identical text.
2. **Two wordings changed in production code**, under the briefing's "if the current wording is unclear, improve it and test the new wording". Both are test-first and neither changes a decision.
   - `src/report/markdown.ts`: a Stage 2 section with no Request key used to describe live repetitions that never ran and to print a Detection limit over them. It now says "No opaque tool was asked in any Run or replay, so there was no question to put to the Environment again. Nothing was probed." and prints no limit over repetitions. This is the control's own report, and `flaky-verifier-a`'s. The Diagnosis JSON is unchanged.
   - `src/diagnose/procedure.ts`: the third basis of a Model verdict read "no material key on the path steered the Model", which implies keys were examined. On a path with no Request key it now reads "no Request key on the path: no opaque tool was asked, so no answer could steer the Model". A path with keys keeps the old words. Two existing pins were updated; one new unit test pins both branches.
3. **`forbidSockets` patches a global in tests.** The spec's one-seam rule says nothing is doubled but the Model port. The guard doubles nothing the code consumes: the code under test never sees it unless it reaches for the network, which is the one thing the criterion forbids. It is kept because "needs no network" is otherwise only a comment.
4. **`expected` carries no `via`.** Ticket 09 made `via` optional and limited it to the three Environment routes; a Model expectation omits it and loads as `null`. The load test pins that.
5. **The CLI test takes about 10 seconds** on the dev machine, the heaviest in the suite: k = 8 and the default twelve replays for every failing Run. It is the only place the control's Detection limit is seen at its default, and k = 8 leaves about one draw in 18 without a failing Run.
6. **The method's limits are the Diagnosis's caveats, not each verdict's**, as ticket 12 decided. On the control the per-Run caveat lists are empty and the two limits stand once under "## Caveats". That is why the criterion is verified on both lists: the per-Run ones exactly empty, the Diagnosis's exactly three.
7. **`systematic` and `not-flaky` are pinned on the control too.** The ticket does not ask for them, but a deterministic Environment has exactly three readings by its draw, and "never Environment" is only shown across all three.

## Contract additions

Recorded here, where tickets 09 to 12 recorded theirs, for section 23.

1. **Markdown, Stage 2 with no Request key (section 21).** When `probe.keys` is 0, the section says that no opaque tool was asked and nothing was probed, keeps the count line, and prints no Detection limit over live repetitions. `probe.detectionLimit` in the JSON is unchanged.
2. **`attribution.perRun[].basis`, Model verdict (section 18).** The steering row's words depend on whether the path holds a Request key: "no Request key on the path: no opaque tool was asked, so no answer could steer the Model", or "no material key on the path steered the Model".
3. **`expected.via` (section 5).** Absent for a Model expectation; `null` after validation. First exercised by this Task.
4. **No new seam.** The Model port is still the only one; `forbidSockets` is a guard that fails a test, not a double the code runs on.

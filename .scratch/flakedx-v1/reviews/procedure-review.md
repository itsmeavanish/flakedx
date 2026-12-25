# Review: the procedure, independently

Reviewed: `main` at `b8a2e63`, in an isolated worktree, offline. Nothing under `src/` was changed. Every finding below was produced by running the code under review: the pure functions (`decideProcedure`, `assembleDiagnosis`, the report renderers) on the smallest inputs that show the fault, and, for the ones that matter most, the whole of `runDiagnose` on small fixture Tasks with their own Policy Models. No provider was named, no key was read, no ledger was touched.

## 1. Summary

**18 findings: 6 critical, 3 major, 9 minor.** The spine of the procedure is sound: the statistics are exact, the verdict table is applied in the order the spec states, no row reads a stage that did not run, and every Attribution row behaves as specified. The faults are in what the procedure takes as evidence and in what the reports say about it.

**The most important finding is number 1.** The Reaction split counts an Action that the Model requested *in the same decision* as the call that asked the key, that is, before the answer existed. A Model that asks a tool and acts in one turn, a completely ordinary thing for an agent to do, is credited with reacting to an answer it had not received. Run end to end, a task whose Model fails only because of its own draw is diagnosed `Environment (indirect) — 5 of 5 failing Runs`, with the report saying "An Answer split and a Reaction split both sit here."

| Severity | Count | Findings |
| --- | --- | --- |
| Critical: a wrong verdict or Attribution can be produced, or an untrue sentence reaches a report | 6 | 1, 2, 3, 4, 5, 6 |
| Major: a wrong number, or a misleading gap | 3 | 7, 8, 9 |
| Minor: clarity, naming, a missing test | 9 | 10 to 18 |

In one line each:

1. **Critical.** The Reaction split accepts an Action from the same Step as the key's call. A Model-caused failure becomes Environment (indirect).
2. **Critical.** A Verifier that randomly *passes* wrong work turns a Model-caused failure into Environment (direct), and the report says "The workspace was not the difference; the Verifier was." The code follows spec section J's table to the letter; the table itself is at fault.
3. **Critical.** The Reaction split is also satisfied when the Run was cut off at its Step limit and the Model never reacted at all; the report says "nothing — the Run ended."
4. **Critical.** When a Run's final workspace cannot be restored, Stage 1a is not run on it, yet the report prints "The Verifier is stable: every Run's verdict reproduced over five re-checks."
5. **Critical.** A resume never checks the Agent profile a Tape records. Runs written by profile a1 and by a2 are pooled under one Attribution, and the report names only a2. Shown with the real a1 code from this repository's history.
6. **Critical.** The Detection-limit sentence, in both reports, reads as the opposite of what `at95` means. It errs against the tool.
7. **Major.** A Model verdict's Detection limit counts each of the Run's replays twice, so the limit is more optimistic than the executions warrant (102 trials where 90 executions observed the key).
8. **Major.** Stage 2's text says every question was asked again, and prints a limit "over 20 live repetitions", when keys were left unprobed or nothing ran at all.
9. **Major.** A steered verdict on a Run whose Verifier could not be re-checked carries no word of the route that went untested; the Model verdict on the same Run does.
10. to 18. **Minor.** The replay record is trusted over the replay Tapes; numeric ids survive canonicalisation with no caveat; a Deciding step names every Action of its Step; four wording faults; a bound rounded down; a failing replay that errs differently defeats the replay-route Deciding step.

Baseline: `npm test` passes on the review branch (642 tests) before any file of this review was added.

## 2. Findings

Each finding names the file and line, what the code does, what it should do and on whose authority, the smallest input that shows it with what was observed, whether the existing tests cover it, and a suggested fix. Section 5 says how to re-run every demonstration.

### Critical

#### 1. The Reaction split counts an Action the Model requested before it saw the answer

- **Where.** `src/diagnose/procedure.ts:719-725` (`nextAction`), used at `:675` for the failing Run and at `:680` for each passing comparator. The Step is assembled by `src/agent/loop.ts:99-118`, which executes every Action of one decision in order.
- **What the code does.** When the Action that asked the key is not the last of its Step, `nextAction` returns `run.steps[stepIndex].actions[actionIndex + 1]`. That Action was requested in the same Model response as the call. The loop had not run the call yet; the Observation did not exist. Any Action in that position counts, however unrelated to the answer.
- **Why it is wrong.** `CONTEXT.md:51` defines a Step as "One decision by the Model, plus the Actions it requested and the Observations they returned", so two Actions of one Step share one decision. `CONTEXT.md:156` defines Environment (indirect) as "The Environment answered a question differently and the Model's next Action changed with it"; an Action requested before the answer cannot have changed with it. Spec section J (`spec.md:193`) says "F's next Action", and the Solution (`spec.md:25`) describes the check as whether a failing run got a different answer "and then take a different next Action". The steered caveat says the Tapes do not show "that the answer is what changed the Action"; here the Tape shows that it could not have.
- **Smallest input.** `.scratch/reviews/procedure/demo-reaction-split.ts`, part A. The failing Run and the passing Run each begin with one Step whose Actions are `[lookup_runtime, write_file]`. The lookup answers differ (4.19.2 against 4.21.0) and so do the writes. Observed: verdict `environment-indirect`; basis `material key lookup_runtime (call 1) at Step 1 steered: answer split and reaction split`; `failingNextAction` is the `write_file` of the same Step. Part A2 shows the successor need not even touch the workspace: a `list_dir` after the call gives the same verdict.
- **End to end.** `.scratch/reviews/procedure/demo-steering-e2e.ts`, Task `same-step-steering`. The Policy Model requests, in one decision, `lookup_runtime` and `write_file` of a version drawn from its own rng (stale on 30% of draws); the write never reads the lookup's answer. Observed: `Flaky: 5 of 10 Runs failed. Attribution: Environment (indirect) — 5 of 5 failing Runs.` Every failing Run is steered at Step 1. In the first one the Run got the *good* answer (4.21.0) and the passing Run it is compared with got the stale one; the "reaction" is the write the Model had already requested. The Markdown says `An Answer split and a Reaction split both sit here.`
- **A second symptom.** With two opaque calls in one Step (`.scratch/reviews/procedure/edge.ts`), the *second* is the one called steered, only because the first's same-Step successor matches the passing Run's.
- **Existing tests.** No. `consultingRun` (`src/diagnose/procedure.test.ts:275-287`) always places the next Action in Step 2. No committed Task's policy puts another Action beside an opaque call.
- **What I could not measure.** How often a real Model does this. The committed live Tapes (8 Runs of one `write_file` each) hold no Step with more than one Action, and I ran no Model. The finding rests on the reference Agent's contract, several Actions to a decision (`src/agent/loop.ts:99-118`), and on its own control policy `model-stochastic-a`, which sends two `read_file` in one.
- **Suggested fix.** `nextAction` must never return an Action from the Step that asked the key: look only at `run.steps.slice(stepIndex + 1)` and take the first later Step that has Actions. Add the same-Step case as a row of the steering table in `procedure.test.ts` and as a fixture Task. The spec's "next Action" would be clearer as "the first Action of a later Step".

#### 2. A Verifier that randomly passes wrong work makes a Model-caused failure Environment (direct)

- **Where.** `src/diagnose/procedure.ts:388` (row 1 of the verdict table); `src/experiments/reverify.ts:178` (`unstable` is true when any repeat differs, in either direction); the sentence at `src/report/markdown.ts:331-332` and `src/report/html-decision.ts:162`.
- **What the code does.** One re-check that differs from the original verdict makes a failing Run Environment (direct). For a failing Run that covers two opposite situations: the Verifier usually *passes* the workspace (it failed good work), and the Verifier usually *fails* the workspace but sometimes lets it through. The second is reported with the first's words.
- **Why it is wrong.** `CONTEXT.md:153` defines Environment (direct) as "The Environment alone changed the Outcome". When 4 of 5 re-checks fail the Run's workspace, the Verifier confirmed the fail. The report then prints spec section J's sentence (`spec.md:226`), "The workspace was not the difference; the Verifier was", which is false when every failing Run's workspace is wrong, as it is in the demonstration below. A reader would go and fix the Verifier's flakiness and be left with a task that still fails on every wrong answer.
- **The code is faithful to the spec.** Stage 1a's finding (`spec.md:179`), row 1 of the verdict table (`spec.md:200`) and the Deciding-step table (`spec.md:226`) all say what the code does. The fault is in the table, which never asks which way the verdict failed to reproduce. The fix is an amendment to spec and code together.
- **Smallest input.** End to end, `.scratch/reviews/procedure/demo-verifier-e2e.ts`, part C, Task `lenient-verifier`. The Policy Model writes the wrong word on 30% of its own draws. The Verifier passes correct work always and wrong work on 30% of seeds. Observed: `Flaky: 2 of 10 Runs failed. The Verifier is flaky: 4 of 10 verdicts did not reproduce. Attribution: Environment (direct) — 2 of 2 failing Runs.` Every failing Run wrote the wrong word; passing Runs wrote either. The re-checks of the two failing Runs were `pass,fail,pass,fail,fail` and `fail,pass,fail,fail,fail`. The reports say `Run s-3f6e842059c3 — verifier: no Step. The workspace was not the difference; the Verifier was` and `The failing Runs agree: none has a Deciding step.`
- **Existing tests.** No. `reverifyOf` (`src/diagnose/procedure.test.ts:104-117`) flips 2 of 5 repeats in whichever direction the original verdict points, and no test asks which verdict the majority holds. The seeded Flaky Verifier class only ever fails correct work (`spec.md`, section K).
- **Suggested fix.** For a failing Run, let the Verifier route explain the failure only when the re-checks disagree with the original verdict in majority. When the majority confirms the fail, keep the instability as a finding about the Verifier, but decide the Run by the rows below and carry a caveat such as "the Verifier passed this workspace in 2 of 5 re-checks: a lenient Verifier can hide wrong work." At the least, the Deciding-step sentence should state the split instead of asserting the workspace was not the difference. The replay route deserves the same look: "1 of 12 scripted replays passed" is followed by "the Environment decided its Outcome" (`spec.md:185`).

#### 3. The Reaction split is satisfied by a Run the Step limit cut off

- **Where.** `src/diagnose/procedure.ts:719-725` again, lines 722 to 724: past the key's Step it skips every Step without Actions and returns `null` when none is left. `run.stopped` (set at `src/diagnose/assemble.ts:326`) is never consulted. The sentence is at `src/report/markdown.ts:400` and `src/report/html-decision.ts:288`.
- **What the code does.** A failing Run whose Model took no later Action has `next = null`. `null` differs from every Action, so when a passing Run that asked the same key acted next, the Reaction split holds.
- **Why it is wrong.** If the Run stopped at its Step limit, the Model made no decision after the answer: nothing reacted, and the report's "nothing — the Run ended" hides that the apparatus ended it. If the Model's next decision was malformed (no Action, an error Observation), it did react, wrongly, and `nextAction` skips that Step and again reports "nothing".
- **Smallest input.** `.scratch/reviews/procedure/demo-reaction-split.ts`, part B. Observed: `environment-indirect`, `failingNextAction: null`, `Reaction split — what the failing Run did next: nothing — the Run ended.`
- **End to end.** `.scratch/reviews/procedure/demo-steering-e2e.ts`, Task `step-limit-steering`. Step 1 asks the registry; on 30% of its draws the Model's second decision is a `write_file` with no path, which executes nothing, and with `maxSteps` 2 the loop stops. Observed: `Flaky: 5 of 10 Runs failed. Attribution: Environment (indirect) — 5 of 5 failing Runs.` Each failing Run reads `lookup_runtime > MALFORMED`, `stopped: step-limit`. Its Deciding step says `what the failing Run did next: nothing — the Run ended`, while the same Run's heading in the HTML timeline says `stopped at its Step limit`.
- **Existing tests.** No. The suite's only Run with no next Action is a *passing* comparator (`src/diagnose/procedure.test.ts:374-380`), and its comment makes this finding's assumption: "its next Action (none) differs from the failing Run's like every other passing Run's does."
- **Suggested fix.** Once finding 1's fix restricts the search to later Steps: a later Step with no Actions is a reaction ("a decision that could not be executed", or the Model's reply) and should be described as such; no later Step at all with `stopped === 'step-limit'` is no Reaction split, with the reason "the Run stopped at its Step limit before the Model could react" in the caveats. A Model reply that ended the Run is a genuine reaction and may stay.

#### 4. Stage 1a says every verdict reproduced when no Run was re-checked

- **Where.** `src/report/markdown.ts:145-149` and `:161-165`; `src/report/html-stages.ts:123` and `:128`. The record that leads there is written at `src/experiments/reverify.ts:125-138`; `src/diagnose/assemble.ts:103` then sets `flakyVerifier` to false because no entry is unstable.
- **What the code does.** When a Run's final workspace cannot be restored, Stage 1a records zero repeats for it, and the Diagnosis's caveats say "N of n Runs could not be re-checked". The Stage 1a section of each report is written from `flakyVerifier` alone, so with nothing unstable it prints the full experiment: "Every Run's final workspace was restored and the Verifier ran five more times", "The Verifier is stable: every Run's verdict reproduced over five re-checks from a fresh restore", "No Run is verifier-unstable." The progress line says the same (`src/diagnose/index.ts:376-379`).
- **Why it is wrong.** Three sentences state an experiment that did not happen. `flakyVerifier: false` is a finding the stage could not make. Spec section L (`spec.md:262`) asks that every claim sit beside its experiment, and ADR-0001 counts "honestly report not shown" as a consequence of the decision to diagnose by experiment. The per-Run basis lines and the caveat do say what happened, which is why this is a report fault and not a wrong verdict; a reader of the Stage 1a section alone is told the opposite.
- **Smallest input.** End to end, `.scratch/reviews/procedure/demo-verifier-e2e.ts`, part D, Task `mutating-verifier`: the seeded Flaky Verifier, which also appends a line to `checks.txt`, a file the workspace already held. Observed: `experiments/reverify.json` holds 10 entries with 0 re-checks; the cost line says `stage 1a's 0 Verifier re-checks (0 ms)`; the Markdown Stage 1a section prints all three sentences above; the caveats say `10 of 10 Runs could not be re-checked: their final workspace could not be restored from what the Verifier left behind.` The HTML row reads `Each Run's final workspace restored and the Verifier run again: 10 Runs, five re-checks each … The Verifier is stable: every Run's verdict reproduced`.
- **How ordinary the trigger is.** Any Verifier or test runner that rewrites a file the final snapshot held: a log, a snapshot file, a lockfile. The code foresees it (its comment: "The honest record is zero repeats, not an invented verdict").
- **Existing tests.** No. `src/diagnose/assemble.test.ts:326` checks the caveat. `src/report/markdown.test.ts:199-226` and `src/diagnose/index.test.ts:613` pin the stable sentence for fully re-checked Diagnoses. Nothing renders a Stage 1a section over a record with no repeats.
- **Suggested fix.** The reports render from the Diagnosis JSON alone, so the count must be in the JSON. The shape has `reverify: { flakyVerifier, unstableRuns }` (contracts section 18); add which Runs were not re-checked, and let `flakyVerifier` be `null` when nothing was re-checked. Then write the section from the counts: how many were restored and re-checked, how many could not be, and never "stable" or "every Run" while the second number is above zero. This needs a line in contracts section 18.

#### 5. A resume pools Runs from two Agent profiles and the report names one

- **Where.** `src/diagnose/index.ts:205-216` (what a resume checks: the Task hash and `versionsCompatible`); `src/diagnose/version.ts:21` (major and minor only); `src/diagnose/procedure.ts:168` (the Agent caveat, in the running profile's words). Nothing under `src/diagnose/` reads `agentProfileVersion`.
- **What the code does.** `deriveState` reads every Tape on a resume and ignores the profile each one records. The Diagnoses a resume writes carry one caveat, naming the profile that is running now.
- **Why it is wrong.** `CONTEXT.md:41-42`: an Agent profile "is versioned, and every Tape records which version produced it". The record is there so that it can be checked. Contracts section 10 (`contracts.md:199`) says of the a1 Diagnoses that they "say a1 on their Tapes and stay as recorded". A Diagnosis whose Runs come from two Agents has a pass rate and a set of verdicts over two different things, under one Attribution, and a caveat that is untrue for some of its Runs. The version gate does not see the change: `package.json` has read `0.1.0` since before profile a1 became a2 (commit `35a3c44` of 2026-12-24, then `8108a67` of 2026-12-25).
- **Smallest input.** `.scratch/reviews/procedure/demo-resume.ts`, part J. It takes the real a1 code from this repository's history (commit `1e49cd2`, the last commit before a2; package version 0.1.0) and runs it on the fixture Task `stable-tool-model` with k = 6 and a budget of 12 requests: three valid Runs, their Tapes say `a1`, stopped by the budget. It then resumes that directory with the code under review. Observed: the resume is not refused and completes at stage 2; the six Run Tapes read `a2, a1, a1, a2, a2, a1` by sample directory; the Attribution is `model`; the report's only word on the Agent is `Results describe FlakeDx's reference Agent (profile a2), not any other agent.`; `diagnosis.json` says nothing else about which Agent a Run used.
- **Existing tests.** No. `src/diagnose/index.test.ts:266` covers a changed Task hash and a changed FlakeDx version. No test under `src/diagnose/` mentions `agentProfileVersion`.
- **Suggested fix.** On resume, read `agentProfileVersion` from each finished Tape's `sample_started` (the state already walks them) and refuse with exit 2 when any differs from `AGENT_PROFILE_VERSION`, as the version check does. Contracts section 17 (`contracts.md:304`) should say so beside the Task hash and the version.

#### 6. The Detection-limit sentence reads as the opposite of what `at95` means

- **Where.** `src/report/wording.ts:197-200` (`limitRates`), through `detectionLimitText` (`:185-190`, beside every Model verdict and at Stage 0) and `probeLimitText` (`:193-195`, Stage 2), in the Markdown and the HTML alike.
- **What it says.** `a misbehaviour rate of 0.0561 would still be missed half the time, 0.2209 in 19 of 20 diagnoses.` One verb governs both numbers, so the sentence says that a rate of 0.2209 is missed in 19 of 20 diagnoses. The docstring above it says the same: "the one missed half the time, and the one missed in 19 of 20".
- **What is true.** `at95` is the rate that is missed in 1 of 20 and found in 19: `(1 − 0.2209)^12 = 0.05`. The HTML page's own Detection-limit section says so (`src/report/html-limits.ts:50`, `:66`, `:118`): "below 0.2209, about once in 20". So the page's verdict rows contradict its limit section, and the Markdown report, the one meant for CI, carries only the inverted sentence. The sentence is in the committed evidence too (`docs/evidence/live-2026-12-25-flaky-verifier-a/report.md:22`).
- **Smallest input.** `.scratch/reviews/procedure/demo-reports.ts`, part E. Observed for 12 and for 20 trials: `P(missed)` at the first printed rate 0.5000, at the second 0.0500.
- **Existing tests.** They pin the sentence as it stands: `src/report/markdown.test.ts:524` and `:903`, `src/report/html.test.ts:502` and `:628`, `src/diagnose/stage2.test.ts:259`, `src/cli/spawn.test.ts:611`; `src/report/html.test.ts:1179` pins the correct wording of the same number.
- **Suggested fix.** "…would still be missed half the time; a rate of 0.2209 would be found in 19 of 20 diagnoses, and missed about once in 20." Correct the docstring. The fault makes the tool look weaker than it is, which is the forgiving direction, but it is still an untrue sentence in every report that carries a limit.

### Major

#### 7. A Model verdict's Detection limit counts each of the Run's replays twice

- **Where.** `src/diagnose/procedure.ts:532-541` (`modelCarries`). The pool it sums is built by `src/experiments/probe.ts:399-424`, which walks the replay Tapes too (`:411`).
- **What the code does.** `trials` is the number of replays plus live probes plus recorded answers at the path keys, and "recorded answers" is every answer the Tapes hold for those keys. Each of the Run's 12 replays re-asks the keys on the path, so each replay's answer is in `recorded`: the same execution is counted once as a replay and again as a recorded answer.
- **Why it is wrong.** `CONTEXT.md:138-139` defines the Detection limit over "a given number of repetitions", and one execution is one repetition. Spec section J (`spec.md:216`) asks for the limit over "the number of replays, live probes and recorded answers at the failing-path keys"; the spec does not notice that the replays' answers are recorded answers at those keys. The arithmetic is the spec's; the number is too optimistic by the Run's own replay count.
- **Smallest input.** End to end, `.scratch/reviews/procedure/demo-detection-limit-e2e.ts`, part F, Task `stable-tool-model` (the control of `model-stochastic-a` behind a stable named command). Observed for a Model verdict with one key on its path: `trials = { replays: 12, liveProbes: 20, recordedAnswers: 70 }`; the 70 recorded answers at that key come from the failing Run itself (1), passing Runs (9) and Scripted replays (60: this Run's 12 and the other failing Runs' 48). Executions that observed the key: 90. Reported limit over 102 trials: at50 0.0068, at95 0.0289. Over the 90 executions: at50 0.0077, at95 0.0327.
- **What the reader can see.** The report itemises the three counts ("12 replays, 20 live probes, 70 recorded answers at the Request keys on this Run's path", `wording.ts:203-209`), which shows the overlap only to a reader who knows the replays are inside the 70.
- **Existing tests.** No. `src/diagnose/procedure.test.ts:538-583` pins 54 = 12 + 25 + 17 from hand-chosen `recorded` counts, and the fixture's replays never add recorded answers, so the overlap cannot appear. No end-to-end test asserts `trials` for a Run with a key on its path (`src/diagnose/verdicts.test.ts:615-617` is the control, which has none).
- **Suggested fix.** Count executions: replays, plus live probes, plus recorded answers whose sample is not one of this Run's replays. Say in the sentence which executions were counted. Amend `spec.md:216` to match.

#### 8. Stage 2's text claims more than ran, and prints a limit over repetitions that never happened

- **Where.** `src/report/markdown.ts:223-231` and `:257-259`; `src/report/html-stages.ts:192` and `:196`. The Probe's limit itself is the configured count: `src/diagnose/assemble.ts:252-255`.
- **What the code does.** Whenever the Probe holds any key, Stage 2 opens with "Every recorded question to an opaque tool was asked of the Environment again — the pre-state restored, the tool executed live, a fresh restore and a fresh draw seed each time", whether or not some or all keys were probed. It also prints "Detection limit over 20 live repetitions per failing-path key", taken from `config.probeFailingReps` rather than from what ran. Further down the same section the class counts and "N key(s) were not probed" correct the opening sentence; nothing corrects the limit.
- **Smallest input.** End to end, `.scratch/reviews/procedure/demo-detection-limit-e2e.ts`, part G, Task `skipped-tests` asked to probe no key off the failing paths (`probeOtherKeys: 0`). Observed Markdown: `Every recorded question to an opaque tool was asked of the Environment again — the pre-state restored, the tool executed live …`, then `Of 1 Request key(s): 0 stable, 0 cosmetic, 0 semantic, 0 intermittent, 1 unprobed.`, then `Detection limit over 20 live repetitions per failing-path key: a misbehaviour rate of 0.0341 would still be missed half the time …`. Nothing was executed live.
- **Why it is wrong.** Spec section L (`spec.md:262`): every claim beside its experiment. A limit "over 20 live repetitions" over zero repetitions is a wrong number.
- **Existing tests.** Partly. `src/report/markdown.test.ts:910-916` renders an unprobed key and asserts the class counts and the "not probed" line; it does not assert the opening sentence or the limit. `src/diagnose/stage2.test.ts:259` pins the limit's wording for the fully probed case.
- **Suggested fix.** Write the opening sentence from the counts ("every key on a failing path was asked again; k of n keys were not probed"). Print the Probe's limit only when at least one live repetition ran, and over the fewest any failing-path key received.

#### 9. A steered verdict says nothing of a Verifier route that went untested

- **Where.** `src/diagnose/procedure.ts:414-430` (the steered branch returns `caveats: [STEERED_CAVEAT]` alone), against `:501-508`, where a Model verdict on the same Run carries "the Verifier could not be re-checked on this workspace: a verdict that did not reproduce is not ruled out."
- **What the code does.** When a Run's Verifier could not be re-checked, row 1 of the verdict table was not tested for it. If the Run is steered, the verdict is Environment (indirect) with one caveat, and the untested route that would outrank it goes unmentioned on that verdict.
- **Why it is wrong.** First match wins (`spec.md:196-202`): an unstable Verifier outranks a steered key. A verdict that owes its row to an experiment that did not run should say so, as the Model verdict does. Contracts section 18 (`contracts.md:349`): a verdict's caveats "say what it does not rule out". The Diagnosis-level caveat "N of n Runs could not be re-checked" is present, which keeps this to a gap on the verdict.
- **Smallest input.** `.scratch/reviews/procedure/demo-reports.ts`, part H. Observed: with the failing Run's re-checks empty and the Run steered, the verdict is `environment-indirect` and its only caveat is the steered one; with the same re-checks and the Run not steered, the verdict is `model` and its first caveat is the Verifier's.
- **Existing tests.** No. `src/diagnose/procedure.test.ts:603` covers the Model verdict only.
- **Suggested fix.** Attach the un-re-checked caveat to every verdict on such a Run, Environment (indirect) and Environment (direct) by the replay route included.

### Minor

#### 10. The replay record is trusted over the replay Tapes

- **Where.** `src/diagnose/index.ts:657-696`: each replay's Tape is read for its answers and its cost (`:666`), but its outcome is taken from the record (`:683`).
- **What and why.** Contracts section 17 (`contracts.md:302`) states the rule for `state.json`, "a cache derived from the Tapes on every resume, never trusted over them". The replays are the one experiment with Tapes, and the one whose result is read from a record instead. No flow I could find writes a record that disagrees with its Tapes; the record is checked for shape and for agreeing with itself (`:840-873`), not with the Tape beside it.
- **Smallest input.** `.scratch/reviews/procedure/demo-resume.ts`, part I. With one entry of `experiments/replays.json` edited from `fail` to `pass`, the resumed Diagnosis changes that Run from `model` to `environment-direct`, basis `1 of 12 scripted replays passed`, and the Markdown prints `the Run's Actions can succeed; the Environment decided its Outcome`; the replay's Tape still records a failing Verifier.
- **Existing tests.** `src/diagnose/index.test.ts:1095` covers reuse and re-run, not agreement with the Tapes.
- **Suggested fix.** Take each replay's outcome from its Tape's `verifier` event, as the answers are, and let a record that disagrees make the stage run again.

#### 11. Differences that are cosmetic to a reader are material to the Probe, and no caveat says so

- **Where.** `src/canon/canonical-form.ts:22-23` names the gaps ("date-only strings, purely numeric long ids, and case differences survive"); `src/experiments/probe.ts:158-172` classifies by that form.
- **What and why.** By contracts section 15 the code is right: the masks listed there are the masks applied. But a tool that prints a numeric request id or a bare date makes its key `semantic`, and an Answer split follows. `volatileFields` mask JSON only, so a Task author cannot mask it in free text, and the Diagnosis never tells the reader that "material" rests on masks with these holes.
- **Smallest input.** `.scratch/reviews/procedure/demo-reports.ts`, part P. `request 48213376 accepted: 3 rows written` against `request 91750421 accepted: 3 rows written`, and `snapshot of 2026-12-25 is ready` against `… 2026-12-26 …`: `classifyKey` says `semantic` for both; with a differing next Action the verdict is `environment-indirect`.
- **Existing tests.** `src/canon/canonical-form.test.ts` records the gaps as known. No test carries them into a verdict or a caveat.
- **Suggested fix.** A caveat beside every steered verdict and every material key: that materiality is decided by the canonical form, which lets numeric ids, date-only strings and case through.

#### 12. A Deciding step names every Action of its Step, not the one whose answer differed

- **Where.** `src/diagnose/procedure.ts:754-756` (the steered Step) and `:580-582` (the replay route).
- **What and why.** Contracts section 5 (`contracts.md:125`) has a Task declare its expected Deciding step as one Action by tool and occurrence, and section 22 (`contracts.md:446`) scores `decidingActual` as that Action only when a single one is named, "null … [when] a Step names several Actions". A Step of `[read_file, run_tests]` whose `run_tests` alone answers differently is reported as `read_file (call 2), run_tests (call 1)`, and scored as no single step.
- **Smallest input.** `.scratch/reviews/procedure/demo-reports.ts`, part N. Observed Markdown: `Run s-f — replay: Step 2 — read_file (call 2), run_tests (call 1). The Step differs from the Run in every passing replay and in no failing replay`.
- **Existing tests.** No; every fixture Step in `src/diagnose/procedure.test.ts` has one Action.
- **Suggested fix.** Name the Actions of the Step whose answers differ in every passing replay (for the steered Step, the one Action that asked the key), and keep the Step number in the evidence.

#### 13. "Where every passing Run that reached it went on", when one of them replied

- **Where.** `src/report/wording.ts:169`.
- **What and why.** The divergence's sentence for a malformed Step says every passing Run that reached it "went on". A passing Run may have replied there, since `differs` (`src/diagnose/divergence.ts:96-103`) counts a reply as different from a malformed decision.
- **Smallest input.** `.scratch/reviews/procedure/demo-reports.ts`, part L. Observed Markdown: `where it differed: at Step 2 this Run made a decision that could not be executed, where every passing Run that reached it went on (2 passing Runs).`, and the fence beneath it: `passing Runs: replied with no tool call: "Nothing to do."`
- **Existing tests.** No; in `src/diagnose/divergence.test.ts:85` the passing Runs act.
- **Suggested fix.** "did otherwise", as the reply case already says (`wording.ts:174`). The divergence describes and never decides (confirmed: it is read only by the two renderers), so this is a sentence fault.

#### 14. A failing replay that errs differently defeats the replay-route Deciding step

- **Where.** `src/diagnose/procedure.ts:555-563`.
- **What and why.** A Step separates when it "differs from the Run" in every passing replay and in no failing replay, and "differs" is any material difference. Run: the command times out. Passing replay: it succeeds. Failing replay: it fails with another error. The failing replay differs from the Run, so the Step does not separate, although success against error is exactly what separates passing from failing there.
- **Smallest input.** `.scratch/reviews/procedure/demo-reports.ts`, part O. Observed: kind `separating-set`, `No single Step differs from the Run in every passing replay and in no failing replay (1 passing, 1 failing).`
- **The spec's wording allows either reading** (`spec.md:227`): "the earliest Step whose material difference from the Run appears in every passing replay and in no failing replay". The code takes the looser one.
- **Existing tests.** No.
- **Suggested fix.** Compare replays with each other as well as with the Run: the Step separates when every passing replay holds one material difference from the Run and no failing replay holds that same difference.

#### 15. A bound printed to four places can be rounded below itself

- **Where.** `src/report/wording.ts:229-231` (`fixed`), used for every bound and interval end, and `src/report/html-parts.ts:78`.
- **What and why.** Spec section J asks for "the exact upper bound". `failureBound(0, 12)` is 0.220922; the report prints 0.2209, at which the true probability of 0 passes in 12 is 0.050017. The amount is small and one-sided in the tool's favour; a bound should be rounded outward.
- **Smallest input.** `.scratch/reviews/procedure/demo-reports.ts`, part E2.
- **Suggested fix.** Round upper bounds and interval ends up, lower bounds down, or print five places.

#### 16. "Incomplete: stopped by stopped by a failure"

- **Where.** The orchestrator passes the reason `stopped by a failure` (`src/diagnose/index.ts:309`, `:387`, `:428`, `:470`); the reports prefix it with "stopped by" (`src/report/markdown.ts:54`, `src/report/html.ts:87` and `:138`, `src/report/html-limits.ts:148`).
- **Observed.** `.scratch/reviews/procedure/demo-reports.ts`, part Q: `Incomplete: stopped by stopped by a failure at stage 1b`, and `This Diagnosis stopped by stopped by a failure at stage 1b,`.
- **Suggested fix.** One of the two: the reason as a noun ("a failure"), or the prefix dropped where the reason is a phrase.

#### 17. The Tapes legend points every Tape at `samples/`

- **Where.** `src/report/html-runs.ts:28`: "Tapes, the full record of every Sample (Runs, and Voids and replays too), one directory each under `samples/`", followed by every id in `diagnosis.tapes`.
- **What and why.** The replay Tapes in that list live under `experiments/replays/<parent>/<n>/` (`src/diagnose/assemble.ts:124-127`, contracts section 18). A reader who follows the list to `samples/` will not find them.
- **Suggested fix.** Say where each kind lives.

#### 18. The agreement line's grammar breaks with two undecided Runs

- **Where.** `src/report/wording.ts:277-278`.
- **Observed.** `.scratch/reviews/procedure/nits.ts`: `The failing Runs agree: none has a Deciding step. (Run s-f2, Run s-f3 has no verdict yet.)`
- **Suggested fix.** "have" with more than one.

### Where the tests share the implementation's assumptions

The brief asked for this directly. Each of these is a fixture built the way the code thinks, so the suite could not have caught the finding beside it.

- **Finding 1.** `consultingRun` (`src/diagnose/procedure.test.ts:275-287`) always puts the next Action in its own Step. The implementation looks there first only as a fall-back; no fixture ever puts an Action after the key's in the same Step.
- **Finding 3.** The one Run with no next Action is a passing comparator, and the comment beside it (`:378-380`) treats "none" as an Action that differs: the implementation's own reading.
- **Finding 2.** `reverifyOf` (`:104-117`) flips two of five repeats from the original verdict, so an unstable failing Run is always one whose re-checks mostly fail, like a Verifier that fails good work. The other direction is never built.
- **Finding 6.** Five tests pin the inverted sentence word for word.
- **Finding 7.** `replaysOf` (`:126-162`) builds each replay's answers from the parent's own Actions, positionally, and the `recorded` counts beside the limit are chosen by hand (`:538-583`); neither fixture models a replay's answer entering the Probe's pool.
- **Finding 4.** The stable sentence is pinned four times over fully re-checked Diagnoses; the un-re-checked case is tested only for its caveat.

## 3. What was checked and found correct

Each of these was run as well as read (`checks.ts`, `edge.ts`, the parts of the demonstrations not reported above).

- **Statistics** (`src/stats/statistics.ts`, `numerics.ts`). `rate(7, 10)` is 0.39678 to 0.89221, as the contract's reference says. `failureBound(f, n)` is exact: at the bound, P(Bin(n, bound) ≤ f) is 0.050000 for (0, 12), (3, 12), (0, 10), (2, 8) and (9, 10). `detectionLimit(n)` satisfies its definition: (1 − at50)^n is 0.5 and (1 − at95)^n is 0.05 for n of 1, 5, 12, 20 and 54. `failureBound(0, n)` equals `detectionLimit(n).at95`, so the one bound function gives every bound. `1 − 0.5^(1/n)` is the right formula; the fault is in one n (finding 7).
- **The order of the verdict table.** First match wins in the spec's order: an unstable Verifier or a passing replay outranks a steered key, which outranks Model. A Run reached by both Environment (direct) routes reports both Deciding steps. `attributionFor` decides every row of the Attribution table as specified, including every Run failed with one Environment verdict, which is `mixed`.
- **No row reads a stage that did not run.** With Stage 1a, 1b or 2 missing, a failing Run that is not already Environment (direct) is left without a verdict and the Attribution is `undetermined`, never `model`.
- **A cosmetic difference is not an Answer split**, as far as the masks reach: durations, ISO timestamps, JSON key order, declared volatile fields and labelled process ids all compare cosmetic through `compareTexts`. The exceptions are finding 11.
- **The divergence.** It names the earliest Step by position at which no passing Run that reached it did the same; its sentence says "every passing Run that reached it", which is accurate; it is read only by the two renderers and changes no verdict; with no passing Run it says "There was no passing Run to compare with."
- **Edge cases from the brief.** Zero passing Runs: `systematic`, each verdict saying "no comparison". One failing Run: decided on its own. A failing Run with no Steps: `model`, "no Request key on the path". A replay with a different number of answers than the Run has Actions: `zipped` throws an ApparatusError rather than comparing positionally; the orchestrator cannot produce one, since `replayOnce` answers every Action or aborts the stage. Two material keys in one Step: the Deciding step is the first steered key in path order (Step, then Action), so the choice is deterministic. In the fixture the first call is not steered at all, because its same-Step successor is the second call, which matches the passing Run's; that is finding 1 again.
- **The Probe's coverage of a path.** Every key on any Tape gets an entry, `unprobed` when it was skipped, so no key silently leaves a failing Run's path. Intermittent is any error beside any success in the pool.
- **Verifier replay.** A fresh restore and a fresh seed before each repeat; `unstable` agrees with the repeats.
- **Record validation on resume.** `reverify.json`: exactly five fields, repeats of 0 or 5, `unstable` recomputed. `replays.json`: exactly four, the configured count, `anyPass` recomputed. `probe.json`: exactly nine, the keys compared with today's walk of the Tapes, recorded answers compared one by one, the classification re-derived from the data. A record from before ticket 27 is rejected. `state.json` is re-derived. The exceptions are findings 5 and 10.
- **Cost.** "across all Samples" is printed only while `uncounted` is empty; the duration is the sum of its stages; a budget Void is left out of "Voids (replaced)" and named in the cost line.

## 4. What was not checked, and why

- **Everything outside the procedure's core**: `src/bench/` (scoring, the confusion matrix, the report tables), `src/cli/`, `src/providers/`, the Tape's checksum chain and torn-tail handling beyond using them, `src/sandbox/` and `src/tools/` beyond how the experiments call them. The brief scoped the review to the procedure, the experiments, the statistics and the reports.
- **The HTML's escaping and safety.** Whether a hostile Observation can reach the page as markup was not tested; only what the page says was reviewed.
- **Real Models and live providers.** None was contacted; no provider was passed to any Diagnosis. In particular I could not measure how often a real Model puts another Action beside an opaque call, the pattern finding 1 turns on: the committed live Tapes hold no such Step, and they are eight Runs of a task that needs one write.
- **What the right rule is for a lenient Verifier.** Finding 2 shows the fault; that a majority of confirming re-checks should decide it is my proposal, and it is the spec author's to settle.
- **Whether a patch-level change can change what a Probe's live answers mean.** The record's `live` entries are trusted as measured, since nothing on disk can re-derive them; I found no such change in the history and did not audit for one.
- **The benchmark evidence under `docs/evidence/`.** I read its Diagnoses for verdicts, limits and the one sentence of finding 6; I did not re-score them.
- **The a1 code beyond writing Tapes with it.** Commit `1e49cd2` was used only to produce genuine a1 Tapes for finding 5.

## 5. How to re-run the demonstrations

Every script is under `.scratch/reviews/procedure/`, runs offline in seconds to half a minute, and needs no provider, key or ledger. Run each from the repository root after `npm ci`. The fixture Tasks are in `.scratch/reviews/procedure/tasks/`; `kit.ts` and `e2e.ts` are shared helpers. The seeded draws are fixed, so the output is the same on every run.

| Command | Shows |
| --- | --- |
| `node .scratch/reviews/procedure/demo-reaction-split.ts` | Findings 1 and 3 at the procedure level, with the control that moves the write to a later Step |
| `node .scratch/reviews/procedure/demo-steering-e2e.ts` | Findings 1 and 3 end to end (`same-step-steering`, `step-limit-steering`) |
| `node .scratch/reviews/procedure/demo-verifier-e2e.ts` | Findings 2 and 4 end to end (`lenient-verifier`, `mutating-verifier`) |
| `node .scratch/reviews/procedure/demo-detection-limit-e2e.ts` | Findings 7 and 8 end to end (`stable-tool-model`, `skipped-tests`) |
| `node .scratch/reviews/procedure/demo-reports.ts` | Findings 6, 9, 11, 12, 13, 14, 15, 16, 17 on the real procedure and renderers |
| `node .scratch/reviews/procedure/demo-resume.ts` | Findings 10 and 5, the second with the a1 code taken from commit `1e49cd2` |
| `node .scratch/reviews/procedure/nits.ts` | Finding 18 |
| `node .scratch/reviews/procedure/edge.ts` | The edge cases of section 3 |
| `node .scratch/reviews/procedure/checks.ts` | The statistics of section 3, and what the canonical form masks |
| `node --test .scratch/reviews/procedure/pin.test.ts` | The tests of section 6: six failures on `main`, one per finding they pin |

`demo-resume.ts` needs `git` on the path and the commit `1e49cd2` in the repository's history; it extracts that commit's `src/` into a temporary directory and removes it afterwards. The three end-to-end scripts write their Diagnosis directories under the system temporary directory and remove them too.

If a fix is attempted, each demonstration is also the regression test: a script that no longer prints the sentence quoted in its finding has passed.

## 6. Tests that would pin the findings

The brief asked that a test which should live in the suite go into this document rather than into `src/`. The file below is also kept at `.scratch/reviews/procedure/pin.test.ts`, outside the reach of `npm test`, the typecheck and the linter. It asserts the behaviour the findings say the code should have, so on `main` today all six tests fail, each at the line of its own finding:

| Test | Pins | Fails on `main` with |
| --- | --- | --- |
| an Action that shares the call's Step | 1 | `'environment-indirect'` where `'model'` is due |
| a Run stopped at its Step limit right after the call | 3 | `'environment-indirect'` where `'model'` is due |
| a steered verdict on a Run whose Verifier could not be re-checked | 9 | the steered caveat alone, with no word of the Verifier |
| the Detection limit counts a replay once | 7 | `recordedAnswers: 14`, of which 12 are the replays counted again |
| the Detection limit sentence | 6 | `0.2209 in 19 of 20 diagnoses.` |
| a failing Run whose re-checks mostly confirm the fail | 2 | `'environment-direct'`; this one pins the amendment finding 2 asks for |

To move one into `src/diagnose/`, change the import paths to `'./index.ts'` and `'../experiments/index.ts'` and use the fixture builders of `procedure.test.ts`.

````ts
// Tests that would pin the review's findings in the suite. They assert the behaviour the
// review says the code SHOULD have, so every one of them fails on main today. Run with:
//   node --test .scratch/reviews/procedure/pin.test.ts
// To move one into src/diagnose/, change the import paths to './index.ts' and
// '../experiments/index.ts', and use the fixture builders of procedure.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '../../../src/core/index.ts';
import { requestKey, type ProbeEntry } from '../../../src/experiments/index.ts';
import { assembleDiagnosis, decideProcedure, type DiagnosisAction, type DiagnosisRun, type DiagnosisStep, type ProcedureInput } from '../../../src/diagnose/index.ts';
import { diagnosisToMarkdown } from '../../../src/report/index.ts';

const PRE = '1'.repeat(64);
const POST = '2'.repeat(64);

/** An Action with its answer: opaque (snapshotted) unless `opaque` is false. */
function action(name: string, args: JsonValue, text: string, opaque = true): DiagnosisAction {
  return { name, args, occurrence: 0, text, isError: false, preStateDigest: opaque ? PRE : null, postStateDigest: opaque ? POST : null };
}

/** One Step: its Actions, and the Observations that answered them. */
function step(number: number, actions: readonly DiagnosisAction[]): DiagnosisStep {
  return { step: number, actions: [...actions], observations: actions.map((one) => one.text), isError: false };
}

/** A Run, its occurrences counted per tool over the whole Run as summarizeRun counts them. */
function run(sampleId: string, outcome: 'pass' | 'fail', steps: readonly DiagnosisStep[], stopped: 'final' | 'step-limit' = 'final'): DiagnosisRun {
  const seen = new Map<string, number>();
  return {
    sampleId,
    outcome,
    verdict: null,
    stopped,
    steps: steps.map((one) => ({
      ...one,
      actions: one.actions.map((oneAction) => {
        const occurrence = (seen.get(oneAction.name) ?? 0) + 1;
        seen.set(oneAction.name, occurrence);
        return { ...oneAction, occurrence };
      }),
    })),
  };
}

const CURRENT = 'the registry recommends 4.21.0';
const STALE = 'the registry recommends 4.19.2';
const WROTE = 'wrote 6 bytes to runtime.txt';
const lookup = (answer: string): DiagnosisAction => action('lookup_runtime', {}, answer);
const write = (version: string): DiagnosisAction => action('write_file', { path: 'runtime.txt', content: version }, WROTE, false);

const semanticLookup: ProbeEntry = {
  requestKey: requestKey('lookup_runtime', {}, PRE),
  questionKey: 'q'.repeat(64),
  tool: 'lookup_runtime',
  args: {},
  onFailingPaths: true,
  recorded: [{ sampleId: 's-f', step: 1, text: STALE, stateDigest: POST, isError: false }],
  live: Array.from({ length: 20 }, () => ({ text: CURRENT, stateDigest: POST, isError: false })),
  classification: 'semantic',
  durationMs: 400,
};

/** A complete Diagnosis at stage 2: every verdict reproduces, no replay passes. */
function inputOf(runs: readonly DiagnosisRun[], overrides: Partial<ProcedureInput> = {}): ProcedureInput {
  return {
    runs,
    reverify: runs.map((one) => ({ sampleId: one.sampleId, originalOutcome: one.outcome, repeats: Array<'pass' | 'fail'>({ length: 5 }, () => one.outcome), unstable: false, durationMs: 50 })),
    replays: runs
      .filter((one) => one.outcome === 'fail')
      .map((one) => {
        const samples = Array.from({ length: 12 }, (_, index) => ({
          sampleId: `r-${one.sampleId}-${index + 1}`,
          outcome: 'fail' as const,
          cost: { requests: 0, tokens: 0, durationMs: 30 },
          answers: one.steps.flatMap((aStep) => aStep.actions).map((parent) => ({ ...parent })),
        }));
        return { parentSampleId: one.sampleId, mode: 'flat' as const, samples, anyPass: false };
      }),
    probe: { entries: [semanticLookup], problems: [] },
    config: { k: runs.length, maxStage: '2', provider: null, model: null, maxRequests: null, scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30 },
    completeness: { complete: true, reachedStage: '2', reason: null },
    volatileFields: [],
    ...overrides,
  };
}

// ---- Finding 1 --------------------------------------------------------------------------
test('an Action that shares the call\'s Step was requested before the answer: no Reaction split', () => {
  const sameDecision = (sampleId: string, outcome: 'pass' | 'fail', answer: string, version: string): DiagnosisRun => run(sampleId, outcome, [step(1, [lookup(answer), write(version)])]);
  const result = decideProcedure(inputOf([sameDecision('s-p', 'pass', CURRENT, '4.21.0'), sameDecision('s-f', 'fail', STALE, '4.19.2')]));
  // The Model asked for the write in the decision that asked the registry: nothing reacted.
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.match(result.attribution?.perRun[0]?.caveats.join(' ') ?? '', /no Reaction split/);
});

// ---- Finding 3 --------------------------------------------------------------------------
test('a Run stopped at its Step limit right after the call has no Reaction split', () => {
  const failing = run('s-f', 'fail', [step(1, [lookup(STALE)])], 'step-limit');
  const passing = run('s-p', 'pass', [step(1, [lookup(CURRENT)]), step(2, [write('4.21.0')])]);
  const result = decideProcedure(inputOf([passing, failing]));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.match(result.attribution?.perRun[0]?.caveats.join(' ') ?? '', /Step limit/);
});

// ---- Finding 9 --------------------------------------------------------------------------
test('a steered verdict on a Run whose Verifier could not be re-checked says so', () => {
  const failing = run('s-f', 'fail', [step(1, [lookup(STALE)]), step(2, [write('4.19.2')])]);
  const passing = run('s-p', 'pass', [step(1, [lookup(CURRENT)]), step(2, [write('4.21.0')])]);
  const input = inputOf([passing, failing]);
  const result = decideProcedure({ ...input, reverify: input.reverify!.map((one) => (one.sampleId === 's-f' ? { ...one, repeats: [], unstable: false, durationMs: 0 } : one)) });
  assert.equal(result.attribution?.perRun[0]?.verdict, 'environment-indirect');
  assert.match(result.attribution?.perRun[0]?.caveats.join(' ') ?? '', /could not be re-checked/);
});

// ---- Finding 7 --------------------------------------------------------------------------
test('the Detection limit counts a replay once, not again as the answer it recorded', () => {
  // Both Runs write the same thing next, so the key does not steer: this is about the count.
  const failing = run('s-f', 'fail', [step(1, [lookup(STALE)]), step(2, [write('4.21.0')])]);
  const passing = run('s-p', 'pass', [step(1, [lookup(CURRENT)]), step(2, [write('4.21.0')])]);
  const input = inputOf([passing, failing]);
  // The pool as the Probe builds it: the failing Run, the passing Run, and the 12 replays.
  const recorded = [
    semanticLookup.recorded[0]!,
    { sampleId: 's-p', step: 1, text: CURRENT, stateDigest: POST, isError: false },
    ...input.replays![0]!.samples.map((one) => ({ sampleId: one.sampleId, step: null, text: STALE, stateDigest: POST, isError: false })),
  ];
  const result = decideProcedure({ ...input, probe: { entries: [{ ...semanticLookup, recorded }], problems: [] } });
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  // 12 replays, 20 live probes, and the 2 recorded answers that were not a replay's.
  assert.deepEqual(result.attribution?.perRun[0]?.trials, { replays: 12, liveProbes: 20, recordedAnswers: 2 });
});

// ---- Finding 6 --------------------------------------------------------------------------
test('the Detection limit sentence does not say that at95 is missed in 19 of 20', () => {
  const wrote = (sampleId: string, outcome: 'pass' | 'fail'): DiagnosisRun => run(sampleId, outcome, [step(1, [action('write_file', { path: 'answer.txt', content: 'kumquat' }, 'wrote 7 bytes to answer.txt', false)])]);
  const runs = [wrote('s-p', 'pass'), wrote('s-f', 'fail')];
  const input = inputOf(runs, { probe: { entries: [], problems: [] } });
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000000',
    task: { id: 't', title: 'T', hash: 'a'.repeat(64) },
    config: input.config,
    state: {
      samples: runs.map((one, index) => ({ sampleId: one.sampleId, kind: 'run', outcome: one.outcome, void: null, incomplete: false, requests: 2, tokens: 20, durationMs: 10, finishedAtMs: index })),
      discarded: [],
      spent: { requests: 4, tokens: 40 },
    },
    runs,
    complete: true,
    stoppedReason: null,
    reachedStage: '2',
    reverify: input.reverify,
    replays: input.replays,
    probe: input.probe,
    volatileFields: [],
  });
  const line = diagnosisToMarkdown(diagnosis).split('\n').find((one) => one.includes('Detection limit over 12 trials')) ?? '';
  // (1 - 0.2209)^12 is 0.05: that rate is missed about once in 20 and found in 19.
  assert.doesNotMatch(line, /0\.2209 in 19 of 20 diagnoses\.$/);
});

// ---- Finding 2: after the spec amendment -------------------------------------------------
test('a failing Run whose re-checks mostly confirm the fail is not put down to the Verifier alone', () => {
  const wrote = (sampleId: string, outcome: 'pass' | 'fail', word: string): DiagnosisRun => run(sampleId, outcome, [step(1, [action('write_file', { path: 'answer.txt', content: word }, `wrote ${word.length} bytes to answer.txt`, false)])]);
  const input = inputOf([wrote('s-p', 'pass', 'kumquat'), wrote('s-f', 'fail', 'durian')], { probe: { entries: [], problems: [] } });
  const result = decideProcedure({ ...input, reverify: input.reverify!.map((one) => (one.sampleId === 's-f' ? { ...one, repeats: ['fail', 'fail', 'pass', 'fail', 'fail'], unstable: true } : one)) });
  // The Verifier is flaky on this workspace, and said fail four times in five.
  assert.notEqual(result.attribution?.perRun[0]?.verdict, 'environment-direct');
});
````

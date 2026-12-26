# Honest numbers

Every measured result, including the ones that disappoint. Nothing here is
rounded in the project's favour, and nothing is deleted when a later run
supersedes it. The raw artifacts are under `docs/evidence/`.

## Live, real Model

Provider Groq, free tier. Model `openai/gpt-oss-20b`. Agent profile `a1` for
everything below recorded before the turn-2 experiment; `a2` after it.

### 2026-12-25 — `flaky-verifier-a`, k = 8

Evidence: `docs/evidence/live-2026-12-25-flaky-verifier-a/`.

| Measure | Value |
| --- | --- |
| Runs | 8 (0 Voids) |
| Passed / failed | 5 / 3 |
| Observed failure rate | 0.375 (the report's pass rate is 0.6250, 95% Wilson interval 0.3057 to 0.8632, so the failure rate's interval is 0.137 to 0.694) |
| Verifier verdicts that did not reproduce | 6 of 8 Runs (3 failing, 3 passing) |
| Failing Runs whose Actions passed when re-issued | 3 of 3 (10 of 12 replays each) |
| Attribution | Environment (direct), 3 of 3 failing Runs |
| Deciding step | None: the Verifier was the difference |
| Expected | Environment (direct), no Deciding step |
| Correct | Yes |
| Cost | 16 requests, 4,501 tokens, 91 s |

What this does and does not show:

- **It shows** the method working end to end on a real Model for one cause of
  flakiness, with the expected answer.
- **It does not show accuracy.** One task, one Diagnosis, n = 1. The Diagnosis
  is itself a random draw: with 8 Runs and a Verifier that fails about 30% of
  the time, a pass rate of 0.375 is consistent with the seed.
- **The Model was not challenged.** The task is a one-step file write. This
  result says nothing about how FlakeDx behaves on a hard task, which is why
  the control task matters.
- **Three passing Runs were unstable too.** Re-checking only failing Runs
  would have reported a smaller problem than exists.
- **The replay pass rate is 10 of 12 per Run**, against a Verifier seeded at
  about 30% failure. Twelve is a small number: the exact 95% upper bound after
  12 failures is 22%, and the interval on 10 of 12 is wide.

### 2026-12-25 — `control-live-a`, first candidate, k = 6, Stage 0 only (profile a1)

Not kept as a Diagnosis directory: it was a tuning measurement, stopped after
Stage 0.

| Measure | Value |
| --- | --- |
| Runs | 6 (0 Voids) |
| Passed / failed | 6 / 0 |
| Verdict | Not flaky; unseen failure rate at most 0.3930 (95%, one-sided) |
| Runs with a generation the provider refused | 3 of 6, each on turn 2; each recovered and passed |
| Cost | 33 requests, 17,141 tokens, 220 s |

What this does and does not show:

- **It shows** the candidate is too easy to be the control: the Model handled
  all four traps every time.
- **It does not show** the Model is reliable on this stack. See the next
  entry: the refused generations were caused by the reference Agent itself.

### 2026-12-25 — the turn-2 experiment: does resending `reasoning` cause the refusal?

Evidence: `docs/evidence/turn2-rejection-2026-12-25.txt`, made by
`scripts/turn2-rejection.ts`. One canned second-turn request, one request per
trial, arms alternating in time, the Model sampled afresh each trial.

| Arm | History sent | Refused | Rate (95% Wilson) |
| --- | --- | --- | --- |
| A | as profile a1 sent it, `reasoning` included | 5 of 9 | 0.5556 (0.2667 to 0.8112) |
| B | the same request, without `reasoning` | 0 of 9 | 0.0000 (0.0000 to 0.2991) |

What this does and does not show:

- **It shows** the reference Agent's request shape was the cause of the
  refusals seen in the Runs: with the field, more than half; without it, none
  in nine. Under the null, all five falling in arm A has probability 1/68.
- **It does not show the size of the difference well.** Nine trials per arm is
  small; the intervals are wide and overlap slightly at their ends.
- **It does not show why** the second turn and never a later one: under a1 the
  later turns carried the same field and were refused 0 times in 21.
- **It is one provider and one model.** Nothing is known about other
  providers' reasoning fields.
- **The run stopped early** at 19 of the 30 allowed requests, on a per-minute
  429. The stop fell between trials, so both arms have exactly nine.

Consequence: profile a2 never resends the provider's reasoning. Every number
above this line was recorded under a1 and stays as recorded.

### 2026-12-25 — `control-live-a`, second candidate, k = 5, Stage 0 only (profile a2)

Not kept as a Diagnosis directory: a tuning measurement, stopped after
Stage 0. The candidate changed after the first one passed 6 of 6: prices are
per pack with partial packs billed whole, one cart line is a note, one is
backordered, and the discount threshold is crossed.

| Measure | Value |
| --- | --- |
| Runs | 5 (0 Voids) |
| Passed / failed | 4 / 1 |
| Pass rate | 0.8000 (95% Wilson 0.3755 to 0.9638) |
| Generations the provider refused | 0 of 24 requests (under a1 the second turn was refused 5 of 9) |
| The failing Run | computed the right total and replied with it as text; never wrote `total.txt` |
| Cost | 24 requests |

What this does and does not show:

- **It shows** profile a2 holds in the real Agent loop: no refused generation
  in 24 requests, the second turns included.
- **It shows** a live pass rate strictly between zero and one, from the Model's
  own decision: the arithmetic was right in all five Runs.
- **It does not show the rate well.** One failure in five: the interval on the
  failure rate is 0.036 to 0.625. At one in five, a Diagnosis at k = 8 sees no
  failure at all about once in six (0.8 to the eighth is 0.168). A harder
  setting is measured before the k = 8 Diagnosis is recorded.
- **The measurement and the evidence are not the same run.** The k = 8
  Diagnosis that is committed as evidence will be a fresh draw.

### 2026-12-26 — `control-live-a`, setting 3, k = 6, Stage 0 only (profile a2)

Not kept as a Diagnosis directory: a tuning measurement, stopped after
Stage 0. Setting 3 adds shipping per pack and a second required file.

| Measure | Value |
| --- | --- |
| Runs | 6 (0 Voids) |
| Passed / failed | 1 / 5 |
| Pass rate | 0.1667 (95% Wilson 0.0301 to 0.5635) |
| The failing Runs | all five read the three files and replied; none called `write_file`. Four gave the right total (118.84, five packs) in the reply |
| Cost | 27 requests, 15,012 tokens, 180 s |

What this does and does not show:

- **It shows** setting 3 is too hard, and not by making the Model reason
  worse: it is the slip of setting 2, whether to write the file, seen more
  often.
- **It is the wrong shape for a control.** A Task that fails five in six
  draws every Run failing about once in four at k = 8 ((5/6)^8 is 0.233), and
  the Attribution is then `systematic`, which shows no Model verdict.
- **Setting 2 was recorded instead**, between one failure in five and five in
  six.

### 2026-12-26 — `control-live-a`, setting 2, k = 8 (profile a2)

Evidence: `docs/evidence/live-2026-12-26/control-live-a/`, with the result
file beside the Diagnosis. Recorded by `flakedx bench live`.

| Measure | Value |
| --- | --- |
| Runs | 8 valid (0 Voids replaced; 1 Sample discarded unfinished) |
| Passed / failed | 2 / 6 |
| Pass rate | 0.2500 (95% Wilson 0.0715 to 0.5907) |
| Verifier verdicts that did not reproduce | 0 of 8 Runs |
| Failing Runs whose Actions passed when re-issued | 0 of 6 (0 of 12 replays each) |
| Request keys probed | 0: the Task's tools are workspace tools, nothing opaque was asked |
| Attribution | Model, 6 of 6 failing Runs |
| Deciding step | None expected, none named. Each verdict says where its Run first differs: Step 4, a reply with no tool call, where both passing Runs called `write_file` |
| Expected | Model, no Deciding step |
| Correct | Yes |
| Detection limit | Over the 12 replays of each Run: a misbehaviour rate below 0.0561 would be missed half the time, below 0.2209 about once in 20 |
| Cost | 38 requests (34 on the eight valid Runs, 4 on the discarded one), 19,330 tokens, 231.5 s across Samples |

What this does and does not show:

- **It shows** the method on a real Model at more than one Step: three files
  read, a total with packs, a note line and a discount, and a flake that is
  the Model's own decision. The Verifier is shown stable on all eight final
  workspaces. The six failing Runs' Actions are shown to fail on their own.
  Nothing opaque was asked that could have steered. Each verdict says what
  its Run did.
- **Seven of the eight Runs computed the right total, 93.84.** Six of those
  replied with it as text and never called `write_file`. The eighth, the Run
  the resume collected, computed 107.64. The arithmetic is not what flakes;
  whether the Model writes the file is.
- **The Task's wording invites the slip.** The instruction ends "Then reply
  with a short summary and no tool calls". The failing Runs do only that last
  part. The flake is the Model's, and the procedure says so correctly; a
  control whose failure were not invited by its own instruction would be a
  stronger one, and setting 3's second required file did not change it.
- **The pass rate is lower than the tuning measurement, and the tuning
  measurement was the lucky one.** Setting 2 passed 4 of 5 the same
  afternoon, and 2 of 8 here. Five Runs could not have told: the two
  intervals overlap at their ends (0.3755 to 0.9638 against 0.0715 to
  0.5907). At a pass rate near a quarter, a Diagnosis at k = 8 draws every
  Run failing about once in ten (0.75^8 is 0.100), and the Attribution is
  then `systematic`.
- **The Diagnosis was interrupted, and resumed by hand.** After seven Runs
  the provider could not be reached: a transport failure, in a minute when
  the same machine was failing to reach other hosts. The benchmark leaves a
  failed replicate alone by design, so the resume was by hand, four minutes
  later, and it collected the eighth Run. A resume never repeats a finished
  Run. The discarded Sample's four requests are in the cost and its time is
  not, and the cost line says so.
- **The benchmark's result file did not record the resume.** `bench report`
  read "0 scored, 1 not scored" from a file whose own last line said "1 of 1
  complete". The next run had re-scored the replicate and written nothing.
  That is fixed, with a test, and the file committed here is the one the
  fixed benchmark wrote from the Diagnosis on disk. No number in the
  Diagnosis changed.
- **It does not show accuracy.** One Diagnosis of one Task.

### 2026-12-26 — `flaky-verifier-a`, k = 8, recorded again under profile a2

Evidence: `docs/evidence/live-2026-12-26/flaky-verifier-a/`, with the result
file beside the Diagnosis. The first live Diagnosis of this Task was recorded
under a1 and stays above as recorded.

| Measure | Value |
| --- | --- |
| Runs | 8 (0 Voids) |
| Passed / failed | 5 / 3 |
| Pass rate | 0.6250 (95% Wilson 0.3057 to 0.8632) |
| Verifier verdicts that did not reproduce | 7 of 8 Runs (3 failing, 4 passing) |
| Failing Runs whose Actions passed when re-issued | 3 of 3 (9, 7 and 8 of 12 replays) |
| Attribution | Environment (direct), 3 of 3 failing Runs |
| Deciding step | None: the Verifier was the difference |
| Expected | Environment (direct), no Deciding step |
| Correct | Yes |
| Cost | 16 requests, 4,472 tokens, 204.1 s |

What this does and does not show:

- **It shows** the first live result again, under the Agent the repository
  ships. The counts are the a1 recording's by coincidence (5 of 8 passed, 3
  of 3 Environment (direct), 16 requests); the draw is another: 7 unstable
  verdicts against 6, and the Verifier accepted each failing Run's workspace
  in 3 or 4 of its 5 re-checks.
- **Still one Task, and a one-step write.** The Model was not challenged
  here; this Task is about the Verifier.

Both were run by `flakedx bench live` from one command, and the two result
files give one table with `flakedx bench report docs/evidence/live-2026-12-26/*/result.json`:
2 of 2 scored, each with the expected Attribution. The interval on 2 of 2 is
34.24% to 100%. The day's ledger closed at 97 of 100 requests, all spent on
live Diagnoses and tuning measurements.

## Offline, Policy Models

Recorded per task once the offline benchmark (ticket 15) has run at scale.
Until then, the end-to-end tests are the record: each seeded Task's fixed-seed
Diagnosis matches its expected Attribution.

| Task | Expected | Observed (fixed seed, offline) | Where |
| --- | --- | --- | --- |
| `flaky-verifier-a` | Environment (direct), no Deciding step | same | `src/diagnose/verdicts.test.ts` |
| `intermittent-tool-a` | Environment (direct), `build_report` (call 1) | same | `src/diagnose/verdicts.test.ts` |
| `model-stochastic-a` | Model, no Deciding step | same | `src/diagnose/verdicts.test.ts` |
| `volatile-steering-a` | Environment (indirect), `lookup_runtime` (call 1) | same | `src/diagnose/verdicts.test.ts` |

These measure the procedure against each Task's own Policy Model, which the
project author wrote from the same understanding as the procedure. They are a
regression test, not evidence of accuracy on real Models.

One fixed-seed draw does not match its Task's expectation, and is kept here
rather than left to be found. `volatile-steering-a`, services seed 2, k = 2:
both Runs were answered by the stale replica and failed, the Attribution came
out `systematic` and both verdicts Model. Expected: Environment (indirect).
The Probe had classified the key semantic, with both answers in its pool, but
an Answer split and a Reaction split are each a comparison against a passing
Run and there was none. Each verdict's caveat names the key and says exactly
that. At the Task's 30% stale rate this draw has probability 0.3^k: 9 in 100
at k = 2, 6 in a million at k = 10. It is pinned beside the matching draw in
the same test file.

### 2026-12-25 — the offline benchmark, N = 1 at the defaults (ticket 15)

**Simulation against each Task's Policy Model.** It measures the procedure
against each Task's stated model of behaviour, the Policy Model its author
wrote. It is **not** an accuracy on real Models.

Evidence: `docs/evidence/offline-2026-12-25-n1/`, the four result files. The
table is regenerated from them and nothing else with
`flakedx bench report docs/evidence/offline-2026-12-25-n1/*/result.json`.
`draws.txt` beside them lists every Run's outcome and draw seed. The four
Diagnosis directories they were scored from were not kept: 3.2 MB and 956
files, most of it sandbox copies.

| Measure | Value |
| --- | --- |
| Run | `flakedx bench offline --replicates 1`, every default: k = 10, max-stage 2, 12 Scripted replays, 20 and 5 Probe repetitions, 30 other keys at most; on the system rng, so one draw and not a fixed seed |
| Tasks | 4, every seeded Task under `tasks/`, found by walking it; nothing under `live-tasks/` |
| Replicates | 4, one per Task; 4 scored, 0 not scored; 0 Voids replaced |
| Attribution correct | 4 of 4 scored (100.00%; 95% Wilson interval 51.01% to 100.00%) |
| `flaky-verifier-a` | 8 of 10 Runs passed; Environment (direct), as expected; no Deciding step expected, none named |
| `intermittent-tool-a` | 6 of 10 passed; Environment (direct), as expected; Deciding step `build_report` (call 1), as expected |
| `model-stochastic-a` | 6 of 10 passed; Model, as expected; no Deciding step expected, none named |
| `volatile-steering-a` | 7 of 10 passed; Environment (indirect), as expected; Deciding step `lookup_runtime` (call 1), as expected |
| Deciding step | Both sides name a step in 2 of 4 replicates; it agrees in 2 of those 2 (95% Wilson 34.24% to 100.00%) |
| Cost | 100 Model requests, 1,500 tokens, 6.2 s across Samples; about 54 s of wall-clock |

What this does and does not show:

- **It shows** the benchmark running end to end: every seeded Task found by
  walking `tasks/`, one full Diagnosis each on its own Policy Model, each
  scored from the files it wrote, with no network.
- **It shows almost nothing about the procedure.** n is 1 per Task. The
  interval on "1 of 1" is 20.65% to 100%: this run is consistent with a
  procedure that is right one draw in five. Even pooled, 4 of 4 gives 51.01%
  to 100%.
- **It drew no off-diagonal cell, and the procedure has them.** It cannot call
  a Task flaky when every Run passes. With a seed that fails three in ten and
  k = 10 that happens on 2.8% of draws (0.7^10), and the answer is then
  honestly `not-flaky` where an Attribution was expected. The next entry has
  four of them. The suite's own run at N = 1, at k = 4, drew it for
  `model-stochastic-a` on services seed 1 and prints it in its output.
- **The time is Stage 0's.** 6.2 s is recorded against 54 s of wall-clock: the
  replays' and the Probe's children are neither listed nor timed (the limits
  below say so). The benchmark's cost line inherits that and says "across
  Samples".
- **Not at scale.** Ticket 22 runs a hundred or more replicates and writes the
  matrix here, with every misclassification.

### 2026-12-25 — the offline benchmark, N = 20 per Task (ticket 15), two runs

**Simulation against each Task's Policy Model.** It measures the procedure
against each Task's stated model of behaviour. It is **not** an accuracy on
real Models.

Evidence: `docs/evidence/offline-2026-12-25-n20-3-tasks/` (the first run, at
`72f1d3f`, before `volatile-steering-a` was merged) and
`docs/evidence/offline-2026-12-25-n20-4-tasks/` (the second, after). In each:
the result files; `draws.txt`, every Run's outcome and draw seed; and the
`diagnosis.json` and `report.md` of each replicate off the diagonal. The
Diagnosis directories were not kept. Both tables are regenerated from the
result files alone with `flakedx bench report`.

| Measure | First run (3 Tasks) | Second run (4 Tasks) |
| --- | --- | --- |
| Run | `flakedx bench offline --replicates 20`, every default, on the system rng | same |
| Wall-clock | 13 min 20 s | 17 min 5 s |
| Replicates | 60; 60 scored, 0 not scored; 0 Voids replaced | 80; 80 scored, 0 not scored; 0 Voids replaced |
| Attribution correct | 56 of 60 scored (93.33%; 95% Wilson 84.07% to 97.38%) | 76 of 80 scored (95.00%; 87.84% to 98.04%) |
| `flaky-verifier-a` | 20 of 20 (100.00%; 83.89% to 100.00%) | 18 of 20 (90.00%; 69.90% to 97.21%) |
| `intermittent-tool-a` | 17 of 20 (85.00%; 63.96% to 94.76%) | 19 of 20 (95.00%; 76.39% to 99.11%) |
| `model-stochastic-a` | 19 of 20 (95.00%; 76.39% to 99.11%) | 19 of 20 (95.00%; 76.39% to 99.11%) |
| `volatile-steering-a` | not on that tree | 20 of 20 (100.00%; 83.89% to 100.00%) |
| Deciding step | Both sides name a step in 17; 17 of 17 agree (95% Wilson 81.57% to 100.00%). A step expected and none named: 3 | Both sides name a step in 39; 39 of 39 agree (91.03% to 100.00%). A step expected and none named: 1 |
| Off the diagonal | 4, all read `not-flaky`: 3 of 40 expected Environment (direct) (7.50%; 2.58% to 19.86%), 1 of 20 expected Model (5.00%; 0.89% to 23.61%) | 4, all read `not-flaky`: 3 of 40 (the same interval), 1 of 20 (the same interval) |
| Stage 0 | 177 of 600 Runs failed (29.5%) | 221 of 800 failed (27.6%) |
| Cost | 1,400 Model requests, 21,000 tokens, 100.4 s across Samples | 2,000 Model requests, 30,000 tokens, 133.5 s across Samples |

What this does and does not show:

- **Every replicate off the diagonal is one reading.** Ten Runs, ten passes,
  Stage 0 the last stage, `not-flaky` with the unseen failure rate at most
  0.2589 (95%, one-sided). Expected: an Attribution. The procedure cannot call
  a Task flaky when every Run passes, and it did not.
- **There were more of them than three in ten predicts: about twice.** Each of
  these Tasks fails three Runs in ten by design, so an all-pass replicate has
  probability 0.7^10, 2.8%: 4 expected in 140 replicates, 8 seen (5.71%; 95%
  Wilson 2.92% to 10.87%). Under independence that is 5 in 100; at the failure
  rate actually observed, 28.4%, it is 12 in 100. Two checks, neither
  conclusive at this size: the count of failures per replicate fits a binomial
  (dispersion 1.09 on 133 degrees of freedom), and the generator was simulated
  directly, 200,000 groups of ten child seeds on five seeds, all-pass 2.80% to
  2.88%. No dependence was found and none is ruled out. At N = 100 per Task the
  two rates are about 3 against about 6, which ticket 22's run can tell apart.
- **No other misreading appeared in 140 replicates.** Wherever a Run failed,
  the Attribution was the expected one: 74 of 74 for Environment (direct), 20
  of 20 for Environment (indirect), 38 of 38 for Model. The Deciding step
  agreed in all 56 replicates where both sides name one. `volatile-steering-a`
  was never read `systematic`, the draw that needs every Run answered by the
  stale replica: 0.3^10, 6 in a million.
- **Not at scale, and the Policy Models are ours**, as above. The run says the
  procedure reads these four models of behaviour as their author expected,
  whenever their flake shows.

### 2026-12-26 — the offline benchmark, N = 20 per Task, re-run after the independent review's fixes

**Simulation against each Task's Policy Model.** It measures the procedure
against each Task's stated model of behaviour. It is **not** an accuracy on
real Models.

Evidence: `docs/evidence/offline-2026-12-26-n20-4-tasks/`: the four result
files; `draws.txt`, every Run's outcome and draw seed; and the `diagnosis.json`
and `report.md` of each replicate off the diagonal. The Diagnosis directories
were not kept. The table is regenerated from the result files alone with
`flakedx bench report`.

| Measure | Third run (4 Tasks, after the review's fixes) |
| --- | --- |
| Run | `flakedx bench offline --replicates 20`, every default, on the system rng, at commit `3872f81` |
| Wall-clock | 23 min 56 s |
| Replicates | 80; 80 scored, 0 not scored; 0 Voids replaced |
| Attribution correct | 76 of 80 scored (95.00%; 95% Wilson 87.84% to 98.04%) |
| `flaky-verifier-a` | 20 of 20 (100.00%; 83.89% to 100.00%) |
| `intermittent-tool-a` | 18 of 20 (90.00%; 69.90% to 97.21%) |
| `model-stochastic-a` | 18 of 20 (90.00%; 69.90% to 97.21%) |
| `volatile-steering-a` | 20 of 20 (100.00%; 83.89% to 100.00%) |
| Deciding step | Both sides name a step in 38; 38 of 38 agree (95% Wilson 90.82% to 100.00%). A step expected and none named: 2 |
| Off the diagonal | 4, all read `not-flaky`: 2 of 40 expected Environment (direct) (5.00%; 1.38% to 16.50%), 2 of 20 expected Model (10.00%; 2.79% to 30.10%) |
| Stage 0 | 234 of 800 Runs failed (29.25%) |
| Cost | 2,000 Model requests, 30,000 tokens, 1,353.2 s across Samples |

What this does and does not show:

- **Why it was run again.** The independent review of 2026-12-26 changed what
  the procedure decides in three places and what the reports say in many more.
  The two runs above describe the code before it; this one describes the code
  after it. It is a fresh draw on the system rng, not the earlier replicates
  re-scored.
- **No headline moved.** 76 of 80 again, the same total as the second run by
  coincidence, and the four misses are again all-pass draws. No replicate was
  given the wrong cause: 38 of 38 for Environment (direct), 20 of 20 for
  Environment (indirect), 18 of 18 for Model.
- **That is what was expected, and it is not a clean bill for the fixes.** The
  review's findings turn on inputs none of the seeded Tasks has: a Step with
  two Actions, a Run cut off at its Step limit, a Verifier that passes wrong
  work, a Verifier that rewrites a file the snapshot held. The offline
  benchmark could not have caught them, and did not. Each fix is pinned by a
  test built on that input.
- **The three N = 20 runs pooled, for the one question they share.** Stage 0
  is the Policy Models' own draw and none of the changes touched it. In 220
  replicates, 12 had every Run passing (5.45%; 95% Wilson 3.15% to 9.29%),
  where 6.2 are expected at the Tasks' design rate of three failures in ten
  and 6.9 at the failure rate observed (29.25%). The earlier entry's two
  checks stand and neither is conclusive. Attribution was correct in 208 of
  the 220, but the three runs are on three versions of the code, so that
  pooled figure describes no single version and is not used anywhere else.

## Known limits of the apparatus

- Timing is untested until Paced replay exists.
- State outside the sandbox, and the time of day, are never tested.
- Modification times are not restored by a snapshot.
- A volatile tool can steer a Model without leaving an Answer split, when
  passing and failing Runs never share a Request key.
- Steering is a comparison against a passing Run. When every Run got the same
  wrong answer there is nothing to compare a failing Run with: the Attribution
  is `systematic`, each verdict is Model, and each caveat names the volatile
  key as not shown to steer. Seen on `volatile-steering-a` above.
- A steered Step is observed on the Tape, not tested: the Frozen world that
  would test it is a later tier. Every Environment (indirect) verdict carries
  a caveat saying so (ticket 27); before that, the report carried none.
- The cost's duration is the time inside the Samples, all stages alike since
  ticket 27, and not the Diagnosis's wall time. One default-ask Diagnosis of
  `volatile-steering-a` (k = 10, 4 failing Runs) reported 12159 ms: 1427 ms in
  its ten Runs, 4757 ms in fifty Verifier re-checks, 5917 ms in forty-eight
  Scripted replays and 58 ms in twenty live probes. Before ticket 27 the same
  line would have printed the Runs' 1.4 s over "all Samples" and listed 10 of
  its 58 Tapes. What runs between Samples is in no number: the first
  Diagnosis of that Task this evening took 58 s of wall time for 19 s of
  Tapes, the same two stages took 7 s when the Diagnosis was resumed, and I
  did not find where the rest went.
- The offline benchmark scores an all-pass replicate `not-flaky`, and
  incorrect against any expectation, because a manifest's expectation is not
  conditional on the flake showing. At k = 10 and a Task that fails three in
  ten that is 2.8% of replicates; 12 of 220 were seen across the three N = 20
  runs (above), each listed under its table's off-diagonal line and none
  corrected for.
- Three findings of the independent review are open. A bound printed to four
  places is rounded to the nearest, so it can sit up to 0.00005 below itself,
  in the tool's favour. A failing replay that fails *differently* from its Run
  defeats a separating set, because the Step then differs from the Run in a
  failing replay too. And a Deciding step by the replay route names every
  Action of its Step, where one by the steered route names the Action whose
  answer differed.
- Twelve failed replays bound the replay pass rate at about 22%, not zero.
- Profile a1, which resent the provider's `reasoning`, made the provider
  refuse more than half of the Model's second-turn generations on Groq's
  gpt-oss-20b. Profile a2 removed it. The reference Agent is part of the
  apparatus: a Diagnosis describes one Agent profile, and only that one.

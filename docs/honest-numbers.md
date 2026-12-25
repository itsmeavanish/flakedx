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

## Offline, Policy Models

Recorded per task once the offline benchmark (ticket 15) has run at scale.
Until then, the end-to-end tests are the record: each seeded Task's fixed-seed
Diagnosis matches its expected Attribution.

| Task | Expected | Observed (fixed seed, offline) | Where |
| --- | --- | --- | --- |
| `flaky-verifier-a` | Environment (direct), no Deciding step | same | `src/diagnose/verdicts.test.ts` |
| `intermittent-tool-a` | Environment (direct), `build_report` (call 1) | same | `src/diagnose/verdicts.test.ts` |
| `model-stochastic-a` | Model, no Deciding step | same | `src/diagnose/verdicts.test.ts` |

These measure the procedure against each Task's own Policy Model, which the
project author wrote from the same understanding as the procedure. They are a
regression test, not evidence of accuracy on real Models.

## Known limits of the apparatus

- Timing is untested until Paced replay exists.
- State outside the sandbox, and the time of day, are never tested.
- Modification times are not restored by a snapshot.
- A volatile tool can steer a Model without leaving an Answer split, when
  passing and failing Runs never share a Request key.
- Twelve failed replays bound the replay pass rate at about 22%, not zero.
- Profile a1, which resent the provider's `reasoning`, made the provider
  refuse more than half of the Model's second-turn generations on Groq's
  gpt-oss-20b. Profile a2 removed it. The reference Agent is part of the
  apparatus: a Diagnosis describes one Agent profile, and only that one.

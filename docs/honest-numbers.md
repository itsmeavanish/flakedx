# Honest numbers

Every measured result, including the ones that disappoint. Nothing here is
rounded in the project's favour, and nothing is deleted when a later run
supersedes it. The raw artifacts are under `docs/evidence/`.

## Live, real Model

Provider Groq, free tier. Model `openai/gpt-oss-20b`. Agent profile `a1`.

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

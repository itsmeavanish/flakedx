---
status: proposed
---

# Diagnose by experiment, never by model judgement

Existing approaches to attributing agent failures (Who&When, TRAIL, AgentDebugX) ask a model to read a trace and name the failing step. That is an opinion: it cannot be checked, it costs tokens, and it inherits the judging model's blind spots.

We decided that every claim FlakeDx makes must be the measured result of a controlled experiment: a verdict that did or did not reproduce, actions that passed or failed when re-issued, answers that did or did not differ when a question was repeated. The model under test never comments on its own failures, and no second model grades traces.

## Consequences

- A Diagnosis costs executions rather than judgement calls, so the request budget is a first-class design constraint and the experiments that need no model requests run first.
- FlakeDx can honestly report "not shown" and a Detection limit instead of inventing a cause.
- The benchmark scores FlakeDx against known Seeds, not against an evaluator's taste.

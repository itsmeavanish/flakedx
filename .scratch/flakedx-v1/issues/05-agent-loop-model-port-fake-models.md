# 05 — Agent loop with the Model port and fake Models

**What to build:** A Task runs end to end with no network: the Agent consults a Model, executes the requested Actions one at a time, records everything on a Tape, stops on a final answer or the Step limit, runs the Verifier and records the Outcome. The loop is honest: it never hides what the Model did. Two fake Models implement the port so everything downstream can be tested offline.

**Blocked by:** 03 — Workspace tools, named commands and task tools; 04 — Tape

**Status:** ready-for-agent

- [ ] A test Task driven by a Policy Model completes with a Verifier Outcome and a readable Tape
- [ ] Actions execute one at a time in the order given, even when the Model requests several in one response
- [ ] A malformed decision becomes an error Observation returned to the Model, is counted on the Tape, and counts as a Step
- [ ] The Step limit stops the loop and the Verifier still runs
- [ ] A Verifier timeout is a fail with reason `verifier_timeout`; a Verifier that cannot start aborts with a configuration error
- [ ] A provider-specific `raw` field on an assistant message is stored untouched and present in the next request
- [ ] The Agent profile `a1` (system prompt, Observation rendering, sampling) is a versioned constant, and its version and the draw seed are on the Tape
- [ ] A Policy Model is created by its factory once per Sample; a Tape Model answers with a Tape's recorded responses by Step

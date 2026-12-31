# 05 — The Diagnosis of an external Agent

**What to build:** Everything around Stage 0 that an external Agent needs: replayability (contracts 24.7), the Probe's treatment of observed tools, the procedure's withheld Model verdict, the Agent's identity in its three places, the caveats, and the reports.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] `diagnose` refuses `--provider` for a Task with an `agent` block; `agent.env` and `toolRunner.env` values are redacted from every Tape; resume compares each Tape's profile with the manifest's
- [ ] `replayFailingRuns` decides replayability from each failing Run's Tape, by the three conditions of 24.7, and records `replayable` and `reason`; a Run that is not replayable gets no replays; the record is read back with a missing field as replayable
- [ ] `probeRequests` leaves an observed tool's key unprobed with the reason, outside the `probeOtherKeys` cap
- [ ] The procedure withholds a Model verdict from a Run that was not replayed, carries the caveat on every verdict it has, and otherwise decides as for any Run
- [ ] The Agent caveat names the Agent under diagnosis; `serializedCalls` and `undeclaredCalls` are counted per Run; `stopped: "agent-crashed"` is read from the Tape
- [ ] Markdown and HTML say: which Runs were not replayed and why, how many calls were not recorded, when a Run stopped by its own exception
- [ ] Tests: each replayability condition on its own through `diagnose`; an observed tool end to end; a resume across a changed profile; every new sentence

# 05 — The Diagnosis of an external Agent

**What to build:** Everything around Stage 0 that an external Agent needs: replayability (contracts 24.7), the Probe's treatment of observed tools, the procedure's withheld Model verdict, the Agent's identity in its three places, the caveats, and the reports.

**Blocked by:** 04

**Status:** done (2027-01-01)

- [x] `diagnose` refuses `--provider` for a Task with an `agent` block; `agent.env` and `toolRunner.env` values are redacted from every Tape; resume compares each Tape's profile with the manifest's
- [x] `replayFailingRuns` decides replayability from each failing Run's Tape, by the three conditions of 24.7, and records `replayable` and `reason`; a Run that is not replayable gets no replays; the record is read back with a missing field as replayable
- [x] `probeRequests` leaves an observed tool's key unprobed with the reason, outside the `probeOtherKeys` cap
- [x] The procedure withholds a Model verdict from a Run that was not replayed, carries the caveat on every verdict it has, and otherwise decides as for any Run
- [x] The Agent caveat names the Agent under diagnosis; `serializedCalls` and `undeclaredCalls` are counted per Run; `stopped: "agent-crashed"` is read from the Tape
- [x] Markdown and HTML say: which Runs were not replayed and why, how many calls were not recorded, when a Run stopped by its own exception
- [x] Tests: each replayability condition on its own through `diagnose`; an observed tool end to end; a resume across a changed profile; every new sentence

## How each criterion was verified

Two files. `src/diagnose/replayability.test.ts` (eight tests, pure functions: nothing runs) and `src/diagnose/external.test.ts` (fourteen tests, each through `runDiagnose` with a real Agent process and outbound sockets forbidden).

- **The refusal, the redaction, the resume:** "a provider is refused for a Task that names an external Agent"; "a variable the Agent was declared to receive reaches it, and its value is on no Tape of the Diagnosis" (the value is in no file of the Diagnosis directory, Tapes, reports and records alike); "a resume reuses the Runs of the same external Agent, and refuses a Tape recorded under another profile" (both halves, with the refusal's sentence naming both profiles, nothing rewritten and no lock left). The runner's declared variables go through the same list in `secretsOfTask`; their crossing is `src/tools/proxied.test.ts` "the declared variables cross to the runner, and nothing else does".
- **Replayability:** the three conditions, as pure functions: "an observed tool on the path makes a Run not replayable, and says which tool", "an undeclared tool call makes a Run not replayable, whatever else it did", "a change to the workspace outside a proxied tool's bracket makes a Run not replayable, wherever it falls" (four places), "a Run whose workspace never changed outside a proxied tool is replayable", and "the reference Agent's Runs are always replayable". Each through `diagnose`: "a Run that called an observed tool is not replayed, gets no Model verdict, and the report says why", "a Run that called an undeclared tool is not replayed, and the report counts the calls nothing was recorded of", "a Run whose Agent changed the workspace outside its proxied tools is not replayed". The record: "a resume reuses the Stage 1b record of Runs that were not replayed, and replays nothing". A record written before the field existed is read as replayable by every resume test the reference Agent already has, since those records carry no `replayable`.
- **The Probe:** in the observed-tool test, `probe.byClass.unprobed` is 1 and the Diagnosis carries the caveat that the recorded question could not be probed because the tool was observed only. That an observed key takes no slot of the cap is true by construction, the plan being made over the probeable keys alone and an observed key served before any slot is taken; no test drives a Task with both kinds of tool through the cap, and that is a gap.
- **The withheld verdict:** "a Run that was not replayed gets no Model verdict, and its basis and caveat say why" and "a Verifier verdict that did not reproduce still decides a Run that was not replayed, with the caveat beside it".
- **The identity and the counts:** "the caveat names the Agent under diagnosis, and what it leaves untested" (the reference Agent's sentence unchanged, the external Agent's, and the `serializedCalls` and `undeclaredCalls` caveats); "an Agent that stopped by its own exception has its Run marked so, in the Diagnosis and in both reports"; "a serialised call is counted on its Run, and the report says the Agent's timing is untested".
- **The reports:** each sentence is asserted on the rendered `report.md` and `report.html`: "not replayed — <reason>", "the replay route to Environment (direct) is untested for this Run", ", stopped by its own exception", ", N tool call(s) to undeclared tools, not recorded" and ", N tool call(s) not recorded".
- **A real bug this ticket's end-to-end run found:** `failureBound(0, 0)` threw for a Run with no replays in `verdictBasis`, so every not-replayed Run crashed the Diagnosis at assembly. It has its branch now, and the observed-tool test is the one that would catch it again.
- **The suite's time:** this file's tests are real children on real pipes, and most of their time is Stage 1a's five re-verifications of each failing Run. The counts are the contract's; the cost is real child processes on Windows.

## Left for the author

- A test of a Task with a proxied and an observed tool together, with a small `probeOtherKeys`, to show the observed key taking no slot.

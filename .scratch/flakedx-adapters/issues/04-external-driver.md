# 04 — The external Driver

**What to build:** The Driver that runs one Sample's external Agent and writes its Tape with the events the reference loop writes (contracts 24.4): the handshake, the model gate, tool calls proxied and observed, the Agent's notes, `done`, the crash row, the Void when the provider failed. `runSample` keeps everything around the Agent and delegates only the Agent's execution to a Driver.

**Blocked by:** 02, 03

**Status:** done (2027-01-01)

- [x] `runSample` chooses the Driver by the manifest: the reference loop, unchanged, or the external Driver; the Tape's `sample_started` carries the Task's profile and `modelIdentity: "external"`
- [x] The Agent runs under the child-process contract with `agent.env` beside the allowlist and `FLAKEDX_EVENTS`; its tree is killed on return, whatever the return
- [x] The model gate: the budget hook and the Step limit are consulted before `permit`; a refusal ends the Agent and the Sample as `budget` or `step-limit`
- [x] `model_error` and `failed` are classified with the provider module's `parseResponse`: daily limit throws `DailyLimitError`, configuration and apparatus rows throw, the rest is recorded; a `failed` of the transport or rate-limit kind Voids the Sample
- [x] An exit without `done` is the `agent-crashed` row: a note with the exit status, then the Verifier on the workspace left, `incomplete: true`
- [x] A `queued` call, an undeclared tool and a protocol violation each do what 24.3 and 24.4 say
- [x] Tests through a scripted Agent process that speaks the protocol: every message; the gate under a budget and under the Step limit; each error row; the crash row by exception, by exit code and by timeout; the handshake missing; redaction of a declared variable's value; and the reference Agent's own tests still green

## How each criterion was verified

All through `runSample`, with the scripted Agent of ticket 06 as a real child process on a real pipe: `src/agent/driver-external.test.ts`, 22 tests.

- **The choice:** `run.ts`: `const external = manifest.agent !== null`, and the loop is `runExternalAgent` or `runLoop`. "a happy Agent" asserts `sample_started` carries `agentProfileVersion: <the manifest's profile>` and `modelIdentity: "external"`, and the event order `sample_started, snapshot, note, note, model_request, model_response, snapshot, verifier, sample_finished`.
- **The contract and the kill:** "a declared variable reaches the Agent, and its value never reaches the Tape"; "an Agent that says done and then never exits is killed, and its Run is final". The kill is in a `finally`, so a thrown apparatus error kills the tree too.
- **The gate:** "the Step limit: a Model call beyond it is refused, and the Run ends as the reference Agent's would"; "the budget: a refused call Voids the Sample in flight, and no Verifier runs". The budget hook is asked first, as the reference loop asks it.
- **The error table:** "a Model error is classified by the one table: a daily limit pauses the Diagnosis", "… a refused key is a configuration error", "a Model error the Agent handles is recorded, and the Run goes on", "the Agent's own retry is recorded and waited for by nobody", "an Agent the provider failed is a Void of that reason, not a crash". One table: `classify` calls the provider module's `parseResponse(status, headers, body)`.
- **The crash row:** "an Agent that exits without done is the crash row: verified on the workspace it left, and incomplete", "an exception inside the Agent is recorded, with its stderr, before the exit", "an Agent that hangs is killed at its timeout, and its Run ends as timed out", "an Agent that never reports to FlakeDx is a configuration error naming the fix".
- **The rest of 24.3 and 24.4:** "a call the SDK held back is recorded as serialised, for a Model call and a tool call alike", "a tool the Task does not declare is answered unknown_tool and only counted", "a call opened while another is open is an apparatus error: the Tape cannot hold it", "a proxied tool call is executed by FlakeDx, between two snapshots, and its answer goes back", "an observed tool call is executed by the Agent, after FlakeDx said to proceed, and recorded the same way", "a note sent while a Model call is open is read, and lands in the Step that was open".
- **The reference Agent:** its own tests in `src/agent/` are unchanged and green; four fixtures under `src/tools/` gained `agent: null`, which is what a Task without the block parses to.
- **The contract amended while building:** the first snapshot precedes `hello`, not the other way round (the Tape opens before any child starts, as for the reference Agent); item 9 says the Agent is allowed a moment to exit; and one of two duplicate "done" items was removed and the list renumbered.
- **Added at closing:** "an Agent whose program cannot be found is a configuration error before the Sample spends anything". Until then the Driver resolved the program itself, after the first snapshot; `runSample` resolves it now, beside the Verifier's.

## Left as it is

- "an Agent that says done and then never exits" takes 10.5 s of real time: 3 s of grace for the exit, 5 s for the Agent's last messages, and the kill. The waits are the contract's and the test is honest, but it is the slowest test in the suite.

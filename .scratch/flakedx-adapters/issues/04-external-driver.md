# 04 — The external Driver

**What to build:** The Driver that runs one Sample's external Agent and writes its Tape with the events the reference loop writes (contracts 24.4): the handshake, the model gate, tool calls proxied and observed, the Agent's notes, `done`, the crash row, the Void when the provider failed. `runSample` keeps everything around the Agent and delegates only the Agent's execution to a Driver.

**Blocked by:** 02, 03

**Status:** ready-for-agent

- [ ] `runSample` chooses the Driver by the manifest: the reference loop, unchanged, or the external Driver; the Tape's `sample_started` carries the Task's profile and `modelIdentity: "external"`
- [ ] The Agent runs under the child-process contract with `agent.env` beside the allowlist and `FLAKEDX_EVENTS`; its tree is killed on return, whatever the return
- [ ] The model gate: the budget hook and the Step limit are consulted before `permit`; a refusal ends the Agent and the Sample as `budget` or `step-limit`
- [ ] `model_error` and `failed` are classified with the provider module's `parseResponse`: daily limit throws `DailyLimitError`, configuration and apparatus rows throw, the rest is recorded; a `failed` of the transport or rate-limit kind Voids the Sample
- [ ] An exit without `done` is the `agent-crashed` row: a note with the exit status, then the Verifier on the workspace left, `incomplete: true`
- [ ] A `queued` call, an undeclared tool and a protocol violation each do what 24.3 and 24.4 say
- [ ] Tests through a scripted Agent process that speaks the protocol: every message; the gate under a budget and under the Step limit; each error row; the crash row by exception, by exit code and by timeout; the handshake missing; redaction of a declared variable's value; and the reference Agent's own tests still green

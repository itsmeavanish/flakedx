# 06 — Scripted external Agents as seeded Tasks

**What to build:** A small Node program that speaks the protocol the way an SDK would, decides as a Model would from `FLAKEDX_SEED`, and calls the declared tools; a Tool runner with two tools; and three Tasks built on them that reproduce the Intermittent tool, Model stochasticity and Volatile steering classes for an external Agent.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] The scripted Agent: handshake, one `model_request` per Step, `tool_start` for each declared call, state notes between Steps, `done`; a policy chosen by argument
- [ ] The runner: a read-only lookup whose answer depends on the child seed, and a publish tool that writes the file the Verifier requires
- [ ] Three Tasks under `examples/external-agent/`, each declaring `expected`, deterministic from `FLAKEDX_SEED`
- [ ] End-to-end tests: each Task through `diagnose` to Stage 2 with the expected Attribution and Deciding step, with no network

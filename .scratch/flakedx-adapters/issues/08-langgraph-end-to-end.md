# 08 — A real LangGraph agent, end to end

**What to build:** An example agent built with `create_agent`, a Task that names it, and a test that runs FlakeDx's `diagnose` on it to Stage 2 with a fake chat model and no network. The Python suite runs in CI.

**Blocked by:** 05, 07

**Status:** ready-for-agent

- [ ] The example: a registry of plain callables, an agent module, a fake chat model that decides from `FLAKEDX_SEED`, two Tasks (an intermittent tool, and a stochastic model) with `expected`
- [ ] The end-to-end test drives `runDiagnose` through a Node harness with a seeded rng, so the outcome is deterministic, and asserts each Task's Attribution
- [ ] A second test runs the real command line once, whatever the Outcome, and checks the exit code and the Tapes
- [ ] CI: a job that installs the SDK with its test extras and runs pytest on Linux and Windows
- [ ] The SDK's README: the three lines that instrument an agent, what to declare and why, the limits (one call at a time, undeclared tools, replayability)

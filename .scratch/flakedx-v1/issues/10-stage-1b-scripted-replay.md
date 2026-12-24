# 10 — Stage 1b: Scripted replay, proven on the Intermittent tool task

**What to build:** For each failing Run, FlakeDx re-issues the exact recorded Actions in a fresh Environment with no Model involved, twelve times. If the same actions now pass, the actions were not what failed. On a Task whose build command fails about 30% of the time, FlakeDx shows that the failing runs' actions can succeed, and when they never do it prints the exact bound on the pass rate it could have missed.

**Blocked by:** 09 — Stage 1a: Verifier replay, proven on the Flaky Verifier task

**Status:** ready-for-agent

- [ ] A Scripted replay re-issues exactly the recorded Actions in order and makes no Model call
- [ ] Each replay uses a fresh sandbox and a fresh draw seed; its Tape has kind `scripted-replay` and names its parent Run
- [ ] Twelve replays run per failing Run; the count is overridable so tests run fast
- [ ] The experiment record has the shape in `contracts.md` section 17, including `anyPass`
- [ ] When no replay passes, the report prints the exact bound on the replay pass rate (about 22% after twelve)
- [ ] The seeded Task `intermittent-tool-a` loads cleanly: a named command that errors about 30% of the time using only the child contract's seed, a Verifier that requires what that command produces, and a Policy Model that gives up when the command errors
- [ ] In that Task a failing Run's Actions are sufficient to pass; a fixed-seed diagnosis shows passing replays
- [ ] On a deterministic Task no replay passes and the bound is printed

# 07 — `flakedx diagnose` through Stage 0, with resume

**What to build:** A developer points FlakeDx at a Task and it runs the Task k times, unattended, and reports the pass rate with an exact bound on the unseen Outcome. If it is interrupted (a closed laptop, a spent daily allowance, a budget), it resumes without repeating finished work. From this ticket on, the live daily allowance can be collected while the rest is built. This is the walking skeleton's finish line.

**Blocked by:** 06 — Groq provider with limiter, ledger and budget

**Status:** ready-for-agent

- [ ] `flakedx diagnose <task-dir> --k N` collects N valid Runs, replacing Voids, and exits 0 when it reached the stage it was asked for
- [ ] Three consecutive Voids abort with exit 2
- [ ] The Diagnosis directory has the request record, the Diagnosis, the state cache, the Samples, and a lock; a second process on the same directory exits 2 unless told to force
- [ ] Resume repeats no finished Sample and discards a Sample without a finish event; a changed Task hash or tool version is refused with exit 2
- [ ] Budget or daily-limit exhaustion marks the Diagnosis incomplete with the stage reached and exits 3
- [ ] The JSON and Markdown reports show k, passes, fails, Voids, the pass rate with its interval, and the exact failure bound for both the all-pass and the all-fail case
- [ ] Progress prints per Sample: kind, outcome, requests used, and the budget when one is set
- [ ] A live run against Groq with a small k writes Tapes containing real Model responses

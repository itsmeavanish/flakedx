# 16 — Live pass on two tasks

**What to build:** The first evidence that FlakeDx works on a real Model, not only on policies. Two Tasks run live against Groq: the Flaky Verifier Task, which does not depend on how the Model behaves, and the control. Each is tuned so the live pass rate is neither zero nor one, diagnosed, and committed as a redacted Diagnosis directory.

**Blocked by:** 15 — Offline benchmark

**Status:** ready-for-agent

- [ ] Each Task is tuned for the live Model: the opaque tool is the only route to a required, unguessable value, and the instruction says to call it once and not retry
- [ ] The control Task has a difficulty knob, and the setting used is recorded
- [ ] `flakedx bench live` runs the named Tasks at k = 8 within a request budget and resumes across daily limits
- [ ] Each Task's live pass rate is strictly between zero and one, or the tuning attempt and the adjustment are recorded in the devlog
- [ ] Each Diagnosis completes or is reported incomplete with its reason
- [ ] The Model name and version, the requests, the tokens and the wall-clock time are recorded
- [ ] The Diagnosis directories are committed with secrets absent
- [ ] The honest-numbers document is started with these two results

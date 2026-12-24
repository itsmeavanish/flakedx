# 21 — The Systematic-defect task and Playback

**What to build:** The Task where every Run fails is handled honestly: FlakeDx still runs the free stages, reclassifies the Task as flaky if any verdict or replay shows otherwise, and otherwise reports a systematic failure with the exact bound on the unseen pass rate. Alongside it, Playback checks that a Tape is complete, without ever stopping a Diagnosis.

**Blocked by:** 12 — The procedure: steering evidence, verdicts and Attribution

**Status:** ready-for-agent

- [ ] The seeded Task `systematic-defect-a` loads cleanly: an opaque tool that deterministically hides information the task needs
- [ ] When every Run fails, Stages 1a and 1b still run; any unstable Verdict or passing replay reclassifies the Task as flaky and the Diagnosis continues
- [ ] Otherwise the Attribution is systematic and the report prints the exact bound on the pass rate
- [ ] A seeded Task that fails every Run only because the Verifier randomly rejects a correct result is reported as flaky, not systematic
- [ ] Playback reproduces a Run's Observations and state digests from its Tape; it does not compare the Verifier's verdict
- [ ] A Playback mismatch is reported as a warning and never stops a Diagnosis
- [ ] `flakedx replay` runs Playback or a Scripted replay for one Sample and prints the result

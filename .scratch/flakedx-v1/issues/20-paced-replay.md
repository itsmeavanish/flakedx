# 20 — Paced replay

**What to build:** A Scripted replay can also restore the Model's original pauses, so a race in the Environment (a server that was not ready yet) is told apart from a Model problem. When flat replays and paced replays disagree, FlakeDx reports a timing-sensitive Environment. Until this exists, every Model verdict says that timing was not tested; afterwards it says it was.

**Blocked by:** 12 — The procedure: steering evidence, verdicts and Attribution

**Status:** ready-for-agent

- [ ] Each Action's waiting time is taken from the parent Run's Tape, and the replay waits that long through the injected sleeper
- [ ] Four paced replays run per failing Run; their Tape kind is `paced-replay`
- [ ] A seeded race Task passes only when paced: a child that starts a server needs a moment before the next command can reach it
- [ ] Disagreement between flat and paced outcomes produces an Environment (direct) verdict with a basis that names timing
- [ ] The "timing untested" caveat is printed only when paced replays did not run

# 15 — Offline benchmark

**What to build:** `flakedx bench offline` runs every seeded Task with its Policy Model many times over fresh draw seeds, survives interruption, and reports a confusion matrix of expected against actual Attribution with intervals. Every output says plainly that this measures the procedure against each Task's stated model of behaviour and is not an accuracy on real Models.

**Blocked by:** 13 — The control task, end to end

**Status:** ready-for-agent

- [ ] Every Task under the seeded directory is discovered and run for N replicates, each with fresh draw seeds
- [ ] A replicate is one Diagnosis directory; an interrupted run resumes without repeating a replicate
- [ ] The result file has the shape in `contracts.md` section 22
- [ ] `flakedx bench report` prints a score table generated only from result files: a confusion matrix with intervals, Deciding-step agreement, and cost
- [ ] The label "simulation against each Task's Policy Model" appears in the result file, the table and the Markdown
- [ ] Scoring is tested against synthetic result files with known values
- [ ] With N of 1 the whole benchmark runs in seconds and is part of the test suite

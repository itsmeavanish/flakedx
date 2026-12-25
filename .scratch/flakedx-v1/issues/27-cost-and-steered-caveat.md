# 27 — The report's cost covers every Sample, and a steered verdict carries its own caveat

**What to build:** Two gaps ticket 18 found and left alone, both of which make the report say something that is not quite true. First, the cost: the Diagnosis's `cost` and its `tapes` list cover Stage 0's Runs only, while the re-verification Samples of stage 1a, the Scripted replays of stage 1b and the Probe's Samples of stage 2 are counted nowhere. The cost covers every Sample of the Diagnosis, and where a stage's Samples cannot be counted the report says so in words rather than printing a number that reads as the whole. Second, the caveat: an Environment (indirect) verdict carries none, though its central claim, the steered Step, is observed on the Tape and not tested. Every Environment (indirect) verdict carries one caveat saying so and naming the Frozen world as the experiment that would test it. No verdict, Attribution or Deciding step changes.

**Blocked by:** 18 — The Volatile steering task

**Status:** in progress

- [ ] The Diagnosis's `cost` covers every Sample of every stage that ran: Stage 0's Runs and Voids, stage 1a's Verifier re-checks, stage 1b's Scripted replays and stage 2's live probes; `tapes` lists every Tape of the Diagnosis, the replays' included
- [ ] The re-checks and the live probes record how long they took in their experiment records, so a resumed Diagnosis counts them too; a record from before carries no duration and is not trusted, so the stage runs again
- [ ] Where Samples cannot be counted (a stage began and did not complete; a Sample of Stage 0 was discarded unfinished), the report says so in words beside the cost, and never says "all Samples" while any is missing
- [ ] The report's duration line says exactly what it counts: the whole, and the same time stage by stage with how many Samples of each
- [ ] Every Environment (indirect) verdict carries one caveat: the steered Step is observed on the Tape and not tested, and a Frozen world is the experiment that would test it; it reaches the Diagnosis's caveat list beside its Run and the report's Verdicts section
- [ ] No verdict, Attribution or Deciding step changes on any seeded Task: the fixed-seed Diagnoses read as before, minus the two additions
- [ ] `contracts.md` section 18 is amended with the date and the reason, section 17 with the records' new field; `CONTEXT.md` says what a steered verdict carries and what the cost covers
- [ ] The devlog records the cost line before and after on one real run of `volatile-steering-a` through the CLI at the default ask, and the caveat's wording

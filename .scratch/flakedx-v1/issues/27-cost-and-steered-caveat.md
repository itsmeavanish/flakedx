# 27 — The report's cost covers every Sample, and a steered verdict carries its own caveat

**What to build:** Two gaps ticket 18 found and left alone, both of which make the report say something that is not quite true. First, the cost: the Diagnosis's `cost` and its `tapes` list cover Stage 0's Runs only, while the re-verification Samples of stage 1a, the Scripted replays of stage 1b and the Probe's Samples of stage 2 are counted nowhere. The cost covers every Sample of the Diagnosis, and where a stage's Samples cannot be counted the report says so in words rather than printing a number that reads as the whole. Second, the caveat: an Environment (indirect) verdict carries none, though its central claim, the steered Step, is observed on the Tape and not tested. Every Environment (indirect) verdict carries one caveat saying so and naming the Frozen world as the experiment that would test it. No verdict, Attribution or Deciding step changes.

**Blocked by:** 18 — The Volatile steering task

**Status:** done

- [x] The Diagnosis's `cost` covers every Sample of every stage that ran: Stage 0's Runs and Voids, stage 1a's Verifier re-checks, stage 1b's Scripted replays and stage 2's live probes; `tapes` lists every Tape of the Diagnosis, the replays' included
- [x] The re-checks and the live probes record how long they took in their experiment records, so a resumed Diagnosis counts them too; a record from before carries no duration and is not trusted, so the stage runs again
- [x] Where Samples cannot be counted (a stage began and did not complete; a Sample of Stage 0 was discarded unfinished), the report says so in words beside the cost, and never says "all Samples" while any is missing
- [x] The report's duration line says exactly what it counts: the whole, and the same time stage by stage with how many Samples of each
- [x] Every Environment (indirect) verdict carries one caveat: the steered Step is observed on the Tape and not tested, and a Frozen world is the experiment that would test it; it reaches the Diagnosis's caveat list beside its Run and the report's Verdicts section
- [x] No verdict, Attribution or Deciding step changes on any seeded Task: the fixed-seed Diagnoses read as before, minus the two additions
- [x] `contracts.md` section 18 is amended with the date and the reason, section 17 with the records' new field; `CONTEXT.md` says what a steered verdict carries and what the cost covers
- [x] The devlog records the cost line before and after on one real run of `volatile-steering-a` through the CLI at the default ask, and the caveat's wording

## How each criterion was verified

Verified by running, not by reading. 497 tests pass (487 on `main`; this ticket adds ten); `npm run typecheck` and `npm run lint` are clean, on Windows.

1. **The cost and `tapes` cover every Sample.** `src/diagnose/verdicts.test.ts` has a new check, `assertCostIsEverySample`, called on every fixed-seed Diagnosis of all four seeded Tasks, including their all-pass and all-fail draws and the shorter asks. It reads what each Sample left on disk with none of the product's code: the last line of every Tape under `samples/` and `experiments/replays/`, and `reverify.json` and `probe.json`. It asserts `durationByStage` is what each stage's own records say, that `durationMs` is their sum, that `requests` and `tokens` are every Tape's, that `uncounted` is empty, and that `tapes` is every Stage 0 Sample and then every replay in record order. `src/diagnose/index.test.ts` does the same for the 1b Diagnosis by hand; `src/diagnose/assemble.test.ts` pins the arithmetic over fixture numbers.
2. **Durations are recorded, and a resumed Diagnosis counts them.** `src/experiments/reverify.test.ts` and `probe.walk.test.ts`: each entry carries whole milliseconds on the injected clock, more than none where executions ran, zero where none did (an unreconstructable workspace, a key beyond the cap). `src/diagnose/index.test.ts` and `stage2.test.ts`: the record on disk has the new field; a record rewritten without it is not trusted, the stage runs again, and the record that comes back is trusted by the next resume. A resume that reuses its Tapes and records reports the cost it reported before, to the millisecond.
3. **What cannot be counted is said in words.** `src/diagnose/stage2.test.ts`: a complete Diagnosis, then its Probe record and the replays' kept sandboxes removed, then resumed; stage 2 dies on its first key, the incomplete record names it under the cost, and the duration line does not say "all Samples". `src/diagnose/index.test.ts`: a Sample a crash left unfinished is named, its requests counted. `src/report/markdown.test.ts`: the Cost section, word for word, for a stage that died and for a discarded Sample.
4. **The line says what it counts.** `src/report/markdown.test.ts` pins the line for a Diagnosis at stage 2 and for each smaller ask; `src/cli/spawn.test.ts` reads it through the spawned CLI on the system clock. The end-to-end test asserts the parts add up to the whole as printed, which is why the line is in whole milliseconds.
5. **The steered caveat.** `src/diagnose/procedure.test.ts`: a mixed Diagnosis where each of the three verdicts is present, asserting per verdict what it carries: only Model a Detection limit, Model and Environment (indirect) a caveat, Environment (direct) neither. `src/diagnose/verdicts.test.ts`: on `volatile-steering-a` at services seed 1, both failing Runs carry exactly the one caveat and no limit, the Diagnosis's list carries it beside each Run, and the report prints it under each verdict and under Caveats.
6. **Nothing else moved.** The fixed-seed tests still assert every verdict, basis, Deciding step, Attribution and Detection limit they did, through `assertMatchesManifest`, and the one same-directory comparison below was made by diffing the two Diagnosis JSONs.
7. **Contracts and glossary.** `contracts.md` sections 17 and 18 carry the amendments with the date and the reason; `CONTEXT.md` gains `Caveat` and `Cost`, and `Environment (indirect)` says its claim is observed and not tested.
8. **Devlog.** `docs/devlog.md`, "ticket 27: the cost counts every Sample, and a steered verdict says what it did not test".

The real run, through the CLI at the default ask on `volatile-steering-a` (k = 10, 12 replays, 20 live probes), on the system rng. One Diagnosis directory, `d-ea8b47494878`, run on `main` and then resumed on this branch, so the ten Runs and the twelve replays are the same Tapes:

| | Cost line | Tapes listed |
| --- | --- | --- |
| on `main` | `duration: 10.7 s across all Samples` | 10 |
| resumed | `duration: 24953 ms across all Samples: stage 0's 10 Runs (10735 ms), stage 1a's 50 Verifier re-checks (5698 ms), stage 1b's 12 Scripted replays (8442 ms), stage 2's 20 live probes (78 ms)` | 22 |

Added up from the files with none of the product's code: 19177 ms on the 22 Tapes, 5698 in `reverify.json`, 78 in `probe.json`, 24953 in all. A fresh run (four failing Runs, 58 Tapes) printed `12159 ms` over 1427, 4757, 5917 and 58.

## Deviations

1. **Two experiment records gained a field**, which the ticket did not name. Stage 1a's re-checks and stage 2's live repetitions leave no Tape (tickets 09 and 11 decided that), so the only place their time could live is `reverify.json` and `probe.json`: `durationMs` on each entry. A consequence: a record written before is not trusted on resume and its stage runs again, at no request. The committed Diagnosis under `docs/evidence/` is from before and stays as recorded.
2. **A replay whose Tape has no finish event is now an apparatus failure.** It used to be read for its answers in silence. Its time can be read nowhere, so a cost over it would be a number that is not what it says; the sibling check for a Tape that does not verify already aborts. It cannot happen without corruption after the record was written.
3. **The duration line is in whole milliseconds, not seconds.** In seconds to one decimal the resumed Diagnosis printed 25.0 over parts adding to 24.9. The line is the one place the report asks to be added up.
4. **The version stayed `0.1.0`.** The Diagnosis shape and two record shapes changed, as they did in tickets 10 to 12 without a bump. Contracts section 17 reserves a minor bump for this; a bump refuses every existing Diagnosis a resume, so it is left to the orchestrator.
5. **Neither `contracts.md` nor `CONTEXT.md` said in words that caveats are Model-only.** The spec does (section J, "What every Model verdict carries"), and so did the code's comments and two tests. The glossary now says what each verdict carries; the spec is left as written.

## Tests changed because the thing they pinned changed

- `src/diagnose/index.test.ts`: the 1a record's keys were exactly four; five now.
- `src/diagnose/stage2.test.ts`: the Probe record's keys were exactly eight; nine now.
- `src/diagnose/verdicts.test.ts`, `assertSection18Shape`: `cost` had exactly three keys; five now. The `volatile-steering-a` test pinned each verdict's caveats as empty and the Diagnosis's as the Agent caveat alone.
- `src/report/markdown.test.ts`: "only the Model verdict carries a limit or a caveat".
- `src/diagnose/assemble.test.ts`: `cost` was `{ requests, tokens, durationMs }`.
- Fixtures that build the records by type gained the new fields.

## What this does not show

- The duration is the time inside Samples, not the Diagnosis's wall time. The first run above took 58 s by the wall for 19 s of Tape, and I did not find where the rest went.
- The caveat is the same sentence beside every steered Run. It names the limit of the verdict's kind; nothing tested any one of them.
- A stage that died leaves executions on no record, so they are named and not counted. Counting them would need a record written as the stage goes.

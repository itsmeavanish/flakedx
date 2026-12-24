# 09 — Stage 1a: Verifier replay, proven on the Flaky Verifier task

**What to build:** The first zero-model-request experiment, and the first seeded Task. FlakeDx restores every Run's final workspace, passing and failing, and runs the Verifier five more times. On a Task whose Verifier randomly fails correct work, FlakeDx says so and names the Runs whose verdict did not reproduce.

**Blocked by:** 07 — `flakedx diagnose` through Stage 0, with resume; 08 — Statistics

**Status:** done (branch `ticket/09-stage-1a-verifier-replay`)

- [x] The seeded Task `flaky-verifier-a` loads cleanly: a tiny workspace, a Verifier that fails a correct result about 30% of the time using only the child contract's seed, and a manifest declaring the expected Diagnosis
- [x] For every Run, the final workspace is restored and the Verifier runs five times, each from a fresh restore and a fresh draw seed
- [x] A Run is verifier-unstable when its original verdict and its five repeats are not all equal
- [x] The experiment record has the shape in `contracts.md` section 17
- [x] `--max-stage 1a` is accepted; a Diagnosis that reaches it is complete
- [x] A fixed-seed diagnosis of the Task reports that the Verifier is flaky and lists the unstable Runs; a Task with a deterministic Verifier reports none unstable
- [x] The JSON and Markdown reports show the stage and its result

**2026-12-25, implemented on `ticket/09-stage-1a-verifier-replay`.** One new module — `src/experiments/` — the first seeded Task at `tasks/flaky-verifier-a/`, one manifest field made real (`expected.via`, which section 5's example already showed and ticket 02's strict validation refused), and stage 1a wired into the orchestrator, the pure reading and both reports. 18 new tests (the suite is 389, 371 on main); `npm test`, `npm run typecheck` and `npm run lint` green on Windows. The fixed-seed end-to-end diagnosis (services seeded 1, k = 6) draws 4 passes and 2 fails, and every one of the six Runs is unstable — failing Runs whose verdict reproduced as a pass and passing Runs whose did not, both directions asserted.

## The interface tickets 10-12 consume

`src/experiments/index.ts` is the new surface; `diagnose` imports it, and nothing else new. `experiments` imports `core`, `sandbox`, `task` (types only), `tools` and `tape` — never `diagnose` or `agent`.

```ts
// experiments — stage 1a now; tickets 10-11 add their kinds here:
reverifyRuns(options: ReverifyOptions): Promise<ReverifyResult>
// ReverifyOptions = { task: LoadedTask, services, runs: ReverifyRun[],
//   samplesDir, reverifyDir } — the runs in COLLECTION order; reverifyDir is
//   where the re-check sandboxes live (diagnose passes
//   <diagnosisDir>/experiments/reverify; one sandbox per Run, kept).
// ReverifyRun = { sampleId, outcome: Outcome } — the verdicts Stage 0 recorded.
// ReverifyResult = { entries: ReverifyEntry[], flakyVerifier, unstableRuns,
//   problems: ReverifyProblem[] }
// ReverifyEntry = { sampleId, originalOutcome, repeats: Outcome[], unstable }
//   — repeats is REVERIFY_REPEATS = 5 entries, or [] when the Run could not
//   be re-checked at all (a problem says why). ReverifyProblem =
//   { sampleId, reason }.
// - The re-checks' child seeds come from services.rng.fork(
//   REVERIFY_SEED_LABEL = 'flakedx-reverify-seeds'), drawn in collection
//   order, one fresh seed per Verifier invocation, so the stage reproduces
//   from the Diagnosis's seed stream alone. FLAKEDX_CLOCK_OFFSET_MS is 0 for
//   re-checks: they are fresh invocations, not replays of a clock.
// - The target workspace is the Tape's LAST snapshot event; the bytes come
//   from the kept sandbox <samplesDir>/<id>/fdx/<id> (snapshotWithContents
//   once per Run). A file the kept sandbox can no longer serve → repeats: [],
//   unstable: false, a problem — NOT an abort. A missing kept sandbox or an
//   unverifiable Tape is an ApparatusError and aborts the Diagnosis.

// diagnose — what changed for 1a (runDiagnose's other surface is ticket 07's):
// - maxStage '1a' is accepted; '1b'/'2' still refuse (ApparatusError, exit 2).
// - Stage 1a runs when Stage 0 completed (k valid Runs) AND the recorded ask
//   allows it AND at least one Run failed — flaky OR all-fail, both per spec
//   section J. f = 0 stops complete at stage 0 with no record file; an
//   incomplete Stage 0 never starts 1a. The stage cannot be budget-stopped
//   (no Model requests); a failure inside it aborts with exit 2 after an
//   honest incomplete record naming reachedStage '1a'.
// - experiments/reverify.json (section 17, exactly
//   [{ sampleId, originalOutcome, repeats, unstable }]) is written by
//   diagnose after the experiment. On resume, a record that covers exactly
//   these Runs — ids AND outcomes, in order — is REUSED (a second resume is
//   a no-op); anything else (absent, unparseable, wrong shape, mismatched)
//   makes the stage run again.
// - buildStateFile(state, stage0, stage1a = 'pending'); stages['1a'] =
//   { status, samples: [] } — the re-checks create no Samples.
// - assembleDiagnosis's input gains reachedStage: Stage and reverify:
//   ReverifyFinding | null, where ReverifyFinding = { flakyVerifier,
//   unstableRuns, rechecked } (rechecked counts the Runs with five repeats).
//   The Diagnosis JSON keeps section 18's reverify = { flakyVerifier,
//   unstableRuns }; runs[].verdict stays null — ticket 12's to assign.
// - writeDiagnosisFiles takes one input object (WriteDiagnosisInput).

// task — expected.via: TaskVia | null, optional; TaskVia =
//   'verifier' | 'replay' | 'steered'; type exported with the rest.

// report — the Markdown names the stage reached ('Complete: reached stage
//   1a'), renders '## Stage 1a — Verifier replay' with the finding and each
//   unstable Run's original verdict (stable: says so; reached but stopped:
//   says no finding is recorded); the headline carries the finding.
```

The wording to keep precise (ticket 12 reads it back):

- 1a ran, `0 < f < n` — caveat: `Flaky: ${f} of ${n} Runs failed.` 1a ran, all-fail — caveat: `All ${n} Runs failed. A systematic failure is only pronounced after stages 1b and above, which this version does not implement.`
- Runs that could not be re-checked — caveat: `${skipped} of ${n} Runs could not be re-checked: their final workspace could not be restored from what the Verifier left behind.`
- 1a did not run — the reading ends `… which this Diagnosis was not asked to run.` (ticket 07's `which this version does not implement` said something false once 1a shipped).
- The finding itself lives in the JSON `reverify` field and the report's stage section; it is not duplicated as a caveat.

## Comments — contract additions needed

Add to contracts section 23 as the as-built `experiments` module, and to the sections named:

1. **`expected.via` (section 5, made real).** Section 5's manifest example already shows `"via": "verifier"`; ticket 02's strict validation refused it. `via` is optional, one of `'verifier' | 'replay' | 'steered'` — the three routes to an Environment verdict in the spec's verdict table — and null when the Task does not say. `flaky-verifier-a` declares `via: "verifier"`. Nothing consumes it yet; scoring (tickets 15 and 22) may.
2. **The re-check sandbox lives at `experiments/reverify/<sampleId>/`, not `samples/<id>-reverify/`.** The ticket offered either; samples/ is the wrong home because `deriveState` reads every directory under `samples/` as a Sample and would list re-check sandboxes as discarded Samples. The sandboxes are kept (not cleaned up), so a human can inspect the workspace the re-checks judged; nothing scans `experiments/`.
3. **No TapeWriter Samples for the re-checks; section 13's `verifier-replay` kind stays unused.** The experiment record IS the record, per the ticket: the five repeats' seeds reproduce from the Diagnosis's seed stream (one fork under `'flakedx-reverify-seeds'`, collection order), so a Tape per re-check would buy nothing the record lacks. Ticket 10 re-decides this with real Actions in play.
4. **A Run whose final workspace cannot be reconstructed is `repeats: []`, not an abort (section 17).** The Tape keeps the final snapshot's listing only; the bytes live in the kept sandbox (ticket 05's `<sampleDir>/fdx/<id>`). A Verifier that edits the workspace it judged makes that workspace unreconstructable: the honest record is zero repeats, `unstable: false` (nothing was shown), and a caveat; the Diagnosis lives on. A missing kept sandbox or an unverifiable Tape is still an ApparatusError abort.
5. **Stage 1a's resume rule (section 17).** `reverify.json` is trusted once it parses, carries exactly the four section-17 fields per entry, holds five repeats or none, agrees with its own `unstable` flag, and covers exactly the current Runs (ids and outcomes, in order); anything else makes the stage re-run — it is free. The per-Run problem reasons are transient (progress lines); the skipped caveat is re-derived from `rechecked`.
6. **`--max-stage` default stays `0`** (ticket 07's deferral of section 20's `2`): 1a exists, 1b and 2 do not; the default becomes 2 when they do. A resume keeps the RECORDED maxStage — the recorded ask is the ask; only the budget cap may move.
7. **`state.json`'s stage-1a entry lists no Samples** (`samples: []`): the stage creates none, and its finding's record is `experiments/reverify.json`.
8. **Stage 1a adds no cost to the Diagnosis (section 18).** `cost.requests/tokens/durationMs` are Tape-derived, and the re-checks are verifier executions with no Model call and no Tape; they appear in none of the three. The stage's progress line says it costs no requests.

## Deviations

- None from the acceptance criteria. Decisions the ticket left open are recorded above: the sandbox location (2), no per-re-check Tapes (3), the unreconstructable-workspace rule (4), the resume rule (5).
- Ticket 07's verbatim stage-0 caveat is reworded where it named the wrong reason (see the wording list above), and the Markdown's complete line now names the stage. Both are recorded for tickets 10-12 to quote.
- `npm run lint` was already red on main: `examples/hello-live/workspace/check.mjs` trips `no-undef` on `process` and a useless catch re-assignment, which no `.mjs` file had hit before. This ticket's lint run surfaced it; fixed in its own commit — the flat config names the Node globals `.mjs` children actually use (hand-rolled, no new dependency), and both Verifiers drop the catch re-assignment their initial `false` already covers.

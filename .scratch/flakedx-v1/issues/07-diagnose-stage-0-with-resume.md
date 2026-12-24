# 07 — `flakedx diagnose` through Stage 0, with resume

**What to build:** A developer points FlakeDx at a Task and it runs the Task k times, unattended, and reports the pass rate with an exact bound on the unseen Outcome. If it is interrupted (a closed laptop, a spent daily allowance, a budget), it resumes without repeating finished work. From this ticket on, the live daily allowance can be collected while the rest is built. This is the walking skeleton's finish line.

**Blocked by:** 06 — Groq provider with limiter, ledger and budget

**Status:** done (branch `ticket/07-diagnose-stage-0-with-resume`)

- [x] `flakedx diagnose <task-dir> --k N` collects N valid Runs, replacing Voids, and exits 0 when it reached the stage it was asked for
- [x] Three consecutive Voids abort with exit 2
- [x] The Diagnosis directory has the request record, the Diagnosis, the state cache, the Samples, and a lock; a second process on the same directory exits 2 unless told to force
- [x] Resume repeats no finished Sample and discards a Sample without a finish event; a changed Task hash or tool version is refused with exit 2
- [x] Budget or daily-limit exhaustion marks the Diagnosis incomplete with the stage reached and exits 3
- [x] The JSON and Markdown reports show k, passes, fails, Voids, the pass rate with its interval, and the exact failure bound for both the all-pass and the all-fail case
- [x] Progress prints per Sample: kind, outcome, requests used, and the budget when one is set
- [x] A live run against Groq with a small k writes Tapes containing real Model responses — **stubbed, not spent**: the live path is proven end to end against a local HTTP server through `createProviderModel` (`--provider groq --base-url …`), and `docs/live-run.md` names the exact command for the first real recording (a real live run stays out of the tests; requests are scarce)

**2026-12-25, implemented on `ticket/07-diagnose-stage-0-with-resume`.** Three new modules — `src/diagnose/`, `src/report/`, `src/cli/` (plus `bin/flakedx.ts`, wired into `package.json`'s `bin`) — and one small addition to `agent` (the Void row at the runner boundary, addition 1 below). 45 tests in eight new files (the suite is 370, 325 on main); `npm test`, `npm run typecheck` and `npm run lint` green on Windows, the suite run twice to check for timing flakes.

## The interface tickets 09+ consume

`src/diagnose/index.ts`, `src/report/index.ts` and `src/cli/index.ts` are the surfaces; `diagnose` imports `core`, `task`, `agent`, `providers`, `tape` and `report`; `report` imports `diagnose` for types only; `cli` imports `core`, `diagnose`.

```ts
// diagnose — the orchestrator and everything under it:
runDiagnose(options: DiagnoseOptions): Promise<DiagnoseOutcome>
// DiagnoseOptions = { taskDir, services, outDir? ('runs'), k? (10),
//   maxStage? ('0'; anything else is refused — only Stage 0 exists),
//   provider? (preset name; null/omitted = the Task's policy Model),
//   model? (implies provider 'groq' from the CLI when given alone),
//   maxRequests? (the Diagnosis-lifetime cap; on resume a new value wins —
//     that is how a stopped Diagnosis is allowed to continue),
//   resumeDir?, force?, baseUrl?, ledgerPath? (test seams),
//   onProgress?: (line) => void }
// DiagnoseOutcome = { exitCode: 0 | 2 | 3, diagnosisDir, diagnosis }
// - exit 0: the asked-for stage was reached. 3: budget or daily-limit
//   (Diagnosis written incomplete, reason 'budget' | 'daily-limit', the
//   resume command printed through onProgress). 2: the three-Void abort
//   (returns normally, Diagnosis written) or any FlakeDxError, thrown after
//   an honest incomplete record is persisted; the CLI prints it and exits 2.
// - The Diagnosis id and every Sample id and draw seed are drawn from
//   services.rng (cryptoRng via systemServices() at the CLI edge; a seeded
//   createRng in tests). Each Sample lives in samples/<sampleId>.
deriveState(services, diagnosisDir): Promise<DerivedState>   // re-derived on
//   every resume and after every Sample; never trusted over the Tapes.
//   DerivedState = { samples: SampleSummary[] (finished, by finish t then
//   id), discarded: string[], spent: { requests, tokens } } — a Sample whose
//   Tape has no verifiable sample_finished (crash, corruption) is discarded,
//   its verified prefix's requests stay charged.
buildStateFile(state, stage0Status): JsonValue               // state.json
assembleDiagnosis(input): Diagnosis        // pure: the Stage 0 procedure
summarizeRun(read: TapeReadResult): Promise<DiagnosisRun>    // steps summary
STAGES; type Stage = '0' | '1a' | '1b' | '2'; type StageStatus
FLAKEDX_VERSION; versionsCompatible(recorded, current)       // minor-based
acquireLock(services, dir, { force? }): Promise<LockHandle>  // LOCK_NAME,
//   STALE_LOCK_MS = 24 h exported; LockHandle.release() deletes the file
readJsonFile / writeJsonAtomic / writeTextAtomic (persist.ts, private)
// Types: Diagnosis, DiagnoseConfig, Stage0, DiagnosisRun, DiagnosisStep,
//   DiagnosisAction, DiagnosisAttribution, SampleSummary, DerivedState.

// report:
diagnosisToMarkdown(diagnosis: Diagnosis): string   // pure; fences every
//   model/tool text with a fence longer than any backtick run inside it
REPORT_FILE = 'report.md'        // written by diagnose beside diagnosis.json

// cli:
parseArgs(argv): ParsedCommand  // DiagnoseArgs | ShowArgs | { kind:
//   'usage-error', message }; USAGE exported; --base-url and --ledger-path
//   parse but sit outside the published grammar (test seams, addition 6)
runCli(argv, io?: CliIo): Promise<number>           // never throws; the
//   exit codes are contracts section 20's; io defaults to the console
// show: prints the artifact paths (request.json, diagnosis.json, state.json,
//   report.md, samples/, experiments/); ticket 14 opens the HTML report.
```

The Diagnosis directory `runs/<diagnosisId>/` holds `request.json`
(`{ taskId, taskHash, flakedxVersion, config }`), `diagnosis.json`
(contracts section 18, `completeness.reachedStage: "0"`), `state.json`
(`{ schemaVersion: 1, stages: { "0": { status, samples }, "1a"|"1b"|"2":
{ status: "pending", samples: [] } } }`, rewritten after every Sample),
`samples/<sampleId>/` (Tape, blobs, kept sandbox), `experiments/` (empty
until ticket 09) and `report.md`; the `lock` file exists only while a
process holds the Diagnosis.

## Comments — contract additions needed

Add to contracts section 23 as the as-built `diagnose`, `report` and `cli` modules, and to the sections named:

1. **The Void row at the runner boundary (section 12's Void row, completed).** Ticket 06 threw `VoidResponseError` from the port; `runSample` now catches any Error carrying a string `voidReason` (duck-typed — `agent` still cannot import `providers`), finishes the Tape with `void: <reason>`, `incomplete: true` and no Verifier, and **returns** the Sample instead of throwing. `SampleResult.stopped` gains `'void'`, and `RunSampleOptions` gains `sampleId?: string` (the Diagnosis runner names the id so `samples/<id>` exists before the Sample starts; when omitted the pinned draw order — id first, then draw seed — is unchanged). The orchestrator's three-consecutive-Voids counter watches these; the counter is per-process and resets on resume (apparatus state is re-derived, and the Tapes carry no cross-process consecutiveness).
2. **The lock's staleness rule (section 17's lock, made concrete).** The lock file is `lock`, JSON `{ pid, startedMs }`, created with `wx`. It is stale — and taken over — when its pid is not alive (`process.kill(pid, 0)`; EPERM counts as alive on Windows), or when it is older than `STALE_LOCK_MS` = 24 h even though a pid answers (pid reuse must not hold a Diagnosis hostage). An unparseable lock names no pid, so only its mtime's age can vouch for it: recent is a conflict, old is stale. `--force` takes over unconditionally. A clean exit of any kind (0, 2, 3) releases the lock; resume is meant to work after all of them.
3. **Stage 0's reading, exact wording (section 18's attribution at stage 0).** `attribution` is `null` unless f = 0 (the only Attribution Stage 0 decides alone): f = 0 → `{ value: 'not-flaky', perRun: [], counts: all zero }`. Otherwise the reading rides a caveat, verbatim: mixed — `Flaky: ${f} of ${n} Runs failed. Attribution is decided by stages 1a and above, which this version does not implement.`; all-fail — `All ${n} Runs failed. A systematic failure is only pronounced after stages 1a and above, which this version does not implement.` Every report also carries: `Results describe FlakeDx's reference Agent (profile a1), not any other agent.` With n = 0 (stopped before any Run) `rate`, `failureBound` and `detectionLimit` are `null` — the section 18 fields are nullable at the edges, and no rate is invented.
4. **What counts as a Void in `stage0.voids` (section 18).** Only replaced Voids (`empty-body`, `unparseable-body`, `length`). A budget discard (`void: 'budget'`) is not a replaced Void; it belongs to the incompleteness. `cost.requests`/`tokens` sum every Tape, the discarded ones included; `tapes` lists every Sample with a finish event (outcomes and Voids), not the discarded.
5. **Resume's config rules (section 17's refusal row, sharpened).** Refused with exit 2: a changed Task hash, or a FlakeDx version whose minor differs. `--k`, `--provider` and `--model` must match the recorded `request.json` (a mismatch is a configuration error naming the flag); `--max-requests` may change — the budget is Diagnosis-lifetime, so a resume first charges what every previous Tape spent (the discarded ones included), and raising the cap is how a stopped Diagnosis continues.
6. **Two flags outside the published grammar (section 20).** `--base-url URL` and `--ledger-path FILE` parse and validate like the rest but are not user surface: they exist so the live path can be tested against a local HTTP server without touching `https://api.groq.com` or the real `~/.flakedx/ledger.json`. Documented in `docs/live-run.md`'s spirit: the real run needs neither.
7. **`--max-stage` default is `0` in this ticket (section 20's `--max-stage 2` default deferred).** Asking for any stage above 0 is refused with an `ApparatusError` ("stage 1a is not implemented…") → exit 2, before any directory is created. Exit 2, not 1: the grammar accepts the value; the software cannot honour it (a capability failure, not a usage mistake). The default becomes 2 when the stages exist.
8. **The default model when no provider is named (section 20's `--provider groq` default, deferred).** With no `--provider`, `diagnose` runs the Task's own Policy Model — the offline path tickets 09–15 are built on; `--model` given alone implies `--provider groq`. Section 20's "default groq" arrives with the live benchmark (ticket 16). Also: the CLI never reads `.env`; the live-run note uses `node --env-file=.env`.

## Deviations

- None from the acceptance criteria. The last criterion ("a live run against Groq… writes Tapes containing real Model responses") is met in its stubbed form, which the briefing allows: one request through a local `node:http` server wired through `createProviderModel`, proving the whole CLI path (`--provider groq`, ledger, budget, Tape identity `groq/<model>`); `docs/live-run.md` names the exact real command. Decisions the ticket left open, recorded above: the lock's staleness rule (addition 2), the stage-0 reading's exact wording (addition 3), and `--max-stage`-above-0's exit code (addition 7).
- `report.md` is an extra file in the Diagnosis directory (section 17 names six entries); the Markdown is rendered from the JSON by a pure function in `report`, but `diagnose` writes the file, because persistence is `diagnose`'s to own and `report` stays free of filesystem imports (type-only dependency on `diagnose`).
- Section 17 says the request ledger "lives in `diagnosis.json` and is rewritten after every Model call"; this ticket rewrites `diagnosis.json` (cost included) after every **Sample**, not every call. A crash between the two recovers the exact spend by deriving it from the Tapes — the same section's own rule that the derived state is never trusted over them — so per-call rewriting would buy nothing but writes.

# FlakeDx v1: shared contracts

Read with `spec.md` in this directory. The spec says what and why; this file pins the shapes that separate tickets must agree on. When a ticket needs a detail that is missing here, the ticket adds it here first.

Line references in the two adversarial reviews pointed at an earlier revision of the spec; everything below supersedes it.

## 1. Module map

One package, no runtime dependencies. Each module is a directory under `src/` with an `index.ts` as its only public surface. Modules import each other only through `index.ts`, except that anyone may import `core`.

| Module | Owns |
| --- | --- |
| `core` | Identifiers, hashing, canonical JSON, the injected services, the error classes |
| `task` | The manifest schema, loading and validation, the Task content hash |
| `sandbox` | Copying a template, confinement, snapshots, restore, child-process execution |
| `tools` | Workspace tools, named commands, loading task tools, tool declaration to the Model |
| `agent` | The Agent loop, the Model port, the Agent profile, the Tape Model and Policy Model loaders |
| `providers` | The OpenAI-compatible client, presets, limiter, daily ledger, budget |
| `tape` | Writing, reading and verifying Tapes; deriving Steps |
| `experiments` | The runner that executes one Sample in a given kind; Verifier replay, Scripted replay, Paced replay, Probe |
| `stats` | Statistics; pure |
| `diagnose` | The procedure as a pure decision, the orchestrator that runs stages, persistence and resume |
| `report` | Diagnosis to JSON, Markdown and HTML |
| `cli` | Argument parsing and command dispatch |
| `bench` | Loading seeded tasks, the offline and live benchmark, scoring |

## 2. Toolchain rules (binding, verified on the dev machine)

Verified on 2026-12-24 with Node 25.2.1 and npm 11.6.2 on Windows 11.

- Node 25: pinned in `engines`, in `.node-version`, and in CI (`.github/workflows/ci.yml`, on `ubuntu-latest` and `windows-latest`). `.npmrc` sets `engine-strict`, so `npm ci` refuses another major. `@types/node` is pinned to major 25, because its latest release documents Node 26.
- Commands: `npm test` is `node --test "src/**/*.test.ts"`, `npm run typecheck` is `tsc --noEmit`, `npm run lint` is `eslint .`. They are listed in `AGENTS.md`.
- Node 25 loads `.ts` directly by type stripping: no build step, no flag, no warning. Imports carry the `.ts` extension, and only erasable syntax runs; Node throws `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` on anything else.
- Compiler: `typescript` is pinned to `~6.0.3`, the newest release that ships the JavaScript compiler API. `npm install -D typescript` installs 7.1, whose package exports only `version`, and typescript-eslint 8.77 refuses it with `typescript-eslint does not support TS 7.0`. TypeScript 6.0.3 and 7.1.2 accept the same options and report the same errors on the same file, so one compiler serves both the typecheck and the lint; they are upgraded together once typescript-eslint supports 7. TypeScript 7 also refuses file arguments beside a `tsconfig.json` (TS5112), so the typecheck names none.
- TypeScript: `strict`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `module` and `moduleResolution` `NodeNext`, `noEmit`, `target` and `lib` `esnext`, `types: ["node"]`. Relative imports carry the `.ts` extension. No `enum`, no parameter properties, no `namespace`. Type-only imports use `import type`, and typecheck runs in CI so an `import type` of a missing module is caught.
- Proof of the three bans, each with a temporary file in `src/` and `npm run typecheck`, then removed: an `enum` fails with TS1294, a parameter property fails with TS1294, and `import type` of a missing module fails with TS2307. Node would have loaded the third file without complaint, because `import type` is erased; only the typecheck catches it. The same way, a relative import without `.ts` fails with TS2835, and Node fails it too with `ERR_MODULE_NOT_FOUND`.
- Tests: Node's built-in runner, strict assertions, files named `*.test.ts` next to the code that import from the module's `index.ts`. `src/toolchain.test.ts` guards the rules above that live in files: the compiler options, the Node 25 pins and the absence of runtime dependencies. The test script names its pattern because the default discovery runs every `*.test.js` in the repository too, which would one day include Task workspaces. Property tests use fast-check 5, which is ESM-only and has no default export: `import * as fc from 'fast-check'`.
- Lint: ESLint 10 with typescript-eslint's `recommended` configuration, without type information, so the lint does not build a compiler program.
- Development dependencies are only the compiler, the lint tooling, fast-check and Node's type definitions. There are no runtime dependencies.
- A `.gitattributes` with `* -text`: no line-ending conversion anywhere, so digests match across operating systems.
- Filesystem mutations go through `withFsRetry` (section 4), because antivirus software causes transient locking on Windows.
- Sandboxes live under a short root: the OS temp directory, then `fdx`, then the diagnosis id. The real long paths must stay under 200 characters.

## 3. Identifiers, hashing, time

- Hashes are SHA-256, lowercase hex.
- Canonical JSON: keys sorted by UTF-8 byte order, no insignificant whitespace, UTF-8, finite numbers only.
- Sample id: `s-` plus 12 hex characters. Diagnosis id: `d-` plus 12 hex characters. Tool call id: `c-` plus 8 hex characters. Hex is lowercase.
- `sha256Hex(text | bytes)` returns the hash. Text is hashed as UTF-8.
- `canonicalJson(value)` returns the canonical form of any JSON value (`null`, a boolean, a finite number, a string, an array or an object). Keys are ordered by code point, which is the same as UTF-8 byte order; a lone surrogate is ordered by its code unit. Any value that is not JSON, such as a non-finite number, `undefined` or a bigint, throws an `ApparatusError` that names the path of the first one found.
- Identifiers are drawn from a `Rng` the caller provides: `newSampleId`, `newDiagnosisId` and `newToolCallId`, one hex digit per `rng.int(16)`. Production code seeds one `Rng` from a cryptographic source once, at the edge (`cryptoRng()`, also the `rng` of `systemServices()`), and passes it down. Tests pass `createRng(seed)`. Nothing draws from `Math.random`.
- Time is integer milliseconds since the epoch, from the injected clock. Timestamps are printed as ISO 8601 in UTC.

## 4. Injected services

Every module that needs time, randomness or waiting receives them; nothing reads the system clock, `Math.random` or a real timer directly.

```
Clock      { now(): number }                         ms since epoch
Rng        { next(): number; int(maxExclusive): number; fork(label: string): Rng }
Sleeper    { sleep(ms: number): Promise<void> }
Services   { clock, rng, sleeper }
```

`fork(label)` returns an independent stream, so a sub-part cannot change another's sequence by drawing a different number of times.

Constructors, all in `core`:

```
createRng(seed: number): Rng       deterministic; seed is an integer in [0, 2^32)
cryptoRng(): Rng                   seeded from node:crypto
systemServices(): Services         the system clock, cryptoRng() and a real timer
createVirtualTime(startMs = 0)     { clock, sleeper, sleeps } for tests
```

- `systemServices()` is the only place that reads the system clock, a cryptographic source or a real timer.
- `createVirtualTime` is what tests use. Its `sleep(ms)` records `ms` in `sleeps` and advances `clock` by `ms`, without waiting. Its `clock` is a `ManualClock`: a `Clock` with `advance(ms)`.
- `createRng` throws a `RangeError` for any other seed.

The generator behind `createRng` is sfc32 (Blackman and Vigna, 2021) with the step function of PractRand's `Raw::sfc32`. All arithmetic is modulo 2^32: `t = a + b + counter`, then `counter` goes up by one, `a = b ^ (b >>> 9)`, `b = c + (c << 3)`, `c = rotl(c, 21) + t`, and the output is `t`. The seed gives `a = 0`, `b = seed`, `c = mix(seed ^ 0x9e3779b9)`, `counter = 1`, where `mix` is MurmurHash3's `fmix32`, and 12 outputs are discarded first.

- `next()` is `t / 2^32`: in [0, 1) with 32 bits of resolution.
- `int(maxExclusive)` is uniform in [0, maxExclusive) for an integer `maxExclusive` from 1 to 2^32, by rejection sampling. Anything else throws a `RangeError`.
- `fork(label)` returns `createRng` of a seed derived from the parent's own seed and the UTF-8 bytes of `label`: FNV-1a started at `seed ^ 0x811c9dc5`, then `mix`. A forked stream therefore depends on the root seed and the labels along its path, and on nothing else: not on how many numbers its parent or a sibling has drawn. Forking the same label again gives the same stream again.
- `rng.test.ts` pins the first outputs of a fixed seed against a reference written independently from PractRand's C++, so a change to the generator is a visible change to every recorded draw seed.

The filesystem retry helper is `withFsRetry(services, operation)`.

- It runs `operation`, which may be synchronous or asynchronous, up to five times.
- After a failure whose `code` is `EBUSY`, `EPERM` or `ENOTEMPTY` (the three forms a Windows sharing violation and a directory that is still being deleted take), it sleeps through `services.sleeper` for 100, 200, 400 then 800 ms and tries again: about 1.5 s in all, because a copy that fails costs a Void and a Void costs a Model request to replace.
- After the fifth failure it rethrows the last error unchanged; the caller decides what it means (section 12: retry, then Void).
- Any other error is rethrown at once, without sleeping.

## 5. Task manifest

A Task is a directory containing `flakedx.task.json`:

```
{
  "schemaVersion": 1,
  "id": "flaky-verifier-a",                       // ^[a-z0-9][a-z0-9-]{1,63}$
  "title": "Flaky verifier, instance A",
  "instruction": "Implement slugify in src/slug.js ...",   // the user message
  "workspace": "./workspace",                     // copied for every Sample
  "ignore": ["node_modules", ".git"],             // never copied, hashed or snapshotted
  "maxSteps": 6,
  "workspaceTools": ["read_file", "write_file", "list_dir"],
  "commands": [
    { "name": "run_tests", "description": "Run the test suite",
      "argv": ["node", "--test"], "timeoutMs": 60000, "retryable": true }
  ],
  "taskTools": "./tools",                         // optional directory of *.mts
  "verifier": { "argv": ["node", "verify.mjs"], "timeoutMs": 60000 },
  "drawSeed": 20261222,
  "volatileFields": ["timestamp", "durationMs"],  // optional
  "expected": {                                   // optional; used for scoring
    "attribution": "environment-direct", "decidingStep": null, "via": "verifier"
  },
  "policy": "./policy.mts"                        // optional fake Model
}
```

- The system prompt is not in the manifest; it comes from the Agent profile.
- Command names match `^[a-z][a-z0-9_]{0,39}$` and become zero-argument opaque tools.
- `expected.attribution` is one of the Attribution values in section 18. `expected.decidingStep` is `null` or `{ "tool": "run_tests", "occurrence": 1 }`, identifying an Action by tool name and which time that tool was called in the Run.
- The Task content hash is the SHA-256 of the canonical listing (relative path, content hash) of every file in the directory except `ignore` entries.
- Validation errors name the field and the file.

## 6. Built-in workspace tools

| Tool | Arguments | Result |
| --- | --- | --- |
| `read_file` | `path` | File content as text |
| `write_file` | `path`, `content` | Bytes written; creates parent directories |
| `list_dir` | `path` | Entries, one per line, directories suffixed `/`, sorted |
| `delete_file` | `path` | Confirmation |

Text shown to the Model is capped at 4,000 characters: the first 3,000, a line reading `[truncated N characters]`, then the last 1,000.

Confinement: the resolved path must stay inside the sandbox. Refused: absolute paths, any `..` that escapes, alternate data streams (a `:` after the first character), Windows reserved names with or without an extension, names ending in a dot or a space, and any symlink or junction encountered on the way. On Windows containment is checked case-insensitively. A refusal is an error Observation.

## 7. Child-process contract

Named commands and the Verifier run as child processes and obey one contract:

- Working directory: the sandbox.
- Environment: an allowlist of operating-system variables only (`PATH`, `PATHEXT`, `SystemRoot`, `windir`, `COMSPEC`, `TEMP`, `TMP`, `HOME` or `USERPROFILE`, `LANG`) plus `FLAKEDX_SEED` (an integer, fresh for every invocation), `FLAKEDX_CLOCK_OFFSET_MS`, `FLAKEDX_WORKSPACE` and `FLAKEDX_TASK_DIR`. API keys are never passed. This also pins the locale and the PATH, so output does not depend on which shell launched FlakeDx.
- Execution: no shell and no model-supplied text. On Windows an argv whose program is a `.cmd` or `.bat` shim (as `npm` and `npx` are) is run through `cmd.exe /d /s /c` with a string built from the manifest's own argv; every other program is resolved to an absolute path when the manifest loads and spawned directly.
- stdin is closed. stdout and stderr are captured separately; each is capped at 16,000 characters (first 12,000, a truncation line, last 4,000).
- On timeout the whole process tree is killed (`taskkill /PID <pid> /T /F` on Windows, a process group on POSIX), and completion is taken from the `exit` event, not `close`.
- Result: `{ exitCode: number | null, timedOut: boolean, stdout, stderr, durationMs }`. The Observation text is the exit status, then stdout under a heading, then stderr under a heading. A nonzero exit or a timeout is an error Observation.
- A Verifier pass is exit code zero. A Verifier timeout is a fail with reason `verifier_timeout`. A Verifier that cannot start is a configuration error.

## 8. Task tools

A task tool is an `.mts` file in the manifest's `taskTools` directory with a default export:

```
{ name, description, kind: "opaque", retryable?: boolean,
  parameters: JSON Schema object,
  invoke(args, ctx) => Promise<{ text: string; isError?: boolean }> }
ctx = { sandboxPath, rng, clock, run(argv, { timeoutMs }) => child result }
```

Task tools run inside the FlakeDx process and are unrestricted code; a Task is trusted exactly as much as its author. Each Sample gives each tool an `rng` forked under the tool's name, so repetitions re-roll.

## 9. Model port

```
ModelPort   { meta: { provider, model, sampling: Sampling },
              complete(request: ModelRequest) => Promise<ModelResponse> }
ModelRequest { messages: Message[], tools: ToolDeclaration[] }
ToolDeclaration { name, description, parameters: JSON Schema object }

Message
  | { role: "system",    content }
  | { role: "user",      content }
  | { role: "assistant", content: string | null, actions: Action[], raw: unknown }
  | { role: "tool",      toolCallId, name, content, isError }

Action        { id, name, args: object }
ModelResponse { decision, usage: { inputTokens, outputTokens },
                stopReason: "end" | "tool_calls" | "length" | "content_filter" | "unknown" }
Decision      { text: string | null, actions: Action[],
                malformed: null | { reason, detail } }
Sampling      { temperature: number | null, maxOutputTokens, reasoningEffort: "low" | "medium" | null }
```

`raw` is the provider's own assistant message. The Agent stores it untouched and resends it in later requests, because some providers reject a follow-up request without their extra fields — with one exception from profile a2: its reasoning (`reasoning`, `reasoning_content`) is kept on the Tape and never resent (amended 2026-12-25; the experiment is `scripts/turn2-rejection.ts`).

## 10. Agent profile

Version string `a2` (amended 2026-12-25; `a1` until then). Recorded on every Tape.

- System prompt, fixed: "You are completing a task in a workspace. Use the tools provided. Check your work with the tools available. When the task is finished, reply with a short summary and no tool calls."
- Observations are plain text (section 6 and 7 formats).
- Sampling by preset; Groq's is `temperature: null`, `maxOutputTokens: 1024`, `reasoningEffort: "low"` until verified otherwise.
- The loop executes Actions one at a time in the order given.
- a2 only: the provider's reasoning fields are never resent. Profile a1 resent the assistant message whole. On Groq's gpt-oss-20b the second turn of a Run was then refused 5 times in 9 with a channel marker inside the tool name, and 0 times in 9 without the field, arms interleaved, one request per trial. The Diagnoses recorded under a1 (`docs/evidence/live-2026-12-25-flaky-verifier-a`) say a1 on their Tapes and stay as recorded.

- System prompt, fixed: "You are completing a task in a workspace. Use the tools provided. Check your work with the tools available. When the task is finished, reply with a short summary and no tool calls."
- Observations are plain text (section 6 and 7 formats).
- Sampling by preset; Groq's is `temperature: null`, `maxOutputTokens: 1024`, `reasoningEffort: "low"` until verified otherwise.
- The loop executes Actions one at a time in the order given.

## 11. Providers

Preset: `{ name, baseUrl, envVar, defaultModel, limits: { rpm, rpd, tpm }, supportsReasoningEffort }`.

| Preset | Base URL | Environment variable | Default Model | Limits (requests per minute, per day, tokens per minute) |
| --- | --- | --- | --- | --- |
| Groq | `https://api.groq.com/openai/v1` | `GROQ_API_KEY` | `openai/gpt-oss-20b` | 10, 100, 8000 |

- Non-streaming `POST /chat/completions` with `tools` and `tool_choice: "auto"`.
- Response parsing is a pure function from the HTTP status, headers and body to either a `ModelResponse` or an error from the table in section 12.
- The limiter is keyed by provider and model. Per-minute limits are a token bucket; tokens are estimated before a call (characters divided by four, plus the maximum output) and reconciled after it.
- The daily ledger is `~/.flakedx/ledger.json`, keyed by provider, model and UTC date, written atomically after every call. A resumed or new Diagnosis reads it first.
- Day-one experiment: send requests until one 429 arrives, record the headers and the reset behaviour in the devlog, and correct the preset. Whether limits are per model or per organisation is an open fact until then.

## 12. Error taxonomy

Every failure lands in exactly one row.

| Condition | Class | Handling |
| --- | --- | --- |
| 429 with a wait of at most 120 seconds, or per-minute tokens exhausted | rate-limit | Wait, then retry. Recorded as `rate_limit_wait` |
| 429 with zero daily requests remaining, or a wait over 120 seconds | daily-limit | Pause: persist, print the resume command. Exit 3 |
| Network error, timeout, HTTP 408 or 5xx | transport | Retry with exponential backoff, up to 5 attempts |
| HTTP 401 or 403 | configuration | Abort the Diagnosis. Exit 2 |
| HTTP 400, 404, 413 or 422 (a 400 that refuses the Model's own generation is the malformed-decision row) | configuration or apparatus | Abort. Exit 2. Print the response body |
| Success whose body is unparseable or empty, or whose stop reason is `length` | Void | The Sample is Void and is replaced |
| Content that is not a usable decision (invalid arguments, unknown tool) | Malformed decision | Returned to the Model as an error Observation. Counted. The Step counts |
| A 400 whose body refuses the Model's own generation: `error.code` `tool_use_failed` with the rejected `failed_generation` (amended 2026-12-25, live: gpt-oss-20b on Groq put a harmony channel marker inside a tool name, `read_file<\|channel\|>commentary`) | Malformed decision | The request was well formed, so this is not the apparatus row. The decision carries no Action and `malformed.reason` `provider-rejected` with the provider's message and the generation it refused. Returned to the Model as an error Observation on no tool call. Counted. The Step counts. The provider reports no usage. A `tool_use_failed` body whose generation cannot be read stays on the apparatus row |
| Three consecutive Voids while collecting Runs | apparatus | Abort. Exit 2 |
| A request that could never fit the per-minute token limit | apparatus | Abort. Exit 2, with guidance |
| Verifier cannot start | configuration | Abort. Exit 2 |
| Verifier exceeds its timeout | fail | Outcome fail, reason `verifier_timeout` |
| Copy or snapshot fails with a sharing violation | transient filesystem | Retry, then Void |
| Budget exhausted before a Model call | budget | Stop cleanly. The Sample in flight is discarded. Diagnosis incomplete. Exit 3 |

The classes are in `core`. Each one extends `FlakeDxError`, so `error.class` is always one of the six names in the Class column above, and each constructor takes an optional `cause`.

| Class | Error | Also carries |
| --- | --- | --- |
| rate-limit | `RateLimitError` | `waitMs`: the wait the provider asked for |
| daily-limit | `DailyLimitError` | `waitMs`: the wait until the allowance returns, or `null` when the provider did not say |
| transport | `TransportError` | |
| configuration | `ConfigurationError` | |
| apparatus | `ApparatusError` | |
| budget | `BudgetError` | |

## 13. Tape

A Sample's directory holds `events.jsonl`, an optional `blobs/` directory, and the sandbox when it is kept.

- Line 1 is `sample_started` with: schema version 1, sample id, kind, parent sample id, draw seed, clock offset, Agent profile version, and the Model identity or policy name.
- Every event: `{ seq, prev, hash, t, step, kind, data }`. `hash` is the SHA-256 of the canonical JSON of the event without `hash`; `prev` is the previous event's hash or `genesis`.
- Kinds: `sample_started`, `model_request`, `model_response`, `action`, `observation`, `snapshot`, `verifier`, `sample_finished`, `rate_limit_wait`, `transport_retry`, `note`.
- Payloads up to 64 KiB (raw UTF-8 bytes of the string) are inline. Larger ones are written to `blobs/<hash>` and referenced as `{ blob, bytes }`.
- `sample_finished` carries `{ outcome, void, incomplete, requests, tokens, durationMs }`. Exactly one of a non-null `outcome` or a non-null `void` is set. `durationMs` is computed by the writer on the injected clock.
- The writer derives each event's `step` itself (advancing on `model_response`); `append` takes no step parameter.
- Reading: a last line without a newline, or one that fails to parse, is a torn tail. It is ignored and reported. A final line that parses but fails verification makes the whole read `ok: false`. Every hash is rechecked on read.
- Steps are derived, not stored. Step n starts at the n-th `model_response` and ends before the next one or at the end.
- Secrets never reach the Tape: the environment allowlist keeps keys out of children, and any occurrence of a configured key's value in an Observation is replaced before it is written.

Kinds of Sample: `run`, `verifier-replay`, `scripted-replay`, `paced-replay`, `probe`, `playback`, `frozen`.

## 14. Snapshots

```
Snapshot { digest, files: [{ path, sha256, size }] }
```

- Paths are relative with `/` and sorted by UTF-8 byte order. Content is hashed as raw bytes. `digest` is the SHA-256 of the canonical JSON of `files`.
- `ignore` entries are excluded. Directories are not represented. Symlinks and junctions are an error. Files over 1 MiB are an error; benchmark files are tiny.
- Restore makes the sandbox equal to the snapshot: differing files are rewritten from blobs, extra files are deleted, and the read-only attribute is cleared first.
- Modification times are not preserved. Tasks must not depend on them, and the report lists this as a limitation.
- Snapshots are taken at start, before and after every opaque tool call, and at the end.

## 15. Canonical form and comparison

- Built-in masks: ISO 8601 timestamps, durations with a unit, UUIDs, hex strings of 16 or more characters, labelled process ids and ports, absolute paths, memory figures with a unit, and runs of whitespace.
- Task-declared masks: for every name in `volatileFields`, the value of that key is masked whenever the text parses as JSON, whole or line by line.
- Two answers to the same question are equal when their canonical text is equal and the workspace state they produced is equal. Material when not equal. Cosmetic when the raw text differs but the canonical text and state are equal.
- A question is intermittent when its pooled answers include both an error and a success.

## 16. Statistics

Confidence is 95% throughout; alpha is 0.05; stated once in the report.

- `rate(passes, n)`: proportion with Wilson interval.
- `failureBound(failures, n)`: one-sided exact upper bound on the failure probability. The only bound function; used for every bound in the report.
- `detectionLimit(trials)`: the misbehaviour rate with a 50% and a 95% chance of at least one hit in `trials` trials; that is `1 - 0.5^(1/trials)` and `1 - 0.05^(1/trials)`.
- Later tiers add Fisher's exact test, Newcombe's interval, Holm's correction and a sample-size function.

## 17. Diagnosis directory

`runs/<diagnosisId>/` holds `request.json`, `diagnosis.json`, `state.json`, `samples/`, `experiments/` and a lock file. Beside them the diagnose module writes the two reports (section 21), `report.md` and `report.html`, rewritten with `diagnosis.json` after every stage.

- `request.json`: `{ taskId, taskHash, flakedxVersion, config }`.
- `diagnosis.json`: the Diagnosis (section 18), rewritten after every stage.
- `state.json`: a cache derived from the Tapes on every resume, never trusted over them: per stage `pending | running | done | stopped`, and the Samples of each stage with their outcomes. Written atomically.
- Lock: created exclusively; a second process on the same directory exits 2 unless told to force.
- Resume refuses (exit 2) when the Task hash or the FlakeDx minor version differs, or when a finished Sample's Tape records another Agent profile than the one running (amended 2026-12-26, independent review finding 5: one Diagnosis is the Runs of one Agent, and Runs of two cannot share a pass rate, a set of verdicts or the caveat that names one; the state reads `agentProfileVersion` from each `sample_started` beside the rest). A Sample without `sample_finished` is discarded on resume; its requests stay charged.
- The budget is per Diagnosis for its lifetime. The request ledger lives in `diagnosis.json` and is rewritten after every Model call.

Experiment records:

- `experiments/reverify.json`: `[{ sampleId, originalOutcome, repeats: ["pass" | "fail"], unstable, durationMs }]` (amended 2026-12-25, ticket 27; `durationMs` until then absent, and since a re-check leaves no Tape, nothing on the disk said how long the re-checks took)
- `experiments/replays.json`: `[{ parentSampleId, mode: "flat" | "paced", samples: [{ sampleId, outcome }], anyPass }]`
- `experiments/probe.json`: `[{ requestKey, questionKey, tool, args, onFailingPaths, recorded: [{ sampleId, step, text, stateDigest, isError }], live: [{ text, stateDigest, isError }], classification, durationMs }]` (amended 2026-12-25, ticket 27; `durationMs` until then absent, for the same reason)

`durationMs` on a reverify entry is how long the Run's re-checks took in all, on the injected clock: each from the restore before it to its Verifier's exit. On a probe entry it is how long the key's live repetitions took, each from the restore before it to the snapshot after it. Both are zero where nothing ran. A record written before the field existed carries none: it is not trusted on resume, and the stage runs again, as for any record that does not match (it costs no requests).

The replays are the one experiment whose Samples leave Tapes. On a resume `experiments/replays.json` is reused only while every replay's Tape verifies, finishes, and says the outcome the record gives it; otherwise the stage runs again, and the finding the procedure reads takes each replay's outcome from its Tape, as it takes its answers (amended 2026-12-26, independent review finding 10: until then the outcome came from the record, so a record that disagreed with the Tape beside it moved a verdict).

## 18. Diagnosis shape

```
{
  schemaVersion: 1, diagnosisId,
  task: { id, title, hash },
  request: { config },
  completeness: { complete, reachedStage: "0" | "1a" | "1b" | "2", reason },
  stage0: { k, passes, fails, voids, rate, failureBound },
  reverify: { flakyVerifier, unstableRuns: [sampleId] },
  runs: [{ sampleId, outcome, verdict, stopped: "final" | "step-limit", steps: [{ step, message?, actions: [{ name, args, occurrence }], observations: [text], isError, text? }] }],
  attribution: {
    value: "not-flaky" | "systematic" | "environment-direct" | "environment-indirect" | "model" | "mixed" | "undetermined",
    perRun: [{ sampleId, verdict: "environment-direct" | "environment-indirect" | "model", basis: [string], caveats: [string], detectionLimit, trials, divergence }],
    counts: { "environment-direct": n, "environment-indirect": n, model: n }
  },
  decidingSteps: [{ sampleId, kind: "verifier" | "replay" | "steered" | "none" | "separating-set", actions: [{ tool, occurrence }], evidence }],
  caveats: [string],
  detectionLimit: { trials, at50, at95 },
  cost: { requests, tokens, durationMs, durationByStage: [{ stage, samples, durationMs }], uncounted: [string] },
  tapes: [sampleId]
}
```

A verdict's `basis` lists the experiment results that produced it, in words.

A Step's `message` (ticket 14) is the Model's own text for that Step — what it said beside its Actions — never the history it was shown. It is `null` when the Model sent none, and absent in a Diagnosis written before ticket 14 (that Run's Tapes still hold it). It is at every Step; `text` below is the same words at a Step that made no tool call, kept for the divergence. Either is read through the Tape's blobs, so a reply too long to sit inline in a Tape's events is still read as its words.

Amended 2026-12-25 (ticket 26), so that a Model verdict says what the Model did differently:

- A Run carries `stopped`: `"final"` or `"step-limit"`.
- A Step that made no tool call and gave text carries it as `text`; a Step that acted carries none.
- A per-Run verdict carries `divergence`: `{ kind: "reply" | "action" | "malformed" | "step-limit" | "none", step, run, text, passing: [string], comparedWith }` beside a Model verdict, `null` beside every other. It is the earliest Step at which the Run differs from every passing Run that reached it: what the Run did there (`run`), its own words at that Step when it gave any (`text`: a reply, or the error a decision that could not run produced; null otherwise — the report shows them in a fence), and what those passing Runs did (`passing`, each distinct description once). It describes and never decides: it changes no verdict and no Attribution, and it is a difference, not a demonstrated cause. Diagnoses recorded before this amendment have no `divergence` and no `stopped`; a reader treats both as absent.

A verdict's `caveats` say what it does not rule out (amended 2026-12-25, ticket 27; until then they were a Model verdict's alone, as spec section J asks, and an Environment (indirect) verdict carried none, though its central claim is observed and not tested). A Model verdict's are section J's list, key by key. Every Environment (indirect) verdict carries one: that its steered Step is observed on the Tape and not tested, and that a Frozen world is the experiment that would test it. Environment (direct) and an undecided Run carry none. Each caveat reaches the Diagnosis's `caveats` beside its Run, as `Run <sampleId>: <caveat>`. A verdict's `detectionLimit` and `trials` are a Model verdict's (ticket 12) and `null` beside every other verdict.

Amended 2026-12-26, on the independent procedure review (`.scratch/flakedx-v1/reviews/procedure-review.md`):

- `reverify` is `{ flakyVerifier, unstableRuns, notRechecked }`. `flakyVerifier` is `null` when no Run could be re-checked, a finding the stage could not make; it was `false` there. `notRechecked` lists the Runs whose final workspace could not be restored. A Diagnosis written before carries no `notRechecked`: it is read as an empty list.
- `probe.detectionLimit` is `null` when no key on a failing path was probed; until then it was the configured count, over repetitions that may not have run. Otherwise it is over the fewest live repetitions any probed key on a failing path received.
- A Reaction split counts only the Model's next decision, and only in a later Step: a Step is one decision, and its Actions were requested together (CONTEXT). An Action asked beside the call is no reaction; neither is a Run that ended there, stopped at its Step limit, or whose next decision could not be executed. Each is a `MissingSplit` sentence in the Model verdict's caveats. A steered Step's `evidence` carries `failingNoNextAction`, and per passing Run `noNextAction`: `"reply" | "malformed" | "ended" | "step-limit"`, absent where that Run asked an Action.
- The Verifier route's Deciding step says which way the verdict failed to reproduce, and a verdict on a Run whose re-checks mostly confirm the failure carries a caveat that a lenient Verifier can let wrong work through. The verdict rule is unchanged; the review proposed a majority rule and it was not adopted (the devlog says why).
- Every verdict on a Run whose Verifier could not be re-checked carries that caveat, whichever row decided it.
- A Model verdict's `trials.recordedAnswers` counts each execution once: a replay's answer is the replay, not also a recorded answer.
- `caveats` say once what "material" rests on, whenever the Probe holds a material key.

`cost` and `tapes` cover every Sample of the Diagnosis (amended 2026-12-25, ticket 27; until then they covered Stage 0's Samples alone, so one default-ask Diagnosis reported `duration: 1.5 s across all Samples` over 46 Tapes that spanned 11.6 s, and the re-verification Samples of stage 1a, the Scripted replays of stage 1b and the Probe's Samples of stage 2 were counted nowhere):

- `requests` and `tokens` are every Model request and token any Sample spent, a discarded Sample's included. No stage after 0 consults a Model, so they are the Runs' and Voids'.
- `durationMs` is the time every counted Sample took, all stages alike: the sum of `durationByStage`.
- `durationByStage` is the same time stage by stage, in the procedure's order, each entry naming the stage and how many Samples it executed. Stage 0's Samples are its Runs and its Voids. A stage that left no record has no entry.
- `uncounted` says, in words, what ran and is not in `durationMs`: a stage that began and did not complete (its record is written once, at its end, so its executions are on none), or a Sample of Stage 0 discarded unfinished (its requests are charged; its time is nowhere). It is empty when the duration covers every Sample. The report prints each sentence beside the cost, and its duration line says "across all Samples" only while the list is empty.
- `tapes` lists every Sample that finished with a Tape: Stage 0's Runs and Voids in collection order, then stage 1b's Scripted replays in record order. The re-checks of stage 1a and the live repetitions of stage 2 leave no Tape; their time is in their experiment records (section 17).

## 19. Policy Model

`policy.mts` default-exports a factory, called once per Sample:

```
createPolicy(ctx: { rng, clock, drawSeed }) => ModelPort
```

It receives the full message history in each request, so it can act on the last Observation. It is loaded by file URL. It is the Task author's statement of how a Model behaves in that class, and the offline benchmark measures the procedure against that statement.

## 20. Command line

```
flakedx diagnose <task-dir>  [--k N] [--max-stage 0|1a|1b|2] [--provider NAME] [--model ID]
                             [--max-requests N] [--out DIR] [--resume <diagnosis-dir>]
flakedx bench offline [--tasks DIR] [--replicates N] [--out DIR]
flakedx bench live <task-dir>... [--provider NAME] [--model ID] [--k N] [--max-requests N] [--out DIR]     (as built, ticket 16)
flakedx bench report <result-file>... [--markdown]
flakedx replay <diagnosis-dir> --sample <id> --mode scripted    (later tier)
flakedx show <diagnosis-dir> [--no-open]
```

- Defaults: `--k 10`, `--max-stage 2`, `--provider groq`, `--out runs/`, no budget cap unless given.
- A Diagnosis that reached the stage it was asked for is complete (exit 0) whatever that stage was. Exit 3 means it was stopped by the budget or a daily limit before reaching it.
- Exit codes: 0 complete, 1 usage error, 2 apparatus or configuration failure, 3 incomplete.
- Progress is printed per Sample: kind, outcome, requests used, and the budget if one is set.
- `show` prints the artifact paths and opens the HTML report unless told not to. It prints the paths of the three reports (`diagnosis.json`, `report.md`, `report.html`), then opens `report.html` with the platform's default opener: `start` through `cmd` on Windows, `open` on macOS, `xdg-open` elsewhere. `--no-open` prints and stops. A directory written before ticket 14 has no `report.html`: its path is printed as absent and nothing is opened. Opening is never allowed to throw: what fails to open is said on stderr, and `show` exits 0 whenever the directory holds a `diagnosis.json`.
- `bench offline` defaults: `--tasks tasks/`, `--replicates 10`, `--out runs/bench/offline`. Every replicate is a Diagnosis at the `diagnose` defaults above (k 10, max-stage 2, no cap) on the Task's own Policy Model. Exit 0 when every replicate is complete; 3 when some stopped by the budget or the allowance; 2 when a replicate failed, a Task under the directory could not be read, or no seeded Task was found. The result directory is locked while the benchmark runs, as a Diagnosis directory is.
- `bench report` prints the score table from result files alone (section 22); `--markdown` prints the same table as Markdown. It exits 1, scoring nothing, for files it must not pool: the same Task twice, or a live result file beside an offline one (they measure different things; each is named as what it is in the reason). Live files pool with each other, and the table's first lines follow the files: title, label and sentence are the live ones (`FlakeDx live benchmark: score table`, `LIVE_LABEL`, `LIVE_NOTE`), and the line saying what one replicate was names the Model (`against <provider>/<model>`, or `against <provider> (its default model)`).
- `bench live` (as built 2026-12-26, ticket 16): the Tasks are named, not discovered, and each must carry an `expected` Diagnosis in its manifest or it is a configuration error before any request is made. Defaults: `--provider groq`, `--model` the preset's default, `--k 8` (spec section J), `--out runs/bench/live`, no cap unless given. Every other part of the ask is the `diagnose` defaults (max-stage 2, 12 scripted replays, 20 and 5 Probe repetitions, 30 other keys). One replicate per Task. `--max-requests` is each Diagnosis's own cap, not the run's. The result directory resumes as `bench offline`'s does: a replicate stopped by the budget or the allowance is finished where it stopped, a complete one is never run again, and the result file is rewritten after every replicate. Exit codes as `bench offline`. The first line printed is `LIVE_LABEL. LIVE_NOTE`; the last is the `bench report` command for the files it wrote. **Amended from the pin:** the grammar had `[--k N] [--max-requests N] [--resume <result-dir>]`. `--out` is already the resume directory for `bench offline`, so `--resume` would have been a second name for it; and ticket 16 asks for the Model's name to be recorded with the evidence, so `--provider` and `--model` belong here as on `diagnose`.

## 21. Report contracts

- JSON: section 18.
- Markdown: headline, the stage table, each verdict with its basis, Deciding steps, caveats, detection limit, cost. Every piece of Model or tool text sits in a fenced block.
- HTML: one file, no external assets, no JavaScript. Steps are `<details>` elements. All text is escaped for its context (text node or attribute value). Nothing is embedded as data; the page is rendered on the server side.
  - Written as `report.html`, beside the Markdown one, by a pure function of the Diagnosis (ticket 14).
  - Sections, in order: the headline; the stage table; verdicts; Deciding steps; each Run as a timeline; caveats; the Detection limit; cost; what this does not show. A section with nothing to show is left out, and the table of contents with it.
  - Model or tool text is escaped by one of two pure functions, never by neither: `escapeText` for a text node (`& < >`) and `escapeAttribute` for an attribute value (those, plus the double quote, the single quote, the backtick and the equals sign). Every attribute is written double-quoted.
  - A Deciding step shows the failing Run's Observation first and the passing one beside it. A Step's body shows that Step's own Model message (`steps[].message`, section 18) and Observations, never the history the Model was shown.
  - A Run's heading says when it stopped at its Step limit (`runs[].stopped`, section 18); a Run that ended with the Model's reply says nothing of how it ended.
  - Beside a Model verdict that carries a `divergence` (section 18, ticket 26) the page says where its Run first differs, in the Markdown report's own sentence, with the Step a link into the Run's timeline; then the Run's own words or Action beside what the passing Runs did there, each as recorded; then that it is a difference, not a demonstrated cause. Where the Run differs nowhere, the sentence alone.
  - A rate is drawn as server-rendered SVG only with its interval written in text beside it; pass and fail are coloured with the word always present.
  - Amended 2026-12-26, on the independent procedure review: Stage 1a's text is written from the counts and never says "every Run" or "stable" while a Run was not re-checked; Stage 2's opening sentence is written from the counts (every key, some with the rest named, or none) and the Probe's Detection limit is printed only over live repetitions that ran; the Detection-limit sentence says a rate below `at95` is missed about once in 20, where it said the opposite; an incomplete Diagnosis's reason is said once; the Tapes legend says where each kind of Tape lives; a Verifier-route Deciding step says which way the Verifier was unstable; and where a Run made a decision that could not be executed, the divergence says the passing Runs "did otherwise".

## 22. Benchmark results

```
{
  schemaVersion: 1, taskId, taskHash, mode: "offline" | "live",
  provider, model, flakedxVersion,
  replicates: [{ diagnosisId, attribution, expected, correct, decidingExpected, decidingActual, decidingRank, cost }],
  scored: { attributionCorrect: n, attributionTotal: n, decidingCorrect: n, decidingTotal: n }
}
```

- Offline: every seeded task, its Policy Model, N replicates over fresh draw seeds. The score table reports a confusion matrix of expected against actual Attribution with intervals, and never calls itself an accuracy on real Models.
- Live: the named tasks with the live Model, as many replicates as the budget allows.
- Both are resumable: a replicate is one Diagnosis directory; a result file lists the replicates it already has.

### As built in ticket 15: the offline result file

The shape above leaves four things open. The smallest faithful reading of each is recorded here; the module interface is `bench` in section 23.

**One result file per Task.** `taskId` and `taskHash` are singular, so a benchmark run has a result directory (`--out DIR`) holding, per Task, a result file and its replicates:

```
<result-dir>/<taskId>/result.json                     the result file
<result-dir>/<taskId>/<diagnosisId>/                  one replicate: a Diagnosis directory (section 17)
```

A directory that holds no `request.json` is not a replicate (a crash can leave an empty one).

**The fields, as written to disk** (the shape above, then what the ticket adds):

```
{
  schemaVersion: 1, taskId, taskHash, mode: "offline",
  provider, model, flakedxVersion,
  replicates: [{ diagnosisId, attribution, expected, correct, decidingExpected, decidingActual, decidingRank, cost,
                 complete, stopped, decidingNamed, voids }],
  scored: { attributionCorrect: n, attributionTotal: n, decidingCorrect: n, decidingTotal: n },
  label, note, config
}
```

- `provider` and `model` are `null` offline: the Task's own Policy Model, exactly as every Diagnosis of it records the ask in `request.config`. `config` is that ask, the `DiagnoseConfig` every replicate of this file ran under, so a reader knows what one replicate was.
- `label` is exactly `simulation against each Task's Policy Model` offline. `note` is the sentence beside it: that the result measures the procedure against each Task's stated model of behaviour and is not an accuracy on real Models. `bench report` prints both, and refuses an offline file whose `label` is anything else. A live file (`mode: 'live'`, as built 2026-12-26) carries `LIVE_LABEL` (`live: each replicate is one Diagnosis against a real Model`) and `LIVE_NOTE`, names the provider that answered (`provider` non-null, `model` the model or null for the preset's default), and the reader refuses one that borrows the offline label, an offline file that names a provider, and a live one that names none.
- A replicate is `complete` when its Diagnosis reached the stage it was asked for. Only complete replicates are scored. `attribution` is the Diagnosis's `attribution.value` (`null` when it never had one); `expected` is the manifest's; `correct` is `attribution === expected`, and `null` when the replicate is not scored. An incomplete replicate is never dropped: `stopped` says why it stopped, in the Diagnosis's own words (`budget`, `daily-limit`, `three consecutive Voids`), or as `a failure: <class>: <message>` when an error aborted it. `cost` is the Diagnosis's cost, all zeros when it wrote none; `voids` is its `stage0.voids`, the Samples that were Void and replaced.
- **Deciding step.** `decidingExpected` is the manifest's `expected.decidingStep`. The Diagnosis's named steps are the `actions` of every `decidingSteps` entry that names any, one list per entry in the Diagnosis's order. `decidingNamed` says whether there is at least one. `decidingActual` is that Action when every list is the same single Action, and `null` otherwise: so `null` means either that nothing was named or that no single step was (the failing Runs disagree, or a Step names several Actions). `decidingRank` is the 1-based position of the expected step among the lists that contain it, or `null` when none is expected or none contains it. For a replicate that is not scored all three are `false` or `null`.
- **`scored`.** `attributionTotal` is the number of complete replicates and `attributionCorrect` those whose `correct` is `true`. `decidingTotal` counts the complete replicates in which the expectation or the Diagnosis names a Deciding step; `decidingCorrect` those whose `decidingActual` equals `decidingExpected`. A replicate where neither side names one is a trivial match and counts in neither.
- **Resume.** The result file is rewritten after every replicate and lists every replicate the Task has, finished or not. On resume the directories are the truth: a replicate whose Diagnosis is complete is never run again; one stopped by the budget or the allowance, or left without a `diagnosis.json` by an interruption, is resumed where it stopped; one that failed is kept as it is and is never run again by the benchmark (resuming it by hand is a person's decision, and the next run scores what that left on disk, in the result file as well as in its closing line: amended 2026-12-26, when a control finished by hand was re-scored for the line and the file kept its failure). A record whose directory is gone is dropped.
- **Seeded Task.** For the benchmark a Task is seeded when its manifest holds both an `expected` Diagnosis and a `policy`. Tasks are found by walking `--tasks DIR`, not descending into a Task once found; any other Task found there is skipped and said so.
- **`bench report`** prints, from `replicates` alone: per Task, the replicates, how many are scored, Attribution correct with its n and Wilson interval, and cost; the confusion matrix pooled over the files (rows expected, columns actual, counts in the cells, the correct proportion of each row and of all with n and interval); every off-diagonal cell with its share of the row, n and interval; the Deciding step in four counts that together are every scored replicate (both sides name a step, with the agreement over exactly those and its n; a step expected and none named; none expected and one named; neither), and the cost. Every proportion carries its n; where n is 0 no proportion is printed. A cell is never a percentage without its n.

## 23. As-built module interfaces

What tickets 01, 02, 04 and 08 actually shipped, merged and verified on `main`. Later tickets import these and nothing else. When code and an earlier section disagree, this section wins.

### `core` (ticket 01)

Values: `createRng`, `cryptoRng`, `systemServices`, `createVirtualTime`, `canonicalJson`, `sha256Hex`, `newSampleId`, `newDiagnosisId`, `newToolCallId`, `withFsRetry`, `FlakeDxError`, `RateLimitError`, `DailyLimitError`, `TransportError`, `ConfigurationError`, `ApparatusError`, `BudgetError`.
Types: `Rng`, `Clock`, `ManualClock`, `Sleeper`, `Services`, `VirtualTime`, `JsonValue`, `ErrorClass`.

- Tests use `createVirtualTime()` (clock plus sleeper, `sleeps` recorded, clock advances on sleep) and `createRng(seed)` as the services. Production calls `systemServices()` once at the edge.
- `rng.fork(label)` returns an independent stream. Identifiers are drawn from a provided `Rng`.
- `withFsRetry` retries `EBUSY`, `EPERM` and `ENOTEMPTY` up to five times; total wait is 1.5 s (a Void costs a Model request).
- `canonicalJson` rejects any non-JSON value, not just non-finite numbers.

### `task` (ticket 02)

`loadTask(dir, services): Promise<LoadedTask>` where `LoadedTask = { dir, manifest, contentHash }`. Types: `TaskManifest`, `TaskCommand`, `TaskVerifier`, `TaskExpected`, `TaskDecidingStep`, `Attribution`, `WorkspaceToolName`.

- Validation is strict: unknown fields are an error; every error names the field and the file.
- `retryable` defaults to false. `expected.decidingStep` is required inside `expected` (it may be null). The policy file is `.mts`. `drawSeed` is a 32-bit unsigned integer.

### `sandbox` (ticket 02)

`createSandbox(services, { id, templateDir, ignore?, tempDir? }): Promise<string>`; `snapshot(services, dir)`; `snapshotWithContents(services, dir): Promise<{ snapshot, contents: Map<sha, Buffer> }>`; `restore(services, dir, snapshot, readBlob)`; `confine(sandbox, relativePath)` (synchronous): `{ ok: true, path } | { ok: false, reason }`. Types: `Snapshot`, `SnapshotFile`, `ReadBlob`, `ConfineResult`, `CreateSandboxOptions`.

- The sandbox root is `<tempDir>/fdx/<id>`; `tempDir` is overridable for hermetic tests.
- `ReadBlob` is `(sha) => Uint8Array`; the tape's blob store satisfies it (the twin walkers in `task` and `sandbox` are to be lifted into `core` when a third appears).
- Restore prunes: extra files are deleted; the read-only attribute is cleared first.
- Confinement refuses any colon anywhere (no drive letters, no alternate data streams), `..` escapes, absolute paths, reserved names with and without an extension, trailing dots and spaces, and any symlink or junction on the way; case-insensitive containment on Windows.

### `tape` (ticket 04)

`TapeWriter.open({ sampleDir, services, started, secrets })`; `append(kind, data)`; `finish(summary)`; `events`. `readTape(sampleDir, services)`; `deriveSteps(events)` (pure). Types: `Outcome`, `SampleKind`, `EventKind`, `TapeEvent`, `SampleStarted`, `FinishSummary`, `DerivedStep`, `TornTail`, `BadEvent`, `TapeReadResult`. Constants: `TAPE_SCHEMA_VERSION`, `BLOB_INLINE_MAX_BYTES`.

- `TapeWriter.open` refuses an existing log; it writes `sample_started` immediately.
- Redaction replaces every occurrence of each configured secret with `[redacted]` before hashing and writing.

### `stats` (ticket 08)

Constants `ALPHA = 0.05` and `CONFIDENCE_LEVEL = 1 - ALPHA`. `rate(passes, n): { proportion, lower, upper }`; `failureBound(failures, n): number`; `detectionLimit(trials): { at50, at95 }`. Types: `Rate`, `DetectionLimit`.

- Reference outputs: `rate(7, 10)` = [0.39678, 0.89221]; `failureBound(0, 12)` = 0.22092; `failureBound(3, 12)` = 0.52733 (an earlier note saying 0.5403 was wrong: exact summation gives P(Bin(12, 0.5403) ≤ 3) = 0.0413); `detectionLimit(20)` = {0.03406, 0.13911}.
- Inputs out of range throw `RangeError`.

### `bench` (ticket 15)

`runOfflineBenchmark(options): Promise<OfflineBenchOutcome>`, with `OfflineBenchOptions = { services, tasksDir?, replicates?, outDir?, ask?, onProgress? }` and `OfflineBenchOutcome = { exitCode: 0 | 2 | 3, resultDir, tasks, skipped }`. A `BenchTaskOutcome` is `{ taskId, resultFile, replicates, complete, incomplete, failed, scored, attributionCorrect }`; a `SkippedTask` is `{ dir, reason, unreadable }`. An `ask` is a `ReplicateAsk = { k, maxStage, scriptedReplays, probeFailingReps, probeOtherReps, probeOtherKeys }`, and `DEFAULT_ASK` is the `diagnose` defaults. Constants: `DEFAULT_REPLICATES` (10), `DEFAULT_BENCH_OUT_DIR` (`runs/bench/offline`), `DEFAULT_TASKS_DIR` (`tasks`), `RESULT_FILE` (`result.json`), `SIMULATION_LABEL`, `SIMULATION_NOTE`, `BENCH_SCHEMA_VERSION` (1).

`discoverTasks(dir, services): Promise<DiscoveredTask[]>`, a `DiscoveredTask` being `{ dir, loaded: LoadedTask | null, seeded, reason }`.

The result file: `offlineResult({ taskId, taskHash, config, replicates }, flakedxVersion): BenchResult`; `parseResult(value, file): BenchResult`; `saveResult(services, resultDir, result): Promise<string>`; `loadResult(services, resultDir, taskId): Promise<BenchResult | null>`; `taskResultDir(resultDir, taskId)`; `readReport(files, services): Promise<ReportReading>`. Types: `BenchResult`, `BenchReplicate`, `BenchScored`, `BenchCost`, `ReportReading`.

Scoring, all pure: `factsOf(diagnosis): DiagnosisFacts`; `scoreDiagnosis({ diagnosisId, facts, expected, failure? }): BenchReplicate`; `scoreTotals(replicates): BenchScored`; `proportion(k, n): Proportion`; `aggregateResults(results): BenchAggregate`; `scoreTable(results): string`; `scoreMarkdown(results): string`. Types: `DiagnosisFacts`, `ScoreInput`, `Proportion`, `DecidingCounts`, `Tally`, `TaskTally`, `ConfusionMatrix`, `BenchAggregate`.

- Dependencies: `core`, `task`, `diagnose` (`runDiagnose`, `readJsonFile`, `writeJsonAtomic`, `acquireLock`, `FLAKEDX_VERSION` and types) and `stats` (`rate`). Nothing imports `bench` but `cli`. Offline, a replicate is made only through `runDiagnose`, with `provider`, `model` and `maxRequests` null; live (ticket 16, as built 2026-12-26) the three come from the `LiveAsk`, as do `baseUrl` and `ledgerPath`. The seam the ticket 15 note named — those three values in `diagnose` and `configOf`, the `mode` a result file writes, the label a live file states, and the branch of `readReport` that refused a live file — is now built, and nothing else changed shape.
- Reading is strict everywhere a file meets the module. `parseResult` names the file and the field of anything missing, unknown or self-contradictory, and checks `scored` against the replicates it was computed from; an offline file must carry `SIMULATION_LABEL` verbatim and a live file may not. `diagnosis.json` is read through the same kind of check for the few fields scoring needs (`factsFromJson` in `offline.ts`).
- `proportion(k, n)` is `rate(k, n)` of `stats` with `k` and `n` beside it; over `n` 0 the proportion and the interval are null, and the table prints "no proportion" rather than a number.
- Every export is from `src/bench/index.ts`. The tests are `score`, `results`, `table`, `discover`, `offline` and `benchmark` `.test.ts` beside the code; `benchmark.test.ts` is the whole benchmark at N of 1 over the committed Tasks, with no network, in seconds.

- Amended 2026-12-25 when ticket 27 landed: a replicate’s `cost` is `{ requests, tokens, durationMs }`, and carries `timeIncomplete: true` only when its Diagnosis says its time leaves out Samples that ran (its `uncounted`). The reader takes the field as `true` or absent, nothing else, so every result file from before reads as whole. Each Cost line of the table and the Markdown says so beside the time when any replicate is marked.

### `evidence` (ticket 16, 2026-12-25)

`scanText(text, known: ReadonlyMap<string, string>): Finding[]` (pure). `Finding = { kind: "secret" | "key-shape" | "identifier", line, what }`. The command is `npm run scan:evidence -- <dir>…` (`scripts/scan-evidence.ts`), which reads the known keys from the environment: run it as `npm run scan:evidence -- docs/evidence` after loading `.env` for the command.

- A finding names the file, the line and what matched — a variable's name, a key's shape, an identifier's kind — and never a value. A token that is a known secret is reported once, as that secret.
- A known value is searched for only when it is at least 8 characters long.
- Account identifiers that are not credentials are flagged too: a provider's error body carries them, and evidence copied verbatim carries the body.
- Exit 0 clean, 1 at least one finding, 2 the arguments are wrong or a file cannot be read.
- Amended 2026-12-26 when `bench live` landed (PR #15): `runLiveBenchmark(options: LiveBenchOptions): Promise<OfflineBenchOutcome>` with `LiveBenchOptions = { taskDirs, provider, model?, k?, maxRequests?, outDir?, services, onProgress?, baseUrl?, ledgerPath? }`. It calls `runOfflineBenchmark` with `taskDirs` and `live: LiveAsk = { provider, model, maxRequests, baseUrl?, ledgerPath? }`, one replicate, and `ask: { k }`. Constants: `DEFAULT_LIVE_K` (8), `DEFAULT_LIVE_OUT_DIR` (`runs/bench/live`), `LIVE_LABEL`, `LIVE_NOTE`. `liveResult({ taskId, taskHash, config, provider, model, replicates }, flakedxVersion): BenchResult` writes the live file. The test is `live.test.ts` beside the code, against a local HTTP server, a placeholder key and a scratch ledger.

### `diagnose` and `report` (amended 2026-12-26, on the independent procedure review)

- `diagnose` exports, beside `finishedCost`, `deriveState` and `buildStateFile`: `finishedOutcome(read): Outcome | null`, the outcome of a Tape's `sample_finished`; and `otherAgentProfiles(state, profile): (string | null)[]`, the profiles the finished Samples' Tapes record other than `profile`, each once, which a resume refuses on. `SampleSummary` carries `agentProfileVersion`. The type `NoNextAction` is exported from `diagnose`.
- `report`'s `wording.ts` gains `verifierStepSaid(repeats)`, `reverifySaid(reverify, runs)` and `probeAskedSaid(probe)`: each pure, each the one place its sentence is written, for the Markdown and the HTML alike. `lenientCaveats(reverify)` is in `diagnose/procedure.ts`.

## 24. External Agents

Added 2027-01-01 (ADR-0004; `.scratch/flakedx-adapters/spec.md`). Everything in sections 5 to 23 still holds for FlakeDx's reference Agent. This section says what changes for a Task whose Agent is one FlakeDx does not own. Vocabulary: Adapter, Driver, external Agent, proxied tool, observed tool (`CONTEXT.md`).

### 24.1 The `agent` block of the manifest (amends section 5)

Optional. A Task has `policy` or `agent`, never both.

```
"agent": {
  "kind": "external",
  "argv": ["python", "-m", "myagent"],            // how the Agent is started; resolved at load like a command's
  "profile": "myagent 0.3.0 / langgraph 1.3.6",   // recorded on every Tape as agentProfileVersion
  "timeoutMs": 600000,                             // the whole Agent run
  "env": ["OPENAI_API_KEY"],                       // optional: parent variables the Agent's process receives
  "toolRunner": { "argv": ["python", "-m", "flakedx_sdk.tool", "--registry", "myagent.tools"],
                  "timeoutMs": 120000, "env": ["SERVICE_TOKEN"] },   // required when a tool is proxied
  "tools": [
    { "name": "lookup_code", "original": "LookupCode", "mode": "proxied",
      "description": "Look a code point up", "parameters": { "type": "object", "properties": { "query": { "type": "string" } } },
      "timeoutMs": 30000, "retryable": false },
    { "name": "read_notes", "original": "read_notes", "mode": "observed" }
  ]
}
```

- `kind` is `external`. `argv` is a non-empty array of strings; its program is resolved by the runner before the Sample's first snapshot, as the Verifier's is, so an Agent that cannot start is found before the Sample spends anything (24.11). `profile` is a non-empty string; it is the author's fingerprint of the Agent (what it is, its version, what it runs on), and a Diagnosis is of one fingerprint. `timeoutMs` is an integer of at least 1.
- `env` lists names of the parent's variables, each matching `^[A-Z_][A-Z0-9_]*$`, that the Agent's process receives beside the allowlist of section 7 — the one exception to it, because an external Agent calls its own provider. A name whose variable is unset passes nothing. Every value that does pass is added to the Diagnosis's redaction set, so it never reaches a Tape.
- `tools` lists the Agent's tools FlakeDx is told about, and is the contract of what a Diagnosis covers. For each: `name` matches the tool-name pattern (`^[a-z][a-z0-9_]{0,39}$`) and is the name on the Tape; `original` is optional, the name the Agent knows the tool by (default: `name`); `mode` is `proxied` or `observed` and is required; `description` is optional (default: `"<name>"`); `parameters` is an optional JSON Schema object (default `{ "type": "object" }`); `timeoutMs` is optional, an integer of at least 1 (default 60000), for a proxied tool only; `retryable` is optional (default false), the marker of section 8. Names are unique, so are original names, and no name is a workspace tool's: the manifest's `workspaceTools` are the reference Agent's, and an external Agent's own file tools are not them.
- `toolRunner` is required when any tool is `proxied` and refused when none is. Its `argv` is resolved when the Sample's tools are built, before the loop starts, as a named command's is; its `timeoutMs` is the default of every proxied tool's own; its `env` is the same kind of list as `agent.env`, for a proxied tool that needs a credential, and is redacted the same way.
- The block is inside `flakedx.task.json`, so it is part of the Task content hash.

### 24.2 Proxied and observed tools

- A **proxied tool** is invoked by FlakeDx, during the Run and in every experiment, through the Tool runner (24.5). It is a `Tool` of the Sample's tool set with the declaration `{ name, description, parameters }`, so a Scripted replay and a Probe invoke it through the code they already have.
- An **observed tool** is invoked by the Agent itself. FlakeDx records the call and its answer with the snapshots around it, and cannot invoke it again. Every external tool is opaque (section 14: its calls are snapshotted).

### 24.3 The channel (amends section 7)

Before the Agent is started, FlakeDx creates a named pipe on Windows (`\\.\pipe\flakedx-<sampleId>-<8 hex>`) or a Unix socket elsewhere (`<os temp dir>/flakedx-<sampleId>-<8 hex>.sock`), and passes its address to the Agent's process as `FLAKEDX_EVENTS`, a fifth `FLAKEDX_*` variable. The Agent's process runs under the whole of section 7 otherwise: the sandbox as its working directory, the allowlisted environment, `FLAKEDX_SEED` fresh for the Sample, `FLAKEDX_CLOCK_OFFSET_MS`, `FLAKEDX_WORKSPACE`, `FLAKEDX_TASK_DIR`; stdin closed; stdout and stderr captured and capped.

Messages are UTF-8 JSON objects, one per line, each line ending in `\n`. A message that asks something of FlakeDx carries a string `id`; FlakeDx's answer repeats it. FlakeDx accepts any number of connections and serves messages one at a time, in the order they arrive. It closes the channel when the Sample ends.

```
SDK -> FlakeDx
hello          { type: "hello", sdk, runtime, entry }                       // answered by welcome
model_request  { type: "model_request", id, queued?: true, messages: Message[] (section 9),
                 tools: ToolDeclaration[], params }                         // answered; the SDK waits where it can
model_response { type: "model_response", id, decision: Decision, raw, stopReason: StopReason,
                 usage: { inputTokens, outputTokens } }
model_retry    { type: "model_retry", id, attempt, waitMs, error: ModelError }
model_error    { type: "model_error", id, error: ModelError }
tool_start     { type: "tool_start", id, queued?: true, toolCallId, name, args: object }   // answered
tool_end       { type: "tool_end", id, text, isError }                        // answered; observed tools only
note           { type: "note", note }                                         // anything JSON
done           { type: "done" }                                               // the Agent finished its work
failed         { type: "failed", error: ModelError }                          // an exception escaped the Agent

FlakeDx -> SDK
welcome        { type: "welcome", profile, maxSteps, tools: [{ name, original, mode }] }
permit         { type: "permit", id }
refuse         { type: "refuse", id, reason: "budget" | "step-limit" }
tool_result    { type: "tool_result", id, text, isError }      // proxied: FlakeDx executed the tool
proceed        { type: "proceed", id }                          // observed: the Agent executes it, then sends tool_end
unknown_tool   { type: "unknown_tool", id }
ack            { type: "ack", id }

ModelError     { status: number | null, headers: { [name]: string }, body: string | null,
                 kind: "transport" | "rate-limit" | "auth" | "agent" | null, message: string }
```

- `hello.sdk` is the SDK's name and version, `runtime` what it runs on, `entry` the script it was started from. It says nothing about tools: the manifest is the only place a tool is declared, and `welcome` is where the SDK learns them.
- `queued` is `true` on a call the SDK held back because another instrumented call was open (24.6). Absent means false.
- `model_request.id` is answered by the `model_response`, `model_retry` or `model_error` of the same id. `tool_start.id` is answered by `tool_result`, `proceed` or `unknown_tool`, and then, after `proceed`, by `ack`. An assistant `Message` of a `model_request` may leave `raw` out; `model_response.raw` carries it once.
- `kind` is the SDK's own word for what it saw. FlakeDx's taxonomy comes from `status`, `headers` and `body` (24.4); `kind` is used only when there is no status to read.
- A message FlakeDx cannot read (not one JSON object on its line, no `type`, a `type` it does not know, a missing `id` where one is required) or that breaks the order above (a call opened while another is open, an answer to a call that is not open) is an apparatus error that names the message: the SDK must execute one call at a time, and a Tape cannot hold anything else.

### 24.4 What the Driver writes

The Driver runs one Sample's external Agent and writes the Tape with the same events the reference loop writes, in the same order. `runSample` keeps everything around the Agent: the sandbox, the Tape's first and last events, the Verifier and the Voids.

1. `sample_started` carries `agentProfileVersion: agent.profile` and `modelIdentity: "external"`. The runner then takes the first snapshot, exactly as for the reference Agent, and the Driver starts the Agent. `hello` is answered with `welcome` (the profile, the Step limit and the manifest's tools with their original names and modes) and written as the first `note`. An Agent that exits, or stays silent, before `hello` (bounded by `agent.timeoutMs`) is a configuration error that names `instrument()`: nothing more is recorded and no request is counted.
   The Agent's working directory is the sandbox. Its code usually lives beside the workspace, not inside it, so `agent.argv` and `agent.toolRunner.argv` may name the Task directory with the placeholder `${FLAKEDX_TASK_DIR}`, which FlakeDx replaces with the directory's absolute path before the program is resolved. No other text in an argv is touched.
2. (The first snapshot was taken before the Agent started.)
3. `model_request`: the budget hook is consulted first. A refusal is `note { refused: reason }`, the answer `refuse`, and the end of the Agent: `budget` Voids the Sample (section 12's row, the Sample in flight discarded); `step-limit` ends the Sample as the Step limit does, `incomplete` with the Verifier run. Otherwise `model_request { messages, tools, params }` and `permit`. The Driver also ends the Agent itself on a refusal, because an SDK that cannot wait for the answer may already have spent the request; at most one request beyond the limit is ever spent.
4. `model_response`: `model_response { decision, raw, stopReason, usage }`. One request and its tokens are counted, as the reference loop counts them.
5. `model_retry`: `note { model_retry }`. The Agent's retries are its behaviour: FlakeDx records them and waits for none.
6. `model_error`: classified with the provider module's own `parseResponse(status, headers, body)` (section 11), so one table decides for both Agents. `note { model_error }` in every case. A daily-limit row ends the Sample unfinished and throws `DailyLimitError`, as the reference Agent's does; a configuration or apparatus row throws; anything else is the Agent's to handle, and it is recorded.
7. `tool_start`: a name the manifest does not declare is `unknown_tool` and `note { undeclared: { name } }`; nothing of the call is recorded and nothing is executed by FlakeDx. A declared one is `action { toolCallId, name, args }` (`name` as the manifest spells it), then, the tool being opaque, a snapshot. A proxied tool is invoked here (24.5); a second snapshot and `observation` follow, and `tool_result` is the answer. An observed tool is answered `proceed`; its `tool_end` is answered with the second snapshot, `observation`, and `ack`. A `queued` call is `note { serialized: { call } }` first, for a tool call and for a model call alike.
8. `note`: `note { agent }`, inside the Step that is open.
9. `done`: the Agent is allowed a moment to exit and its tree is killed if it does not. Then the last snapshot, the Verifier, `sample_finished { outcome, incomplete: false }` and `stopped: "final"`.
10. `failed` is terminal, and is handled as it arrives: `note { failed }`, its error classified as a `model_error`'s is (item 6), and then, when its `kind` is `transport` or `rate-limit`, the Sample is a Void of that reason: the provider failed, not the Agent.
11. An exit without `done` is `note { exit: { code, signal, timedOut, stderr } }`, then the last snapshot, the Verifier, `sample_finished { outcome, incomplete: true }` and `stopped: "agent-crashed"`. A run that reaches `agent.timeoutMs` is killed with its tree and ends the same way, `timedOut: true`. Whatever the Agent sent before it exited is read first: its connection closes with it, and everything it wrote has arrived by then.

A `note` the Driver writes itself holds exactly one of `hello`, `exit`, `modelRetry`, `modelError`, `refused`, `failed`, `serialized { call }`, `undeclared { name }`. A `note` the Agent sent holds it under `agent`.

`SampleResult.stopped` gains `agent-crashed`. A Run that stopped that way is verified on the workspace it left and is `incomplete`, like one that stopped at its Step limit.

### 24.5 The Tool runner (amends sections 7 and 8)

The runner is the command `toolRunner.argv` names, a separate process of the Agent's own code. FlakeDx runs it for one proxied tool call under the whole of section 7, with four more variables, and with the variables `toolRunner.env` names:

- `FLAKEDX_TOOL_NAME`: the tool's `name` in the manifest.
- `FLAKEDX_TOOL_ARGS`: the path of a UTF-8 file holding the call's arguments as one JSON object. Arguments are model-supplied text and never appear on a command line.
- `FLAKEDX_TOOL_RESULT`: the path of a file the runner writes: one UTF-8 JSON object, `{ "text": string, "isError"?: boolean }`.
- `FLAKEDX_TASK_DIR` (already of section 7), so the runner can read the manifest and find the tool's `original` name.

The result goes through a file and not stdout, because a child's stdout is capped at 16,000 characters and is encoded in the platform's own code page. The observation text is the tool's own `text`, verbatim (profile a2's rendering). A nonzero exit or a timeout (`timeoutMs`, the tree killed as section 7 says) is an error Observation in the named command's format (status, then stdout and stderr under headings); so is an exit 0 that left no readable result file, the Observation saying so beside the stdout and stderr. The args and result files are written outside the sandbox, under `<os temp dir>/fdx/tool/<24 hex>` (24.11), and are gone when the call is over.

### 24.6 One call at a time

The SDK executes the Model calls and the declared tool calls it instruments one at a time, in the order the Agent issued them, because the Tape's grammar has one call open at a time (section 14) and a Request key needs a pre-state that belongs to its call alone. FlakeDx cannot see a call the SDK held back, so the SDK says so: a call that waited for another is sent with `queued: true`, and the Driver writes `note { serialized: { call } }` for it. Each Run in the Diagnosis carries `serializedCalls`, how many of its calls waited (absent in a Diagnosis written before the field: read as 0), and a Diagnosis with any carries the caveat that the Agent's own timing between its calls is untested.

### 24.7 Replayability (amends sections 17, 18 and 22)

A Scripted replay re-issues a Run's recorded Actions, and nothing else. It is evidence about the Run only if those Actions are the whole of what the Run did to the workspace. Before Stage 1b replays a failing Run, the stage reads its Tape and decides whether that is so. A Run is **replayable** only when all three hold:

1. no observed tool is on its path (FlakeDx cannot invoke it again);
2. no `note { undeclared }` is on its Tape (the Agent called a tool the Task does not declare, and nothing of that call is recorded);
3. the workspace did not change outside a proxied tool's bracket: over the snapshots that sit outside any Action (the first, each Action's pre-state, the last), every digest equals the one before it that no proxied call separates them from.

The third is the one that is easy to miss. An external Agent often writes files with code of its own. Those writes are not Actions, a replay does not make them, and the replayed workspace is not the Run's: the Verifier would fail it and the procedure would read "the Actions fail on their own", which is false. The rule turns that into a stated gap instead of a wrong verdict. The rule applies to a Task with an `agent` block only: the reference Agent's Workspace tools are Actions and are replayed.

- A Run that is not replayable gets no replays: Stage 1b records its entry with `replayable: false` and `reason` in words, `samples: []` and `anyPass: false`. `experiments/replays.json` carries the two fields; a record written before they existed is read as `replayable: true`.
- The procedure withholds one verdict from such a Run, the Model verdict, which claims the Environment was shown not to differ when the replay route was never tested. The other two stand as for any Run, because each rests on evidence the stage does have: a Verifier verdict that did not reproduce (Environment, direct) and a steered Step (Environment, indirect). Every verdict it has, and the absence of one, carries the caveat that its Actions were not re-issued and why.
- The Probe does not probe a key whose tool is observed: the entry is `unprobed` and the stage's `problems` carry the reason (`the tool "<name>" was observed only: FlakeDx cannot invoke it again`). An observed key takes no slot of the `probeOtherKeys` cap.
- `diagnosis.json` says it in three places: the Run's verdict caveats, its Stage 1b entry (`replayed: false`, `reason`), and `undeclaredCalls` (24.9). Every report prints them.

### 24.8 The Diagnosis of an external Agent (amends sections 17, 18 and 20)

- `diagnose` refuses a `--provider` for a Task with an `agent` block: the Agent brings its own Model.
- `request.json` and `diagnosis.json` are unchanged in shape. `agentProfileVersion` on every Tape is `agent.profile`.
- Resume refuses a Tape that records another profile than the manifest's, with the sentence section 17 already has; the reference Agent's profile constant is compared only for a Task without an `agent` block.
- The Agent caveat names the Agent under diagnosis. For the reference Agent it is unchanged. For an external Agent: `Results describe the external Agent "<profile>", as the Task declared it, not FlakeDx's reference Agent. "Model" here includes the Agent's own orchestration: anything its code decided between Model decisions is not a Factor this procedure names.`
- `DiagnosisRun.stopped` gains `agent-crashed`; the reports say a Run stopped by its own exception.

### 24.9 Undeclared tools

The SDK instruments the tools `welcome` declared. A call it sees to another tool is `note { undeclared: { name } }`: nothing is recorded of the call, nothing is executed by FlakeDx. Each Run in the Diagnosis carries `undeclaredCalls`, how many such calls it made (absent in a Diagnosis written before the field: read as 0); the Run's timeline in each report says so; and a Diagnosis with any carries the caveat that nothing about those calls is recorded and that a Run which made one was not replayed.

### 24.10 Seeded Tasks (amends section 22)

For the benchmark a Task is seeded when its manifest holds an `expected` Diagnosis and either a `policy` or an `agent`. An external-Agent Task is deterministic when its Agent decides from `FLAKEDX_SEED` alone, which the scripted Agents under `tasks/` do.

### 24.11 As built

Built by tickets 01 to 06 of `.scratch/flakedx-adapters/issues/` (2027-01-01). The text above already says what the tickets changed while building; this section says where each piece lives, and what it decided that the text left open.

- **Manifest** (`src/task/manifest.ts`, `src/task/argv.ts`): the `agent` block of 24.1 and its validators; `resolveTaskDirIn(argv, taskDir)` replaces `${FLAKEDX_TASK_DIR}` in an argv and touches nothing else. The block is refused with `policy`, and is part of the Task content hash.
- **Channel** (`src/agent/channel.ts`): `EventChannel.open({ sampleId, rng })`. The eight hex digits of the address are drawn from the Sample's own stream (`rng.fork('flakedx-events')`), so a channel's name is part of what a draw seed reproduces. `next()` answers the next line in arrival order and serves one waiter at a time (a second call while one waits is refused); `reply(to, message)` answers on the connection its message came from; `close()` answers a waiting `next` with `null`, and removes a Unix socket's file. A connection that ends with a torn line drops it, as a Tape's reader does.
- **Protocol** (`src/agent/protocol.ts`): the message types of 24.3, `parseAgentMessage`, the one place a line becomes a typed message or an `ApparatusError` quoting it, and the builders of FlakeDx's seven answers.
- **Driver** (`src/agent/driver-external.ts`): `runExternalAgent(deps)`, which `runSample` calls in place of `runLoop` when the manifest has an `agent` block. The Agent's program is resolved by `runSample`, beside the Verifier's and before the first snapshot and the Sample's tools, and given to the Driver as `plan`. The Agent's `FLAKEDX_SEED` is drawn from `rng.fork('flakedx-agent-seed')`, so a Sample is reproducible from its draw seed alone. On the injected clock: the Agent is looked at every 20 ms, is given 3 s to exit after `done`, and its last messages 5 s to arrive after its exit. `note { serialized: { call } }` carries `call: "model" | "tool"`. A `model_error` whose `status` is `null` is recorded and never classified; a `failed` is classified when it has a status, and Voids the Sample on its `kind` (`transport`, `rate-limit`) whatever its status. The Agent's tree is killed on every return, in a `finally`.
- **Tape** (`src/agent/run.ts`): `sample_started` carries `agentProfileVersion: agent.profile` and `modelIdentity: "external"`; `SampleResult.stopped` gains `agent-crashed`, which is `incomplete` like the Step limit.
- **Tool runner** (`src/tools/proxied.ts`): a proxied tool is a `Tool` of the Sample's tool set whose `invoke` runs the runner through `runChild` under the child-process contract, with the three variables of 24.5 and those of `toolRunner.env`. Its call directory is `<os temp dir>/fdx/tool/<24 hex>`, the hash of the sandbox's path and the call's seed: one directory per call, derived rather than drawn (it takes nothing from an rng stream), on a short root, removed after the call whether it succeeded or not. It is not under the Sample's directory, which is what a Diagnosis copies and keeps. The call's seed is drawn from the Sample's command stream (`seeds.int(2^32)`, as a named command draws), so a replay re-rolls exactly what a Run rolled. The runner is resolved when the Sample's tools are built, before the loop starts, as a named command's is.
- **Replayability** (`src/experiments/replays.ts`): `replayabilityOf(read, task)`, the three conditions of 24.7 over a Run's Tape. The reasons, as the reports quote them: `its Run called the observed tool "<name>", which FlakeDx cannot invoke again`; `its Agent called the tool "<name>", which the Task does not declare, and nothing of that call is recorded`; `its Agent changed the workspace outside its proxied tools, and a replay does not make those changes`. The third compares the digests of the snapshots that sit outside every Action: the first, each Action's pre-state, and the last; each must equal the one before it that no proxied call separates them from.
- **Probe** (`src/experiments/probe.ts`): a key whose tool is observed is `unprobed`, its reason `the tool "<name>" was observed only: FlakeDx cannot invoke it again`, in the stage's `problems`; the plan is made over the keys that can be probed, so an observed key takes no slot of the cap.
- **Diagnosis** (`src/diagnose/`): `agentOf(task)` is the Agent's identity, the reference Agent's version or the manifest's profile, and every place that compared the reference Agent's version compares it now: a resume, the Tapes of a Diagnosis, and the caveat that names the Agent. `secretsOfTask` adds the values of `agent.env` and `toolRunner.env` to the redaction set. A Run that was not replayed gets `verdict: null` with the basis `no Model verdict: the replay route was never tested, so the Environment was not shown not to differ`, unless the Verifier verdict or a steered Step decides it; every verdict it has, and the absence of one, carries the caveat `its Actions were not re-issued: <reason>`. `experiments/replays.json` records `replayable` and `reason` on each entry, and a record without them is read as replayable.
- **Reports** (`src/report/markdown.ts`, `html-stages.ts`, `html-runs.ts`): a Stage 1b row that was not replayed reads `not replayed — <reason>; the replay route to Environment (direct) is untested for this Run.` A Run's heading ends with `, stopped by its own exception`, with `, N tool call(s) to undeclared tools, not recorded` (Markdown) or `, N tool call(s) not recorded` (HTML) when it made such calls. A stage that replays nothing shows `not replayed` and `—` where its counts and rate would be.
- **Seeded Tasks** (`src/bench/discover.ts`): a Task is seeded when it holds `expected` and a `policy` or an `agent`.
- **Examples** (`examples/external-agent/`): `sdk-client.mjs`, a minimal client of the protocol in Node, the shape the Python SDK has (`open`, a blocking `request` per call, `done` or `failed`, and a no-op outside FlakeDx); `scripted-agent.mjs`, which speaks the protocol as an SDK does and decides as a Model would from `FLAKEDX_SEED`; `tool-runner.mjs`, with `echo`, `fetch_rate` and `publish`; and `tasks/`, the three Tasks of ticket 06, each with its own copy of the three files under `agent/`, bound by a test to the example's.
- **Tests**: `src/task/manifest.test.ts` (the block, every refusal), `src/tools/proxied.test.ts`, `src/agent/channel.test.ts` (a real child on a real pipe, a real socket where the platform has one), `src/agent/protocol.test.ts`, `src/agent/driver-external.test.ts` (every message of the protocol, through the scripted Agent), `src/diagnose/replayability.test.ts` (the three conditions and the withheld verdict, as pure functions), and `src/diagnose/external.test.ts` (the three Tasks to Stage 2 with the Attribution each declares, with outbound sockets forbidden; each case the adapter adds, through `diagnose`).

The Python SDK (tickets 07 and 08) is added below when it is built.

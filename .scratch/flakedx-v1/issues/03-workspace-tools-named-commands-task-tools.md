# 03 — Workspace tools, named commands and task tools

**What to build:** The Agent can use the four workspace tools and the fixed commands a Task declares. A child process gets a clean environment, a fresh draw seed, and a documented set of variables; it can never see an API key; and when it overruns its time its whole process tree dies. A Task can ship its own tool.

**Blocked by:** 02 — Task manifest, sandbox and snapshots

**Status:** done (branch `ticket/03-workspace-tools-named-commands-task-tools`)

- [x] `read_file`, `write_file`, `list_dir` and `delete_file` work inside the sandbox; `list_dir` output is sorted; text shown to the Model is capped at 4,000 characters with the truncation line
- [x] A named command runs with its working directory set to the sandbox and appears to the Model as a zero-argument tool with the manifest's description
- [x] On Windows a `.cmd` or `.bat` program runs through `cmd.exe` with a string built from the manifest's own argv; any other program is resolved to an absolute path and spawned without a shell; no Model-supplied text ever reaches a command line
- [x] The child environment contains only the allowlisted operating-system variables and the four `FLAKEDX_*` variables; a planted fake API key is absent
- [x] Each invocation receives a different `FLAKEDX_SEED`
- [x] stdout and stderr are captured separately and each is capped at 16,000 characters
- [x] On timeout the process tree is killed, the result reports `timedOut`, and the sandbox can be deleted afterwards (no surviving grandchild holds a file)
- [x] The Observation text shows the exit status, then stdout, then stderr; a nonzero exit or a timeout is an error Observation
- [x] A task tool is loaded from an `.mts` file by file URL, receives a randomness stream forked under its own name, and its errors become error Observations

## The interface ticket 05 consumes

`src/tools/index.ts` is the whole surface; `tools` imports only `core`, `task` and `sandbox` (and `node:*`).

```ts
createTools(options: CreateToolsOptions): Promise<Tool[]>
// CreateToolsOptions = { task: LoadedTask; sandbox: string; services: Services;
//                        clockOffsetMs: number }
//   clockOffsetMs is the Sample's clock offset, the value its Tape recorded in
//   sample_started; it becomes FLAKEDX_CLOCK_OFFSET_MS for every child.

Tool        { declaration: ToolDeclaration; retryable?: boolean;
              invoke(args: Record<string, unknown>): Promise<ToolResult> }
//   retryable is the manifest command's / the task tool's own flag, carried for
//   the Tape and the experiments; the tools module does not act on it.

ToolDeclaration { name; description; parameters: JsonValue }  // contracts section 9's shape
ToolResult     { text: string; isError: boolean }

// Order: the manifest's workspaceTools order, then commands in manifest order,
// then task tools in .mts file-name order. A duplicate name anywhere is a
// ConfigurationError at load. Program resolution also happens at load: a
// command whose program cannot be found never reaches a Sample.

// For the Verifier (contracts section 7 applies to it too), the same pieces a
// named command is made of are exported:
planChild(argv: readonly string[], options: PlanOptions): ChildPlan
launchChild(launch: ChildLaunch, plan: ChildPlan, timeoutMs: number): Promise<ChildResult>
//   ChildLaunch = { services, seeds, sandbox, taskDir, clockOffsetMs }.
//   launchChild draws one fresh seed from `seeds` and runs the child under the
//   whole contract: cwd the sandbox, allowlisted env plus FLAKEDX_*.
runChild(services, { plan, cwd, env, timeoutMs }): Promise<ChildResult>   // the layer under launchChild
childEnvironment(parentEnv, { seed, clockOffsetMs, workspace, taskDir }): Record<string, string>
childObservation(result: ChildResult): string
isChildError(result: ChildResult): boolean
buildCommandLine(argv: readonly string[]): string   // the pure, unit-tested quoting
capForModel(text): string; capChildOutput(text): string   // 4000 / 16000 caps
// Types also exported: ChildPlan, PlanOptions, ChildResult, RunChildOptions,
// ChildLaunch, TaskToolDefinition, TaskToolContext, plus everything above.
```

A Verifier run is: `planChild(manifest.verifier.argv, ...)` at Task load, then `launchChild({ services, seeds: <the Sample's own fork>, sandbox, taskDir, clockOffsetMs }, plan, manifest.verifier.timeoutMs)`. Exit code zero is a pass; a timeout is a fail with reason `verifier_timeout`; a start failure is the `ConfigurationError` the taxonomy already assigns it.

## Comments — contract additions needed

Add to contracts section 23 as the as-built `tools` module (this supersedes the module-map row that put child-process execution in `sandbox`; ticket 03 built it in `tools`, next to the commands and the `run` a task tool's ctx exposes, and `sandbox` stays copying/confinement/snapshots):

1. **Child seed pool.** `createTools` forks `services.rng.fork('flakedx-child-seeds')` once. Every child launch — named command or a task tool's `ctx.run` — draws the next `int(2^32)` from that one stream. The label contains `-`, which no command or task tool name may contain (`^[a-z][a-z0-9_]{0,39}$`), so the pool can never collide with a tool's own fork. Deterministic: the n-th launch of a Sample draws the same seed under the same root seed.
2. **cmd.exe string.** Verified against a real `cmd.exe /d /s /c`: the string is every manifest argument quoted (`"` doubled inside, `""` for the empty argument), joined with spaces, wrapped in one outer pair of quotes — `cmd /s` strips exactly that outer pair. With `windowsVerbatimArguments: true` so Node does not re-quote. Documented limitation: an argument ending in a backslash or containing quotes survives the batch layer but is not optimised for an executable-and-batch misparse; manifest argv are trusted author input, and no Model text can reach the string at all.
3. **Program resolution.** Absolute programs must exist as given; programs with a separator resolve against the sandbox; bare names are searched in the sandbox first (the child's working directory, as Windows' own loader search does — so a manifest `["fixture.cmd", ...]` finds the workspace's fixture) and then on the parent `PATH`, trying the exact name then `.exe`, `.cmd`, `.bat`, `.com` on Windows and only the exact name on POSIX. Resolution happens at manifest load for named commands and at call time for a task tool's `ctx.run`; a miss is a `ConfigurationError` naming the command and the program.
4. **Windows loader variables.** Whatever environment block is passed, the Windows loader re-creates `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `SYSTEMDRIVE`, `USERDOMAIN`, `USERNAME` and `WINDIR` in every child (verified with a minimal block: they appear even for a bare `cmd.exe /c set`). They are OS-managed account facts, carry no secrets, and the allowlist contract is enforced on what the *parent* contributes; `child-env.test.ts` accepts exactly that reconstructed set. POSIX children get none of them. Also: the allowlist passes whichever of `HOME`/`USERPROFILE` the parent has, under its own name; an empty-string parent value does not cross.
5. **Completion and waiting.** `runChild` takes completion from the `exit` event, never `close` (a detached grandchild can hold the pipes). Every wait goes through the injected sleeper as a 20 ms poll; the timeout is measured on the injected clock (`clock.now()` at spawn vs at each poll). After a force kill it waits up to 5 s (injected clock) for the `exit` event, then throws an `ApparatusError` rather than hanging the Sample. **How tests measure duration without sleeping the test:** the child tests inject a hybrid sleeper that really waits the asked milliseconds *and advances the injected clock by the same amount*; the runner's own poll waits then do all the real waiting, so `durationMs` is measured on the injected clock and no test ever sleeps directly. A pure-virtual sleeper must not be used with real children (it never waits).
6. **Workspace tool details the contracts did not pin.** `list_dir` lists one directory's direct entries, final lines sorted by UTF-8 byte order, directories suffixed `/`; `.` lists the root. `read_file`/`delete_file` stat first so a directory is reported as `"x" is not a file`, and `delete_file` clears the read-only attribute before unlinking (the snapshot restore's precedent). `write_file` reports `wrote N bytes to <path>` (UTF-8 bytes). Tool errors are error Observations with the reason as text (confinement refusals, missing files, non-string or extra arguments — extra keys are refused because the declaration says `additionalProperties: false`); only filesystem errors that are not the Model's mistake (`EPERM`, `EACCES`, `EIO`, retried `EBUSY`…) throw, wrapped in `ApparatusError`.
7. **Task tools.** Loaded strictly like the manifest: unknown fields, a `name` off `^[a-z][a-z0-9_]{0,39}$`, a `kind` other than `"opaque"`, a non-object `parameters`, a missing `invoke` or a file that fails to import are `ConfigurationError`s naming the file and the field, at `createTools` time. Only `*.mts` files load, in file-name (byte) order; other entries in the directory are ignored. A task tool's returned text is **not** capped (contracts section 8 sets no cap and the author is trusted; sections 6 and 7 cap the built-ins). `ctx = { sandboxPath, rng (forked under the tool's name), clock, run(argv, { timeoutMs }) }`; `run` obeys the whole child contract including a fresh seed per call.
8. **Start failures at run time** (a program resolved at load and deleted before the call, `spawn` ENOENT/EACCES) are a `ConfigurationError` from `runChild`; a named command turns that into an error Observation so a Sample survives it, and a task tool's `ctx.run` throws it into the tool's own error handling. The load-time resolution is what makes "Verifier cannot start → abort" a load-time fact for the Verifier.
9. **byByteOrder twin.** `tools/order.ts` is the third copy of the byte-order comparison (`sandbox/paths.ts`, `task/content-hash.ts`); add it to ticket 02's list of helpers to lift into `core` when a fourth appears.
10. **Timeout tree-kill test.** Windows: `["cmd", "/c", "start /b ping -n 30 127.0.0.1 & ping -n 30 127.0.0.1"]` — the child and the `start /b` grandchild both hold the sandbox as their working directory, so a missed grandchild keeps the sandbox undeletable; the test then removes the sandbox through `withFsRetry` and asserts it is gone. POSIX: `["sh", "-c", "sleep 30 & sleep 30"]`, killed as a process group (children are spawned `detached` there); POSIX cannot prove the kill by deletion (an open cwd never blocks `rm`), so the Windows branch carries that assertion.

## Deviations

- None from the ticket's acceptance criteria. Two contract locations changed and are recorded above: child-process execution lives in `tools` (the module map had it in `sandbox`), and the module-map note is superseded by this ticket's section-23 entry.
- `createTools` is async (task tools import `.mts` files), so ticket 05 awaits it once per Sample.

# 03 — The proxied tool kind

**What to build:** A proxied tool as a `Tool` of the Sample's tool set, invoked through the Tool runner as a child under the child-process contract: the tool's name in `FLAKEDX_TOOL_NAME`, its arguments in a file, its result from a file (contracts 24.5). Built by `createTools` from the manifest's `agent.tools`, so Scripted replays and Probes invoke it through the code they already have.

**Blocked by:** 01

**Status:** done (2027-01-01)

- [x] `child.ts` exposes a spawned child as a handle (exit state, captured output, tree kill) and `runChild` is written on it with its behaviour unchanged
- [x] `ChildLaunch` carries optional extra variables, so the Agent's and the runner's declared variables cross beside the allowlist
- [x] The invocation writes the arguments file outside the sandbox — under the OS temp dir, not the Sample's directory; see below — runs the runner, reads the result file, and removes both; a fresh child seed per invocation from the same stream a named command draws from
- [x] A nonzero exit, a timeout, or an exit 0 with no readable result file is an error Observation in the named command's format
- [x] Tests: arguments reach the runner by file and never on argv (an argument with spaces, quotes and a newline); the result text is verbatim, including characters outside the platform's code page; each failure; the seed is fresh per invocation; nothing is left in the sandbox

## How each criterion was verified

All in `src/tools/proxied.test.ts`, twelve tests with a real Node runner as the child.

- **The child handle:** `src/tools/child.ts` is `spawnChild` (the handle: `exited`, `exitCode`, `signal`, `stdout()`, `stderr()`, `killTree()`) with `runChild` written on it. Its behaviour is unchanged in that every existing test of a named command, a task tool, a command timeout and a Verifier passes untouched; the reference Agent's suite is the regression test of that.
- **Extra variables:** "the declared variables cross to the runner, and nothing else does".
- **The files:** "the arguments reach the runner through a file, and never on its command line" (spaces, quotes and a newline in one argument); the call directory is removed in a `finally`, after a success and after each failure alike; the seed is `seeds.int(2^32)`, the stream a named command draws from, so a replay re-rolls what a Run rolled. The place changed while building: the call directory is `<os temp dir>/fdx/tool/<24 hex>`, the hash of the sandbox's path and the call's seed, not under the Sample's directory, which is what a Diagnosis copies and keeps and has no need of a tool's arguments. Contracts 24.5 and 24.11 say so now.
- **The failures:** "an error result is an error Observation carrying the tool's own words", "a nonzero exit is an error Observation in the named command's format", "a timeout kills the runner and is an error Observation", "an exit 0 that wrote no result is an error Observation saying so, beside what it printed", "an exit 0 whose result FlakeDx cannot read is the same error".
- **Verbatim:** "the result text is the runner's own, verbatim, past the stdout cap and outside the platform code page".
- **Built by `createTools`:** "createTools builds one runnable tool per proxied tool of the manifest, and none for an observed one", "a runner that cannot start is a configuration error before the Sample spends anything".
- **A real bug this ticket's end-to-end run found:** the runner's argv went to `planChild` with the literal text `${FLAKEDX_TASK_DIR}` in it, so every proxied call failed with "program not found" and all three Tasks of ticket 06 came out `undetermined`. The Tape showed it: every Observation was an error naming the unexpanded path. `resolveTaskDirIn` is applied to the runner's argv in `createTools`, and to the Agent's in `runSample`.

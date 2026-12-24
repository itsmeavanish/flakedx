# 03 — Workspace tools, named commands and task tools

**What to build:** The Agent can use the four workspace tools and the fixed commands a Task declares. A child process gets a clean environment, a fresh draw seed, and a documented set of variables; it can never see an API key; and when it overruns its time its whole process tree dies. A Task can ship its own tool.

**Blocked by:** 02 — Task manifest, sandbox and snapshots

**Status:** ready-for-agent

- [ ] `read_file`, `write_file`, `list_dir` and `delete_file` work inside the sandbox; `list_dir` output is sorted; text shown to the Model is capped at 4,000 characters with the truncation line
- [ ] A named command runs with its working directory set to the sandbox and appears to the Model as a zero-argument tool with the manifest's description
- [ ] On Windows a `.cmd` or `.bat` program runs through `cmd.exe` with a string built from the manifest's own argv; any other program is resolved to an absolute path and spawned without a shell; no Model-supplied text ever reaches a command line
- [ ] The child environment contains only the allowlisted operating-system variables and the four `FLAKEDX_*` variables; a planted fake API key is absent
- [ ] Each invocation receives a different `FLAKEDX_SEED`
- [ ] stdout and stderr are captured separately and each is capped at 16,000 characters
- [ ] On timeout the process tree is killed, the result reports `timedOut`, and the sandbox can be deleted afterwards (no surviving grandchild holds a file)
- [ ] The Observation text shows the exit status, then stdout, then stderr; a nonzero exit or a timeout is an error Observation
- [ ] A task tool is loaded from an `.mts` file by file URL, receives a randomness stream forked under its own name, and its errors become error Observations

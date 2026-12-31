# 03 — The proxied tool kind

**What to build:** A proxied tool as a `Tool` of the Sample's tool set, invoked through the Tool runner as a child under the child-process contract: the tool's name in `FLAKEDX_TOOL_NAME`, its arguments in a file, its result from a file (contracts 24.5). Built by `createTools` from the manifest's `agent.tools`, so Scripted replays and Probes invoke it through the code they already have.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `child.ts` exposes a spawned child as a handle (exit state, captured output, tree kill) and `runChild` is written on it with its behaviour unchanged
- [ ] `ChildLaunch` carries optional extra variables, so the Agent's and the runner's declared variables cross beside the allowlist
- [ ] The invocation writes the arguments file under the Sample's directory outside the sandbox, runs the runner, reads the result file, and removes both; a fresh child seed per invocation from the same stream a named command draws from
- [ ] A nonzero exit, a timeout, or an exit 0 with no readable result file is an error Observation in the named command's format
- [ ] Tests: arguments reach the runner by file and never on argv (an argument with spaces, quotes and a newline); the result text is verbatim, including characters outside the platform's code page; each failure; the seed is fresh per invocation; nothing is left in the sandbox

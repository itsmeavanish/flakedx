# 01 — The manifest's `agent` block

**What to build:** A Task can name an external Agent instead of a Policy Model: the command that starts it, the fingerprint that stands for it, its timeout, the parent variables it receives, the Tool runner, and its tools with their modes. Validated as strictly as the rest of the manifest, resolved at load, part of the Task content hash.

**Blocked by:** none (contracts section 24.1 is written)

**Status:** done (2027-01-01)

- [x] `parseManifest` accepts `agent` with `kind`, `argv`, `profile`, `timeoutMs`, `env`, `toolRunner`, `tools`; every error names the field and the file
- [x] A Task with both `policy` and `agent` is refused; a Task with neither is refused at Sample time as today
- [x] Tool names match the tool-name pattern, are unique, collide with no workspace tool; original names are unique; `toolRunner` is required exactly when a tool is proxied
- [x] The Agent's and the runner's program are resolved before the Sample spends anything — by the runner, not by `loadTask`; see below
- [x] `discoverTasks` counts a Task with `expected` and `agent` as seeded
- [x] Tests: every field's happy path and every refusal, beside the manifest parser

## How each criterion was verified

- **The block and its refusals:** `src/task/manifest.test.ts`: "the agent block loads with every field, and its defaults are filled", "the smallest agent block: no env, no tools, no runner", "a Task without an agent block has none", "the agent block is part of the Task content hash", and "every malformed agent block is refused, naming the field and the file", a table of 35 subtests each asserting the message names `agent.<field>` and quotes the manifest's path.
- **Never both, never neither:** "policy and agent together" is refused with `never both`. A Task with neither is refused by `runSample` when no Model is given; that check is the reference Agent's and is unchanged.
- **Names:** the subtests "tool name regex", "tool name too long", "tool name is a workspace tool", "two tools, one name", "two tools, one original", "a proxied tool and no runner" and "a runner and no proxied tool".
- **The programs:** the ticket said `loadTask` resolves them, and the contract said "at manifest load". Neither is true of anything in FlakeDx: a command's program and the Verifier's are resolved when the Sample's sandbox exists, inside `runSample`, before the loop. Building to the ticket's wording would have made the Agent the one child resolved differently, and resolving a relative program needs the sandbox's path. So the criterion is met in the sense it was after, "before the Sample spends anything": `runSample` resolves the Agent's program beside the Verifier's, before the first snapshot, and `createTools` resolves the runner's. Contracts 24.1 and 24.11 say so now. `src/agent/driver-external.test.ts` "an Agent whose program cannot be found is a configuration error before the Sample spends anything" asserts the Tape holds `sample_started` and not one snapshot; `src/tools/proxied.test.ts` "a runner that cannot start is a configuration error before the Sample spends anything".
- **Seeded:** `src/bench/discover.test.ts` "a Task with an expected Diagnosis and an external Agent is seeded (contracts section 24.10)".
- **The tests** are beside the parser and import from `./index.ts`, as the toolchain rule requires.

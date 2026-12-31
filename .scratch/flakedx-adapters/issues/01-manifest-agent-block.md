# 01 — The manifest's `agent` block

**What to build:** A Task can name an external Agent instead of a Policy Model: the command that starts it, the fingerprint that stands for it, its timeout, the parent variables it receives, the Tool runner, and its tools with their modes. Validated as strictly as the rest of the manifest, resolved at load, part of the Task content hash.

**Blocked by:** none (contracts section 24.1 is written)

**Status:** ready-for-agent

- [ ] `parseManifest` accepts `agent` with `kind`, `argv`, `profile`, `timeoutMs`, `env`, `toolRunner`, `tools`; every error names the field and the file
- [ ] A Task with both `policy` and `agent` is refused; a Task with neither is refused at Sample time as today
- [ ] Tool names match the tool-name pattern, are unique, collide with no workspace tool; original names are unique; `toolRunner` is required exactly when a tool is proxied
- [ ] `loadTask` resolves the Agent's and the runner's program, so one that cannot start is found before any Sample
- [ ] `discoverTasks` counts a Task with `expected` and `agent` as seeded
- [ ] Tests: every field's happy path and every refusal, beside the manifest parser

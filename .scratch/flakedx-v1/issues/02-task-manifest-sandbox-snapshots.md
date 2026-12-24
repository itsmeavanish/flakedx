# 02 — Task manifest, sandbox and snapshots

**What to build:** A task folder can be loaded, validated and hashed, and every execution can start from a fresh copy of its workspace. A snapshot of the workspace can be taken at any moment and restored byte for byte later. A Model that tries to escape the sandbox, by any of the Windows-specific routes, gets an error instead.

**Blocked by:** 01 — Toolchain and core services

**Status:** ready-for-agent

- [ ] A manifest is loaded per `contracts.md` section 5; a validation error names the field and the file
- [ ] The Task content hash changes when any non-ignored file changes and does not change when an ignored file changes
- [ ] A sandbox is created under the short root and contains the workspace template without the ignored entries
- [ ] A snapshot records paths and content hashes; restoring it after arbitrary writes and deletes makes the sandbox byte-identical
- [ ] Snapshots refuse symlinks, junctions and files over 1 MiB with a clear error
- [ ] A file with the read-only attribute can be deleted by a restore
- [ ] Confinement refuses, with an error Observation: `..` escapes, absolute paths, alternate data streams, Windows reserved names with and without an extension, names ending in a dot or a space, and a path through a junction; containment is case-insensitive on Windows
- [ ] Every filesystem mutation goes through the retry helper

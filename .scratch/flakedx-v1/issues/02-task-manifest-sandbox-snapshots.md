# 02 — Task manifest, sandbox and snapshots

**What to build:** A task folder can be loaded, validated and hashed, and every execution can start from a fresh copy of its workspace. A snapshot of the workspace can be taken at any moment and restored byte for byte later. A Model that tries to escape the sandbox, by any of the Windows-specific routes, gets an error instead.

**Blocked by:** 01 — Toolchain and core services

**Status:** done

- [x] A manifest is loaded per `contracts.md` section 5; a validation error names the field and the file
      Verified by `src/task/manifest.test.ts`: a full manifest loads with paths normalised,
      optional fields default, and a table of 37 bad-manifest cases each rejects with a
      `ConfigurationError` naming both the field (`"maxSteps"`, `"commands[0].name"`, …)
      and the manifest file's path.
- [x] The Task content hash changes when any non-ignored file changes and does not change when an ignored file changes
      Verified by `src/task/content-hash.test.ts` against a hand-written canonical listing,
      plus change/move/add cases and ignored-change cases (bare name at any depth, like
      gitignore; slash entries anchored at the task directory).
- [x] A sandbox is created under the short root (OS temp dir, then `fdx`, then a caller-provided id) and contains the workspace template without the ignored entries
      Verified by `src/sandbox/create.test.ts`; the OS temp dir is overridable so tests
      stay hermetic, and ids are single-use and checked as one safe segment.
- [x] A snapshot records paths and content hashes; restoring it after arbitrary writes and deletes makes the sandbox byte-identical
      Verified by `src/sandbox/snapshot.test.ts`: digest checked against a hand-written
      canonical form, and a restore after modification, deletion and addition of files and
      directories re-snapshots to the same digest and the same bytes.
- [x] Snapshots refuse symlinks, junctions and files over 1 MiB with a clear error
      Junctions on Windows and symlinks elsewhere (junctions are what lstat reports as
      symlinks; file-symlink creation needs privileges Windows tests do not have);
      1 MiB + 1 refused, exactly 1 MiB accepted.
- [x] A file with the read-only attribute can be deleted by a restore (Windows: clear the attribute before unlink)
      The test proves the attribute is set (a write fails) and that restore deletes the
      file; `restore` chmods 0o666 before removing.
- [x] Confinement refuses, with a clear error result (not a throw — the caller turns it into an error Observation): `..` escapes, absolute paths, alternate data streams, Windows reserved names with and without an extension, names ending in a dot or a space, and a path through a junction; containment is case-insensitive on Windows
      Verified by `src/sandbox/confine.test.ts`, including legal neighbours (`COM10`,
      `CONSOLE.txt`) and a junction that must not make the whole sandbox unusable.
- [x] Every filesystem mutation goes through the `withFsRetry` helper
      Every `mkdirSync`/`writeFileSync`/`rmSync`/`rmdirSync`/`chmodSync` in `task` and
      `sandbox` sits inside a `withFsRetry` call; pure readers (`confine`'s lstat probes,
      the task hash walk) read directly and say so.

## Comments — contract additions needed

1. **Blob interface between `sandbox` and the tape store (ticket 04).** Snapshots reference
   content-addressed blobs but do not store them. The `sandbox` surface is:
   - `snapshotWithContents(services, dir): Promise<{ snapshot: Snapshot; contents: Map<sha256, Buffer> }>`
     — the tape should persist `contents` as `blobs/<sha256>` and record the `Snapshot`
     (digest plus `{path, sha256, size}` listing) in the `snapshot` event.
   - `restore(services, dir, snapshot, readBlob: (sha256) => Buffer | Promise<Buffer>)` —
     the tape serves blobs back; a blob that does not hash to its name or match its size
     is an `ApparatusError`. Plain `snapshot(services, dir)` exists for callers that only
     need the digest.
2. **Shared helpers duplicated by the module rule.** `ignoreMatcher` (gitignore-like: bare
   name matches at any depth, slash entries anchored, case-insensitive on Windows) and
   `byByteOrder` (UTF-8 byte-order comparison) now live in both
   `src/task/content-hash.ts` and `src/sandbox/paths.ts`, because `task` and `sandbox` may
   import `core` only. Suggested follow-up: lift both into `core` and delete the twins.
3. **Manifest details the contracts left open** (validated as implemented): `retryable` on
   a command is optional and defaults to `false`; `expected.decidingStep` is required when
   `expected` is present (`null` allowed); `policy` must end in `.mts`; `drawSeed` is an
   integer in `[0, 2^32)`; unknown fields are refused at every level; `workspace`,
   `taskTools` and `policy` are checked to exist (directory, directory, file).
4. **`createSandbox` signature:** `createSandbox(services, { id, templateDir, ignore?, tempDir? })`.
   `tempDir` defaults to `os.tmpdir()` and exists so tests (and only tests) can point the
   short root somewhere hermetic; production callers pass only the id.
5. **Restore semantics worth pinning:** directories are not represented in a snapshot, so
   a restore prunes directories no wanted file lives in (an empty template directory does
   not survive a round trip); modification times are not preserved; links and oversized
   files in the *current* sandbox are deleted rather than refused — only the snapshot
   being restored from and the blobs are checked.
6. **Confinement surface for ticket 03:** `confine(sandbox, relativePath)` is synchronous
   and returns `{ ok: true, path }` or `{ ok: false; reason }`; the workspace tools turn a
   refusal into an error Observation. Both separators are accepted on Windows, only `/`
   elsewhere; any colon anywhere is refused.

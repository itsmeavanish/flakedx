# 04 — Tape

**What to build:** Every execution leaves a complete, ordered, checksum-chained record that can be read back, verified and turned into Steps. Corruption is detected, an interrupted write does not make the Tape unreadable, and secrets never reach the disk.

**Blocked by:** 01 — Toolchain and core services

**Status:** done

- [x] Events are appended to one log; each carries its sequence number, the previous hash and its own hash; the chain verifies on read
- [x] Changing any byte of any event makes verification fail and names the first bad event
- [x] A final line without a newline, or one that does not parse, is ignored and reported as a torn tail
- [x] A payload over 64 KiB is written as a content-addressed blob and referenced by hash; it round-trips
- [x] The first event records the schema version, Sample id, kind, parent, draw seed, clock offset, Agent profile version and Model identity
- [x] The last event records exactly one of an Outcome or a Void, plus requests, tokens and duration
- [x] Steps are derived correctly from a fixture with three model responses, including which Actions and Observations belong to each
- [x] A configured key's value appearing in an Observation is replaced before it is written

## Comments

**2026-12-24, implemented on `ticket/04-tape`.** All in `src/tape/index.ts`, the module's only surface; imports come from `core`. 20 tests in `src/tape/index.test.ts`, real directories under the OS temp directory, `createVirtualTime()` for time and waiting. How each criterion was verified:

- The chain test recomputes every hash from the contracts' definition (SHA-256 of `canonicalJson` of the event without `hash`, using `core`'s primitives) and checks `seq` continuity, `prev` linkage from `genesis`, the injected clock's `t` and the stored `step`.
- Tampering: a changed data byte in a middle or the first event gives `ok: false` with `reason: 'hash-mismatch'` and the line and seq of the first bad event; a tampered `prev` is caught even when the tamperer recomputes the hash (`'prev-mismatch'`).
- Torn tails: a final line without a newline and a final line that does not parse are each ignored and reported (`reason: 'missing-newline'` / `'unparseable'`); an unparseable line that is *not* final breaks the chain instead.
- Blobs: a 70,000-byte payload is replaced by `{ blob, bytes }`, written under `blobs/<sha256>`, and round-trips through `readBlob`, which re-hashes the content; a payload of exactly 65,536 bytes stays inline; extraction recurses through objects and arrays.
- `sample_started` data: `schemaVersion` 1, `sampleId`, `kind`, `parent`, `drawSeed`, `clockOffsetMs`, `agentProfileVersion`, `modelIdentity`.
- `sample_finished` data: `outcome`, `void`, `incomplete`, `requests`, `tokens`, `durationMs`; finishing with both or neither throws an `ApparatusError`; `durationMs` is measured on the injected clock.
- Steps: a 16-event fixture with three `model_response` events; membership of Actions and Observations per Step asserted by id and `toolCallId`, events before the first response belong to no Step, and the stored `step` field agrees with the derived boundaries.
- Redaction: the writer takes `secrets`; occurrences in nested strings are replaced with `[redacted]` before hashing, and a secret inside an oversized payload is redacted in the blob too.

## Comments — contract additions needed

1. **Torn tail vs a verifying failure on the final line (contracts §13).** Contracts say a last line that "fails to parse or verify" is a torn tail; the ticket narrows this to *does not parse*. Implemented per the ticket: a final line that parses but fails hash/chain verification makes `ok: false` and names the event, so "changing any byte of any event fails verification" holds for the last event too. A writer crash cannot produce that case (the hash is computed before the write), so resume is unaffected. Please reconcile §13's wording.
2. **Blob reference shape (contracts §13 says "referenced", not how).** An oversized string becomes `{ "blob": <sha256-hex>, "bytes": <utf8 byte length> }`. The threshold is measured on the raw UTF-8 bytes of the string value, not its JSON-escaped form; a string of exactly 65,536 bytes stays inline.
3. **`append(kind, data)` has no step parameter.** The writer assigns `step` itself from the number of `model_response` events so far (`null` before the first), which is exactly the reader's derivation rule, so callers cannot disagree with the derived Steps. Replay kinds without a Model therefore record all their events with `step: null`, which is correct: no decisions, no Steps.
4. **`sample_finished` field name `void`.** It carries the Void reason as a non-null string when the Sample was a Void; `outcome` is `'pass' | 'fail' | null`. `durationMs` is computed by the writer from the injected clock, not passed in.

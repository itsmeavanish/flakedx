# 04 — Tape

**What to build:** Every execution leaves a complete, ordered, checksum-chained record that can be read back, verified and turned into Steps. Corruption is detected, an interrupted write does not make the Tape unreadable, and secrets never reach the disk.

**Blocked by:** 01 — Toolchain and core services

**Status:** ready-for-agent

- [ ] Events are appended to one log; each carries its sequence number, the previous hash and its own hash; the chain verifies on read
- [ ] Changing any byte of any event makes verification fail and names the first bad event
- [ ] A final line without a newline, or one that does not parse, is ignored and reported as a torn tail
- [ ] A payload over 64 KiB is written as a content-addressed blob and referenced by hash; it round-trips
- [ ] The first event records the schema version, Sample id, kind, parent, draw seed, clock offset, Agent profile version and Model identity
- [ ] The last event records exactly one of an Outcome or a Void, plus requests, tokens and duration
- [ ] Steps are derived correctly from a fixture with three model responses, including which Actions and Observations belong to each
- [ ] A configured key's value appearing in an Observation is replaced before it is written

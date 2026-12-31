# 02 — The channel and the protocol

**What to build:** The local channel between FlakeDx and an Agent's process: a named pipe on Windows, a Unix socket elsewhere, addressed by `FLAKEDX_EVENTS`, carrying UTF-8 JSON lines. Its server, the wire shapes of contracts 24.3, and the parsing that turns a line into a typed message or an apparatus error naming it.

**Blocked by:** 01

**Status:** done (2027-01-01)

- [x] `EventChannel.open` creates the channel under a short name, accepts connections, serves messages one at a time in arrival order, answers on the connection a message came from, and closes cleanly (the socket file removed)
- [x] Every message of 24.3 is parsed and validated: a line that is not one JSON object, has no `type`, an unknown `type`, or a missing `id` where one is required is an `ApparatusError` quoting the line
- [x] Nothing reads a real timer or the clock: timeouts are the caller's, on the injected services
- [x] Tests: a real pipe and, where the platform has them, a real socket, with a real child process as the peer; every malformed line; several connections

## How each criterion was verified

- **The channel:** `src/agent/channel.test.ts`, seven tests and one that runs only where the platform has Unix sockets. Every peer is a real child process (`node -e`) on the real named pipe: "a peer connects, its lines arrive whole and in order, and an answer goes back to it", "a line split across two writes arrives once, whole", "a torn tail at the end of a connection is dropped, as a Tape's is", "two connections open at once: each answer goes back on the connection its message came from", "close lets a waiting next go, and every later next answers null", "a second next while one waits is refused", "the channel's name is drawn from the rng given, and a fresh rng gives a fresh name", "a Unix socket file is removed when the channel closes". The last is skipped on Windows and runs in the Linux CI job.
- **The protocol:** `src/agent/protocol.test.ts`, four tests: "every message of the protocol parses into its typed shape" (each of the ten messages the SDK sends, with `queued` present and absent); "a line that is not a well-formed message is an apparatus error naming it and quoting the line" (not JSON, not an object, no `type`, an unknown `type`, a missing or mistyped field of each message, a missing `id` where one is required); "a long line is quoted in part" (the error quotes an excerpt, so a 16,000-character line does not land in a message); and "FlakeDx's answers are built as the contract spells them" (the seven answers, each one line of JSON).
- **No clock of its own:** the channel has no timeout and no timer; `grep` for `setTimeout`, `Date.now`, `performance.now` and `Math.random` over `channel.ts` and `protocol.ts` finds nothing. The Driver's waits are on the injected `sleeper` and `clock`.
- **A finding on the way:** the first "two connections" test assumed the scheduler's order of two peers started together and failed once in a full run. It now starts the peers one after the other and asserts only what the channel promises (the count, and which connection each answer went back on). It was run three times in a row with the file's other tests, then in three full runs of the suite.

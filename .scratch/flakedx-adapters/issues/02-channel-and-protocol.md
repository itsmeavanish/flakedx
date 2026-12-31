# 02 — The channel and the protocol

**What to build:** The local channel between FlakeDx and an Agent's process: a named pipe on Windows, a Unix socket elsewhere, addressed by `FLAKEDX_EVENTS`, carrying UTF-8 JSON lines. Its server, the wire shapes of contracts 24.3, and the parsing that turns a line into a typed message or an apparatus error naming it.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `EventChannel.open` creates the channel under a short name, accepts connections, serves messages one at a time in arrival order, answers on the connection a message came from, and closes cleanly (the socket file removed)
- [ ] Every message of 24.3 is parsed and validated: a line that is not one JSON object, has no `type`, an unknown `type`, or a missing `id` where one is required is an `ApparatusError` quoting the line
- [ ] Nothing reads a real timer or the clock: timeouts are the caller's, on the injected services
- [ ] Tests: a real pipe and, where the platform has them, a real socket, with a real child process as the peer; every malformed line; several connections

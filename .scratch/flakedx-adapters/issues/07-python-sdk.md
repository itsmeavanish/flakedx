# 07 — The Python SDK

**What to build:** `flakedx-sdk`: typed, with no dependencies of its own. A session that connects to `FLAKEDX_EVENTS` and speaks the protocol; a middleware for `create_agent` that gates Model calls and routes declared tool calls; a callback handler that records Model and tool calls for agents without middleware; a context manager that records a graph invocation with its nodes, state updates and failures; a tool wrapper for tools bound into a graph; and the Tool runner entry point. Outside FlakeDx every entry point is a no-op.

**Blocked by:** 02 (the protocol), 03 (the runner contract)

**Status:** ready-for-agent

- [ ] `connect()` answers a null object when `FLAKEDX_EVENTS` is absent, so the same code runs in production
- [ ] The session: hello and welcome, a request and its answer, notes; one call at a time under a lock, a held-back call sent with `queued`
- [ ] `FlakeDxMiddleware`: `wrap_model_call` and `wrap_tool_call`, proxied and observed and undeclared tools each as contracts 24.3 says
- [ ] `FlakeDxCallbackHandler`: Model and tool runs, node runs by name, failures; no gating
- [ ] `record(graph)`: `done` on a normal exit, `failed` on an exception; state updates from the `updates` stream mode
- [ ] The LangChain mapping in one module: messages to and from the wire, an `AIMessage` to a `Decision`, tools to declarations, original names to declared names
- [ ] The Tool runner entry point of contracts 24.5, taking the name of a registry module
- [ ] Unit tests with an in-process peer that speaks the protocol; no network; `py.typed`

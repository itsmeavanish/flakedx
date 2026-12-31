---
status: proposed
---

# FlakeDx records Agents it does not own, through a Driver that still owns the Tape

ADR-0002 chose FlakeDx's own reference Agent over recording third-party harnesses, because pinning both Factors needs control over the loop and a proxy could only half-pin. That reasoning stands for a proxy. It left a developer whose agent is a LangGraph graph with no way to get a Diagnosis short of rebuilding the agent as a Task.

Research (`.scratch/flakedx-adapters/research/adapter-architecture.md`, read at langchain-core 1.9.8, langchain 1.7.1, langgraph 1.3.6) found that LangChain exposes everything a Tape needs, at official seams: Model calls and tool calls through callbacks and through `create_agent`'s middleware, node execution and failures through node runs named after the node, state through `stream_mode="updates"`. It found no seam for snapshots, none that re-issues a tool call, and no published tool that replays a run's tool calls from restored state.

We decided that an external Agent is recorded through an Adapter with three parts, and that the Tape stays FlakeDx's:

- a **Driver** in FlakeDx that runs one Sample's Agent as a child process and writes the Tape itself;
- a **Python SDK** in the Agent's own process that reports each Model decision and each tool call over a local channel, one at a time, and hands the Agent's declared tool calls to FlakeDx;
- a **Tool runner**, a separate entry point of the SDK, by which FlakeDx invokes a proxied tool again with no Model, in a Scripted replay or a Probe.

The loop is still controlled: not by owning it, but by gating it. A Model call is a request the SDK makes of FlakeDx before the Agent calls its Model, so the budget and the Step limit hold before a request is spent. A proxied tool call is answered by FlakeDx, so the workspace changes through a Tool FlakeDx can invoke again. This is not a proxy in ADR-0002's sense: nothing is intercepted. The Agent opts in, with one context manager and one middleware, and the same code runs unchanged outside FlakeDx.

## Consequences

- **What is given up.** The Agent calls its own provider, so its key reaches its process, and only because the Task's manifest names the variable; that value is redacted from every Tape. The Agent's retries and pauses are its own behaviour: FlakeDx records them and waits for none. Stages after 0 still cost no Model request.
- **"Model" is wider.** For the reference Agent the two Factors are the whole story. For an external Agent its own code sits between them, and anything it decides between Model decisions is attributed to "Model". The report's caveat says so.
- **A replay is evidence only for a Run whose recorded Actions are all it did.** An Agent that changes the workspace with undeclared tools makes its Runs unreplayable. The procedure withholds such a Run's Model verdict instead of concluding from a replay that is not the Run; the report names the reason; and declaring state-changing tools as proxied tools is the way to a full Diagnosis.
- **One call at a time.** The Tape's grammar and the Request key need it. The SDK serialises the calls it instruments and reports the ones that waited; the Agent's own timing is untested and the report says so.
- **Two Agents, one table.** A `model_error` from an external Agent is classified by the same pure parser the provider module uses, so a daily limit, a bad key and a transport failure mean the same thing for both.
- **The reference Agent is unchanged**, and so is every Diagnosis recorded of it. ADR-0002's consequences still hold for it. ADR-0002's "no proxy in v1" still holds: routing an Agent's Model calls through FlakeDx is not done, and would be a separate decision.
- **A second implementation to keep honest.** The SDK is Python and is tested in its own CI job, with one end-to-end test against a real LangGraph agent and a fake chat model. The Node suite tests the Driver against a scripted Agent that speaks the protocol, so the adapter does not depend on Python to be verified.

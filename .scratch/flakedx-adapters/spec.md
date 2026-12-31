Status: ready-for-agent

# Spec: Adapters for external Agents (LangGraph and LangChain)

This spec says what to build and why. The shared shapes are amendments to
`.scratch/flakedx-v1/contracts.md` (section 24 and the sections it amends);
vocabulary is `CONTEXT.md`. The evidence behind every claim about LangChain
and LangGraph here is `.scratch/flakedx-adapters/research/adapter-architecture.md`
(read at langchain-core 1.9.8, langchain 1.7.1, langgraph 1.3.6).

## Problem Statement

FlakeDx can only diagnose the Agent it ships. A developer whose agent is built
with LangGraph or LangChain, with its own graph, state, middleware and tools,
cannot get a Diagnosis: to use FlakeDx they would have to rebuild their agent
as a Task for the reference Agent and give up the orchestration they wrote.

They also cannot see their agent on a Tape. Tracing tools show one run and
describe it; none of them re-issue the run's tool calls from the restored
state to find out whether the tools or the model decided the outcome.

## Solution

FlakeDx diagnoses an Agent it does not own.

- The Task names the external Agent: the command that runs it, the tools it
  uses, and a fingerprint that stands for the Agent's profile.
- The developer adds `flakedx-sdk` to the agent's own process. The SDK reports
  what the Agent does, one Model decision and one tool call at a time, over a
  local channel to FlakeDx, and routes the Agent's declared tool calls through
  FlakeDx. The orchestration is not rewritten: one context manager around the
  graph invocation and one middleware on `create_agent`.
- FlakeDx writes the Tape, takes the snapshots, runs the Verifier and performs
  every experiment exactly as it does for its own Agent. A tool FlakeDx invoked
  during the Run can be re-issued in a Scripted replay or a Probe, so the whole
  procedure works for it.

Graph node executions, state updates and intermediate failures are recorded on
the Tape as `note` events, inside the Step they happened in.

## User Stories

1. As a developer with a LangGraph agent, I want to point FlakeDx at a Task that names my agent's command, so that I can get a Diagnosis without rebuilding my agent.
2. As a developer, I want to instrument my agent with one context manager and one middleware, so that my orchestration code is not rewritten.
3. As a developer, I want the same agent code to run unchanged outside FlakeDx, so that instrumenting for diagnosis does not change production.
4. As a developer, I want every Model decision my agent made recorded with what it was asked and what it answered, so that the Tape shows my agent's real conversation.
5. As a developer, I want each tool call recorded with its arguments and its answer, so that I can see what my agent's tools returned.
6. As a developer, I want each graph node's execution recorded inside the Step it happened in, so that the Tape shows my graph's structure.
7. As a developer, I want state updates recorded as they happen, so that I can see what my agent's state was at each Step.
8. As a developer, I want intermediate failures recorded as they happen, so that a tool error or a node exception is on the Tape and not only in my logs.
9. As a developer, I want tools FlakeDx can re-issue to be re-issued in replays and Probes, so that the Diagnosis can tell a flaky tool from a flaky model.
10. As a developer, I want tools that depend on my graph's state to be recorded even though they cannot be re-issued, so that they are not invisible.
11. As a developer, I want the report to say when a Run's Actions could not be re-issued, and to give that Run no verdict rather than a wrong one, so that I am not misled.
12. As a developer, I want my provider key to reach my agent's process only because my Task's manifest names it, so that the key never leaks by default.
13. As a developer, I want anything my agent prints that contains my key kept off the Tape, so that I can share a Diagnosis safely.
14. As a developer, I want the request budget enforced before my agent spends a request, so that a free-tier allowance is safe.
15. As a developer, I want my agent stopped at the Task's Step limit, so that a looping agent cannot burn the budget.
16. As a developer, I want an agent that exits before it says it is finished to have its Run marked as stopped by its own exception and still verified on the workspace it left, so that a crash is a recorded Outcome and not a lost Sample.
17. As a developer, I want an agent that hangs to be killed after a declared timeout, so that one bad run cannot block a Diagnosis.
18. As a developer, I want model errors my agent sees classified by FlakeDx's own error taxonomy, so that a daily limit pauses the Diagnosis and a bad key aborts it exactly as for the reference Agent.
19. As a developer, I want the report's caveat to name my agent and its fingerprint, so that nobody mistakes the result for one about FlakeDx's Agent.
20. As a developer, I want a resumed Diagnosis to refuse when the fingerprint changed, so that Runs of two versions of my agent are never pooled.
21. As a developer, I want tool calls my agent issues together to be executed one at a time and the fact recorded, so that the Tape is valid and I know the timing was changed.
22. As a developer, I want the report to say which of my agent's tool calls were not recorded because their tools were not declared, so that I know what the Diagnosis does not cover.
23. As a developer, I want the SDK to be typed, to have no dependencies of its own and to import nothing from LangChain to run, so that it does not disturb my agent's environment.
24. As a developer, I want a clear configuration error when my agent exits without ever reporting to FlakeDx, so that a missing `instrument()` is not mistaken for a flaky agent.
25. As a developer, I want an example agent and Task that run with no network, so that I can copy a working setup.
26. As a maintainer, I want the Node test suite to need no Python, so that the adapter's protocol and Driver are tested with a scripted Agent process on every CI run.
27. As a maintainer, I want one end-to-end test with a real LangGraph agent and a fake chat model in the Python suite, so that the claim "it works with LangGraph" is a test and not a hope.
28. As a maintainer, I want the reference Agent's behaviour unchanged, so that every recorded Diagnosis and benchmark result still reads the same.
29. As a researcher, I want deterministic external-Agent Tasks to count as seeded for the offline benchmark, so that the benchmark can measure the procedure through the adapter too.
30. As the project author, I want an ADR that says why FlakeDx now records Agents it does not own and what that costs, so that the decision can be defended and revisited.

## Implementation Decisions

- **Three parts, one protocol.** An Adapter is: the Agent-side SDK (reports, and routes declared tool calls), the Tool runner (a separate entry point of the SDK that invokes one proxied tool, so that FlakeDx can invoke it again with no model), and the Driver on FlakeDx's side.
- **A Driver per kind of Agent.** A Driver runs one Sample's Agent and reports each Model decision and tool call. `runSample` keeps everything around the Agent (sandbox, Tape open and close, first and last snapshots, Verifier, Voids) and delegates only the Agent's execution to the Driver. The reference Agent's Driver is its existing loop, unchanged.
- **The Driver writes the Tape; the SDK never does.** Canonical JSON, the hash chain, redaction and blobs stay in TypeScript. The SDK speaks a neutral wire protocol.
- **The channel.** FlakeDx creates a named pipe on Windows and a Unix socket elsewhere before it starts the Agent, and passes the address in `FLAKEDX_EVENTS`. Messages are UTF-8 JSON objects, one per line. A request from the SDK carries an id; FlakeDx's answer repeats it.
- **The protocol.** `hello` and `welcome` (identity, declared tools and their modes); `model_request` answered by `permit` or `refuse`; `model_response`; `model_error`; `model_retry`; `tool_start` answered by `tool_result` (a proxied tool: FlakeDx executed it), `proceed` (an observed tool: the Agent executes it and answers with `tool_end`) or `unknown_tool`; `tool_end` answered by `ack`; `note`; `done`; `failed`. Exact shapes are contracts section 24.
- **The model gate.** A `model_request` is a request: FlakeDx answers before the Agent calls its model, so the budget and the Step limit hold before a request is spent, as for the reference Agent. An Agent whose SDK cannot gate still reports the call; FlakeDx kills the Agent's process on a refusal, and at most one request beyond the limit is spent.
- **The error taxonomy is reused, not copied.** A `model_error` carries the HTTP status, headers and body; the Driver classifies it with the provider module's own pure parser, so a daily limit pauses the Diagnosis, a bad key aborts it, a transport failure Voids the Sample, and so on, exactly as for the reference Agent.
- **A new row for an Agent that stops itself.** An Agent that exits without `done` (its own exception, a nonzero exit, a timeout) has its Run marked `agent-crashed`: the Verifier runs on the workspace it left, the Run is incomplete, and a note records the exit status.
- **The manifest's `agent` block.** `kind: "external"`, `argv`, `profile`, `timeoutMs`, optional `env` (parent variables the Agent's process receives), optional `toolRunner` (`argv`, `timeoutMs`, optional `env`), and `tools`: each with a FlakeDx `name`, optional `original` (the name the Agent knows it by), `mode` (`proxied` or `observed`), optional `description`, `parameters`, `timeoutMs`, `retryable`. A Task has either `policy` or `agent`, never both. A tool's name must not collide with a workspace tool. Programs are resolved at manifest load. The block is part of the Task content hash.
- **Proxied tools are `Tool`s.** `createTools` builds one `Tool` per proxied tool. Its invocation runs the Tool runner as a child under the child-process contract, with the tool's name in `FLAKEDX_TOOL_NAME`, its arguments in a file named by `FLAKEDX_TOOL_ARGS` (arguments are model-supplied text and never go on a command line) and its result in a file named by `FLAKEDX_TOOL_RESULT` (a child's stdout is capped and encoded in the platform's code page). Replays and Probes use it through the code they already have.
- **Replayability is decided from the Tape.** A replay re-issues a Run's recorded Actions and nothing else, so it is evidence only when those Actions are all the Run did to the workspace. A Run is replayable when no observed tool is on its path, no undeclared tool was called, and the workspace never changed outside a proxied tool's bracket. A Run that is not replayable gets no replays and no Model verdict; the report says why.
- **Proxied tools are `Tool`s.** `createTools` builds one `Tool` per proxied tool. Its invocation runs the Tool runner as a child under the child-process contract, with the tool's name in `FLAKEDX_TOOL_NAME` and its arguments in a file named by `FLAKEDX_TOOL_ARGS`, because arguments are model-supplied text and never go on a command line. The runner prints one JSON object, `text` and `isError`. Replays and Probes use it through the code they already have.
- **Observed tools are not re-issuable.** A Run that called one is not replayable: Stage 1b records that and performs no replays for it, the Probe records its keys as unprobed with the reason, the procedure withholds the Run's Model verdict, and the report says why.
- **One call at a time.** The SDK executes the Model calls and the declared tool calls it instruments one at a time, in the order the Agent issued them. A call that had to wait is reported as queued, the Driver records a note, and the report carries a caveat saying the Agent's own timing is untested.
- **Undeclared tools are invisible and said to be.** The SDK instruments only the tools `welcome` declared. A call it sees to another tool is reported in a `note`, and the report says how many calls were not recorded.
- **The Agent's identity.** `sample_started.agentProfileVersion` is the manifest's `profile`; `modelIdentity` is what `hello` reported. The resume refusal compares against the Diagnosis's own profile, and the report's Agent caveat names the Agent under diagnosis.
- **Secrets.** Each variable `agent.env` names is added to the redaction set for every Tape of the Diagnosis.
- **Seeded Tasks.** A Task is seeded for the offline benchmark when it declares `expected` and either `policy` or `agent`.
- **No routing of model calls in this version.** The Agent calls its own provider. Routing calls through FlakeDx would make FlakeDx a recording proxy for the model leg, which ADR-0002 rejected for harnesses; it is a separate decision.
- **The SDK.** `sdk/python/flakedx_sdk`, typed, with no runtime dependencies. It reads `FLAKEDX_EVENTS`; when the variable is absent every entry point is a no-op. A callback handler records Model calls for agents without middleware; a middleware for `create_agent` gates Model calls and routes declared tool calls; a tool wrapper does the same for tools bound into a graph. It imports nothing from LangChain at runtime.
- **Where things live.** The protocol server and the external Driver are in the `agent` module; the manifest block in `task`; the proxied tool kind in `tools`. The Python SDK and its tests are outside `src/`.

## Testing Decisions

- A good test here is what it is everywhere in this repository: behaviour through a public interface, deterministic, no network, no real provider.
- **The seam is the protocol.** On the Node side, the external Agent is replaced by a scripted process that speaks the protocol: a small Node script, not Python, so `npm test` needs no interpreter. The scripted Agent is driven by `FLAKEDX_SEED`, so a Task that uses it is deterministic and can be seeded.
- **On the Python side**, unit tests replace FlakeDx with an in-process connection that speaks the protocol; the end-to-end test runs the real CLI against a real LangGraph `create_agent` agent whose model is langchain-core's `GenericFakeChatModel`, with one proxied tool, and asserts the Attribution the Task declares. It needs `langchain`, `langgraph` and `pytest`, and runs in its own CI job.
- Real children run under real time that flows through the injected services, the pattern `src/tools/child.test.ts` and `src/diagnose/index.test.ts` already use.
- Prior art: the seeded-task end-to-end tests in `src/diagnose/` (`index.test.ts`, `stage2.test.ts`, `verdicts.test.ts`); the table-driven procedure tests in `src/diagnose/verdicts.test.ts`; the child-contract tests in `src/tools/child.test.ts`; the manifest validation tests in `src/task/manifest.test.ts`.
- What is tested: the manifest block, field by field; the channel with a real pipe and a real socket; the protocol, message by message, through a scripted Agent; the model gate (budget and Step limit); each error-class row reached through `model_error`; the crash row (exit without `done`, nonzero exit, timeout); the proxied tool kind (arguments through a file, never on argv; the result through a file; timeout; a runner that writes no result); replayability, each of its three conditions on its own; an observed tool making its Run not replayable, its keys unprobed and its Model verdict withheld; the identity in all three places; redaction of `agent.env` values; and three seeded external-Agent Tasks through `diagnose` to Stage 2 with the expected Attribution.
- The reference Agent's existing tests must pass unchanged.

## Out of Scope

- Routing the Agent's model calls through FlakeDx.
- Parallel Model calls, parallel execution of declared tools, subgraph fan-out and multi-agent systems. Calls are serialised and the fact is recorded.
- Rendering `note` events in the HTML report.
- Pinning an external Agent's Environment (Frozen world, Cassette, Transplants) for external Agents.
- Agents that do not run as a command reading `FLAKEDX_WORKSPACE` as their working directory.
- A Python implementation of the Tape.
- Other frameworks. The protocol is framework-neutral; only LangChain and LangChain-built agents get an SDK integration in this version.

## Further Notes

- **What this costs**, and ADR-0004 says it too: the provider key reaches the Agent's process (the manifest names the variable); the Agent's own retries and pauses are the Agent's behaviour and are recorded as they happen, not waited for by FlakeDx; a Run with an observed tool on its path has no verdict; and "Model" for an external Agent includes the Agent's own orchestration, which is a third source of variation the two-factor model does not name. The report says so.
- **Decisions reversed from the research note**, with why: routing the model (above), and refusing parallel calls (the SDK's wrappers can serialise them instead, which keeps the Diagnosis possible).
- **A decision the research note missed**, found while building: a replay is evidence only if the Run's recorded Actions are all it did to the workspace. An Agent that writes files with its own code makes its Runs unreplayable; the rule above says so instead of letting the procedure conclude falsely. The way out is to declare the Agent's state-changing tools as proxied tools, and the SDK's documentation says that first.
- **A deterministic scripted Agent** for the Node suite doubles as the "fake model" of an external Agent: it decides as a model would from `FLAKEDX_SEED`, calls the declared tools through the protocol, and finishes. The seeded classes it reproduces are the Intermittent tool, Model stochasticity and Volatile steering.
- The tickets are `.scratch/flakedx-adapters/issues/01` to `08`. The first tracer bullet is tickets 01 to 04 plus the end to end of 06: the shapes, the manifest, the tool kind and the Driver, with a scripted Agent carried to Stage 2.

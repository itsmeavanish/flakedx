# Research: an adapter architecture for FlakeDx (LangGraph and LangChain, Python SDK)

- Date: 2026-12-31. Scope: capture seams (callbacks, tracers, LangGraph streaming/state) and re-execution
  seams (headless tool invoke, checkpoint replay/time-travel, seeds, serialization) needed to map a
  LangGraph/LangChain run onto FlakeDx's Run/Step/Tape/Snapshot model.
- Versions verified: langchain-core 1.9.8, langchain 1.7.1, langgraph 1.3.6, langgraph-checkpoint 4.4.2,
  langsmith 0.18.4 (all latest PyPI on this date). Source read at GitHub tags `langchain-core==1.9.8`,
  `langchain==1.7.1` (langchain-ai/langchain), `1.3.6` / `checkpoint==4.4.2` (langchain-ai/langgraph),
  `v0.18.4` (langchain-ai/langsmith-python). Docs read on docs.langchain.com (current, 1.x-era).
- Note: `python.langchain.com/docs/concepts/callbacks` (the rich 0.x callbacks page) now 308-redirects to
  docs.langchain.com — the frozen 0.x concept docs are gone; everything below is from 1.x-era sources.

## Summary

- **A1 Callbacks are the widest capture seam.** `langchain_core.callbacks.BaseCallbackHandler` receives
  `on_chat_model_start(serialized, messages, *, run_id, parent_run_id, tags, metadata, **kwargs)`,
  `on_llm_end(response: LLMResult, ...)`, `on_tool_start(serialized, input_str, *, ..., inputs: dict | None)`,
  `on_tool_end(output)`, `on_chain_start/end/error`, `on_retriever_*`, `on_retry(RetryCallState)`, `on_text`,
  `on_agent_action`, `on_agent_finish`, `on_custom_event` — every event carries `run_id` and `parent_run_id`,
  so a handler can rebuild the parent/child run tree itself, or reuse `BaseTracer.run_map`.
  (source: `langchain_core/callbacks/base.py` @ 1.9.8; evidence table rows 1–5.)
- **A2 A tracer gets the whole run tree as objects.** `BaseTracer._persist_run(run)` hands over a
  `langsmith.RunTree` (`langchain_core.tracers.schemas.Run = RunTree` in 1.x) with `id, name, run_type,
  inputs, outputs, error, start_time, end_time, parent_run_id, trace_id, dotted_order, events, tags, extra`;
  `_start_trace` fires `_on_run_create(run)`, `_end_trace` fires `_on_run_update(run)` and persists the root
  run. There is no `ConsoleTracer`; the console handler is `langchain_core.tracers.ConsoleCallbackHandler`.
- **A3 LangGraph streaming gives step-shaped tuples.** `stream_mode="tasks"` yields a start payload
  `{id, name, input, triggers[, metadata]}` and a finish payload
  `{id, name, error, result, interrupts}` per node task — exactly node execution + intermediate failures.
  `"updates"` yields node-name -> partial state dicts; `"messages"` yields 2-tuples `(LLM token, metadata)`;
  `"debug"` wraps checkpoints/tasks as `{step, timestamp, type, payload}`. With `subgraphs=True`, chunks become
  `(namespace, data)` or `(namespace, mode, data)`. Source docstring also lists a `"tools"` stream mode that
  the docs page does not yet mention.
- **A4 Every node is a chain run named after the node.** LangGraph patches the task config with
  `run_name=name` and a child callback manager (`graph:step:{N}`) before invoking, and the node wrapper
  (`RunnableCallable(trace=True)`) calls `on_chain_start(..., name=config.get("run_name") ...)` — so a
  callback handler sees node runs by name. Node exceptions fire `on_chain_error` on that run, then propagate
  out of `stream()/invoke()`; the failed task's error lands in `StateSnapshot.tasks[i].error`; retry attempts
  re-run the node under a fresh run id per attempt (no `on_retry` dispatch).
- **A5 State snapshots carry checkpoint internals.** `StateSnapshot(values, next, config, metadata,
  created_at, parent_config, tasks, interrupts)`; the persisted `Checkpoint` TypedDict is
  `{v, id, ts, channel_values, channel_versions, versions_seen, updated_channels}` plus metadata
  `{source: input|loop|update|fork, step, parents, run_id}` and `PendingWrite = tuple[str, str, Any]`
  (task_id, channel, value). `stream_mode="updates"` literally yields `node -> partial state` dicts
  (`map_output_updates`).
- **A6 `create_agent` + middleware give before/after/wrap hooks**, but `modify_model_request` **does not
  exist** in langchain 1.7.1 — it was replaced by `wrap_model_call(request: ModelRequest, handler)` with
  `ModelRequest.override(...)`. Middleware hooks: `before_agent/after_agent/before_model/after_model(state,
  runtime) -> dict | None`, `wrap_model_call`, `wrap_tool_call(request: ToolCallRequest, handler) ->
  ToolMessage | Command`. `ToolNode` (still in `langgraph.prebuilt.tool_node`) converts tool errors to
  `ToolMessage(..., tool_call_id=call["id"], status="error")` via `handle_tool_errors`.
- **A7 The model request is visible at start, the response at end.** `on_chat_model_start` receives
  `messages=[_format_for_tracing(messages)]` plus `invocation_params=params` (sampling params: temperature,
  seed, stop, model kwargs); `on_llm_end`'s `LLMResult.generations[i][0].message` is an `AIMessage` with
  `content, tool_calls, invalid_tool_calls, usage_metadata{input_tokens, output_tokens, total_tokens,
  input_token_details, output_token_details}, response_metadata, id`. Raw provider payload: `ChatOpenAI` has
  `include_response_headers: bool = False`, `output_version: str | None`, `seed: int | None = None`.
- **A8 langchain-core ships no OpenTelemetry handler.** Its `callbacks`/`tracers` exports contain no otel
  module. OTel comes from third parties: `openinference-instrumentation-langchain` (hooks langchain-core,
  wraps run execution and attaches OTel context), Langfuse `CallbackHandler`, AgentOps
  `LangchainCallbackHandler`, `mlflow.langchain.autolog()`, Logfire via `LangChainInstrumentor`. The OTel
  GenAI semconv (moved to `open-telemetry/semantic-conventions-genai`, Development status) defines
  `gen_ai.invoke_agent.internal`, `gen_ai.execute_tool` (span name `{gen_ai.operation.name}
  {gen_ai.tool.name}`), and client-inference spans; `gen_ai.tool.call.arguments/result` are Opt-In.
- **B1 Tools are headless-invokable, with injection caveats.** Plain `StructuredTool.invoke({"x": 1})` works
  from another process, and `.func` / `.coroutine` are public callables. But `InjectedState` / `InjectedStore`
  / `ToolRuntime` args are excluded from the schema and stripped from `invoke()` input
  (`_filter_injected_args`), and are only re-added by `ToolNode._inject_tool_args` — so re-executing a
  recorded call on a state-injected tool requires replaying the ToolNode injection layer (or calling `.func`
  directly with reconstructed kwargs), not just the recorded args dict. Closure tools cannot be recovered
  from name + args at all — the adapter must hold the tool registry.
- **B2 Replay from checkpoint is a real primitive — and it re-executes.** Docs (time-travel page):
  "Invoke the graph with a prior checkpoint's config to replay from that point", "Replay re-executes nodes—it
  doesn't just read from cache. LLM calls, API requests, and interrupts fire again and may return different
  results", "Nodes before the checkpoint are not re-executed (results are already saved)". Fork =
  `update_state` on a prior checkpoint + `invoke(None, config)`. Resuming an `interrupt()` re-executes the
  node from its start.
- **B3 Determinism controls are thin.** `ChatOpenAI.seed` exists ("Seed for generation"), `temperature=0`
  is model-dependent; nothing in LangGraph seeds tools, and LangGraph's `RetryPolicy` jitter uses the global
  `random.uniform`. FlakeDx must keep supplying `FLAKEDX_SEED` itself and cannot assume the harness seeds
  anything.
- **B4 Precedents confirm callbacks are the capture seam and replay exists, but not FlakeDx-style.**
  LangSmith (`LangChainTracer`, `run_inline=True`, `run.post()`), Langfuse, AgentOps, Phoenix/OpenInference,
  Logfire, MLflow all capture via callbacks/instrumentation. Published replay: LangGraph checkpoint replay
  (docs), LangSmith Playground "running a shared trace or dataset run in the playground", and the new
  `langsmith replay` CLI (LangSmith changelog, Nov 30–Dec 7 2026: "re-run your app against the failed
  production traces"). None of these re-execute individual recorded tool calls from a restored pre-state —
  that is FlakeDx's Stage 1b/2, which no published tool does.
- **B5 Wire format: `dumpd`/`dumps` serialize LangChain objects** (LC-escaped `{"lc": ...}` dicts, safe to
  round-trip), and a `RunTree` is a pydantic model that LangSmith posts as JSON. Either can carry captured
  events; message objects (`AIMessage`, `ToolMessage`) are `Serializable` and survive `dumpd`.

## Evidence table

Rows = the five capture requirements. Permalinks pinned to the tag; version = package version at tag.

| Requirement | Official API | What it carries | Verbatim quote | Source (permalink + version) | Status |
|---|---|---|---|---|---|
| 1. Node execution | `BaseCallbackHandler.on_chain_start/end` on node runs; `RunnableCallable(trace=True)` | chain run named after the node; inputs dict; outputs; run_id/parent_run_id | "`callback_manager.on_chain_start(None, input, name=config.get("run_name") or self.get_name(), run_id=config.pop("run_id", None))`" | [langgraph/_internal/_runnable.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/_internal/_runnable.py) | VERIFIED |
| 1. Node execution | task config: `run_name=name`, child manager `graph:step:{N}` | node name + step number reach the callbacks | "`run_name=name, callbacks=(manager.get_child(f"graph:step:{step}") ...)`" | [langgraph/pregel/_algo.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_algo.py) | VERIFIED |
| 1. Node execution (stream) | `stream_mode="tasks"` | per-task start `{id,name,input,triggers[,metadata]}`; finish `{id,name,error,result,interrupts}` | "`yield { "id": task.id, "name": task.name, "input": task.input, "triggers": task.triggers }`" (start) / finish payload has "`"error": next((w[1] for w in writes if w[0] == ERROR), None)`" | [langgraph/pregel/debug.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/debug.py) | VERIFIED |
| 1. Node execution (stream) | `stream_mode="updates"` | dict node-name -> partial state | "`updated.append((task.name, rtn))` … `grouped: dict[str, Any] = {t.name: [] for t, _ in output_tasks}`" | [langgraph/pregel/_io.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_io.py) | VERIFIED |
| 2. State transitions | `StateSnapshot` via `get_state` / `get_state_history` | values, next, config, metadata, created_at, parent_config, tasks, interrupts | "`class StateSnapshot(NamedTuple): ... values: dict[str, Any] | Any ... next: tuple[str, ...] ... tasks: tuple[PregelTask, ...]`" | [langgraph/types.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py) | VERIFIED |
| 2. State transitions | `Checkpoint` TypedDict + `PendingWrite` | v, id, ts, channel_values, channel_versions, versions_seen; pending writes `(task_id, channel, type, value)`-ish tuples | "`class Checkpoint(TypedDict): ... v: int ... id: str ... ts: str ... channel_values ... channel_versions ... versions_seen`"; "`PendingWrite = tuple[str, str, Any]`" | [checkpoint/base/__init__.py @ checkpoint==4.4.2](https://github.com/langchain-ai/langgraph/blob/checkpoint%3D%3D4.4.2/libs/checkpoint/langgraph/checkpoint/base/__init__.py) | VERIFIED |
| 2. State transitions | `stream_mode="checkpoints"` / `"debug"` | checkpoint events "in the same format as returned by `get_state()`"; debug wraps as `{step, timestamp, type, payload}` | "`"checkpoints"`: Emit an event when a checkpoint is created, in the same format as returned by `get_state()`." | [langgraph/pregel/main.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/main.py) (stream docstring) | VERIFIED |
| 3. LLM responses | `on_chat_model_start(serialized, messages, invocation_params=...)` | full request messages + sampling params | "`(run_manager,) = callback_manager.on_chat_model_start(self._serialized, [_format_for_tracing(messages)], invocation_params=params, options=options, ...)`" | [langchain_core/language_models/chat_models.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/language_models/chat_models.py) | VERIFIED |
| 3. LLM responses | `on_llm_end(response: LLMResult)` → `AIMessage` | content, tool_calls, invalid_tool_calls, usage_metadata, response_metadata, id | "`tool_calls: list[ToolCall] = Field(default_factory=list)`"; "`usage_metadata: UsageMetadata | None = None`" | [langchain_core/messages/ai.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/messages/ai.py) | VERIFIED |
| 3. LLM responses | `UsageMetadata` | input_tokens, output_tokens, total_tokens, input_token_details, output_token_details | "`input_tokens: int ... output_tokens: int ... total_tokens: int ... input_token_details: NotRequired[InputTokenDetails]`" | same as above | VERIFIED |
| 3. LLM responses (link) | `AIMessage.tool_calls[i].id` ↔ `ToolMessage.tool_call_id` | links model decision to observation | "`tool_call_id is used to associate the tool call request with the tool call`" (docstring example) | [langchain_core/messages/tool.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/messages/tool.py) | VERIFIED (field; association per docs) |
| 4. Tool invocations | `on_tool_start(serialized, input_str, *, inputs: dict | None)` / `on_tool_end(output)` | tool name, args dict, output | "`inputs: dict[str, Any] | None = None`" / "`output: Any`" | [langchain_core/callbacks/base.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/callbacks/base.py) | VERIFIED |
| 4. Tool invocations | `ToolMessage(content, tool_call_id, status="error")` from ToolNode | observations incl. error status | "`return ToolMessage(content=content, name=call["name"], tool_call_id=call["id"], status="error")`" | [langgraph/prebuilt/tool_node.py @ 1.3.6 (libs/prebuilt)](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/prebuilt/langgraph/prebuilt/tool_node.py) | VERIFIED |
| 4. Tool invocations (stream) | `stream_mode="tools"` (new; docs page lags) | tool call start / partial output / finish / fail events | "`"tools"`: Emit events when tool calls start, stream partial output, finish, and fail.`" | [langgraph/pregel/main.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/main.py) | VERIFIED (source); UNVERIFIED (docs page omits it) |
| 5. Intermediate failures | `on_chain_error` / `on_tool_error` / `on_llm_error`; `StateSnapshot.tasks[i].error`; exception re-raised | the exception object at each level; error persisted with the task | "`except BaseException as e: run_manager.on_chain_error(e); raise`" (node) ; "`error: Exception | None = None`" (PregelTask) | [langgraph/_internal/_runnable.py](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/_internal/_runnable.py), [langgraph/types.py](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py) | VERIFIED |
| 5. Intermediate failures | `GraphRecursionError` | recursion_limit exhaustion | "`Raised when the graph has exhausted the maximum number of steps.`" | [langgraph/errors.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/errors.py) | VERIFIED |

## Part A findings

### A1 — Callbacks (`langchain_core.callbacks.BaseCallbackHandler` / `AsyncCallbackHandler`)

Handler composition and flags — `callbacks/base.py` @ langchain-core 1.9.8
([source](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/callbacks/base.py)):

> class BaseCallbackHandler(LLMManagerMixin, ChainManagerMixin, ToolManagerMixin, RetrieverManagerMixin, CallbackManagerMixin, RunManagerMixin)

> raise_error: bool = False
> """Whether to raise an error if an exception occurs."""
> run_inline: bool = False
> """Whether to run the callback inline."""

Signatures (all `run_id: UUID`, `parent_run_id: UUID | None = None` keyword-only; sync and async variants are
identical modulo `async`):

- `on_chat_model_start(self, serialized: dict[str, Any], messages: list[list[BaseMessage]], *, run_id, parent_run_id=None, tags=None, metadata=None, **kwargs)` —
  > !!! warning
  > This method is called for chat models. If you're implementing a handler for a non-chat model, you should use `on_llm_start` instead.

  Not implementing it triggers a fallback: the handler's `NotImplementedError` is caught and
  `on_llm_start` is called with prompt strings (`message_strings = [get_buffer_string(m) for m in args[1]]`).
- `on_llm_start(serialized, prompts: list[str], *, run_id, parent_run_id, tags, metadata, **kwargs)` — non-chat models only ("This method is called for non-chat models (regular text completion LLMs)").
- `on_llm_end(self, response: LLMResult, *, run_id, parent_run_id, tags, **kwargs)` — response carries generations.
- `on_llm_error(self, error: BaseException, *, run_id, parent_run_id, tags, **kwargs)`.
- `on_llm_new_token(self, token: str | list[str | dict[str, Any]], *, chunk: GenerationChunk | ChatGenerationChunk | None = None, ...)` — "Only available when streaming is enabled."
- `on_stream_event(self, event: MessagesData, ...)` (new in 1.x): "Fires once per `MessagesData` event — `message-start`, per-block `content-block-start` / `content-block-delta` / `content-block-finish`, and `message-finish`." Fires only for `stream_events(version="v3")`.
- `on_chain_start(serialized, inputs: dict[str, Any], ...)`, `on_chain_end(outputs: dict[str, Any], ...)`, `on_chain_error(error)`.
- `on_tool_start(serialized, input_str: str, *, run_id, parent_run_id, tags, metadata, inputs: dict[str, Any] | None = None, **kwargs)`; `on_tool_end(output: Any, ...)`, `on_tool_error(error)`. The structured args for a tool call arrive in `inputs`, not `input_str`.
- `on_retriever_start(serialized, query: str, ...)`, `on_retriever_end(documents: Sequence[Document], ...)`, `on_retriever_error(error)`.
- `on_agent_action(action: AgentAction, ...)`, `on_agent_finish(finish: AgentFinish, ...)` — legacy agent loop events (kept for compatibility; `create_agent`-based agents surface as model + tool runs instead).
- `on_retry(self, retry_state: RetryCallState, ...)` — `RetryCallState` is tenacity's; dispatched by LangChain's own retry helpers, **not** by LangGraph's `RetryPolicy` (see A4).
- `on_text(self, text: str, ...)`, `on_custom_event(self, name: str, data: Any, *, run_id, tags, metadata, **kwargs)`.

Data types received: `on_llm_end` gets `LLMResult` ([outputs/llm_result.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/outputs/llm_result.py)) whose `generations: list[list[Generation]]` is a list of candidate lists; `ChatGeneration.message` is the `AIMessage` (see A7).

Parent/child tree rebuild — yes, two ways:

1. Every event carries `run_id` + `parent_run_id`; a handler can maintain its own map.
2. `BaseTracer` already does it: `_TracerCore` keeps `run_map: dict[str, Run]` and `order_map` of
   `(trace_id, dotted_order)`; `dotted_order` is built as
   `run.start_time.strftime("%Y%m%dT%H%M%S%fZ") + str(run.id)` and chained with `.` per parent
   ([tracers/core.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/core.py)).

AI↔tool linkage: `AIMessage.tool_calls` is `list[ToolCall]` = `{name, args, id, type:"tool_call"}` (plus `invalid_tool_calls` = `{name, args: str|None, id, error}`), and `ToolMessage.tool_call_id: str` matches that id; `ToolMessage.status: Literal["success", "error"] = "success"`.

Propagation mechanics ([runnables/config.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/runnables/config.py)):

> callbacks: Callbacks
> """Callbacks for this call and any sub-calls (e.g. a Chain calling an LLM). ... Tags are passed to all callbacks, metadata is passed to handle*Start callbacks."""

- `RunnableConfig` keys: `tags, metadata, callbacks, run_name, max_concurrency, recursion_limit, configurable, run_id`.
- `var_child_runnable_config: ContextVar[RunnableConfig | None]` — "a `ContextVar` that automatically passes config down the call stack without explicit parameter passing".
- `ensure_config(config)` fills defaults and merges with the contextvar value; `patch_config(config, callbacks=..., run_name=...)` derives child configs; `get_callback_manager_for_config(config)` builds the `CallbackManager` for a config.
- Handlers are marked inheritable vs local: `BaseCallbackManager.inheritable_handlers` are copied into every child manager (`child_cm.inheritable_handlers` in `get_child()`), local handlers are not.
- `CallbackManager.configure(inheritable_callbacks, local_callbacks, verbose, inheritable_tags, local_tags, inheritable_metadata, local_metadata)` is the entry point used by chat models.

Blocking-I/O and error caveats ([callbacks/manager.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/callbacks/manager.py)):

- Sync path (`handle_event`): sync handler methods run inline in the caller's thread — blocking I/O in a sync handler blocks the model call. Exceptions are logged and swallowed unless `handler.raise_error` is set:
  > except Exception as e:
  >     logger.warning("Error in %s.%s callback: %s", ...)
  >     if handler.raise_error:
  >         raise
- If a sync handler returns a coroutine (async methods called from sync code), the coroutine is run on a
  shared thread-pool executor inside `asyncio.Runner`, and errors are **always** swallowed there:
  > # Note: exceptions raised by these coroutines are always logged and swallowed
  > # here, regardless of the handler's `raise_error` setting. Async-handler errors
  > # driven through sync `handle_event` therefore never propagate, unlike errors
  > # from sync handlers (which honor `raise_error`). This is a pre-existing
  > # asymmetry between the sync and async callback paths.
- Async path (`ahandle_event`): handlers with `run_inline=True` are awaited inline; the rest are dispatched concurrently (`asyncio.gather`) — a capture handler that needs strict ordering must set `run_inline = True` (LangChainTracer and LangGraph's internal `_IdleProgressCallbackHandler` both do). Sync handler bodies in the async path run via `run_in_executor` unless `run_inline`.

### A2 — Tracers (`langchain_core.tracers.base.BaseTracer`, Run/RunTree)

`BaseTracer(_TracerCore, BaseCallbackHandler, ABC)` ([tracers/base.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/base.py)):

> @abstractmethod
> def _persist_run(self, run: Run) -> None:
>     """Persist a run."""

> def _start_trace(self, run: Run) -> None:
>     """Start a trace for a run."""
>     super()._start_trace(run)
>     self._on_run_create(run)

> def _end_trace(self, run: Run) -> None:
>     ...
>     if not run.parent_run_id:
>         self._persist_run(run)
>     ...
>     self._on_run_update(run)

- The `Run` object is the LangSmith `RunTree` —
  [tracers/schemas.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/schemas.py):
  > Run = RunTree  # For backwards compatibility
- `RunTree` fields ([langsmith/run_trees.py @ 0.18.4](https://github.com/langchain-ai/langsmith-python/blob/v0.18.4/src/langsmith/run_trees.py), [schemas.py RunBase](https://github.com/langchain-ai/langsmith-python/blob/v0.18.4/src/langsmith/schemas.py)): `name`, `id: UUID` (uuid7 default), `run_type: str = "chain"`, `start_time`, `end_time`, `inputs`, `outputs`, `error`, `serialized`, `parent_run_id`, `trace_id: UUID`, `dotted_order: str`, `events: list[dict]`, `tags`, `extra`, `status` ("cancelled"/"interrupted"), `attachments`; `child_runs: list[RunTree]` exists but is `exclude=True` (not serialized; `RunTree` builds the tree via parent pointers + `dotted_order`).
- run_type values seen in core: `"llm"`, `"chat_model"`? — core sets run_type on `_create_chat_model_run` / `_create_llm_run` / `_create_chain_run` / tool / retriever runs; the docstring in `RunBase` says:
  > run_type: str
  > """The type of run, such as tool, chain, llm, retriever, embedding, prompt, parser."""
  LangSmith's canonical set is `llm | chat_model | chain | tool | retriever | embedding | prompt | parser`; the tracer's own `_create_*` helpers set `run_type` accordingly. (The question's "confirm run_type values" is answered by the RunBase docstring above; the full literal enum is a LangSmith-side convention — INFERRED from that docstring, not a strict Literal in code.)
- `_on_run_create` / `_on_run_update` are **private** hooks (`_TracerCore._on_run_create` / `_on_run_update`) called by `_start_trace`/`_end_trace`; there is no public `on_run_create`/`on_run_update` callback API in langchain-core.
- Tree flattening: `BaseTracer` has no `to_list`; flattening lives in LangSmith tooling (e.g. `RunTree` ingestion and `langchain_core.tracers.log_stream.RunLog` for `astream_log`). UNVERIFIED for a specific `to_list` symbol in 1.x — treat as absent.
- "ConsoleTracer" does not exist; the console handler is
  > `ConsoleCallbackHandler` (exported from `langchain_core.tracers.stdout`)
  (see `tracers/__init__.py` __all__ quoted in A8 section below).
- `LangChainTracer` ([tracers/langchain.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/langchain.py)) is the vendor precedent:
  > class LangChainTracer(BaseTracer):
  >     """Implementation of the `SharedTracer` that `POSTS` to the LangChain endpoint."""
  >     run_inline = True
  and it persists via `run.post()` on the RunTree (`_persist_run_single`).

### A3 — LangGraph streaming (`Pregel.stream`/`astream`, `stream_mode`)

`stream()` docstring ([pregel/main.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/main.py)) — exact mode list:

> - `"values"`: Emit all values in the state after each step, including interrupts.
>     When used with functional API, values are emitted once at the end of the workflow.
> - `"updates"`: Emit only the node or task names and updates returned by the nodes or tasks after each step.
>     If multiple updates are made in the same step (e.g. multiple nodes are run) then those updates are emitted separately.
> - `"custom"`: Emit custom data from inside nodes or tasks using `StreamWriter`.
> - `"messages"`: Emit LLM messages token-by-token together with metadata for any LLM invocations inside nodes or tasks.
>     - Will be emitted as 2-tuples `(LLM token, metadata)`.
> - `"checkpoints"`: Emit an event when a checkpoint is created, in the same format as returned by `get_state()`.
> - `"tasks"`: Emit events when tasks start and finish, including their results and errors.
> - `"debug"`: Emit debug events with as much information as possible for each step.
> - `"tools"`: Emit events when tool calls start, stream partial output, finish, and fail.

> You can pass a list as the `stream_mode` parameter to stream multiple modes at once.
> The streamed outputs will be tuples of `(mode, data)`.

> subgraphs: Whether to stream events from inside subgraphs, defaults to `False`.
>     If `True`, the events will be emitted as tuples `(namespace, data)`,
>     or `(namespace, mode, data)` if `stream_mode` is a list,
>     where `namespace` is a tuple with the path to the node where a subgraph is invoked,
>     e.g. `("parent_node:<task_id>", "child_node:<task_id>")`.

Exact payload shapes (source, [pregel/debug.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/debug.py), [pregel/_io.py](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_io.py), [pregel/_loop.py](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_loop.py)):

- `"tasks"` — two payload types. On task start (`map_debug_tasks`):
  > payload: TaskPayload = {
  >     "id": task.id,
  >     "name": task.name,
  >     "input": task.input,
  >     "triggers": task.triggers,
  > }
  (plus `"metadata"` when user metadata present). On task finish (`map_debug_task_results`):
  > yield {
  >     "id": task.id,
  >     "name": task.name,
  >     "error": next((w[1] for w in writes if w[0] == ERROR), None),
  >     "result": map_task_result_writes(...),
  >     "interrupts": [asdict(v) for w in writes if w[0] == INTERRUPT ...],
  > }
  So yes — "tasks" mode yields the node name, input, result, and error (in two separate events).
- `"updates"` — `map_output_updates` groups per node: `grouped: dict[str, Any] = {t.name: [] for t, _ in output_tasks}`, then a single write collapses to the value itself, multiple writes to `{chan: value}` dicts, `None` when a task produced no writes; `{"__metadata__": {"cached": True}}` for cached tasks.
- `"debug"` — the loop re-maps checkpoints/tasks events:
  > self.stream((self.checkpoint_ns, "debug", {
  >     "step": ...,
  >     "timestamp": datetime.now(UTC).isoformat(),
  >     "type": "checkpoint" if mode == "checkpoints" else "task_result" if "result" in v else "task",
  >     "payload": v,
  > }))
- `"messages"` — emitted by `StreamMessagesHandler` (a callback handler attached as an inheritable handler), which is why token chunks appear even when the model is invoked (not streamed) inside a node; `on_stream_event` (v2/v3 protocol) is a newer finer-grained alternative.
- `StreamWriter` / `get_stream_writer` ([langgraph/config.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/config.py)):
  > def get_stream_writer() -> StreamWriter:
  >     """Access LangGraph `StreamWriter` from inside a graph node or entrypoint task at runtime. ..."""
  >     runtime = get_config()[CONF][CONFIG_KEY_RUNTIME]
  >     return runtime.stream_writer
  `get_config()` reads `var_child_runnable_config` (langchain-core contextvar), so the writer is reachable from any nested function inside a node; requires `"custom"` (or a mode list containing it) to receive data.
- Docs page [docs.langchain.com/oss/python/langgraph/streaming](https://docs.langchain.com/oss/python/langgraph/streaming) lists the same modes (without `"tools"`), documents `message_chunk`/`metadata` for the messages tuple, `chunk["data"] = {"node_name": {...}}` for updates, and notes: without `subgraphs=True`, `stream_mode="messages"` on the parent graph will not emit token chunks from an inner agent's LLM calls.

### A4 — Node execution and failures

- Nodes are traced as runs named after the node:
  - Builder wraps each node: `coerce_to_runnable(action, name=node, trace=False)` ([graph/state.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/graph/state.py)) — `trace=False` at builder level.
  - At compile time `NodeBuilder.do` re-wraps with `trace=True` ([pregel/main.py](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/main.py)): `self._bound = coerce_to_runnable(node, name=None, trace=True)`.
  - Task creation patches `run_name=name` (the node name) and a child callback manager onto the task config (`pregel/_algo.py`, quoted in the evidence table).
  - `RunnableCallable.invoke` with `trace=True` then starts the run: `on_chain_start(None, input, name=config.get("run_name") or self.get_name(), ...)`. VERIFIED end-to-end.
- When a node raises:
  - `RunnableCallable.invoke` catches `BaseException`, calls `run_manager.on_chain_error(e)` and re-raises.
  - `run_with_retry` ([pregel/_retry.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_retry.py)) honors `RetryPolicy` (`_should_retry_on`, attempts, backoff, jitter) and re-invokes `task.proc.invoke(task.input, config)` — each attempt creates a **new** run (fresh run_id), so retries are visible as repeated node runs. `on_retry` is **not** dispatched by this loop (its only `on_retry` reference is a no-op `_touch` on an internal idle-timeout handler).
  - Jitter uses the global RNG: `sleep_time = (interval + random.uniform(0, 1) if matching_policy.jitter else interval)` — relevant to determinism (B3).
  - After the final attempt the exception propagates out of `stream()/invoke()` (the runner re-raises; sub-graph errors bubble up).
  - The loop persists the current checkpoint and pending writes on interrupt/exit (`_suppress_interrupt`), and `StateSnapshot.tasks[i].error` carries the exception (`PregelTask.error: Exception | None`).
- `RetryPolicy` ([types.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py)):
  > class RetryPolicy(NamedTuple):
  >     initial_interval: float = 0.5
  >     backoff_factor: float = 2.0
  >     max_interval: float = 128.0
  >     max_attempts: int = 3
  >     jitter: bool = True
  >     retry_on: type[Exception] | Sequence[type[Exception]] | Callable[[Exception], bool] = default_retry_on
- Resume semantics: `interrupt()` ([types.py](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py)):
  > A client resuming the graph must use the `Command` primitive to specify a value for the interrupt and continue execution.
  > The graph resumes from the start of the node, **re-executing** all logic.
  `Command(resume=, update=, goto=)` fields quoted in B2; `update_state(as_node=)`:
  > Update the state of the graph with the given values, as if they came from node `as_node`. If `as_node` is not provided, it will be set to the last node that updated the state, if not ambiguous.
  (`pregel/main.py` `update_state(self, config, values, as_node=None, task_id=None)`; returns a `RunnableConfig` for the new checkpoint.)
- `GraphRecursionError` ([errors.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/errors.py)):
  > Raised when the graph has exhausted the maximum number of steps.
  > This prevents infinite loops. To increase the maximum number of steps, run your graph with a config specifying a higher `recursion_limit`.
  Default `recursion_limit` is 25 (`DEFAULT_RECURSION_LIMIT = 25` in langchain-core runnables/config.py).

### A5 — State

- `StateSnapshot` ([types.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py)):
  > class StateSnapshot(NamedTuple):
  >     """Snapshot of the state of the graph at the beginning of a step."""
  >     values: dict[str, Any] | Any
  >     next: tuple[str, ...]
  >     config: RunnableConfig
  >     metadata: CheckpointMetadata | None
  >     created_at: str | None
  >     parent_config: RunnableConfig | None
  >     tasks: tuple[PregelTask, ...]
  >     interrupts: tuple[Interrupt, ...]
  With `PregelTask(id, name, path, error=None, interrupts=(), state=None, result=None)`.
- `Checkpoint` object ([checkpoint/base/__init__.py @ checkpoint==4.4.2](https://github.com/langchain-ai/langgraph/blob/checkpoint%3D%3D4.4.2/libs/checkpoint/langgraph/checkpoint/base/__init__.py)):
  > class Checkpoint(TypedDict):
  >     v: int
  >     id: str
  >     ts: str
  >     channel_values: dict[str, Any]
  >     channel_versions: ChannelVersions
  >     versions_seen: dict[str, ChannelVersions]
  >     updated_channels: list[str] | None
  Metadata:
  > source: Literal["input", "loop", "update", "fork"] ... step: int ... parents: dict[str, str] ... run_id: str
  Pending writes:
  > PendingWrite = tuple[str, str, Any]
  `CheckpointTuple(config, checkpoint, metadata, parent_config=None, pending_writes=None)`.
- `get_state` / `get_state_history` / `update_state` on `Pregel` (signatures quoted in evidence table and A4). Docs
  ([docs.langchain.com/oss/python/langgraph/checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers)):
  > A checkpoint is a snapshot of the graph state saved at each super-step and is represented by a `StateSnapshot` object
  > "LangGraph stores pending checkpoint writes from any other nodes that completed successfully at that super-step."
  > "As each node within a super-step finishes, its outputs are written to the checkpointer's `checkpoint_writes` table"
- `add_messages` / `MessagesState` ([graph/message.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/graph/message.py)):
  > def add_messages(left: Messages, right: Messages, *, format: ... = None) -> Messages:
  >     """Merges two lists of messages, updating existing messages by ID.
  >     By default, this ensures the state is "append-only", unless the new message has the same ID as an existing message.
  > class MessagesState(TypedDict):
  >     messages: Annotated[list[AnyMessage], add_messages]
- Parallel branches and edge decisions: `Send(node, arg, *, timeout=None)` is returned from conditional edges ("Use `Send` when you need to run the same node once per item ... Return one or more `Send` objects from a conditional edge. Each `Send` names a target node and passes a custom argument as that invocation's input." — [graph-api docs](https://docs.langchain.com/oss/python/langgraph/graph-api)). `Command(goto=Send | node names | "PARENT", update=..., resume=...)` ([types.py](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py)). What is observable about an edge decision: the conditional-edge function is itself traced (it's wrapped as a runnable with `trace=True` in `add_conditional_edges`: `path = coerce_to_runnable(path, name=None, trace=True)`), and its output is visible via `Send`/node names in `StateSnapshot.next`, `"updates"`/`"tasks"` stream payloads, and `Command.goto`. There is no first-class "edge decision" event; you reconstruct routing from `next`/task names.
- Topology introspection: `Pregel.get_graph(...)` ([pregel/main.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/main.py), `def get_graph(`) returns a drawable graph (`.nodes`, `.edges`, `.to_json()`, `draw_mermaid()`); docs note:
  > "Behind the scenes, LangGraph wraps functions as `RunnableLambda` so they gain batching, async support, and tracing."
  (docs wording; actual wrapper is `RunnableCallable` in 1.x — same effect.)

### A6 — LangChain 1.x agent (`create_agent`, middleware, ToolNode)

- `create_agent` signature ([agents/factory.py @ langchain==1.7.1, libs/langchain_v1](https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/langchain_v1/langchain/agents/factory.py)):
  > def create_agent(model: str | BaseChatModel, tools: Sequence[BaseTool | Callable[..., Any] | dict[str, Any]] | None = None, *, system_prompt: str | SystemMessage | None = None, middleware: Sequence[AgentMiddleware[StateT_co, ContextT]] = (), response_format=..., state_schema=..., context_schema=..., checkpointer: Checkpointer | None = None, store: BaseStore | None = None, interrupt_before: list[str] | None = None, interrupt_after: list[str] | None = None, debug: bool = False, name: str | None = None, cache=..., transformers=...)
- Middleware hooks ([agents/middleware/types.py @ langchain==1.7.1](https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/langchain_v1/langchain/agents/middleware/types.py)):
  > def before_agent(self, state: StateT, runtime: Runtime[ContextT]) -> dict[str, Any] | None
  > def before_model(self, state: StateT, runtime: Runtime[ContextT]) -> dict[str, Any] | None
  > def after_model(self, state: StateT, runtime: Runtime[ContextT]) -> dict[str, Any] | None
  > def after_agent(self, state: StateT, runtime: Runtime[ContextT]) -> dict[str, Any] | None
  > def wrap_model_call(self, request: ModelRequest[ContextT], handler: Callable[[ModelRequest[ContextT]], ModelResponse[ResponseT]]) -> ModelResponse[ResponseT] | AIMessage | ExtendedModelResponse[ResponseT]
  > def wrap_tool_call(self, request: ToolCallRequest, handler: Callable[[ToolCallRequest], ToolMessage | Command[Any]]) -> ToolMessage | Command[Any]
  Each has an `a*` async twin. `ModelRequest` fields: `model, messages (excluding system message), system_message, tool_choice, tools, response_format, state, runtime, model_settings`; immutable modification via `request.override(**overrides)`.
- **`modify_model_request` does not exist in langchain 1.7.1.** Grepping the 1.7.1 middleware source finds no such hook; the pre-1.0 API name was replaced by `wrap_model_call` + `ModelRequest.override`. (Contradicts the question's list — worth knowing before designing against it.)
- `ToolNode` ([langgraph/prebuilt/tool_node.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/prebuilt/langgraph/prebuilt/tool_node.py); re-exported by `langchain.tools.tool_node` in 1.7.1):
  > class ToolNode(RunnableCallable):
  with
  > handle_tool_errors: bool
  > | Callable[[ToolInvocationError | ValidationError | Exception], str]
  > | type[Exception]
  > | tuple[type[Exception], ...] = _default_handle_tool_errors
  and error conversion:
  > return ToolMessage(content=content, name=call["name"], tool_call_id=call["id"], status="error")
  Default handler: tool-invocation errors become the message body, other exceptions re-raise (`_default_handle_tool_errors`).
- `@tool` / `StructuredTool` ([tools/structured.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tools/structured.py)):
  > class StructuredTool(BaseTool):
  >     description: str = ""
  >     args_schema: Annotated[ArgsSchema, SkipValidation(), _JsonSchemaFallback] = Field(...)
  >     func: Annotated[Callable[..., Any] | None, _JsonCallableFallback] = None
  >     coroutine: Annotated[...]
  `invoke`/`ainvoke` come from `BaseTool` (a `Runnable`); `BaseTool.args_schema` may be a pydantic model or a JSON-schema dict ("args_schema must be a subclass of pydantic BaseModel or a JSON schema dict").

### A7 — LLM response details

- In `on_chat_model_end(response: LLMResult)`, `response.generations[n][m].message` is the `AIMessage`
  ([messages/ai.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/messages/ai.py)):
  > tool_calls: list[ToolCall] = Field(default_factory=list)
  > invalid_tool_calls: list[InvalidToolCall] = Field(default_factory=list)
  > usage_metadata: UsageMetadata | None = None
  > type: Literal["ai"] = "ai"
  plus inherited `content`, `additional_kwargs`, `response_metadata: dict`, `id` ([messages/base.py](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/messages/base.py)).
- `UsageMetadata` keys:
  > input_tokens: int
  > output_tokens: int
  > total_tokens: int
  > input_token_details: NotRequired[InputTokenDetails]
  > output_token_details: NotRequired[OutputTokenDetails]
  Example docstring includes `"cache_creation": 200, "cache_read": 100` and `"reasoning": 200` in the detail dicts.
- Is the request visible in `on_chat_model_start`? Yes — the chat model dispatches with the full formatted
  messages and the invocation (sampling) params
  ([language_models/chat_models.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/language_models/chat_models.py)):
  > params = self._get_invocation_params(stop=stop, **kwargs)
  > ...
  > (run_manager,) = callback_manager.on_chat_model_start(
  >     self._serialized,
  >     [_format_for_tracing(messages)],
  >     invocation_params=params,
  >     options=options,
  >     name=config.get("run_name"),
  >     run_id=config.pop("run_id", None),
  >     batch_size=1,
  > )
  `_get_invocation_params` merges the model's declared params (`_invocation_params`, e.g. model name, temperature, seed) with call kwargs; bound tool schemas appear inside `invocation_params`/`kwargs` when `bind_tools` was used (INFERRED — they are kwargs on the model call, not a dedicated callback field).
- Raw provider payload:
  - `ChatOpenAI.include_response_headers: bool = False` ([langchain_openai/chat_models/base.py @ langchain==1.7.1](https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/partners/openai/langchain_openai/chat_models/base.py)) — provider response headers land in `response_metadata["headers"]` when enabled (source shows `if self.include_response_headers ...` storing headers into generation metadata).
  - `ChatOpenAI.output_version: str | None = Field(...)` — controls Responses-API output format; source propagates `response_metadata["output_version"] = "v1"` when set.
  - `ChatOpenAI.seed: int | None = None` — > """Seed for generation"""
  - `response_metadata` keys are provider-specific (`model_name`, `finish_reason`, `system_fingerprint`, `id` for OpenAI) — INFERRED, not read exhaustively from the partner source.

### A8 — Vendor-neutral channel / OpenTelemetry

- **langchain-core does not ship an OpenTelemetry handler.** `langchain_core.callbacks.__all__` @ 1.9.8 lists only base/manager/stdout/file/usage handlers and `dispatch_custom_event`; `langchain_core.tracers.__all__` is:
  > ("BaseTracer", "ConsoleCallbackHandler", "EvaluatorCallbackHandler", "LangChainTracer", "LogStreamCallbackHandler", "Run", "RunLog", "RunLogPatch")
  No `otel` module in `callbacks/` or `tracers/` directories (directory listings at the tag). VERIFIED.
- **OTel GenAI semantic conventions** have moved out of opentelemetry.io into
  [open-telemetry/semantic-conventions-genai](https://github.com/open-telemetry/semantic-conventions-genai)
  (the opentelemetry.io gen-ai-spans page is a redirect notice: "GenAI semantic conventions have moved to the OpenTelemetry GenAI semantic conventions repository."). At `main` (Development status, accessed 2026-12-31):
  - Agent span: [`gen_ai.invoke_agent.internal`](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/invoke-agent.md) — "Describes an in-process GenAI agent, workflow, or framework entrypoint invocation." and "Instrumentations SHOULD set `gen_ai.operation.name` to: `invoke_agent` when an LLM drives the control flow through tool calls, for example LangChain `create_agent`".
  - Tool span: [`gen_ai.execute_tool`](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md) — "Describes tool execution span."; span name "SHOULD be `{gen_ai.operation.name} {gen_ai.tool.name}`"; "Span kind SHOULD be `INTERNAL`"; attributes include `gen_ai.tool.name` (Required), `gen_ai.tool.call.id` (Conditionally Required), `gen_ai.tool.call.arguments` / `gen_ai.tool.call.result` (Opt-In).
  - Model-call spans: [`client-inference.md`](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md) (chat/completion inference spans, streaming variants, token usage attributes).
- **`opentelemetry-instrumentation-langchain`** — the package that ships under the OpenInference umbrella is
  `openinference-instrumentation-langchain` (PyPI). Its README
  ([README.md @ main, Arize-ai/openinference](https://github.com/Arize-ai/openinference/blob/main/python/instrumentation/openinference-instrumentation-langchain/README.md)) says:
  > The instrumentation hooks into `langchain-core`, which is the shared foundation used by all LangChain packages.
  > LangChain reports runs through callbacks, which may start and end a run in different threads or tasks, so the context is not attached there.
  > Instead the instrumentor wraps the LangChain functions that execute a run, and attaches and detaches the context around that execution.
  Phoenix docs ([arize.com/docs/phoenix/integrations/agent-frameworks/langchain](https://arize.com/docs/phoenix/integrations/agent-frameworks/langchain)): "Trace every chain, agent, model call and tool call in your LangChain app" ; "Instrumentation 4.0.0 and later supports LangChain 1.0 and later."
- Other vendor capture (one-liners in B4a).

## Part B findings

### B1 — Headless tool invocation from a recorded name + args

- Yes for plain tools. A tool is a `Runnable`; `StructuredTool.invoke({"x": 1})` validates against
  `args_schema` and calls `self.func(**kwargs)`; `ainvoke` uses `coroutine`. `func`/`coroutine` are public
  attributes (quoted in A6), so a re-execution harness can also call them directly.
- **Injected-argument tools are the hard case.** `InjectedToolArg`
  ([tools/base.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tools/base.py)):
  > Tool arguments annotated with this class are not included in the tool schema sent to language models and are instead injected during execution.
  `BaseTool._filter_injected_args`:
  > """Filter out injected tool arguments from the input dictionary. ..."""
  > # Filter out the injected keys from tool_input
  > return {k: v for k, v in tool_input.items() if k not in filtered_keys}
  So passing `"state": {...}` in the input dict of a plain `tool.invoke()` is stripped before the function runs. Injection is done by the ToolNode:
  > def _inject_tool_args(self, tool_call, tool_runtime, tool=None) -> ToolCall:
  >     """Inject graph state, store, and runtime into tool call arguments. ... This method is called automatically during tool execution. It should not be called from outside the `ToolNode`."""
  ([tool_node.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/prebuilt/langgraph/prebuilt/tool_node.py))
  Implication for FlakeDx scripted replay (INFERRED): re-executing a recorded call on an `InjectedState`/`InjectedStore`/`ToolRuntime` tool requires either (a) invoking the `ToolNode` itself with a reconstructed state dict (its input form `{"messages": [...], ...}` supplies injected state), or (b) calling `tool.func`/`tool.coroutine` with manually reconstructed injected kwargs. Either needs access to the *tool objects*, not just recorded names.
- **Runtime config requirements**: `ToolRuntime` args read `config[CONF][CONFIG_KEY_RUNTIME]`; `RunnableCallable` raises
  > raise ValueError(f"Missing required config key '{runtime_key}' for '{self.name}'.")
  when a declared runtime kwarg is missing — headless invocation must construct a config with the LangGraph runtime keys or the call fails. Also `run_manager` style kwargs (`FILTERED_ARGS`) are filtered.
- **Closures / non-serializable tools**: a recorded `(name, args)` pair cannot recover a tool defined inline in the user's graph code. The adapter must import or receive the tool registry from the target app — i.e., the SDK needs an explicit `tool_map` parameter. INFERRED (no API serializes arbitrary tool closures in langchain-core; `dumpd` yields `to_json_not_implemented` for unknown objects).

### B2 — Fork / replay-from-checkpoint primitives

Official docs: [docs.langchain.com/oss/python/langgraph/time-travel](https://docs.langchain.com/oss/python/langgraph/time-travel) and [docs.langchain.com/oss/python/langgraph/checkpointers](https://docs.langchain.com/oss/python/langgraph/checkpointers).

- Replay:
  > "Invoke the graph with a prior checkpoint's config to replay from that point."
  > "Use `get_state_history` to find the checkpoint you want to replay from, then call `invoke` with that checkpoint's config"
  > "Replay re-executes nodes—it doesn't just read from cache. LLM calls, API requests, and interrupts fire again and may return different results."
  > "Nodes before the checkpoint are not re-executed (results are already saved)."
  From the checkpointers page:
  > "Invoke the graph with a prior `checkpoint_id` to re-run nodes after that checkpoint. Nodes before the checkpoint are skipped (their results are already saved)."
- Fork:
  > "Fork creates a new branch from a past checkpoint with modified state."
  > "Call `update_state` on a prior checkpoint to create the fork, then `invoke` with `None` to continue execution."
  > "`update_state` does **not** roll back a thread. It creates a new checkpoint that branches from the specified point."
- Interrupts and step gates: `interrupt_before` / `interrupt_after` are compile-time (`create_agent(..., interrupt_before=..., interrupt_after=...)`; `StateGraph.compile(interrupt_before=...)`) and per-call arguments of `stream()` (signature quoted in A3). Resume via `Command(resume=...)`:
  > "`Command(resume=...)` is the only `Command` pattern meant as input to `invoke()` / `stream()`"; "The value becomes the return value of the paused `interrupt()` call."
  ([graph-api docs](https://docs.langchain.com/oss/python/langgraph/graph-api)). `Command` fields ([types.py @ 1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py)):
  > graph: str | None = None
  > update: Any | None = None
  > resume: dict[str, Any] | Any | None = None
  > goto: Send | Sequence[Send | N] | N = ()
- For FlakeDx: Stage 1b scripted replay (re-issue recorded actions from a restored pre-state, no model) has a
  direct analogue: `get_state_history` → pick the pre-step checkpoint → `invoke`/`stream` a checkpointed graph
  with the model replaced/mocked, or drive `ToolNode` directly per step. The docs' own warning that replay
  "may return different results" matches FlakeDx's premise (that variance is what you measure).

### B3 — Seed / determinism controls

- Model-level: `ChatOpenAI.seed: int | None = None` — > """Seed for generation""" ([chat_models/base.py @ langchain==1.7.1](https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/partners/openai/langchain_openai/chat_models/base.py)). `temperature` etc. are plain fields. There is no `seed` on `BaseChatModel` — it is provider-specific (INFERRED from core source absence + partner field).
- Docs make no determinism promise for LangChain models; LangGraph's own replay doc disclaims it (quoted in B2: "may return different results"). UNVERIFIED for any LangChain statement guaranteeing seeded reproducibility — the framework does not claim one.
- LangGraph internals use the global RNG where relevant: `RetryPolicy.jitter` → `random.uniform` (quoted in A4). Tools get whatever the user code does; nothing injects a harness seed. Conclusion for FlakeDx (INFERRED): keep `FLAKEDX_SEED` as the injection seam; expect to also pin model `seed`/`temperature` through model kwargs (which the adapter can read back via `on_chat_model_start`'s `invocation_params`, so it can verify what actually ran).

### B4 — Precedents

(a) SDKs that capture LangChain runs via callbacks / instrumentation:

- **LangSmith** — `langchain_core.tracers.langchain.LangChainTracer` (shipped in langchain-core itself):
  > """Implementation of the `SharedTracer` that `POSTS` to the LangChain endpoint.""" ... `run_inline = True` ... `run.post()`
  ([tracers/langchain.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/langchain.py)); concept docs: "A *run* represents a single unit of work executed by an agent..." "If you are familiar with OpenTelemetry, you can think of a run as a span." ([docs.langchain.com/langsmith/observability-concepts](https://docs.langchain.com/langsmith/observability-concepts)).
- **Langfuse** — "Langfuse integrates with LangChain using **LangChain Callbacks** — the standard mechanism for hooking into the execution"; `from langfuse.langchain import CallbackHandler`; "It captures everything happening during an LLM interaction: inputs, outputs, tool usage, retries, latencies and costs" ([langfuse.com/docs/integrations/langchain/tracing](https://langfuse.com/docs/integrations/langchain/tracing)).
- **Arize Phoenix / OpenInference** — `openinference-instrumentation-langchain`; "The instrumentation hooks into `langchain-core`..." (mechanism quote in A8); Phoenix docs: "Trace every chain, agent, model call and tool call in your LangChain app" ([arize.com/docs](https://arize.com/docs/phoenix/integrations/agent-frameworks/langchain), [README](https://github.com/Arize-ai/openinference/blob/main/python/instrumentation/openinference-instrumentation-langchain/README.md)).
- **AgentOps** — `agentops.LangchainCallbackHandler`; "AgentOps automatically tracks your LangChain agents by integrating its callback handler."; "Initialize the handler with its constructor and pass it into the callbacks array from LangChain." ([docs.agentops.ai/v2/integrations/langchain](https://docs.agentops.ai/v2/integrations/langchain), [v1 usage page](https://docs.agentops.ai/v1/usage/langchain-callback-handler)).
- **Pydantic Logfire** — `from openinference.instrumentation.langchain import LangChainInstrumentor; LangChainInstrumentor().instrument()`; "Each chain, agent, and tool step as a span, with its duration and any exceptions"; "Model calls, with the conversation and the number of tokens used" ([pydantic.dev/docs/logfire/integrations/llms/langchain](https://pydantic.dev/docs/logfire/integrations/llms/langchain)).
- **MLflow** — `mlflow.langchain.autolog()`; "MlflowLangchainTracer is a callback handler that is injected into the langchain model inference process to log traces automatically. It starts a new span upon a set of actions of the chain such as on_chain_start, on_llm_start, and concludes it when the action is finished." ([mlflow.org langchain integration](https://mlflow.org/docs/latest/genai/tracing/observers/langchain/); doc source: [docs/docs/genai/tracing/integrations/listing/langchain.mdx @ master](https://github.com/mlflow/mlflow/blob/master/docs/docs/genai/tracing/integrations/listing/langchain.mdx)).

(b) Published tools that REPLAY LangGraph runs:

- **LangGraph itself** — checkpoint replay / time travel (quotes in B2). This is the mechanism FlakeDx's Stage 1a/1b would sit on top of.
- **LangSmith** — Playground replays captured runs ("Signed-in viewers can now run shared traces and dataset runs in the playground." — changelog Fixes section, Dec 7–14 2026) and the new CLI:
  > Use `langsmith replay` to re-run your app against the failed production traces behind an `investigate` finding before you ship a fix. Each case reports `fixed`, `still_failing`, `fails_differently`, `timed_out`, or `skipped`, and `--dry-run` lists the cases first.
  ([docs.langchain.com/langsmith/changelog](https://docs.langchain.com/langsmith/changelog), "November 30–December 7, 2026" → Engine.)
- Nothing found that replays a LangGraph run *step-wise* with per-tool re-execution from a restored environment state — the closest published thing is checkpoint replay (whole-step semantics) and LangSmith's whole-trace re-run. FlakeDx's Stage 2 probe (one recorded tool question re-executed ~20x from the restored pre-state) has no published equivalent. INFERRED from the pages above (LangSmith's replay is trace-level; LangGraph's replay is step-boundary-level).

### B5 — Serialization as a wire format

- `dumpd` / `dumps` ([load/dump.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/load/dump.py)):
  > def dumpd(obj: Any) -> Any:
  >     """Return a dict representation of an object. ... Dictionary that can be serialized to json using `json.dumps`."""
  > def dumps(obj: Any, *, pretty: bool = False, **kwargs: Any) -> str:
  Escaping model:
  > Plain dicts (user data) that contain an `'lc'` key are escaped by wrapping them: `{"__lc_escaped__": {...original...}}`. This prevents injection attacks where malicious data could trick the deserializer into instantiating arbitrary classes.
  Serializable objects serialize as `{"lc": 1, "type": ..., ...}` (the LC allowlist format, via `Serializable.to_json()`); unknown objects become `to_json_not_implemented(obj)` placeholders — relevant to B1's closure caveat.
- `loads` / `load` exist in `langchain_core.load.load` for the reverse direction ([load/load.py @ 1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/load/load.py)).
- `Run.to_json` / RunTree: the tracer `Run` is a pydantic `RunTree`; LangSmith ingests it via `run.post()` as JSON (payload shape = the fields listed in A2). For a FlakeDx wire format, `dumpd(message)` round-trips messages cleanly, and per-run `RunTree` dicts carry inputs/outputs/error/timing — but the *graph-level* step structure (node name, step number) must come from the capture layer (stream `tasks`/`updates` events or tracer `run_map`), not from `Run.to_json` alone. INFERRED.

## Open questions / could not verify

- `to_list` on the tracer/RunTree: not found in langchain-core 1.9.8 or langsmith 0.18.4 files read (`tracers/base.py`, `tracers/core.py`, `run_trees.py`). The 0.x-era `Run` dataclass had `child_runs` + `to_json`; 1.x RunTree keeps `child_runs` unserialized. If an SDK needs a flat run list, build it from `run_map` or callback event pairs. UNVERIFIED that any `to_list` symbol exists.
- `on_run_create` / `on_run_update` as public APIs: they exist only as private `_TracerCore._on_run_create` / `_on_run_update` (called from `_start_trace`/`_end_trace`). UNVERIFIED that a public hook with those names exists anywhere in 1.x.
- Exact `response_metadata` keys per provider (e.g. OpenAI `model_name`/`finish_reason`/`system_fingerprint`) — partner source not read exhaustively; only `output_version`/headers handling read. INFERRED.
- Whether `on_chat_model_start`'s `invocation_params` reliably includes bound tool schemas across providers. It includes model kwargs (`_get_invocation_params(stop=stop, **kwargs)`), and bound tools are kwargs — INFERRED, not asserted per provider.
- `"tools"` stream mode: present in the langgraph 1.3.6 source docstring and wired via `StreamToolCallHandler` (`stream_handlers.append(StreamToolCallHandler(stream.put, subgraphs))`), but the current docs streaming page does not list it. Its exact tuple shape (the handler's payload) was not read in detail — UNVERIFIED.
- MLflow docs website returned 403 to automated fetch; quotes taken from the docs source in the mlflow GitHub repo at `master` (accessed 2026-12-31). Version not pinned beyond that.
- The old 0.x callbacks concept page (which documented `run_inline`/`raise_error` behavior in prose) is retired (308 redirect); all A1 behavioral claims come from 1.x source instead.
- Whether `BaseCallbackManager.handle_event`'s async-coroutine-from-sync-path behavior (always-swallowed) is intentional/long-term: the source comment itself calls it "a pre-existing asymmetry" — quote included in A1; design capture handlers as sync methods with `run_inline=True` to avoid it.

## Sources

All accessed 2026-12-31. `★` = raw source read at a pinned tag; others = live docs pages.

LangChain / langchain-core (tag `langchain-core==1.9.8`, `langchain==1.7.1` in langchain-ai/langchain):

- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/callbacks/base.py — BaseCallbackHandler, all `on_*` signatures, `raise_error`, `run_inline` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/callbacks/manager.py — `handle_event`, `ahandle_event`, `CallbackManager.configure`, inheritable handlers (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/runnables/config.py — `RunnableConfig`, `var_child_runnable_config`, `ensure_config`, `patch_config`, `get_callback_manager_for_config` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/base.py — `BaseTracer`, `_persist_run`, `_start_trace`/`_end_trace` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/core.py — `_TracerCore`, `run_map`, `trace_id`/`dotted_order`, `_on_run_create`/`_on_run_update` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/schemas.py — `Run = RunTree` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/langchain.py — `LangChainTracer` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tracers/__init__.py — `__all__` incl. `ConsoleCallbackHandler` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/messages/ai.py — `AIMessage`, `UsageMetadata`, `ToolCall`/`InvalidToolCall` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/messages/tool.py — `ToolMessage.tool_call_id`, `status` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/messages/base.py — `BaseMessage`, `response_metadata`, `id` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/outputs/llm_result.py — `LLMResult` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/language_models/chat_models.py — `on_chat_model_start(... invocation_params=params ...)` dispatch (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tools/base.py — `BaseTool`, `_filter_injected_args`, `InjectedToolArg` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tools/structured.py — `StructuredTool` fields (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/load/dump.py — `dumpd`/`dumps` + escaping (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/load/load.py — `loads`/`load` (v1.9.8)
- ★ https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/langchain_v1/langchain/agents/factory.py — `create_agent` signature (v1.7.1)
- ★ https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/langchain_v1/langchain/agents/middleware/types.py — `AgentMiddleware` hooks, `ModelRequest` (v1.7.1)
- ★ https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/langchain_v1/langchain/tools/tool_node.py — backwards-compat shim → `langgraph.prebuilt.tool_node` (v1.7.1)
- ★ https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/partners/openai/langchain_openai/chat_models/base.py — `seed`, `include_response_headers`, `output_version` (langchain-openai at the langchain==1.7.1 tree)

LangGraph (tags `1.3.6`, `checkpoint==4.4.2` in langchain-ai/langgraph):

- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/main.py — `stream`/`astream` docstring (all stream modes incl. `tools`), `get_state`, `get_state_history`, `update_state`, `NodeBuilder.do(trace=True)` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_loop.py — `_emit`, `output_writes`, debug remap, interrupt emission (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_runner.py — task execution/reraise (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_algo.py — task config: `run_name=name`, `graph:step:{N}` child manager (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_io.py — `map_output_updates` (updates shape) (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/debug.py — `map_debug_tasks`, `map_debug_task_results`, `map_debug_checkpoint` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_retry.py — `run_with_retry` (RetryPolicy loop, jitter, no `on_retry`) (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/types.py — `StateSnapshot`, `PregelTask`, `Send`, `Command`, `RetryPolicy`, `interrupt` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/errors.py — `GraphRecursionError` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/config.py — `get_config`, `get_stream_writer` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/_internal/_runnable.py — `RunnableCallable.invoke` (trace=True → `on_chain_start`) (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/graph/state.py — `add_node` wrapping, `add_conditional_edges(trace=True)` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/graph/message.py — `add_messages`, `MessagesState` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/prebuilt/langgraph/prebuilt/tool_node.py — `ToolNode`, `handle_tool_errors`, `_inject_tool_args` (v1.3.6)
- ★ https://github.com/langchain-ai/langgraph/blob/checkpoint%3D%3D4.4.2/libs/checkpoint/langgraph/checkpoint/base/__init__.py — `Checkpoint`, `CheckpointMetadata`, `PendingWrite`, `CheckpointTuple` (v4.4.2)

LangSmith SDK (tag `v0.18.4` in langchain-ai/langsmith-python):

- ★ https://github.com/langchain-ai/langsmith-python/blob/v0.18.4/src/langsmith/run_trees.py — `RunTree` fields (v0.18.4)
- ★ https://github.com/langchain-ai/langsmith-python/blob/v0.18.4/src/langsmith/schemas.py — `RunBase` fields incl. `run_type` docstring (v0.18.4)

Docs (docs.langchain.com, current 1.x-era):

- https://docs.langchain.com/oss/python/langgraph/streaming — stream modes table, messages tuple, updates shape, subgraphs tuples, get_stream_writer
- https://docs.langchain.com/oss/python/langgraph/checkpointers — thread/checkpoint/StateSnapshot fields, pending writes, replay via checkpoint_id
- https://docs.langchain.com/oss/python/langgraph/time-travel — replay/fork semantics, "Replay re-executes nodes—..." quote
- https://docs.langchain.com/oss/python/langgraph/graph-api — add_edge/add_conditional_edges, Send, Command(resume=), RunnableLambda tracing note
- https://docs.langchain.com/langsmith/observability-concepts — run/trace definition, RunTree API
- https://docs.langchain.com/langsmith/changelog — `langsmith replay` CLI entry (Nov 30–Dec 7 2026, Engine); Playground replay notes (Dec 7–14 2026 fixes)
- https://reference.langchain.com/python/langchain_core/callbacks/ — reference index confirming `raise_error`/`run_inline`/`ignore_*` properties on `BaseCallbackHandler`

OpenTelemetry / vendors:

- https://opentelemetry.io/docs/specs/semconv/gen-ai/gen-ai-spans/ — redirect notice to the GenAI semconv repo
- ★ https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/invoke-agent.md — `gen_ai.invoke_agent.internal` (Development, @ main)
- ★ https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md — `gen_ai.execute_tool` span + attributes (Development, @ main)
- ★ https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md — client inference spans (Development, @ main)
- https://github.com/Arize-ai/openinference/blob/main/python/instrumentation/openinference-instrumentation-langchain/README.md — instrumentation mechanism (@ main)
- https://pypi.org/project/openinference-instrumentation-langchain/ — package name
- https://arize.com/docs/phoenix/integrations/agent-frameworks/langchain — Phoenix capture scope, LangChain 1.0 support
- https://langfuse.com/docs/integrations/langchain/tracing — Langfuse CallbackHandler
- https://docs.agentops.ai/v2/integrations/langchain and https://docs.agentops.ai/v1/usage/langchain-callback-handler — AgentOps handler
- https://pydantic.dev/docs/logfire/integrations/llms/langchain — Logfire LangChainInstrumentor
- https://mlflow.org/docs/latest/genai/tracing/observers/langchain/ (403 to fetch; content via https://github.com/mlflow/mlflow/blob/master/docs/docs/genai/tracing/integrations/listing/langchain.mdx @ master) — `mlflow.langchain.autolog`, `MlflowLangchainTracer`

PyPI (version pinning): https://pypi.org/pypi/langchain/json (1.7.1), https://pypi.org/pypi/langchain-core/json (1.9.8), https://pypi.org/pypi/langgraph/json (1.3.6), https://pypi.org/pypi/langsmith/json (0.18.4)

---

# Second pass: verification, the FlakeDx side, and a recommendation

Added 2026-12-31 after Part A/B. Everything in this half was read directly from the pinned
source or from this repository; a line that says INFERRED is a conclusion, not a quotation.

## Verification of Part A/B

Each claim below was re-read from the raw file at the pinned tag, not taken from the first
pass. All of them hold.

| Claim | Where it was confirmed | Status |
|---|---|---|
| Tags resolve, and PyPI's latest versions are langchain 1.7.1, langchain-core 1.9.8, langgraph 1.3.6, langgraph-checkpoint 4.4.2, langsmith 0.18.4 | `pypi.org/pypi/<pkg>/json`, `.info.version` | VERIFIED |
| `BaseCallbackHandler` exists with `raise_error: bool = False` and `run_inline: bool = False` | [`callbacks/base.py` @1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/callbacks/base.py) lines 498, 508, 511 | VERIFIED |
| `on_chat_model_start(serialized, messages, *, run_id, parent_run_id=None, tags, metadata, **kwargs)`; `on_tool_start(serialized, input_str, *, run_id, parent_run_id=None, ...)` | same file, lines 313–322 and 411–417 | VERIFIED |
| `modify_model_request` does not exist in 1.7.1; the hooks are `before_agent`, `before_model`, `after_model`, `after_agent`, `wrap_model_call`, `wrap_tool_call` (each with an `a` twin) | [`agents/middleware/types.py` @1.7.1](https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/langchain_v1/langchain/agents/middleware/types.py): 0 occurrences of the old name; hook definitions at lines 439–682 | VERIFIED |
| `wrap_tool_call(self, request: ToolCallRequest, handler: Callable[[ToolCallRequest], ToolMessage | Command]) -> ToolMessage | Command` | same file, lines 682–685 | VERIFIED |
| `ToolCallRequest` carries `tool_call: ToolCall`, `tool: BaseTool | None`, `state: Any`, `runtime: ToolRuntime` | [`prebuilt/tool_node.py` @1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/prebuilt/langgraph/prebuilt/tool_node.py) lines 147–163 | VERIFIED |
| A tool's own failure becomes a `ToolMessage(..., status="error")`; other exceptions are re-raised by the default handler | same file: `_default_handle_tool_errors` lines 405–413, `status="error"` at 1062, 1121, 1222, 1289, 1345 | VERIFIED |
| Injected arguments are stripped from a plain `tool.invoke()` | [`tools/base.py` @1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/tools/base.py) `_filter_injected_args`, lines 936–948 | VERIFIED |
| Every node task runs under `run_name=<node name>` and a child callback manager tagged `graph:step:{N}`; the node wrapper calls `on_chain_start` and `on_chain_error` | [`pregel/_algo.py` @1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/_algo.py) lines 713–717 and 899–901; [`_internal/_runnable.py` @1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/_internal/_runnable.py) lines 452, 471 | VERIFIED |
| `stream` and `astream` both document `values, updates, custom, messages, checkpoints, tasks, debug, tools` | [`pregel/main.py` @1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/main.py) lines 2833–2843 (`stream`) and 3251–3260 (`astream`) | VERIFIED |
| `"tasks"` start payload `{id, name, input, triggers}` and finish payload `{id, name, error, result, interrupts}` | [`pregel/debug.py` @1.3.6](https://github.com/langchain-ai/langgraph/blob/1.3.6/libs/langgraph/langgraph/pregel/debug.py) lines 52–54 and 120–125 | VERIFIED |
| "Replay re-executes nodes—it doesn't just read from cache." | [time-travel docs](https://docs.langchain.com/oss/python/langgraph/time-travel) | VERIFIED |

### Added by this pass: parallel tool calls are the default, not an edge case

The first pass recorded `asyncio.gather` only in passing. It decides the scope of an adapter,
so the evidence is set out here.

> - Parallel execution of multiple tool calls for efficiency

`tool_node.py` @1.3.6, module docstring, line 10.

> The Send API is used in create_agent to distribute tool calls in parallel

same file, line 315.

> Build one `Send` to the tools node per tool call that still has to run.
> … Each pending call runs as its own task.
> … A `Send` per pending tool call, in the order the model emitted them.

[`agents/factory.py` @1.7.1](https://github.com/langchain-ai/langchain/blob/langchain%3D%3D1.7.1/libs/langchain_v1/langchain/agents/factory.py) lines 2111–2138; the `Send("tools", [tool_call])` is at line 2134.

> LangGraph runs graphs with message passing, in the style of Google's Pregel system. Execution advances in discrete **super-steps**:
> Nodes that run in parallel share one super-step.

[graph-api docs](https://docs.langchain.com/oss/python/langgraph/graph-api), "Super-steps".

> After an interrupt or retry, the affected node runs again from the start of its function. Side effects before the pause run again.

same page, under fault tolerance.

Two consequences (INFERRED from the four quotations above):

1. When a model asks for two or more tools in one response, `create_agent` runs them as
   concurrent tasks. Their start and end times interleave, so there is no single order in
   which they "happened", and no pre-state that belongs to each one alone.
2. A retried node repeats its side effects. The same tool call can execute twice in one Run.

### Small facts from this pass

- `astream`'s docstring lists the same eight modes as `stream`'s; the first pass quoted only one.
- langchain-core ships `GenericFakeChatModel(BaseChatModel)` ([`language_models/fake_chat_models.py` @1.9.8](https://github.com/langchain-ai/langchain/blob/langchain-core%3D%3D1.9.8/libs/core/langchain_core/language_models/fake_chat_models.py), line 229), so an adapter's end-to-end test can run with no network. Whether it can be scripted to emit `AIMessage(tool_calls=...)` was not checked here; the first spike must.
- Not re-read in this pass, taken from the first: `RetryPolicy` jitter drawing from `random.uniform` (`pregel/_retry.py` @1.3.6), the `run_inline` ordering rule (`callbacks/manager.py` @1.9.8), and the vendor one-liners in B4.

## Part C: what FlakeDx's code requires of an adapter

Read from the working tree at `main` (7e58191). Line numbers are of the non-test source.

| # | Constraint | Where | What it means for an adapter |
|---|---|---|---|
| C1 | One runner writes every Tape: it creates the sandbox, opens the Tape, takes the first snapshot, runs the loop, takes the last snapshot, runs the Verifier, closes the Tape | `src/agent/run.ts:92-267`; called from Stage 0 at `src/diagnose/index.ts:310` | An external Agent needs a second way to drive the middle of `runSample`. Everything around the loop stays as it is. |
| C2 | An opaque tool call is recorded as `action`, snapshot, invoke, snapshot, `observation`, all with one `toolCallId`. Opaque means "not in the manifest's `workspaceTools`" | `src/agent/loop.ts:100-117`; `run.ts:159,173` | The recording must bracket every opaque call with two workspace snapshots, one call at a time. |
| C3 | The reader throws unless that bracket is exact: an Observation for another open call, or fewer than two snapshots | `src/experiments/probe.ts:489-502` | A Tape with overlapping calls does not degrade, it aborts Stage 2. |
| C4 | A Step starts at each `model_response`. Its data is `{decision: {text, actions: [{id, name, args}], malformed}, raw, stopReason, usage: {inputTokens, outputTokens}}`; `model_request` carries `{messages, tools}` | `src/tape/index.ts:225-231, 511-530`; `src/agent/loop.ts:66, 71-79` | The exact shapes an SDK's events must be turned into. |
| C5 | A malformed decision is recorded as error Observations and executes nothing | `src/agent/decision.ts:30-62, 122-139`; `loop.ts:85-93` | `invalid_tool_calls` and unknown tools map onto this row. |
| C6 | Replay rebuilds the tool set from the manifest and throws on a tool it does not declare | `src/experiments/replays.ts:187-212`; `probe.ts:616-627` | Only tools FlakeDx can invoke itself are replayable or probeable. |
| C7 | The tool kinds are workspace tools, zero-argument named commands, and in-process `.mts` task tools | `src/tools/create.ts:76-97` | A Python tool is none of them. A new kind is required, and the `Tool` interface it must satisfy is three members: `declaration`, `retryable?`, `invoke(args)` (`create.ts:24-33`). |
| C8 | Tool and command names must match `^[a-z][a-z0-9_]{0,39}$` | `src/tools/task-tools.ts:13`; `src/task/manifest.ts:21` | LangChain tool names are Python identifiers with no such rule. They must be mapped, and collisions handled. |
| C9 | A Probe restores its pre-state from bytes still held in kept sandboxes at `<sampleDir>/fdx/<sampleId>` | `probe.ts:407, 566-584` | Each Run's sandbox must be kept and left where the runner put it. |
| C10 | The Verifier is FlakeDx's, run on the sandbox after the Agent is done | `run.ts:153, 226-245` | Stages 0 and 1a need nothing from the Agent but a finished workspace. |
| C11 | The Agent's identity is the constant `'a2'` in three places: on every Tape, in the resume refusal, and in the report caveat | `src/agent/profile.ts:12`; `run.ts:137`; `src/diagnose/index.ts:134-140, 231-236`; `src/diagnose/procedure.ts:223` | All three must learn "the Agent under diagnosis" from the Diagnosis instead. |
| C12 | The manifest is validated strictly: an unknown field is a `ConfigurationError`; `schemaVersion` is 1 | `src/task/manifest.ts:118-120, 367-372` | Declaring an external Agent or its tools is a change to contracts section 5 and to every Task's content hash. |
| C13 | The `note` event kind is declared and never written; every reader filters by kind and skips the rest | `src/tape/index.ts:45, 382`; filters in `src/diagnose/state.ts:114-183`, `assemble.ts:357-371`, `src/experiments/reverify.ts:189` | Graph node names and state deltas can ride `note` events with no schema change, and land inside the current Step (`deriveSteps`). |
| C14 | The budget is checked before every Model call, in FlakeDx's process | `loop.ts:58`; `diagnose/index.ts:316` | "Budget exhausted before a Model call" (contracts section 12) holds only if FlakeDx can refuse a call before it is sent. |
| C15 | Child seeds are drawn from one stream forked under a fixed label; a task tool's from a stream under its own name; the Verifier's from its own label | `create.ts:74, 91`; `run.ts:228` | A new tool kind built on the same interface gets the same seeding discipline in Runs, replays and Probes without new code. |
| C16 | A child gets only an allowlist of OS variables plus `FLAKEDX_SEED`, `FLAKEDX_CLOCK_OFFSET_MS`, `FLAKEDX_WORKSPACE`, `FLAKEDX_TASK_DIR`; its stdin is closed and no model-supplied text goes on its argv | `src/tools/child-env.ts:26-29`; contracts sections 7 and 12 | (a) A tool's arguments, which are model-supplied, must reach a child tool through a file, not argv. (b) An Agent that calls its own model needs the provider key, which this contract exists to keep out of children. |
| C17 | Canonical JSON prints scalars with JavaScript's `JSON.stringify` | `src/core/canonical-json.ts:53` | Python's `json.dumps` formats floats and exponents differently. A Python Tape writer would have to match it byte for byte, or every hash diverges. |
| C18 | The plan rules this out today: third-party harnesses and "claiming results for any Agent other than FlakeDx's reference Agent" are Out of Scope, and ADR-0002 says "There is no proxy in v1; an importer for externally recorded transcripts is a possible later addition" | `spec.md:309-316`; `docs/adr/0002-…md` line 9; "transcript importer" is a Tier 4 item (`spec.md:331`) | This is a change to an ADR and to the spec, not only to code. |

## Part D: mapping a LangChain run onto a Tape

| FlakeDx concept | LangChain / LangGraph source | Caveat |
|---|---|---|
| `model_request` | `on_chat_model_start(serialized, messages, invocation_params=…)` | `messages` are the messages the model was given, which for a non-ReAct graph is only part of the graph's state. |
| `model_response` | `on_llm_end(response)`: `response.generations[0][0].message` is the `AIMessage`; `content` is `decision.text`, `tool_calls` are `decision.actions`, `invalid_tool_calls` feed `decision.malformed`, `usage_metadata.input_tokens`/`output_tokens` are `usage` | `stopReason` has no exact equivalent: `response_metadata.finish_reason` is provider-specific (INFERRED). `raw` can be the serialized `AIMessage`, not the provider's own message; nothing resends it. |
| `action` | `on_tool_start(…, inputs=…)`, or `ToolCallRequest.tool_call` in `wrap_tool_call` | The name must be mapped to C8's pattern. |
| `observation` | `on_tool_end(output)`, or the `ToolMessage` a `wrap_tool_call` handler returns; `isError` is `status == "error"` | Tools that swallow their own exceptions and return a string look like successes. That is the Agent's behaviour and is recorded as what happened. |
| `snapshot` | No equivalent anywhere in LangChain | The adapter must take them. |
| Graph node execution | `on_chain_start`/`on_chain_error` on the run named after the node; or `stream_mode="tasks"` start and finish payloads | Recorded as `note` events (C13). |
| State transitions | `stream_mode="updates"` (node to partial state); `stream_mode="checkpoints"` ("in the same format as returned by `get_state()`") | Recorded as `note` events. No stage of the procedure reads them today; they are evidence for the reader, not an input to a verdict. |
| Intermediate failure | `on_tool_error`, `on_chain_error`, `on_llm_error`; `PregelTask.error`; the exception out of `stream()`; `GraphRecursionError` | A tool failure is an error Observation. A failure that ends the Run has no row in the error taxonomy yet (decision D2 below). |

### Where the two models do not fit

These are the honest limits. Each one is a scope statement an adapter must make out loud.

- **M1, a Step is not a node.** A Step is one Model decision. A node may make no model call, one, or several, and one super-step may run several nodes at once. The workable rule: one `model_response` per model call, and a Step is whatever happened between two of them. Parallel model calls have no single order and stay out of scope, as the spec already says.
- **M2, parallel tool calls.** With two or more tool calls in one response, `create_agent` runs them concurrently (Part "Added by this pass"). FlakeDx's reader requires one open call at a time (C3). The adapter can serialise them, which changes the Agent's timing, and timing is a Factor FlakeDx measures; or it can refuse. The recommendation is to refuse for Stages 1b and 2, mark the Run, and say so, rather than reorder quietly.
- **M3, the question is not always the arguments.** A Request key is the tool and its arguments plus the workspace state (CONTEXT.md; `probe.ts:70-81`). A tool that reads graph state through `InjectedState`, or an API, leaves the workspace unchanged: its key ignores everything that actually varied. Steering evidence for such tools is weaker than for the reference Agent, and the verdict must carry that caveat.
- **M4, there is a third source of variation.** FlakeDx's two Factors are the Model and the Environment. An external Agent's own code sits between them: routing, reducers, middleware, retries. It is usually deterministic, but it can draw from `random` (`RetryPolicy` jitter does), the clock, or `PYTHONHASHSEED`. Variance it causes is attributed to "Model" today. Either the caveat says so or the adapter seeds what it can; it cannot rewrite the Agent.
- **M5, retries happen.** The reference Agent never retries (ADR-0002). An external one may, and a retried node repeats its side effects. Each execution is its own Action on the Tape, and the diagnosis reads them as they happened.
- **M6, the Agent profile is observed, not fixed.** For the reference Agent the profile is a constant FlakeDx controls. For an external Agent the SDK can only record what ran: package versions, the graph's shape, the sampling parameters seen in `invocation_params`. `agentProfileVersion` becomes a fingerprint of that.
- **M7, the key has to reach the model.** In the reference Agent the provider key stays in FlakeDx's process and never reaches a child (user story 12). An external Agent calls its own model, so either its child receives the key, or the model call is routed back through FlakeDx. This is decision D3.
- **M8, the a2 lesson may recur.** Profile a2 exists because gpt-oss-20b on Groq refused a second turn when the provider's reasoning was resent (contracts section 10). A LangChain `AIMessage` is resent whole by default. An adapter on that model may meet the same refusal, and it will be the Agent's behaviour to record, not FlakeDx's to repair (INFERRED).

## Part E: recommended architecture

Three shapes were compared. One is recommended.

### Shape 1: the Python SDK writes Tapes

A Python port of the Tape writer, canonical JSON, snapshot digests and redaction. Works with
any harness that already runs the Agent.

Against it: C17 makes every hash depend on reproducing JavaScript number formatting; the
Verifier event and `sample_finished` are FlakeDx's, so a Tape is unfinished until imported
and re-chained; and the budget (C14), Void replacement and resume checks are bypassed. There
would be two implementations of the project's central artefact.

### Shape 2 (recommended): FlakeDx drives the Agent, the SDK reports, FlakeDx writes the Tape

```
 flakedx diagnose <task-dir>
 └─ runSample  (unchanged around the loop: sandbox, Tape, snapshots, Verifier, finish)
     └─ agent driver ──spawn with FLAKEDX_WORKSPACE, FLAKEDX_SEED, FLAKEDX_EVENTS ──▶ python -m myagent
          │                                                                      └─ flakedx_sdk (in-process)
          │  model_request / model_response  ◀──────────────────────────────────── on_chat_model_start / on_llm_end
          │  tool_call {name, args}           ◀──────────────────────────────────── wrap_tool_call
          │  tool_result {text, isError}      ──────────────────────────────────▶  executed by FlakeDx
          │  note {node, state}               ◀──────────────────────────────────── on_chain_* / stream "tasks","updates"
          └─ tape.append(...)  — the same calls loop.ts makes today
```

What changes, and nothing else:

1. **A driver seam in `agent`.** An `AgentDriver` with a profile version, a model identity, and a way to run. The reference loop becomes one driver with its behaviour untouched; the external driver spawns the Agent and relays protocol messages into the existing `tape.append` calls. Sandbox, Tape, snapshots, Verifier, Voids, k-collection, budget, lock and resume keep their code.
2. **An `agent` block in the Task manifest** (C12), naming the command, the profile fingerprint, and which tools are proxied.
3. **A new tool kind in `tools`**: a Python tool that FlakeDx invokes as `python -m flakedx_sdk.tool …`, arguments through a file named by the environment, the result as JSON on stdout (C16a). It implements the three-member `Tool` interface, so replays and Probes execute it through the code they already have, with the seeding of C15.
4. **Tools in two modes.** *Proxied* tools are executed by FlakeDx in Runs, replays and Probes alike: full diagnosis, by construction. *Observed* tools run in the Agent's process and are only recorded: needed for `InjectedState` and closure tools, and never replayable (C6). The Probe already has a channel for a key it cannot probe (`probe.ts:240-244`, and the `unprobed` classification), so this degrades to a stated gap instead of a wrong answer.
5. **The Agent's identity in three places** (C11) comes from the Diagnosis.
6. **The Python SDK**, `sdk/python/flakedx_sdk`, with no dependencies: a `BaseCallbackHandler` subclass with `run_inline = True`, a `create_agent` middleware, and a way to register tools. It imports nothing from LangChain to run.

Why this one: it keeps every invariant the project has built, which is that the apparatus
owns the Tape, every experiment is a measurement, and nothing is spent without being
counted, and it changes four bounded places to do it.

### Shape 3: import a wire log after the fact

The Tier 4 "transcript importer". The same wire format as Shape 2, written by the SDK and
converted to Tapes by FlakeDx afterwards. Useful where a harness the team does not control
runs the Agent. Limited to Stages 0 and 1a, with no budget or Void handling. Keep it as a
later addition on top of Shape 2, not instead of it.

### Which stages survive, per tool mode

| Stage | Needs | Every Agent | Observed tool on the path | Proxied tools only |
|---|---|---|---|---|
| 0 Reproduce | a driver and a Verifier (C1, C10) | yes | yes | yes |
| 1a Re-verify | the kept final workspace | yes | yes | yes |
| 1b Scripted replay | every recorded call re-invocable by FlakeDx (C6) | no | no: Stage 1b cannot run for that Run | yes |
| 2 Probe | the same, plus a restorable pre-state (C9) | no | the key is `unprobed` | yes |
| Steering evidence | Request keys that carry the workspace state (M3) | no | weaker, with a caveat | yes |

Today a Run with an undeclared tool makes Stage 1b throw (`replays.ts:207`). With observed
tools that must become a recorded outcome ("not replayable: tool X was observed only") that
the procedure reports, not a crash.

## Decisions for the project author

- **D1, the ADR.** ADR-0004 to amend ADR-0002: FlakeDx records an Agent it does not own,
  through a driver that still owns the Tape. With it: `spec.md` Out of Scope (C18), the
  threats-to-validity line "Results describe FlakeDx's reference Agent", and the `Agent
  profile` entry in `CONTEXT.md`.
- **D2, a new row in the error taxonomy.** "The Agent under diagnosis stopped by its own
  exception." It is not the apparatus, so not a Void; the closest precedent is the Step limit,
  where the Verifier runs on whatever workspace is left and the Run is marked incomplete.
- **D3, how the model is reached (M7).** Two options:
  - *Routed through FlakeDx*: the SDK hands the Agent an OpenAI-compatible model pointed at a
    local endpoint, and FlakeDx forwards the call through its existing `providers` module. The
    key stays in FlakeDx's process, and the limiter, the daily ledger, the budget, the
    `rate_limit_wait` and `transport_retry` events and the Void rows all apply unchanged.
    It requires the Agent's model to speak the OpenAI-compatible protocol.
  - *Passed through*: the Agent's child receives its provider key alone. Universal, and it
    gives up user story 12 for that one child and leaves rate limits and Voids to the SDK.
  The first is the better default for a project whose premise is that nothing is spent
    without being counted; the second is the documented fallback.
- **D4, where the SDK lives.** `sdk/python/` in this repository, with its own CI job. The Node
  package stays free of runtime dependencies; `src/toolchain.test.ts` guards that and needs
  no change.
- **D5, the event channel.** A named pipe on Windows and a Unix socket elsewhere, with its
  address in `FLAKEDX_EVENTS`. An inherited extra file descriptor is possible in principle and
  was not checked on Windows. Contracts section 7 needs the amendment either way.
- **D6, tool names.** The mapping to C8's pattern, what happens on a collision, and whether
  the Tape records both names.
- **D7, parallel calls (M1, M2).** Refuse and mark, or serialise and caveat. Refusal is
  recommended.
- **D8, scope of a first version.** LangGraph and `create_agent` agents only; no subgraph
  fan-out, no multi-agent, no parallel tool calls; Stages 1b and 2 for proxied tools only.

## A first tracer bullet, sized for one ticket

A spike, not a feature: the SDK's callback handler and the Node driver, on one existing
seeded Task re-expressed as a small LangGraph agent with `GenericFakeChatModel` as its model
and one proxied tool. It passes when `flakedx diagnose` on that Task reaches Stage 2 with no
network, its Tapes verify, a replay and a Probe execute through the proxied tool, and the
Attribution is the one the Task declares. Whatever in this note is wrong will show up there
first.

## Sources added by this pass

All read 2026-12-31.

- langchain `langchain==1.7.1`: `libs/langchain_v1/langchain/agents/factory.py` (lines 2108–2140, one `Send` per pending tool call); `libs/langchain_v1/langchain/agents/middleware/types.py` (hook definitions, lines 439–685).
- langchain-core `1.9.8`: `libs/core/langchain_core/callbacks/base.py` (lines 313–322, 411–417, 498–511); `libs/core/langchain_core/tools/base.py` (lines 936–948); `libs/core/langchain_core/language_models/fake_chat_models.py` (line 229).
- langgraph `1.3.6`: `libs/prebuilt/langgraph/prebuilt/tool_node.py` (lines 1–16, 147–163, 305–322, 405–413, 880–912); `libs/langgraph/langgraph/pregel/_algo.py` (lines 713–717, 899–901); `libs/langgraph/langgraph/_internal/_runnable.py` (lines 452, 471); `libs/langgraph/langgraph/pregel/main.py` (lines 2833–2843, 3251–3260); `libs/langgraph/langgraph/pregel/debug.py` (lines 52–54, 120–125).
- Docs: https://docs.langchain.com/oss/python/langgraph/graph-api ("Super-steps"; fault tolerance); https://docs.langchain.com/oss/python/langgraph/time-travel.
- This repository: the files named in Part C, at `main` (7e58191).

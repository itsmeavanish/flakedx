# An external Agent under FlakeDx

Three Tasks whose Agent is not FlakeDx's own. Each is diagnosed by the
ordinary command, with no Model key and no network:

```
node bin/flakedx.ts diagnose examples/external-agent/tasks/intermittent-tool --out runs/external-1
```

| Task | What is wrong with its Agent | What the Diagnosis says |
| --- | --- | --- |
| `intermittent-tool` | The Agent's `publish` tool fails now and then | Environment (direct), at the first call of `publish`: the same Actions passed when re-issued |
| `model-stochastic` | The tools are sound; the Agent's Model gets the sum wrong | Model: the Actions fail on their own, and nothing in the Environment was shown to differ |
| `volatile-steering` | The lookup answers wrongly now and then, and the Model trusts it | Environment (indirect), at the first call of `fetch_rate`: the Model was steered at Step 1 |

The Agent here is a script in Node (`scripted-agent.mjs`) that speaks
FlakeDx's protocol the way the Python SDK does and decides from the Sample's
seed. It stands in for a real one; nothing in FlakeDx knows it is a script.

## How an Agent is wired in

**1. The Task names it.** A `flakedx.task.json` with an `agent` block instead
of a `policy` (the whole shape is section 24.1 of
`.scratch/flakedx-v1/contracts.md`):

```json
"agent": {
  "kind": "external",
  "argv": ["node", "${FLAKEDX_TASK_DIR}/agent/scripted-agent.mjs", "order:intermittent"],
  "profile": "scripted-agent 0.1.0 (order:intermittent)",
  "timeoutMs": 600000,
  "toolRunner": { "argv": ["node", "${FLAKEDX_TASK_DIR}/agent/tool-runner.mjs", "intermittent"], "timeoutMs": 120000 },
  "tools": [
    { "name": "fetch_rate", "mode": "proxied", "description": "Look a shipping method's rate up" },
    { "name": "publish", "mode": "proxied", "description": "Publish the total to total.txt" }
  ]
}
```

`argv` is how the Agent is started. `profile` is the author's fingerprint of
the Agent, and a Diagnosis is of one fingerprint: a resume refuses a Tape
that records another. `${FLAKEDX_TASK_DIR}` stands for the Task's directory.

**2. The Agent reports as it runs.** FlakeDx starts the Agent as a child
process and gives it one more variable, `FLAKEDX_EVENTS`, the address of a
local channel (a named pipe on Windows, a Unix socket elsewhere). The Agent's
SDK sends one JSON object per line and waits for an answer where one is due:

```
Agent  -> {"type":"hello","sdk":"...","runtime":"...","entry":"..."}
FlakeDx <- {"type":"welcome","profile":"...","maxSteps":3,"tools":[{"name":"fetch_rate","original":"fetch_rate","mode":"proxied"}, ...]}
Agent  -> {"type":"model_request","id":"m1","messages":[...],"tools":[...],"params":{...}}
FlakeDx <- {"type":"permit","id":"m1"}          (or a refusal: the budget or the Step limit is reached)
Agent  -> {"type":"model_response","id":"m1","decision":{...},"raw":{...},"stopReason":"tool_calls","usage":{...}}
Agent  -> {"type":"tool_start","id":"t1","toolCallId":"call-1","name":"fetch_rate","args":{"method":"express"}}
FlakeDx <- {"type":"tool_result","id":"t1","text":"10","isError":false}     (a proxied tool: FlakeDx ran it)
Agent  -> {"type":"tool_start","id":"t2","toolCallId":"call-2","name":"read_notes","args":{}}
FlakeDx <- {"type":"proceed","id":"t2"}         (an observed tool: the Agent runs it, then sends tool_end)
Agent  -> {"type":"tool_end","id":"t2","text":"...","isError":false}
FlakeDx <- {"type":"ack","id":"t2"}
Agent  -> {"type":"done"}
```

Because every Model call is a request first, the budget and the Step limit
are FlakeDx's here too. Because FlakeDx writes the Tape from these messages,
an external Agent's Tape has the events a reference Agent's has, and every
later stage reads it the same way.

**3. A tool is proxied or observed.** A **proxied** tool is run by FlakeDx:
it starts `toolRunner.argv` with the tool's name, a file of arguments and a
file to write the result to. That is what lets a Scripted replay re-issue the
Run's Actions and a Probe ask the tool the same question again. An
**observed** tool is run by the Agent itself; FlakeDx records the call and
its answer and cannot run it again. Anything that reads or writes outside
the workspace, or that must not be run twice, is observed.

**4. What a replay is allowed to show.** A replay re-issues Actions and
nothing else. If the Agent changed the workspace with code of its own, or
called an observed tool, or called a tool the Task does not declare, the
replayed workspace would not be the Run's, and "the Actions fail on their
own" would be false. So such a Run is not replayed: it gets no Model
verdict, and its report says why (contracts 24.7).

## The files

- `sdk-client.mjs`: a small client of the protocol, the shape the Python SDK
  has.
- `scripted-agent.mjs`: the scripted Agent. `order:<policy>` runs the order
  Task under one of the three policies; any other argument is one behaviour
  the test suite drives the Driver with.
- `tool-runner.mjs`: the runner, with `fetch_rate`, `publish` and `echo`. Its
  policy argument decides which of them misbehaves, by the child's seed.
- `tasks/<name>/`: a Task. `ABOUT.md` says what is wrong with it;
  `agent/` holds its own copies of the three files above.

## Writing a Task for your own Agent

1. Make the Agent report over the channel. The Python SDK for LangGraph and
   LangChain Agents is the next piece of work (ticket 07 of
   `.scratch/flakedx-adapters/`); until it lands, `sdk-client.mjs` and
   contracts 24.3 are what a client is written from.
2. Write the `agent` block. Declare every tool the Agent may call, each
   `proxied` or `observed`. `profile` should change when the Agent does.
3. Make the Agent's decisions depend on `FLAKEDX_SEED` alone if the Task
   should be deterministic from its draw seed, as a Policy Model's do.
4. Give the workspace a Verifier, as for any Task.
5. Run `node bin/flakedx.ts diagnose <task directory> --out <directory>` and
   open `report.html` there.

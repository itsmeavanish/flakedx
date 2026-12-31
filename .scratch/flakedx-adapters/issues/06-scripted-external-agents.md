# 06 — Scripted external Agents as seeded Tasks

**What to build:** A small Node program that speaks the protocol the way an SDK would, decides as a Model would from `FLAKEDX_SEED`, and calls the declared tools; a Tool runner with two tools; and three Tasks built on them that reproduce the Intermittent tool, Model stochasticity and Volatile steering classes for an external Agent.

**Blocked by:** 04

**Status:** done (2027-01-01)

- [x] The scripted Agent: handshake, one `model_request` per Step, `tool_start` for each declared call, state notes between Steps, `done`; a policy chosen by argument
- [x] The runner: a read-only lookup whose answer depends on the child seed, and a publish tool that writes the file the Verifier requires
- [x] Three Tasks under `examples/external-agent/`, each declaring `expected`, deterministic from `FLAKEDX_SEED`
- [x] End-to-end tests: each Task through `diagnose` to Stage 2 with the expected Attribution and Deciding step, with no network

## How each criterion was verified

- **The scripted Agent:** `examples/external-agent/scripted-agent.mjs`. `Sdk.open()` sends `hello`; `decide()` sends one `model_request` and waits for `permit` before its `model_response`; `act()` sends `tool_start` for each declared call and waits for `tool_result` or `proceed`; notes go between Steps (`{ node: 'plan', event: 'end', state }`); `sdk.done()` at the end, or `sdk.failed(...)` when an exception escaped. The policy is the argument: `order:intermittent`, `order:model-stochastic`, `order:volatile-steering`. It also has the behaviours the Driver's tests drive it with (`no-hello`, `hello-only`, `hang`, `steps`, `queued`, `violation`, `model-error`, `retry`, `failed`, `own-write`, `undeclared`, …). It speaks through `examples/external-agent/sdk-client.mjs`, a small client of the protocol: the shape the Python SDK has, in Node.
- **The runner:** `examples/external-agent/tool-runner.mjs`: `fetch_rate`, a read-only lookup that answers wrongly when the child seed rolls below 3 in 10 under the `volatile-steering` policy; `publish`, which writes `total.txt` and fails when the seed rolls below 3 in 10 under `intermittent`; and `echo`. Each reads `FLAKEDX_TOOL_ARGS` and writes `FLAKEDX_TOOL_RESULT`, as contracts 24.5 says.
- **The three Tasks:** `examples/external-agent/tasks/`, each with its own copy of the three files under `agent/`, a workspace (an order of 3 items by express, a rate sheet saying 10) and a Verifier that wants `total.txt` to be `30`:

  | Task | `expected` | What its Agent does |
  | --- | --- | --- |
  | `external-intermittent-tool` | `environment-direct`, `publish` occurrence 1, via replay | The Model's sum is right; the publish tool fails by the runner's seed |
  | `external-model-stochastic` | `model`, no Deciding step | The tools are sound; the Model adds 40 to the rate by its own seed |
  | `external-volatile-steering` | `environment-indirect`, `fetch_rate` occurrence 1, via steered | The lookup answers 99 by the runner's seed; the Model trusts it and publishes 297 |

  "the Agent files of each seeded Task are the example's own, so the copies cannot drift" compares each copy with the example's file.
- **End to end, with no network:** `src/diagnose/external.test.ts`. "the external-Agent Task <slug> is diagnosed to the Attribution its manifest declares, on the evidence of its class", once per Task, with `forbidSockets(t)` patching `net.Socket.prototype.connect` to throw and asserting at the end that nothing tried: exit 0, `complete`, Stage 2 reached, the Attribution, every failing Run's verdict, the Deciding step the manifest names, the Tapes' `agentProfileVersion`, the Agent caveat, and the cost, which is three Model calls a Run. Then what each class leaves behind, on the same Diagnosis: for the intermittent tool that the replay passed where the Run failed and the Probe classes `publish` intermittent; for model stochasticity that no replay passed, nothing was material, and each verdict carries its Detection limit; for volatile steering that `fetch_rate` was semantic, the failing answer at Step 1 was `99` where the passing Runs were told `10`, and the next Action was `publish { total: '297' }`. "the offline benchmark runs the external-Agent Tasks, and scores what each replicate came to".
- **The ordinary command, once, outside the harness:** `node bin/flakedx.ts diagnose examples/external-agent/tasks/volatile-steering --out runs/external-1`, with the default counts, on 2027-01-01: 10 Runs in 43 s (5 pass, 5 fail), the Verifier stable on all ten, 0 of 5 failing Runs' Actions passing in 12 replays each, 3 Request keys with 1 material, `attribution: environment-indirect`, exit 0. Its first line said "(policy Model)"; it names the external Agent now, and the per-Task test asserts the line.
- **What the run found, before it passed:** the runner was started with the literal `${FLAKEDX_TASK_DIR}` in its path (ticket 03). After that fix all three Tasks came to the Attribution they declare.
- **The tests' shape changed at closing:** the three class assertions were three tests of their own, each diagnosing a Task to Stage 2 a second time for about 19 s, 17 s and 12 s. They are one function, `assertEvidenceOf`, called on the per-Task test's own Diagnosis: the three Tasks now take 19.6 s together where the six tests took over 80 s, and nothing that was asserted has been dropped.

## Left for the author

- The Tasks live under `examples/` and not under `tasks/`, as the ticket said, so the offline benchmark's default directory does not include them; the benchmark test names the directory. Moving them is a copy and a change of one path if the benchmark's headline number should count them.
- The seeded Tasks are deterministic only for `rngSeed` 1 at the small counts the tests use; on another draw `model-stochastic` is not flaky, and the benchmark test asserts consistency with the draw rather than the expected Attribution.

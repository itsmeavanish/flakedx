# 05 — Agent loop with the Model port and fake Models

**What to build:** A Task runs end to end with no network: the Agent consults a Model, executes the requested Actions one at a time, records everything on a Tape, stops on a final answer or the Step limit, runs the Verifier and records the Outcome. The loop is honest: it never hides what the Model did. Two fake Models implement the port so everything downstream can be tested offline.

**Blocked by:** 03 — Workspace tools, named commands and task tools; 04 — Tape

**Status:** done (branch `ticket/05-agent-loop-model-port-fake-models`)

- [x] A test Task driven by a Policy Model completes with a Verifier Outcome and a readable Tape
- [x] Actions execute one at a time in the order given, even when the Model requests several in one response
- [x] A malformed decision becomes an error Observation returned to the Model, is counted on the Tape, and counts as a Step
- [x] The Step limit stops the loop and the Verifier still runs
- [x] A Verifier timeout is a fail with reason `verifier_timeout`; a Verifier that cannot start aborts with a configuration error
- [x] A provider-specific `raw` field on an assistant message is stored untouched and present in the next request
- [x] The Agent profile `a1` (system prompt, Observation rendering, sampling) is a versioned constant, and its version and the draw seed are on the Tape
- [x] A Policy Model is created by its factory once per Sample; a Tape Model answers with a Tape's recorded responses by Step

**2026-12-24, implemented on `ticket/05-agent-loop-model-port-fake-models`.** All in `src/agent/`; `index.ts` is the only surface, and imports come from `core`, `task`, `sandbox`, `tools` and `tape` only. 42 tests in five files beside the code; the suite is 259 (217 on main), `npm test`, `npm run typecheck` and `npm run lint` all green on Windows. How each criterion was verified:

- **Tracer bullet** (`run.test.ts`): a throwaway Task under the OS temp directory — instruction, a three-file workspace, the named command `run_report` (`node report.mjs` prints the secret word), `verify.mjs` judging `secret.txt`, and a `policy.mts` whose factory scripts four Steps and parses the word out of the report's Observation — driven by `runSample` with no Model given. Outcome `pass`, four derived Steps, snapshots at start/end and around the one opaque call only, the profile version and the draw seed on `sample_started`, and the policy factory observed to run exactly once.
- **Order**: a scripted Model requests three Actions in one decision; the command is a probe that prints whether the first Action's file exists yet, so the ordering is proven causally, and the Tape's event sequence and the next request's tool messages carry the same order.
- **Malformed**: a scripted Model requests one valid and one unknown tool; the Step counts (a second `model_response` follows), no `action` event exists, both Actions are answered with error Observations, the valid one never executes, and the next request still carries what the Model actually asked for.
- **Step limit** (`maxSteps: 2`): the loop stops after two requests, `incomplete: true`, and the Verifier still judged the two Steps' workspace.
- **Verifier timeout** (`timeoutMs: 150`, a child that sleeps 30 s): `outcome: fail`, `reason: verifier_timeout` on the `verifier` event. **Cannot start** (a program nothing resolves): `ConfigurationError` (`class: 'configuration'`) before any `model_request`, and the Tape is left honestly unfinished at `sample_started`.
- **raw round-trip**: a scripted Model emits a nested provider object; it is back untouched in the Model's own next request, and on the Tape's `model_response` and the next `model_request` alike.
- **Determinism**: two Samples on one draw seed produce identical event kinds and identical `data` for every event except the identity (`sample_started`), the durations (`verifier`, `sample_finished`) — and the draw seed is drawn from the caller's rng in a pinned order (Sample id first, then the seed) when none is given, asserted by replaying the stream independently.
- **Secrets**: with `secrets: ['flax']` the Tape never contains the word and the Verifier still passes on the real workspace.

## The interface tickets 06 and 07 consume

`src/agent/index.ts` is the whole surface; `agent` imports only `core`, `task`, `sandbox`, `tools`, `tape` (and `node:*`).

```ts
// The run-Sample entry point — what ticket 07's Stage 0 calls once per Run,
// and what the offline benchmark calls per replicate:
runSample(options: RunSampleOptions): Promise<SampleResult>
// RunSampleOptions = {
//   task: LoadedTask;              // as loadTask answered it
//   model?: ModelPort;             // omitted => the Task's own policy is loaded
//   sampleDir: string;             // Tape here; sandbox kept at <sampleDir>/fdx/<sampleId>
//   services: Services;            // caller's clock/sleeper/rng; ids and the fresh
//                                  //   draw seed come from services.rng
//   kind?: SampleKind;             // 'run' by default
//   parent?: string | null;        // null by default
//   drawSeed?: number;             // integer in [0, 2^32); drawn from services.rng
//                                  //   (after the Sample id) when omitted
//   clockOffsetMs?: number;        // 0 by default; recorded and given to children
//   secrets?: readonly string[];   // redacted from the Tape
//   shouldStop?: () => boolean;    // budget hook, checked before every Model call
//   sandboxRoot?: string;          // sampleDir by default
// }
// SampleResult = {
//   sampleId: string; kind: SampleKind; drawSeed: number; sandbox: string;
//   outcome: 'pass' | 'fail' | null; void: string | null;   // exactly one set
//   incomplete: boolean;           // true when the Model never finished or the budget stopped it
//   stopped: 'final' | 'step-limit' | 'budget';
//   finalText: string | null;       // the final answer's text, when there was one
//   requests: number; tokens: number;   // tokens sums input and output
// }

// The port ticket 06 implements (contracts section 9, plus raw — see below):
ModelPort     { meta: ModelMeta; complete(request: ModelRequest): Promise<ModelResponse> }
ModelRequest  { messages: readonly Message[]; tools: readonly ToolDeclaration[] }
ModelResponse { decision: Decision; raw: unknown;
                usage: { inputTokens: number; outputTokens: number };
                stopReason: 'end' | 'tool_calls' | 'length' | 'content_filter' | 'unknown' }
Decision      { text: string | null; actions: Action[];
                malformed: { reason: string; detail: string } | null }
Action        { id: string; name: string; args: Record<string, unknown> }
Message       = system | user | assistant { content, actions, raw } | tool { toolCallId, name, content, isError }
ModelMeta     { provider: string; model: string; sampling: Sampling }
Sampling      { temperature: number | null; maxOutputTokens: number; reasoningEffort: 'low' | 'medium' | null }

// The profile every Tape records:
AGENT_PROFILE_VERSION = 'a1'
AGENT_PROFILE = { version, systemPrompt, sampling: { temperature: null, maxOutputTokens: 1024, reasoningEffort: 'low' } }
renderObservation(result: ToolResult): string   // a1: the tool's own text, verbatim

// Pure and unit-tested; the loop's whole conversation policy:
startMessages(instruction): Message[]
nextMessages(messages, response, observations): Message[]   // never mutates
classifyResponse(response, declarations): ResponsePlan
//   ResponsePlan = { kind: 'final', text } | { kind: 'execute', actions }
//                | { kind: 'unusable', reason, observations }

// The two fake Models:
loadPolicyModel(taskDir, manifest, ctx): Promise<ModelPort>
//   PolicyContext = { rng: Rng; clock: Clock; drawSeed: number }   // contracts section 19;
//   the rng is the Sample's stream forked under 'flakedx-policy'
tapeModel(events: readonly TapeEvent[], readBlob?: TapeBlobReader): ModelPort
//   answers the n-th recorded model_response for the n-th call; past the
//   recording is an ApparatusError naming the Step. readBlob (a TapeReadResult's
//   readBlob) resolves { blob, bytes } references back to content; without it
//   the reference replays as it sits in the event.

// Types re-exported for one-import consumers: Outcome, SampleKind (from tape),
// ToolDeclaration (from tools), Observation, ResponsePlan, PolicyContext,
// TapeBlobReader, RunSampleOptions, SampleResult.
```

A Verifier run inside `runSample` is: `planChild(manifest.verifier.argv, …)` after the sandbox exists but before the loop, then `launchChild({ services: <the Sample's draw-seeded services>, seeds: <fork 'flakedx-verifier-seeds'>, sandbox, taskDir, clockOffsetMs }, plan, manifest.verifier.timeoutMs)`.

## Comments — contract additions needed

Add to contracts section 23 as the as-built `agent` module, and to the sections named:

1. **`ModelResponse.raw` (section 9).** Section 9 puts `raw` on the assistant `Message` only, but the Agent can only store what the port hands it: `ModelResponse` now carries `raw: unknown`, the provider's own assistant message exactly as it arrived. The Agent stores it by reference on the assistant message and resends it in later requests. The Tape's `model_response` event records it too; the Tape writer's canonical serialization is the enforcement point — a Model that produces non-JSON `raw` is refused there, naming the path.
2. **Event payloads for the agent's events (section 13 names kinds, not payloads).** `model_request`: `{ messages, tools }` — the exact request. `model_response`: `{ decision, raw, stopReason, usage }`. `action`: `{ toolCallId, name, args }` — only Actions that were actually invoked get one; a malformed decision gets none. `observation`: `{ toolCallId: string | null, name: string | null, content, isError }`. `snapshot`: `{ digest, files }` — the whole `Snapshot` object. `verifier`: `{ observation, exitCode, timedOut, durationMs, outcome, reason }`, where `observation` is `childObservation`'s rendered text and `reason` is `'verifier_timeout'` or `null`. `sample_started` and `sample_finished` are ticket 04's shapes; `modelIdentity` is `"<provider>/<model>"`, or the policy's own meta.
3. **Malformed decisions (section 12's row, made concrete).** The loop classifies a decision unusable when the producer marked `malformed`, when `stopReason` is `length` or `content_filter`, when `stopReason` is `tool_calls` with no Actions, or when any Action names an unknown tool or arguments its declaration refuses. Nothing in an unusable decision executes — the well-formed Actions included; executing a subset would be filtering (ADR-0002). Every requested Action is answered with `not executed: <the decision's reason>`; a decision that requested none gets its reason as a **user message**, the only carrier a conversation without tool calls can take (a dangling tool message would make the next request invalid for real providers). The Step counts either way.
4. **The argument check is a JSON Schema subset.** Top-level `type: "object"`, `required`, `additionalProperties: false`, and the `string`/`number`/`integer`/`boolean` property types. A schema beyond the subset constrains nothing here — the tool's own `invoke` still guards its arguments, and its complaint is an error Observation, not a malformed decision.
5. **`length` stays the Agent's error Observation in this ticket.** Section 12's Void row (unparseable body, empty body, `length`) is ticket 06's to reclassify; until then the Model hears what went wrong, and `stopReason` is recorded on the Tape's `model_response` so ticket 06 can find and re-decide these.
6. **The Sample's streams.** The Sample id is drawn from the caller's rng first, then the draw seed (caller-given, else drawn from the same stream) — pinned order, so a repeated draw seed still gets a single-use sandbox id. The Environment's own stream is `createRng(drawSeed)`; `createTools` receives it, so the child-seed pool (ticket 03) is reproducible from the draw seed alone. The policy ctx's rng is that stream forked under `'flakedx-policy'`; the Verifier's child seeds come from a fork under `'flakedx-verifier-seeds'`, its own pool so replay verifier seeds never move with the number of Actions re-issued. What `manifest.drawSeed` contributes to a replicate's seed is tickets 07/15's decision; `runSample` only records what it ran on.
7. **Termination precedence.** The budget hook is checked before the Step limit at the top of every iteration: when the caller says stop, the Sample in flight is discarded (section 12) — a Void with reason `'budget'`, `incomplete: true`, and no Verifier — even if the Step limit would have stopped the loop at the same point.
8. **Verifier semantics (section 7).** The plan is resolved after the sandbox exists (relative programs resolve against it) but before the loop, so a Verifier that cannot start aborts the Sample before a single Model request is spent; a start failure at run time aborts the same way from `runChild`, and the Tape stays honestly unfinished (resume discards it). Exit 0 is a pass; a timeout is a fail with reason `verifier_timeout`; a child killed by a signal without timing out is a fail with no reason.
9. **Where the sandbox lives.** `<sampleDir>/fdx/<sampleId>`, kept: a Sample's directory holds the Tape, its blobs and the sandbox, per section 13. `sandboxRoot` overrides the root for hermetic tests.
10. **`isPlainObject` twins.** Now in `task`, `tools` and `agent` (once, shared through `src/agent/plain-object.ts`): lift into `core` alongside the two `byByteOrder` twins when the next cross-module need appears.

## Deviations

- None from the ticket's acceptance criteria. One briefing detail bent, with reason: an error a *whole* unusable decision produced (no Actions to answer) rides back as a **user** message, not a tool-role message — the protocol has no tool call to answer, and a synthetic tool message would make the next request invalid for exactly the real providers ticket 06 adds. Recorded as contract addition 3.
- Tapes of identical draw seeds still differ in `t`, `durationMs` and `sampleId`/hashes: the injected clock advances with every real child, and durations are real. The reproducible part — every decision, Action, Observation, snapshot digest and child seed — is asserted identical.

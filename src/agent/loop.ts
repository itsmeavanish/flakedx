import { ApparatusError, type JsonValue } from '../core/index.ts';
import type { TapeWriter } from '../tape/index.ts';
import type { Tool, ToolDeclaration } from '../tools/index.ts';
import { nextMessages, startMessages, type Observation } from './conversation.ts';
import { classifyResponse } from './decision.ts';
import type { ModelPort, ModelRequest } from './model.ts';
import { renderObservation } from './profile.ts';

/**
 * The Agent loop (ADR-0002): consult the Model with the history and the tool
 * declarations, execute the requested Actions strictly one at a time in the
 * order given, append the Observations, repeat. It never retries, repairs,
 * reorders or filters a Model decision; an unusable one is returned to the
 * Model as error Observations and executes nothing. Only the apparatus itself
 * (a tool that throws, a Tape that cannot be written) stops the loop by
 * escaping it.
 */

/** What the loop needs beyond its Model and its tools. */
export interface LoopDeps {
  readonly tape: TapeWriter;
  readonly model: ModelPort;
  /** The Sample's runnable tools; their declarations are what the Model sees. */
  readonly tools: readonly Tool[];
  readonly declarations: readonly ToolDeclaration[];
  /** Opaque tools, by the manifest's own kinds: their calls are snapshotted. */
  readonly isOpaque: (name: string) => boolean;
  readonly instruction: string;
  /** The Task's Step limit: the loop makes at most this many Model calls. */
  readonly maxSteps: number;
  /** The budget hook, checked before every Model call (ticket 06 wires it). */
  readonly shouldStop?: () => boolean;
  /** Takes and records one snapshot of the sandbox around opaque calls. */
  readonly snapshot: () => Promise<void>;
}

/** How the loop ended, and what it cost. */
export interface LoopResult {
  /** `final`: the Model answered without Actions. `step-limit`: maxSteps Model calls were made. `budget`: the caller's hook said stop. */
  readonly stopped: 'final' | 'step-limit' | 'budget';
  readonly finalText: string | null;
  readonly requests: number;
  readonly tokens: number;
}

/** Runs the loop for one Sample. Every event it earns is already on the Tape. */
export async function runLoop(deps: LoopDeps): Promise<LoopResult> {
  const toolByName = new Map(deps.tools.map((tool) => [tool.declaration.name, tool] as const));
  let messages = startMessages(deps.instruction);
  let requests = 0;
  let tokens = 0;
  let steps = 0;

  for (;;) {
    // The budget hook first: when the caller says stop, the Sample in flight
    // is discarded (contracts section 12), so no Verifier runs after it, even
    // if the Step limit would have stopped the loop here too.
    if (deps.shouldStop?.() === true) {
      return { stopped: 'budget', finalText: null, requests, tokens };
    }
    if (steps >= deps.maxSteps) {
      return { stopped: 'step-limit', finalText: null, requests, tokens };
    }

    const request: ModelRequest = { messages, tools: deps.declarations };
    await deps.tape.append('model_request', tapeData({ messages, tools: deps.declarations }));
    requests += 1;
    const response = await deps.model.complete(request);
    tokens += response.usage.inputTokens + response.usage.outputTokens;
    steps += 1;
    await deps.tape.append(
      'model_response',
      tapeData({
        decision: response.decision,
        raw: response.raw,
        stopReason: response.stopReason,
        usage: response.usage,
      }),
    );

    const plan = classifyResponse(response, deps.declarations);
    if (plan.kind === 'final') {
      return { stopped: 'final', finalText: plan.text, requests, tokens };
    }
    if (plan.kind === 'unusable') {
      // The Model's mistake, returned to the Model: one error Observation per
      // Action it requested, or the reason itself when it requested none.
      // Nothing executes, and the Step still counts.
      for (const observation of plan.observations) {
        await appendObservation(deps.tape, observation);
      }
      messages = nextMessages(messages, response, plan.observations);
      continue;
    }

    // One at a time, in the order the Model gave: the Tape's event sequence is
    // the record of it, and the next request carries the answers in order.
    const observations: Observation[] = [];
    for (const action of plan.actions) {
      await deps.tape.append('action', tapeData({ toolCallId: action.id, name: action.name, args: action.args }));
      if (deps.isOpaque(action.name)) await deps.snapshot();
      const tool = toolByName.get(action.name);
      if (tool === undefined) {
        // classifyResponse ran against the same declarations, so this is an
        // apparatus bug, not a Model mistake; it must not pass silently.
        throw new ApparatusError(`no tool named "${action.name}", though its decision validated`);
      }
      const result = await tool.invoke(action.args);
      if (deps.isOpaque(action.name)) await deps.snapshot();
      const observation: Observation = {
        toolCallId: action.id,
        name: action.name,
        content: renderObservation(result),
        isError: result.isError,
      };
      await appendObservation(deps.tape, observation);
      observations.push(observation);
    }
    messages = nextMessages(messages, response, observations);
  }
}

/** One Observation on the Tape, in the same shape it goes back to the Model. */
async function appendObservation(tape: TapeWriter, observation: Observation): Promise<void> {
  await tape.append(
    'observation',
    tapeData({
      toolCallId: observation.toolCallId,
      name: observation.name,
      content: observation.content,
      isError: observation.isError,
    }),
  );
}

/**
 * The shapes here are JSON by construction, and the Tape's own canonical
 * serialization is the enforcement point: a Model that smuggles a non-JSON
 * `raw` or argument in is refused there, naming the path.
 */
function tapeData(value: unknown): JsonValue {
  return value as JsonValue;
}

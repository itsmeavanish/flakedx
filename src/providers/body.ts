import { isPlainObject, type JsonValue } from '../core/index.ts';
import { NOT_RESENT, type Message, type Sampling, type ToolDeclaration } from '../agent/index.ts';

/**
 * The request body builder, pure (contracts section 11): the exact JSON one
 * OpenAI-compatible `POST /chat/completions` carries. Non-streaming, tools
 * declared as functions, `tool_choice: "auto"` when there are any. The
 * provider's own assistant message is resent through its `raw`, extra fields
 * included, because a follow-up without them is what real providers reject
 * (contracts section 9) — all but its reasoning, which the profile leaves out.
 * The fields left out are a parameter only so one caller can ask for what
 * profile a1 sent: `scripts/turn2-rejection.ts`, whose arm A must keep
 * reproducing it. Everything else gets the profile's list.
 */

/** A JSON object: the wire body's shape, indexable and serialisable as is. */
export type JsonObject = { [key: string]: JsonValue };

/** Builds the request body for one chat completion. */
export function buildRequestBody(
  messages: readonly Message[],
  tools: readonly ToolDeclaration[],
  sampling: Sampling,
  model: string,
  notResent: readonly string[] = NOT_RESENT,
): JsonObject {
  const body: JsonObject = {
    model,
    messages: messages.map((message) => wireMessage(message, notResent)),
  };
  if (tools.length > 0) {
    body['tools'] = tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    body['tool_choice'] = 'auto';
  }
  if (sampling.temperature !== null) body['temperature'] = sampling.temperature;
  body['max_tokens'] = sampling.maxOutputTokens;
  if (sampling.reasoningEffort !== null) body['reasoning_effort'] = sampling.reasoningEffort;
  return body;
}

/** One Message in the provider's own wire shape. */
function wireMessage(message: Message, notResent: readonly string[]): JsonObject {
  switch (message.role) {
    case 'system':
      return { role: 'system', content: message.content };
    case 'user':
      return { role: 'user', content: message.content };
    case 'assistant':
      return wireAssistant(message, notResent);
    case 'tool':
      // The `name` rides along: OpenAI-compatible servers accept it, and it is
      // part of what the Agent recorded.
      return {
        role: 'tool',
        tool_call_id: message.toolCallId,
        name: message.name,
        content: message.content,
      };
  }
}

/**
 * The assistant message: the provider's own `raw` verbatim when it is an
 * object — its `tool_calls` and every extra field exactly as they arrived —
 * with only `role` and `content` asserted from our record. Without a usable
 * `raw`, the message is rebuilt from the stored Actions.
 */
function wireAssistant(
  message: Extract<Message, { role: 'assistant' }>,
  notResent: readonly string[],
): JsonObject {
  if (isPlainObject(message.raw)) {
    // `raw` arrived as JSON off the wire (contracts section 9); the Tape's own
    // canonical serialization is where a Model that smuggles non-JSON in is
    // refused, so the cast here carries no new risk.
    const out: JsonObject = { ...message.raw } as JsonObject;
    // These two the Agent owns; a raw that disagreed with them would be a
    // parser bug, and the resent message must never disagree with the Tape.
    out['role'] = 'assistant';
    out['content'] = message.content;
    // The Model's reasoning is kept on the Tape and never resent: profile a2
    // (see `NOT_RESENT` for the experiment that decided it).
    for (const key of notResent) delete out[key];
    if (!('tool_calls' in out) && message.actions.length > 0) {
      out['tool_calls'] = wireToolCalls(message.actions);
    }
    return out;
  }
  const out: JsonObject = {
    role: 'assistant',
    content: message.content,
  };
  if (message.actions.length > 0) out['tool_calls'] = wireToolCalls(message.actions);
  return out;
}

/** Tool calls rebuilt from stored Actions, for Models that sent no usable raw. */
function wireToolCalls(
  actions: readonly { id: string; name: string; args: Record<string, unknown> }[],
): JsonValue {
  return actions.map((action) => ({
    id: action.id,
    type: 'function',
    function: {
      name: action.name,
      arguments: JSON.stringify(action.args),
    },
  }));
}

/**
 * The token estimate the limiter charges before a call (contracts section 11):
 * the body's characters divided by four, plus the maximum output the sampling
 * allows. Rounded up, so the estimate never understates a request.
 */
export function estimateRequestTokens(bodyText: string, maxOutputTokens: number): number {
  return Math.ceil(bodyText.length / 4) + maxOutputTokens;
}

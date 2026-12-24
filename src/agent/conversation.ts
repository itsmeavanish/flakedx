import { AGENT_PROFILE } from './profile.ts';
import type { Message, ModelResponse } from './model.ts';

/**
 * Conversation building, pure: everything here is a function of its inputs,
 * so the exact history a Model saw is unit-testable without running anything.
 */

/**
 * What one Action produced, ready to go back to the Model. `toolCallId` is
 * `null` when the decision had no Action to answer — the error a whole
 * unusable decision produced — in which case the Model hears it as a user
 * message, the only carrier a conversation without tool calls can take.
 */
export interface Observation {
  readonly toolCallId: string | null;
  readonly name: string | null;
  readonly content: string;
  readonly isError: boolean;
}

/** The conversation's opening: the profile's system prompt, then the Task. */
export function startMessages(instruction: string): Message[] {
  return [
    { role: 'system', content: AGENT_PROFILE.systemPrompt },
    { role: 'user', content: instruction },
  ];
}

/**
 * The next request's messages: the assistant message the response earned —
 * its decision and its provider `raw`, stored untouched — followed by the
 * Observations that answer its Actions, in the order they happened. Pure:
 * the input array is never mutated.
 */
export function nextMessages(
  messages: readonly Message[],
  response: ModelResponse,
  observations: readonly Observation[],
): Message[] {
  const out: Message[] = [...messages];
  const { decision } = response;
  out.push({
    role: 'assistant',
    content: decision.text,
    actions: [...decision.actions],
    raw: response.raw,
  });
  for (const observation of observations) {
    if (observation.toolCallId === null) {
      out.push({ role: 'user', content: observation.content });
    } else {
      out.push({
        role: 'tool',
        toolCallId: observation.toolCallId,
        name: observation.name ?? '',
        content: observation.content,
        isError: observation.isError,
      });
    }
  }
  return out;
}

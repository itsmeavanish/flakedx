import type { Sampling } from './model.ts';
import type { ToolResult } from '../tools/index.ts';

/**
 * The Agent profile of contracts section 10: the fixed part of the Agent's
 * behaviour — its system prompt, the way Observations are shown to the Model,
 * and its sampling settings. It is a versioned constant; every Tape records
 * which version produced it, and a change to anything here is a new version.
 */

/** The profile version every `sample_started` event records. */
export const AGENT_PROFILE_VERSION = 'a2';

/**
 * Provider fields of an assistant message that are never resent in a later
 * request: the Model's reasoning, under the two names providers give it.
 *
 * Profile a1 resent the provider's assistant message whole, `reasoning`
 * included, and on Groq's gpt-oss-20b that made the Model's next tool call
 * fail: the provider refused 5 of 9 second-turn generations, each with a
 * harmony channel marker inside the tool name (`read_file<|channel|>commentary`),
 * against 0 of 9 for the same request without the field
 * (`scripts/turn2-rejection.ts`, 2026-12-25). The reasoning is the Model's
 * scratchpad for the turn it was made in; a history that carries it is not
 * the history the Model was trained to continue. Profile a2 leaves it out.
 */
export const NOT_RESENT = ['reasoning', 'reasoning_content'] as const;

/** The fixed system prompt of profiles a1 and a2 (contracts section 10, verbatim). */
export const SYSTEM_PROMPT = [
  'You are completing a task in a workspace.',
  'Use the tools provided.',
  'Check your work with the tools available.',
  'When the task is finished, reply with a short summary and no tool calls.',
].join(' ');

/** The sampling settings of profiles a1 and a2: the Groq preset until verified otherwise. */
export const SAMPLING: Sampling = {
  temperature: null,
  maxOutputTokens: 1024,
  reasoningEffort: 'low',
};

/** The whole profile, pinned together so it versions as one thing. */
export const AGENT_PROFILE = {
  version: AGENT_PROFILE_VERSION,
  systemPrompt: SYSTEM_PROMPT,
  sampling: SAMPLING,
} as const;

/**
 * How profiles a1 and a2 show an Observation to the Model: the tool's own
 * text, verbatim, already capped where the contracts cap it (sections 6 and
 * 7). A profile that renders Observations differently carries a new version.
 */
export function renderObservation(result: ToolResult): string {
  return result.text;
}

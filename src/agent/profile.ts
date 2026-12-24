import type { Sampling } from './model.ts';
import type { ToolResult } from '../tools/index.ts';

/**
 * The Agent profile of contracts section 10: the fixed part of the Agent's
 * behaviour — its system prompt, the way Observations are shown to the Model,
 * and its sampling settings. It is a versioned constant; every Tape records
 * which version produced it, and a change to anything here is a new version.
 */

/** The profile version every `sample_started` event records. */
export const AGENT_PROFILE_VERSION = 'a1';

/** The fixed system prompt of profile a1 (contracts section 10, verbatim). */
export const SYSTEM_PROMPT = [
  'You are completing a task in a workspace.',
  'Use the tools provided.',
  'Check your work with the tools available.',
  'When the task is finished, reply with a short summary and no tool calls.',
].join(' ');

/** The sampling settings of profile a1: the Groq preset until verified otherwise. */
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
 * How profile a1 shows an Observation to the Model: the tool's own text,
 * verbatim, already capped where the contracts cap it (sections 6 and 7).
 * A profile that renders Observations differently carries a new version.
 */
export function renderObservation(result: ToolResult): string {
  return result.text;
}

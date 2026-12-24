import type { ToolDeclaration } from '../tools/index.ts';

/**
 * The Model port of contracts section 9: the one seam where a live provider
 * (ticket 06), a Task's Policy Model or the Tape Model can take the Agent's
 * place. Everything downstream of this interface runs offline.
 */

/** Why a Model response ended: the provider's own classification. */
export type StopReason = 'end' | 'tool_calls' | 'length' | 'content_filter' | 'unknown';

/** The sampling settings a request is made with (contracts section 9). */
export interface Sampling {
  readonly temperature: number | null;
  readonly maxOutputTokens: number;
  readonly reasoningEffort: 'low' | 'medium' | null;
}

/** Which Model answered, and how it was sampled. */
export interface ModelMeta {
  readonly provider: string;
  readonly model: string;
  readonly sampling: Sampling;
}

/** One Tool invocation a Model requested, as the Model expressed it. */
export interface Action {
  /** The Model's own tool call id; Observations answer it. */
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/**
 * A Model response's usable content. `malformed` is set by whoever produced
 * the response when the body was not a usable decision; the Agent loop also
 * classifies decisions itself (unknown tool, invalid arguments).
 */
export interface Decision {
  readonly text: string | null;
  readonly actions: Action[];
  readonly malformed: { reason: string; detail: string } | null;
}

/** One turn of the conversation the Agent keeps with the Model. */
export type Message =
  | { readonly role: 'system'; readonly content: string }
  | { readonly role: 'user'; readonly content: string }
  | {
      readonly role: 'assistant';
      readonly content: string | null;
      readonly actions: readonly Action[];
      /**
       * The provider's own assistant message, stored untouched and resent in
       * later requests: some providers reject a follow-up without it.
       */
      readonly raw: unknown;
    }
  | {
      readonly role: 'tool';
      readonly toolCallId: string;
      readonly name: string;
      readonly content: string;
      readonly isError: boolean;
    };

/** What the Agent asks of a Model (contracts section 9). */
export interface ModelRequest {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolDeclaration[];
}

/** What a Model answered (contracts section 9, plus the `raw` it carries). */
export interface ModelResponse {
  readonly decision: Decision;
  /**
   * The provider's own assistant message, exactly as it arrived. The Agent
   * stores it untouched on the assistant message and resends it.
   */
  readonly raw: unknown;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
  readonly stopReason: StopReason;
}

/** The port itself: one implementation per Model, live or fake. */
export interface ModelPort {
  readonly meta: ModelMeta;
  complete(request: ModelRequest): Promise<ModelResponse>;
}

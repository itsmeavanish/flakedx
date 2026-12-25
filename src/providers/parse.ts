import { isPlainObject, type FlakeDxError } from '../core/index.ts';
import {
  ApparatusError,
  ConfigurationError,
  DailyLimitError,
  RateLimitError,
  TransportError,
} from '../core/index.ts';
import type { Action, ModelResponse, StopReason } from '../agent/index.ts';

/**
 * The response parser, pure (contracts sections 11 and 12): (HTTP status,
 * headers, body) → a usable `ModelResponse`, a Void reason, or exactly one
 * typed error per row of the error taxonomy. It never talks, waits or retries;
 * the client owns the policy.
 *
 * Decisions the taxonomy left open, recorded here and in the ticket:
 * - A 200 the port shapes cannot hold (empty body, unparseable body, no
 *   choices, a message that is not an object, usage that cannot be charged) is
 *   the Void row, reason `empty-body` or `unparseable-body`.
 * - `finish_reason: "length"` is the Void row, reason `length` — the response
 *   is not handed to the Agent as a decision at all, so the runner replaces
 *   the Sample instead of the Model hearing an error Observation.
 * - Tool call arguments that are not a JSON object arrive as an empty object:
 *   the loop's own argument check then refuses them as a malformed decision
 *   (the taxonomy's third row), which answers every tool call id the provider
 *   sent and keeps the next request protocol-valid.
 * - A 429 with no wait hint anywhere waits 60 s (the rate-limit row needs a
 *   wait; one minute is short enough to try again soon and long enough not to
 *   hammer).
 * - A 429 is the daily-limit row when the wait is over 120 s or the body
 *   names a per-day limit.
 * - 404 is a configuration error (the model id does not exist); 400, 413 and
 *   422 are apparatus errors (we built a request the provider could not
 *   process); both print the body. One 400 is not ours: a body that refuses
 *   the Model's own generation (`tool_use_failed`, with the generation
 *   attached) is the malformed-decision row — see `parseRefusedGeneration`.
 * - A status the taxonomy does not name is an apparatus error, never a guess.
 */

/** What one response parsed into: the three outcomes the client acts on. */
export type ParsedResponse =
  | { readonly kind: 'ok'; readonly response: ModelResponse }
  /** The taxonomy's Void row: the runner voids the Sample and replaces it. */
  | { readonly kind: 'void'; readonly reason: string }
  | { readonly kind: 'error'; readonly error: FlakeDxError };

/** The longest excerpt of a body an error message prints. */
const BODY_EXCERPT = 500;

/** A 429 with no wait hint anywhere: the wait this module falls back to. */
const DEFAULT_RATE_WAIT_MS = 60_000;

/** The longest wait that is still the rate-limit row (contracts section 12). */
const MAX_RATE_WAIT_MS = 120_000;

/** Parses one HTTP response into its taxonomy row. */
export function parseResponse(
  status: number,
  headers: Record<string, string>,
  bodyText: string,
): ParsedResponse {
  if (status === 429) return parseRateLimit(headers, bodyText);
  if (status === 401 || status === 403) {
    return error(new ConfigurationError(
      `the provider refused the API key (HTTP ${status}): ${excerpt(bodyText)}`,
    ));
  }
  if (status === 404) {
    return error(new ConfigurationError(
      `the provider has no such model or route (HTTP 404): ${excerpt(bodyText)}`,
    ));
  }
  if (status === 400) {
    const refused = parseRefusedGeneration(bodyText);
    if (refused !== null) return refused;
  }
  if (status === 400 || status === 413 || status === 422) {
    return error(new ApparatusError(
      `the provider refused a request this apparatus built (HTTP ${status}): ${excerpt(bodyText)}`,
    ));
  }
  if (status === 408 || (status >= 500 && status < 600)) {
    return error(new TransportError(`HTTP ${status} from the provider: ${excerpt(bodyText)}`));
  }
  if (status >= 200 && status < 300) return parseSuccess(bodyText);
  return error(new ApparatusError(
    `HTTP ${status} from the provider is a status the error taxonomy does not name: ${excerpt(bodyText)}`,
  ));
}

/**
 * A 400 that is the provider refusing the Model's own generation: Groq's
 * `tool_use_failed`, with the rejected generation attached. The request was
 * well formed and the provider processed it — what failed validation is what
 * the Model generated (observed live on 2026-12-25: gpt-oss-20b put a harmony
 * channel marker inside a tool name, `read_file<|channel|>commentary`). That
 * is the malformed-decision row, not the apparatus row: an agent on this stack
 * really does fail this way, so the Step must count rather than the Diagnosis
 * stop. Nothing can be executed, so the decision carries the attempt in its
 * `malformed` detail and no Action; the provider's body is kept as text,
 * which is never resent as an assistant message. A refused generation reports
 * no usage. Null when the body is any other 400.
 */
function parseRefusedGeneration(bodyText: string): ParsedResponse | null {
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!isPlainObject(body) || !isPlainObject(body['error'])) return null;
  const failure = body['error'];
  if (failure['code'] !== 'tool_use_failed' || typeof failure['message'] !== 'string') return null;
  const generated = failure['failed_generation'];
  if (typeof generated !== 'string') return null;
  let attempt: unknown;
  try {
    attempt = JSON.parse(generated);
  } catch {
    return null;
  }
  // Without a tool name there is no decision to describe, and the apparatus
  // row is the honest one.
  if (!isPlainObject(attempt) || typeof attempt['name'] !== 'string') return null;
  const response: ModelResponse = {
    decision: {
      text: null,
      actions: [],
      malformed: { reason: 'provider-rejected', detail: `${failure['message']}; the generation was: ${generated}` },
    },
    raw: bodyText,
    usage: { inputTokens: 0, outputTokens: 0 },
    stopReason: 'unknown',
  };
  return { kind: 'ok', response };
}

/** One 429, split into the rate-limit and daily-limit rows. */
function parseRateLimit(headers: Record<string, string>, bodyText: string): ParsedResponse {
  const waitMs = waitFromHeaders(headers) ?? waitFromBody(bodyText);
  const daily = (waitMs !== null && waitMs > MAX_RATE_WAIT_MS) || namesDailyLimit(bodyText);
  if (daily) {
    return error(new DailyLimitError(
      `the provider's daily allowance is used up (HTTP 429): ${excerpt(bodyText)}`,
      { waitMs },
    ));
  }
  const wait = waitMs ?? DEFAULT_RATE_WAIT_MS;
  return error(new RateLimitError(
    `the provider asked to wait (HTTP 429): ${excerpt(bodyText)}`,
    { waitMs: wait },
  ));
}

/** The wait a 429's headers name, in milliseconds, or null. */
function waitFromHeaders(headers: Record<string, string>): number | null {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'retry-after') continue;
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    // Not a number: some providers send an HTTP date, whose wait we cannot
    // read on the injected clock; the body's hint is tried next.
    return null;
  }
  return null;
}

/** The wait the 429's own message names ("Please try again in 12s"), or null. */
function waitFromBody(bodyText: string): number | null {
  const match = /try again in (\d+(?:\.\d+)?)s/i.exec(bodyText);
  if (match === null) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}

/** Whether a 429's message names a per-day limit. */
function namesDailyLimit(bodyText: string): boolean {
  return /per day|rpd|daily|tpd/i.test(bodyText);
}

/** Parses a success body into a decision, or the Void row. */
function parseSuccess(bodyText: string): ParsedResponse {
  if (bodyText.trim() === '') return { kind: 'void', reason: 'empty-body' };
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return { kind: 'void', reason: 'unparseable-body' };
  }
  if (!isPlainObject(body) || !Array.isArray(body['choices']) || body['choices'].length === 0) {
    return { kind: 'void', reason: 'unparseable-body' };
  }
  const choice = body['choices'][0];
  if (!isPlainObject(choice) || !isPlainObject(choice['message'])) {
    return { kind: 'void', reason: 'unparseable-body' };
  }
  const message = choice['message'];
  // Groq's gpt-oss answers a tool call with no `content` key at all (OpenAI
  // always sends null); a missing content is null, not an unusable body.
  const content = message['content'];
  if (typeof content !== 'string' && content !== null && content !== undefined) {
    return { kind: 'void', reason: 'unparseable-body' };
  }
  const finishReason = choice['finish_reason'];
  if (finishReason === 'length') return { kind: 'void', reason: 'length' };

  const usage = body['usage'];
  if (
    !isPlainObject(usage) ||
    !isTokenCount(usage['prompt_tokens']) ||
    !isTokenCount(usage['completion_tokens'])
  ) {
    // Without usage the call cannot be charged to the budget; a response that
    // cannot be accounted for is not a result. Counts are integral by nature —
    // the budget's integer guard is the second line of defence, not the plan.
    return { kind: 'void', reason: 'unparseable-body' };
  }

  const toolCalls = message['tool_calls'];
  if (toolCalls !== undefined && !Array.isArray(toolCalls)) {
    return { kind: 'void', reason: 'unparseable-body' };
  }
  const actions: Action[] = [];
  for (const call of toolCalls ?? []) {
    if (!isPlainObject(call)) return { kind: 'void', reason: 'unparseable-body' };
    const id = call['id'];
    const fn = call['function'];
    if (typeof id !== 'string' || !isPlainObject(fn) || typeof fn['name'] !== 'string') {
      return { kind: 'void', reason: 'unparseable-body' };
    }
    actions.push({ id, name: fn['name'], args: parseArguments(fn['arguments']) });
  }

  const response: ModelResponse = {
    decision: { text: content ?? null, actions, malformed: null },
    raw: message,
    usage: {
      inputTokens: usage['prompt_tokens'] as number,
      outputTokens: usage['completion_tokens'] as number,
    },
    stopReason: stopReasonOf(finishReason),
  };
  return { kind: 'ok', response };
}

/** Tool call arguments: a JSON object as sent, an empty object when unusable. */
function parseArguments(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The port's stop reason for the provider's own finish reason. */
function stopReasonOf(finishReason: unknown): StopReason {
  switch (finishReason) {
    case 'stop':
      return 'end';
    case 'tool_calls':
      return 'tool_calls';
    case 'content_filter':
      return 'content_filter';
    default:
      return 'unknown';
  }
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** A body excerpt short enough for an error line; an empty body says so. */
function excerpt(bodyText: string): string {
  if (bodyText === '') return '<empty body>';
  return bodyText.length > BODY_EXCERPT ? `${bodyText.slice(0, BODY_EXCERPT)}...` : bodyText;
}

function error(error: FlakeDxError): ParsedResponse {
  return { kind: 'error', error };
}

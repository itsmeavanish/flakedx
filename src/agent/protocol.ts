import { ApparatusError, isPlainObject, type JsonValue } from '../core/index.ts';
import type { Action, Decision, StopReason } from './model.ts';

/**
 * The wire protocol between FlakeDx and an Agent's SDK (contracts section
 * 24.3): one typed shape per message, the parser that turns a line into one
 * or into an apparatus error naming it, and the builders of FlakeDx's own
 * answers. Pure: no I/O, no clock.
 */

/** Why a Model call failed, as the SDK saw it (contracts section 24.3). */
export interface ModelError {
  /** The HTTP status of the provider's answer; null when there was none. */
  readonly status: number | null;
  readonly headers: Readonly<Record<string, string>>;
  /** The provider's body, as text; null when there was none. */
  readonly body: string | null;
  /** The SDK's own word for what it saw; null when it has none. */
  readonly kind: 'transport' | 'rate-limit' | 'auth' | 'agent' | null;
  readonly message: string;
}

/** A Model call as the SDK made it (contracts section 9's `ModelRequest`, with the SDK's id). */
export interface ModelRequestMessage {
  readonly type: 'model_request';
  readonly id: string;
  /** True when the SDK held the call back because another was open (contracts section 24.6). */
  readonly queued: boolean;
  readonly messages: JsonValue;
  readonly tools: JsonValue;
  /** What the Agent asked of its Model: the model's name and the sampling parameters. */
  readonly params: JsonValue;
}

export interface ModelResponseMessage {
  readonly type: 'model_response';
  readonly id: string;
  readonly decision: Decision;
  readonly raw: JsonValue;
  readonly stopReason: StopReason;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
}

export interface ModelRetryMessage {
  readonly type: 'model_retry';
  readonly id: string;
  readonly attempt: number;
  /** How long the SDK waited, when it did; null when it retried at once. */
  readonly waitMs: number | null;
  readonly error: ModelError;
}

export interface ModelErrorMessage {
  readonly type: 'model_error';
  readonly id: string;
  readonly error: ModelError;
}

export interface ToolStartMessage {
  readonly type: 'tool_start';
  readonly id: string;
  readonly queued: boolean;
  readonly toolCallId: string;
  /** The Agent's own name for the tool: the Driver matches it to the manifest. */
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export interface ToolEndMessage {
  readonly type: 'tool_end';
  readonly id: string;
  readonly text: string;
  readonly isError: boolean;
}

export interface NoteMessage {
  readonly type: 'note';
  readonly note: JsonValue;
}

export interface HelloMessage {
  readonly type: 'hello';
  readonly sdk: string;
  readonly runtime: string;
  readonly entry: string;
}

export interface DoneMessage {
  readonly type: 'done';
}

export interface FailedMessage {
  readonly type: 'failed';
  readonly error: ModelError;
}

/** Every message an SDK sends. */
export type AgentMessage =
  | HelloMessage
  | ModelRequestMessage
  | ModelResponseMessage
  | ModelRetryMessage
  | ModelErrorMessage
  | ToolStartMessage
  | ToolEndMessage
  | NoteMessage
  | DoneMessage
  | FailedMessage;

const STOP_REASONS: readonly string[] = ['end', 'tool_calls', 'length', 'content_filter', 'unknown'];
const ERROR_KINDS: readonly string[] = ['transport', 'rate-limit', 'auth', 'agent'];
/** The longest excerpt of a line an error quotes. */
const EXCERPT = 200;

/**
 * One line as the SDK wrote it, into a typed message. A line that is not one
 * JSON object, whose `type` is missing or unknown, or whose shape is not what
 * contracts section 24.3 says, is an apparatus error naming the message and
 * quoting the line: the SDK must send what the contract says, and a Tape
 * cannot hold anything else.
 */
export function parseAgentMessage(text: string): AgentMessage {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw bad(`does not parse as JSON (${cause instanceof Error ? cause.message : String(cause)})`, text);
  }
  if (!isPlainObject(value)) throw bad('is not a JSON object', text);
  const type = value['type'];
  if (typeof type !== 'string') throw bad('has no "type"', text);
  switch (type) {
    case 'hello':
      return {
        type,
        sdk: stringField(text, value, 'sdk'),
        runtime: stringField(text, value, 'runtime'),
        entry: stringField(text, value, 'entry'),
      };
    case 'model_request':
      return {
        type,
        id: stringField(text, value, 'id'),
        queued: booleanField(text, value, 'queued', false),
        messages: anyField(text, value, 'messages'),
        tools: anyField(text, value, 'tools'),
        params: anyField(text, value, 'params'),
      };
    case 'model_response':
      return {
        type,
        id: stringField(text, value, 'id'),
        decision: decisionOf(text, value),
        raw: anyField(text, value, 'raw'),
        stopReason: oneOfField(text, value, 'stopReason', STOP_REASONS) as StopReason,
        usage: usageOf(text, value),
      };
    case 'model_retry':
      return {
        type,
        id: stringField(text, value, 'id'),
        attempt: integerField(text, value, 'attempt'),
        waitMs: optionalIntegerField(text, value, 'waitMs'),
        error: errorOf(text, value),
      };
    case 'model_error':
      return { type, id: stringField(text, value, 'id'), error: errorOf(text, value) };
    case 'tool_start': {
      const args = value['args'];
      if (!isPlainObject(args)) throw bad('"args" is not an object', text);
      return {
        type,
        id: stringField(text, value, 'id'),
        queued: booleanField(text, value, 'queued', false),
        toolCallId: stringField(text, value, 'toolCallId'),
        name: stringField(text, value, 'name'),
        args,
      };
    }
    case 'tool_end':
      return {
        type,
        id: stringField(text, value, 'id'),
        text: stringField(text, value, 'text'),
        isError: booleanField(text, value, 'isError', false),
      };
    case 'note':
      return { type, note: anyField(text, value, 'note') };
    case 'done':
      return { type };
    case 'failed':
      return { type, error: errorOf(text, value) };
    default:
      throw bad(`has the unknown "type" "${type}"`, text);
  }
}

// ---- FlakeDx's answers --------------------------------------------------------

/** `welcome`: the profile, the Step limit, and the manifest's tools (contracts section 24.3). */
export interface WelcomeMessage {
  readonly type: 'welcome';
  readonly profile: string;
  readonly maxSteps: number;
  readonly tools: readonly { readonly name: string; readonly original: string; readonly mode: string }[];
}

export const welcome = (profile: string, maxSteps: number, tools: WelcomeMessage['tools']): WelcomeMessage => ({
  type: 'welcome',
  profile,
  maxSteps,
  tools: tools.map((tool) => ({ name: tool.name, original: tool.original, mode: tool.mode })),
});
export const permit = (id: string): { readonly type: 'permit'; readonly id: string } => ({ type: 'permit', id });
export const refuse = (id: string, reason: 'budget' | 'step-limit'): { readonly type: 'refuse'; readonly id: string; readonly reason: string } => ({
  type: 'refuse',
  id,
  reason,
});
export const toolResult = (id: string, text: string, isError: boolean) => ({
  type: 'tool_result' as const,
  id,
  text,
  isError,
});
export const proceed = (id: string): { readonly type: 'proceed'; readonly id: string } => ({ type: 'proceed', id });
export const unknownTool = (id: string): { readonly type: 'unknown_tool'; readonly id: string } => ({ type: 'unknown_tool', id });
export const ack = (id: string): { readonly type: 'ack'; readonly id: string } => ({ type: 'ack', id });

// ---- field readers ---------------------------------------------------------------

function decisionOf(text: string, value: Record<string, unknown>): Decision {
  const decision = value['decision'];
  if (!isPlainObject(decision)) throw bad('"decision" is not an object', text);
  const actions = decision['actions'];
  if (!Array.isArray(actions)) throw bad('"decision.actions" is not an array', text);
  const parsed: Action[] = actions.map((one) => {
    if (!isPlainObject(one)) throw bad('"decision.actions" holds an entry that is not an object', text);
    const args = one['args'];
    if (!isPlainObject(args)) throw bad('"decision.actions" holds an entry whose "args" is not an object', text);
    return { id: stringField(text, one, 'id'), name: stringField(text, one, 'name'), args };
  });
  const said = decision['text'];
  if (said !== null && typeof said !== 'string') throw bad('"decision.text" is neither a string nor null', text);
  const malformed = decision['malformed'];
  if (malformed !== null && malformed !== undefined) {
    if (!isPlainObject(malformed)) throw bad('"decision.malformed" is neither null nor an object', text);
    return {
      text: said,
      actions: parsed,
      malformed: { reason: stringField(text, malformed, 'reason'), detail: stringField(text, malformed, 'detail') },
    };
  }
  return { text: said, actions: parsed, malformed: null };
}

function usageOf(text: string, value: Record<string, unknown>): ModelResponseMessage['usage'] {
  const usage = value['usage'];
  if (!isPlainObject(usage)) throw bad('"usage" is not an object', text);
  return { inputTokens: integerField(text, usage, 'inputTokens'), outputTokens: integerField(text, usage, 'outputTokens') };
}

function errorOf(text: string, value: Record<string, unknown>): ModelError {
  const error = value['error'];
  if (!isPlainObject(error)) throw bad('"error" is not an object', text);
  const headers = error['headers'];
  if (!isPlainObject(headers)) throw bad('"error.headers" is not an object', text);
  for (const [name, header] of Object.entries(headers)) {
    if (typeof header !== 'string') throw bad(`"error.headers.${name}" is not a string`, text);
  }
  const status = error['status'];
  if (status !== null && typeof status !== 'number') throw bad('"error.status" is neither a number nor null', text);
  const body = error['body'];
  if (body !== null && typeof body !== 'string') throw bad('"error.body" is neither a string nor null', text);
  const kind = error['kind'];
  if (kind !== undefined && kind !== null && (typeof kind !== 'string' || !ERROR_KINDS.includes(kind))) {
    throw bad(`"kind" is not one of ${ERROR_KINDS.map((one) => `"${one}"`).join(', ')}`, text);
  }
  return {
    status,
    headers: headers as Record<string, string>,
    body,
    kind: (kind ?? null) as ModelError['kind'],
    message: stringField(text, error, 'message'),
  };
}

function stringField(text: string, value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== 'string') throw bad(`"${key}" is not a string`, text);
  return field;
}

function integerField(text: string, value: Record<string, unknown>, key: string): number {
  const field = value[key];
  if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) throw bad(`"${key}" is not a non-negative integer`, text);
  return field;
}

function optionalIntegerField(text: string, value: Record<string, unknown>, key: string): number | null {
  if (value[key] === undefined || value[key] === null) return null;
  return integerField(text, value, key);
}

function booleanField(text: string, value: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const field = value[key];
  if (field === undefined) return fallback;
  if (typeof field !== 'boolean') throw bad(`"${key}" is not a boolean`, text);
  return field;
}

function oneOfField(text: string, value: Record<string, unknown>, key: string, allowed: readonly string[]): string {
  const field = value[key];
  if (typeof field !== 'string' || !allowed.includes(field)) {
    throw bad(`"${key}" is not one of ${allowed.map((one) => `"${one}"`).join(', ')}`, text);
  }
  return field;
}

/** A field that may hold any JSON: it goes to the Tape as it is, and the Tape's own serialisation is the check. */
function anyField(text: string, value: Record<string, unknown>, key: string): JsonValue {
  if (!(key in value)) throw bad(`"${key}" is missing`, text);
  return value[key] as JsonValue;
}

function bad(what: string, text: string): ApparatusError {
  const quoted = text.length > EXCERPT ? `${text.slice(0, EXCERPT)}…` : text;
  return new ApparatusError(`the Agent sent a message that ${what}: ${quoted}`);
}

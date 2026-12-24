import { isPlainObject } from '../core/index.ts';
import type { Observation } from './conversation.ts';
import type { Action, ModelResponse } from './model.ts';
import type { ToolDeclaration } from '../tools/index.ts';

/**
 * What the Agent loop is to do with one Model response: accept a final
 * answer, execute the requested Actions in order, or return the response to
 * the Model as error Observations because it was not a usable decision.
 *
 * The loop never retries, repairs, reorders or filters a decision (ADR-0002):
 * an unusable decision executes nothing, not even its well-formed Actions.
 */
export type ResponsePlan =
  | { readonly kind: 'final'; readonly text: string | null }
  | { readonly kind: 'execute'; readonly actions: readonly Action[] }
  | { readonly kind: 'unusable'; readonly reason: string; readonly observations: Observation[] };

/** Classifies one response against the declarations the Model was given. */
export function classifyResponse(
  response: ModelResponse,
  declarations: readonly ToolDeclaration[],
): ResponsePlan {
  const { decision, stopReason } = response;

  // A decision the Model's own producer already judged unusable, or a response
  // the provider cut short. The taxonomy's Void row (contracts section 12)
  // makes these ticket 06's business; until then the Model hears what went
  // wrong, which keeps the loop honest without inventing a decision.
  if (decision.malformed !== null) {
    return unusable(`malformed decision: ${decision.malformed.reason}: ${decision.malformed.detail}`, decision.actions);
  }
  if (stopReason === 'length') {
    return unusable('the response was cut off by the output length limit', decision.actions);
  }
  if (stopReason === 'content_filter') {
    return unusable('the response was stopped by a content filter', decision.actions);
  }
  if (decision.actions.length === 0) {
    if (stopReason === 'tool_calls') {
      return unusable('the response named no tool calls', decision.actions);
    }
    return { kind: 'final', text: decision.text };
  }

  // An Action the declarations cannot answer is the Model's mistake, named by
  // position and tool so the Model can see exactly what to fix.
  const byName = new Map(declarations.map((tool) => [tool.name, tool] as const));
  for (let index = 0; index < decision.actions.length; index++) {
    const action = decision.actions[index];
    const declaration = byName.get(action.name);
    if (declaration === undefined) {
      return unusable(
        `malformed decision: action ${index + 1} (${action.name}): unknown tool "${action.name}"`,
        decision.actions,
      );
    }
    const problem = checkArguments(declaration, action);
    if (problem !== null) {
      return unusable(`malformed decision: action ${index + 1} (${action.name}): ${problem}`, decision.actions);
    }
  }
  return { kind: 'execute', actions: decision.actions };
}

/**
 * Checks an Action's arguments against its declaration with the JSON Schema
 * subset every built-in declaration uses: `type: "object"` at the top level,
 * `required`, `additionalProperties: false` and the `string`/`number`/
 * `integer`/`boolean` property types. A schema beyond the subset constrains
 * nothing here — the tool's own `invoke` still guards its arguments, and its
 * complaint is an error Observation, not a malformed decision.
 */
function checkArguments(declaration: ToolDeclaration, action: Action): string | null {
  if (!isPlainObject(action.args)) return 'arguments must be an object';
  const parameters = declaration.parameters;
  if (!isPlainObject(parameters) || parameters['type'] !== 'object') return null;
  const properties = isPlainObject(parameters['properties']) ? parameters['properties'] : {};

  const required = parameters['required'];
  if (Array.isArray(required)) {
    for (const name of required) {
      if (typeof name === 'string' && !(name in action.args)) return `"${name}" is required`;
    }
  }
  if (parameters['additionalProperties'] === false) {
    for (const key of Object.keys(action.args)) {
      if (!(key in properties)) return `"${key}" is not an allowed property`;
    }
  }
  for (const [key, value] of Object.entries(action.args)) {
    const schema = properties[key];
    if (!isPlainObject(schema)) continue;
    const problem = checkType(schema['type'], value, key);
    if (problem !== null) return problem;
  }
  return null;
}

/** One property's `type`, in the subset this check understands. */
function checkType(type: unknown, value: unknown, key: string): string | null {
  switch (type) {
    case 'string':
      return typeof value === 'string' ? null : `"${key}" must be a string`;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : `"${key}" must be a number`;
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value) ? null : `"${key}" must be an integer`;
    case 'boolean':
      return typeof value === 'boolean' ? null : `"${key}" must be a boolean`;
    default:
      return null;
  }
}

/**
 * The error Observations an unusable decision earns: one per Action it
 * requested — every tool call in the assistant message must be answered —
 * each carrying the decision's reason, or, when it requested nothing, the
 * reason itself on no Action to answer.
 */
function unusable(reason: string, actions: readonly Action[]): ResponsePlan {
  if (actions.length === 0) {
    return {
      kind: 'unusable',
      reason,
      observations: [{ toolCallId: null, name: null, content: reason, isError: true }],
    };
  }
  return {
    kind: 'unusable',
    reason,
    observations: actions.map((action) => ({
      toolCallId: action.id,
      name: action.name,
      content: `not executed: ${reason}`,
      isError: true,
    })),
  };
}


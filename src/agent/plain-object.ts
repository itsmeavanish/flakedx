/**
 * One internal guard shared by the agent module's validators: whether a value
 * is a plain object, the shape every JSON-carrying structure here takes.
 * (The same helper exists in `task` and `tools`; the twins are recorded for
 * lifting into `core` when a cross-module need appears.)
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

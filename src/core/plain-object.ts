/**
 * One guard shared by every module that validates JSON-carrying structures:
 * whether a value is a plain object. Lifted from the twins in `task`, `tools`
 * and `agent` (recorded in those tickets' notes) when `providers` became the
 * next cross-module need.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

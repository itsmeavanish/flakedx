import type { Rng } from './rng.ts';

/**
 * Draws `digits` lowercase hex digits from `rng`, one per `rng.int(16)`.
 * Identifiers come from a provided `Rng` so that tests are deterministic.
 */
function hex(rng: Rng, digits: number): string {
  let out = '';
  for (let i = 0; i < digits; i++) out += rng.int(16).toString(16);
  return out;
}

/** A Sample id: `s-` and 12 hex characters. */
export function newSampleId(rng: Rng): string {
  return `s-${hex(rng, 12)}`;
}

/** A Diagnosis id: `d-` and 12 hex characters. */
export function newDiagnosisId(rng: Rng): string {
  return `d-${hex(rng, 12)}`;
}

/** A tool call id: `c-` and 8 hex characters. */
export function newToolCallId(rng: Rng): string {
  return `c-${hex(rng, 8)}`;
}

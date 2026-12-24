import { ApparatusError } from '../core/index.ts';
import type { TapeEvent } from '../tape/index.ts';
import { SAMPLING } from './profile.ts';
import type { ModelPort, ModelResponse } from './model.ts';

/**
 * The Tape Model: a fake Model that answers with a Tape's recorded Model
 * responses, by Step. It is how tests and later experiments re-enact a Sample
 * without a network and without the original Model.
 */

/** Reads back one blob of a Tape as text: `TapeReadResult.readBlob`. */
export type TapeBlobReader = (hash: string) => Promise<string>;

/**
 * Builds a Model that replays the `model_response` events of the given Tape
 * events, in order: the first `complete` call answers the first recorded
 * response, and so on. When a `readBlob` reader is given, oversized payloads
 * the writer moved to blobs are resolved back to their content; without one,
 * the blob reference replays as it sits in the event, and nothing is invented.
 * A request the recording cannot answer is an `ApparatusError`: the caller
 * asked for more Steps than the Tape holds.
 */
export function tapeModel(events: readonly TapeEvent[], readBlob?: TapeBlobReader): ModelPort {
  const responses = events.filter((event) => event.kind === 'model_response');
  const started = events.find((event) => event.kind === 'sample_started');
  const identity = started === undefined ? 'tape' : identityOf(started);
  let step = 0;
  return {
    meta: {
      provider: 'tape',
      model: identity,
      // The Tape records the Model's identity but not its sampling; the
      // profile's preset stands in, and nothing on a replay consumes it.
      sampling: SAMPLING,
    },
    complete: async () => {
      step += 1;
      const event = responses[step - 1];
      if (event === undefined) {
        throw new ApparatusError(`the tape holds no model response for step ${step}`);
      }
      const data = readBlob === undefined ? event.data : await resolveBlobs(event.data, readBlob);
      return data as unknown as ModelResponse;
    },
  };
}

/** The Model identity the Tape's first event recorded, when it recorded one. */
function identityOf(started: TapeEvent): string {
  const data = started.data as { modelIdentity?: unknown };
  return typeof data.modelIdentity === 'string' && data.modelIdentity !== '' ? data.modelIdentity : 'tape';
}

/**
 * Replaces every `{ blob, bytes }` reference the Tape writer left behind with
 * the blob's content — the exact shape the writer produces and nothing else.
 */
async function resolveBlobs(value: unknown, readBlob: TapeBlobReader): Promise<unknown> {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolveBlobs(item, readBlob));
    return out;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 2 && typeof value['blob'] === 'string' && typeof value['bytes'] === 'number') {
      return readBlob(value['blob']);
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = await resolveBlobs(item, readBlob);
    return out;
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

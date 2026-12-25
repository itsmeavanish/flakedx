import { isPlainObject } from './plain-object.ts';

/**
 * Replaces every `{ blob, bytes }` reference in a JSON value with the content
 * it names, through the caller's blob reader (the tape's blob store in
 * production). Lifted from the twins in `experiments/replays.ts` and
 * `diagnose/assemble.ts` when the Probe's tape walk became the third
 * cross-module need — the repo's lift-on-the-third rule, recorded in ticket
 * 10's notes.
 */
export async function resolveBlobRefs(
  value: unknown,
  readBlob: (hash: string) => Promise<string>,
): Promise<unknown> {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolveBlobRefs(item, readBlob));
    return out;
  }
  if (isPlainObject(value)) {
    if (typeof value['blob'] === 'string' && typeof value['bytes'] === 'number') {
      return readBlob(value['blob']);
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = await resolveBlobRefs(item, readBlob);
    return out;
  }
  return value;
}

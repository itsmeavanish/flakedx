import { readFile, rename, writeFile } from 'node:fs/promises';
import { ApparatusError, canonicalJson, withFsRetry, type JsonValue, type Services } from '../core/index.ts';

/**
 * Persistence helpers for the Diagnosis directory (contracts section 17):
 * every JSON file is written atomically (a temp file, then a rename) through
 * `withFsRetry`, so a crash leaves either the old or the new whole file.
 */

/** Writes `text` to `file` atomically: temp file first, then rename over. */
export async function writeTextAtomic(services: Services, file: string, text: string): Promise<void> {
  const temp = `${file}.tmp`;
  await withFsRetry(services, () => writeFile(temp, text));
  await withFsRetry(services, () => rename(temp, file));
}

/** Writes a JSON value atomically, in canonical form plus a trailing newline. */
export async function writeJsonAtomic(services: Services, file: string, value: JsonValue): Promise<void> {
  await writeTextAtomic(services, file, `${canonicalJson(value)}\n`);
}

/** Reads a JSON file; a missing or unparseable file is an apparatus error naming it. */
export async function readJsonFile(file: string, services: Services): Promise<JsonValue> {
  let text: string;
  try {
    text = await withFsRetry(services, () => readFile(file, 'utf8'));
  } catch (cause) {
    throw new ApparatusError(`${file} cannot be read`, { cause });
  }
  try {
    return JSON.parse(text) as JsonValue;
  } catch (cause) {
    throw new ApparatusError(`${file} is not valid JSON`, { cause });
  }
}

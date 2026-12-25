import { ApparatusError, isPlainObject } from '../core/index.ts';
import type { Snapshot, SnapshotFile } from '../sandbox/index.ts';

/**
 * Checks a `snapshot` event's payload against the shape `restore` needs. The
 * shared validator of this module's experiments: reverify reads a Tape's final
 * snapshot, the Probe reads the pre-state snapshot of every recorded Action.
 */
export function checkedSnapshot(data: unknown, context: string): Snapshot {
  const bad = (why: string): ApparatusError => new ApparatusError(`${context} is not a well-formed snapshot: ${why}`);
  if (!isPlainObject(data)) throw bad('not an object');
  if (typeof data['digest'] !== 'string' || !/^[0-9a-f]{64}$/.test(data['digest'])) {
    throw bad('digest is not a sha256');
  }
  if (!Array.isArray(data['files'])) throw bad('files is not an array');
  const files: SnapshotFile[] = [];
  for (const file of data['files']) {
    if (!isPlainObject(file)) throw bad('a file entry is not an object');
    if (typeof file['path'] !== 'string' || file['path'] === '') throw bad('a file path is not a string');
    if (typeof file['sha256'] !== 'string' || !/^[0-9a-f]{64}$/.test(file['sha256'])) {
      throw bad('a file hash is not a sha256');
    }
    if (typeof file['size'] !== 'number' || !Number.isInteger(file['size']) || file['size'] < 0) {
      throw bad('a file size is not a non-negative integer');
    }
    files.push({ path: file['path'], sha256: file['sha256'], size: file['size'] });
  }
  return { digest: data['digest'], files };
}

import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, ConfigurationError, sha256Hex } from '../core/index.ts';

/**
 * The Task content hash (contracts section 5): the SHA-256 of the canonical
 * listing (relative path, content hash) of every file in the task directory
 * except `ignore` entries. Paths use `/` and are sorted by UTF-8 byte order.
 * Reads only, so it takes no services: the retry helper guards mutations.
 */
export function computeTaskHash(taskDir: string, ignore: readonly string[]): string {
  const ignored = ignoreMatcher(ignore);
  const files: TaskFileEntry[] = [];
  const recurse = (absDir: string, prefix: string, segments: readonly string[]): void => {
    for (const name of fs.readdirSync(absDir).sort(byByteOrder)) {
      const childSegments = [...segments, name];
      if (ignored(childSegments)) continue;
      const abs = path.join(absDir, name);
      const stats = fs.lstatSync(abs);
      if (stats.isSymbolicLink()) {
        throw new ConfigurationError(
          `task directory contains the symlink or junction ${abs}; links are never copied or hashed`,
        );
      }
      if (stats.isDirectory()) {
        recurse(abs, `${prefix}${name}/`, childSegments);
        continue;
      }
      files.push({ path: `${prefix}${name}`, sha256: sha256Hex(fs.readFileSync(abs)) });
    }
  };
  recurse(taskDir, '', []);
  files.sort((a, b) => byByteOrder(a.path, b.path));
  return sha256Hex(canonicalJson(files));
}

/** One entry of the canonical listing the Task content hash is taken over. */
export type TaskFileEntry = { readonly path: string; readonly sha256: string };

/**
 * Compares strings by UTF-8 byte order: the order canonical listings and
 * snapshot paths are sorted in. Code point order equals UTF-8 byte order.
 */
export function byByteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Ignores an entry when a segment of its path matches. A one-segment entry
 * (like `node_modules`) matches that name at any depth, like gitignore; an
 * entry with a slash (like `workspace/dist`) matches a path prefix rooted at
 * the directory being walked. Names compare case-insensitively on Windows.
 *
 * The same matcher lives in `src/sandbox/create.ts`: the module rule lets
 * `task` and `sandbox` import `core` only, so they cannot share it. Ticket 02
 * records lifting it into `core` as a contract comment for the orchestrator.
 */
export function ignoreMatcher(entries: readonly string[]): (segments: readonly string[]) => boolean {
  const parsed = entries.map((entry) => entry.split('/'));
  return (segments) =>
    parsed.some(
      (entry) =>
        (entry.length === 1 && segments.some((segment) => sameName(segment, entry[0]))) ||
        (entry.length > 1 &&
          entry.length <= segments.length &&
          entry.every((segment, index) => sameName(segments[index], segment))),
    );
}

const isWindows = process.platform === 'win32';

const sameName = (a: string, b: string): boolean => (isWindows ? a.toLowerCase() === b.toLowerCase() : a === b);

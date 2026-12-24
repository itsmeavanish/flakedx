import fs from 'node:fs';
import path from 'node:path';

/**
 * Internal path rules shared by the sandbox pieces: byte-order comparison,
 * the ignore matcher, segment naming rules and containment. Internal to
 * `sandbox`; only `index.ts` is public.
 */

const isWindows = process.platform === 'win32';

/**
 * Compares strings by UTF-8 byte order: the order canonical listings and
 * snapshot paths are sorted in. Code point order equals UTF-8 byte order.
 */
export function byByteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** Filesystems on Windows treat names case-insensitively; the rules follow. */
export function sameName(a: string, b: string): boolean {
  return isWindows ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Ignores an entry when a segment of its path matches. A one-segment entry
 * (like `node_modules`) matches that name at any depth, like gitignore; an
 * entry with a slash (like `workspace/dist`) matches a path prefix rooted at
 * the directory being walked.
 *
 * The same matcher lives in `src/task/content-hash.ts`: the module rule lets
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

/** Windows device names: forbidden as a file's base name, with or without an extension. */
const RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

/**
 * The reason `name` is not a safe single path segment, or `null` when it is.
 * Checks Windows reserved base names (the part before the first dot) and the
 * trailing dot or space that Windows silently strips.
 */
export function segmentProblem(name: string): string | null {
  if (name === '') return 'an empty path segment';
  if (name.endsWith('.') || name.endsWith(' ')) {
    return `"${name}" ends in a dot or a space`;
  }
  const base = name.split('.', 1)[0].toUpperCase();
  if (RESERVED_NAMES.has(base)) return `"${name}" is a Windows reserved name`;
  return null;
}

/** One safe sandbox id segment: `d-0123456789ab` and the like. */
const SANDBOX_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The reason `id` cannot name a sandbox directory, or `null` when it can. */
export function sandboxIdProblem(id: string): string | null {
  if (!SANDBOX_ID.test(id)) return `"${id}" must match ${SANDBOX_ID}`;
  return segmentProblem(id);
}

/**
 * Whether `candidate` is `sandbox` itself or inside it. On Windows the
 * comparison folds case, the way the filesystem does.
 */
export function containsPath(sandbox: string, candidate: string): boolean {
  const inside = path.resolve(sandbox);
  const target = path.resolve(candidate);
  if (target === inside) return true;
  return isWindows
    ? target.toLowerCase().startsWith(`${inside.toLowerCase()}${path.sep}`)
    : target.startsWith(`${inside}${path.sep}`);
}

/** Splits a workspace path into segments: both separators on Windows, `/` elsewhere. */
export function splitSegments(relativePath: string): string[] {
  return relativePath.split(isWindows ? /[\\/]/ : /\//);
}

/**
 * The first path from `sandbox` to `sandbox/...folded` that is a symlink or
 * junction, or `null`. Node reports NTFS junctions as symlinks to `lstat`.
 * A missing link in the chain means nothing deeper can exist.
 */
export function linkOnTheWay(sandbox: string, folded: readonly string[]): string | null {
  let current = sandbox;
  for (const segment of folded) {
    current = path.join(current, segment);
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(current);
    } catch {
      return null;
    }
    if (stats.isSymbolicLink()) return current;
  }
  return null;
}

/** One filesystem object under a walked directory. */
export interface WalkEntry {
  readonly rel: string;
  readonly abs: string;
  readonly size: number;
  readonly isLink: boolean;
}

/**
 * Every file and link under `root`, relative paths with `/`, sorted by UTF-8
 * byte order. Does not follow links and does not judge them; callers do. A
 * `skip` receives each entry's path segments and stops the walk below them,
 * which is how `ignore` entries keep template subtrees out of a sandbox.
 */
export function collectFiles(root: string, skip?: (segments: readonly string[]) => boolean): WalkEntry[] {
  const entries: WalkEntry[] = [];
  const recurse = (absDir: string, prefix: string, segments: readonly string[]): void => {
    for (const name of fs.readdirSync(absDir).sort(byByteOrder)) {
      const childSegments = [...segments, name];
      if (skip?.(childSegments)) continue;
      const abs = path.join(absDir, name);
      const stats = fs.lstatSync(abs);
      if (stats.isSymbolicLink()) {
        entries.push({ rel: `${prefix}${name}`, abs, size: stats.size, isLink: true });
        continue;
      }
      if (stats.isDirectory()) {
        recurse(abs, `${prefix}${name}/`, childSegments);
        continue;
      }
      entries.push({ rel: `${prefix}${name}`, abs, size: stats.size, isLink: false });
    }
  };
  recurse(root, '', []);
  return entries.sort((a, b) => byByteOrder(a.rel, b.rel));
}

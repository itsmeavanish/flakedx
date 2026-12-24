import path from 'node:path';
import { containsPath, linkOnTheWay, segmentProblem, splitSegments } from './paths.ts';

/** Where a workspace path resolved to, or why it may not. */
export type ConfineResult = { ok: true; path: string } | { ok: false; reason: string };

/**
 * Resolves a Model-supplied relative path inside `sandbox` (contracts section
 * 6). Refused, as a result the caller turns into an error Observation rather
 * than a throw: absolute paths, any colon (so alternate data streams and
 * drive letters never reach the filesystem), `..` that escapes, Windows
 * reserved names with or without an extension, names ending in a dot or a
 * space, and any path that passes through a symlink or junction. Containment
 * is checked case-insensitively on Windows.
 */
export function confine(sandbox: string, relativePath: string): ConfineResult {
  if (relativePath === '') return refuse('the path is empty');
  if (relativePath.includes(':')) {
    return refuse(`"${relativePath}" contains ":", but paths are relative and a colon can only be a drive letter or an alternate data stream`);
  }
  if (relativePath.startsWith('/') || relativePath.startsWith('\\') || path.isAbsolute(relativePath)) {
    return refuse(`"${relativePath}" is an absolute path; workspace paths are relative`);
  }
  const folded: string[] = [];
  for (const segment of splitSegments(relativePath)) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (folded.length === 0) return refuse(`"${relativePath}" escapes the sandbox`);
      folded.pop();
      continue;
    }
    const problem = segmentProblem(segment);
    if (problem !== null) return refuse(`"${relativePath}" is not allowed: ${problem}`);
    folded.push(segment);
  }
  const resolved = path.join(sandbox, ...folded);
  if (!containsPath(sandbox, resolved)) {
    return refuse(`"${relativePath}" resolves outside the sandbox`);
  }
  const link = linkOnTheWay(sandbox, folded);
  if (link !== null) {
    return refuse(`"${relativePath}" passes through "${link}", which is a symlink or junction`);
  }
  return { ok: true, path: resolved };
}

const refuse = (reason: string): ConfineResult => ({ ok: false, reason });

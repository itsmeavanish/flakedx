import fs from 'node:fs';

/**
 * The FlakeDx version a Diagnosis records and a resume checks (contracts
 * section 17): the package's own version, read once. A resume is refused when
 * the minor version differs — patch releases may change nothing a Tape or a
 * Diagnosis shape depends on, minor releases may.
 */

const pkg = JSON.parse(
  fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as { version?: unknown };

/** The running FlakeDx's version, from package.json. */
export const FLAKEDX_VERSION: string = typeof pkg.version === 'string' ? pkg.version : '0.0.0';

/** Whether a recorded version and this one agree on major and minor. */
export function versionsCompatible(recorded: string, current: string): boolean {
  const a = parse(recorded);
  const b = parse(current);
  return a !== null && b !== null && a.major === b.major && a.minor === b.minor;
}

function parse(version: string): { major: number; minor: number } | null {
  const match = /^(\d+)\.(\d+)\./.exec(version);
  if (match === null) return null;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

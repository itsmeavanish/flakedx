import type { ChildResult } from './child.ts';

/**
 * The Observation text of a child process (contracts section 7): the exit
 * status, then stdout under a heading, then stderr under a heading. One
 * trailing newline is dropped from each stream so the headings stand alone.
 */
export function childObservation(result: ChildResult): string {
  const status = result.timedOut
    ? `timed out after ${result.durationMs} ms`
    : result.exitCode === null
      ? 'killed by a signal'
      : `exit code ${result.exitCode}`;
  return `${status}\n--- stdout ---\n${trailing(result.stdout)}\n--- stderr ---\n${trailing(result.stderr)}`;
}

/** A nonzero exit or a timeout makes the Observation an error. */
export function isChildError(result: ChildResult): boolean {
  return result.timedOut || result.exitCode !== 0;
}

const trailing = (stream: string): string => (stream.endsWith('\n') ? stream.slice(0, -1) : stream);

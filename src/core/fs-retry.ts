import type { Services } from './services.ts';

/**
 * The wait before the second, third, fourth and fifth attempt. About 1.5 s in
 * all: a failed copy costs a Void, and replacing a Void costs a Model request.
 */
const DELAYS_MS = [100, 200, 400, 800];

/** The forms a Windows sharing violation and a directory still being deleted take. */
const TRANSIENT_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);

/**
 * Runs a filesystem `operation`, which may be synchronous or asynchronous.
 * Antivirus software on Windows holds fresh files for a moment, so a failure
 * whose code is `EBUSY`, `EPERM` or `ENOTEMPTY` is retried after a wait through
 * the injected sleeper: up to five attempts in all. Any other error, and the
 * last one after five, is rethrown unchanged for the caller to interpret.
 */
export async function withFsRetry<T>(
  services: Services,
  operation: () => T | Promise<T>,
): Promise<T> {
  for (let failedAttempts = 0; ; failedAttempts += 1) {
    try {
      return await operation();
    } catch (error) {
      // Five attempts in all, so the fifth failure has no wait left after it.
      if (failedAttempts === DELAYS_MS.length || !isTransient(error)) throw error;
      await services.sleeper.sleep(DELAYS_MS[failedAttempts]);
    }
  }
}

function isTransient(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    TRANSIENT_CODES.has(error.code)
  );
}

/**
 * Whether an error carries a Node filesystem `code` (`ENOENT`, `EEXIST`, …).
 * Shared by every module that interprets fs errors (lifted from the twins in
 * `tape` and `providers` when the second appeared).
 */
export function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code === code
  );
}

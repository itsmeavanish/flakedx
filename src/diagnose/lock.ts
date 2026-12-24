import { mkdir, open, readFile, stat, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { ApparatusError, isErrno, withFsRetry, type Services } from '../core/index.ts';

/**
 * The Diagnosis directory's lock (contracts section 17): created exclusively,
 * so a second process on the same directory fails instead of interleaving its
 * Samples with ours.
 *
 * Staleness. A lock names the pid and the start time of the process that took
 * it. A lock is stale — and is taken over — when its pid is no longer alive,
 * or when it is older than `STALE_LOCK_MS` even though some pid answers (a
 * reused pid must not hold a Diagnosis hostage forever). A lock that cannot be
 * parsed names no pid, so only its age can vouch for it: recent is a conflict,
 * old is stale. `force` takes over unconditionally.
 */

/** The lock file's name, inside the Diagnosis directory. */
export const LOCK_NAME = 'lock';

/**
 * How old a lock may be before it is taken over even though a pid answers.
 * Chosen as 24 hours: far beyond any legitimate Diagnosis, short of a pid
 * being reused for a long-lived process.
 */
export const STALE_LOCK_MS = 24 * 60 * 60 * 1000;

/** The lock file's content: who holds the Diagnosis. */
interface LockFile {
  pid: number;
  startedMs: number;
}

/** What taking the lock returns: the way to give it back. */
export interface LockHandle {
  /** Removes the lock file; a released lock can be taken again at once. */
  release(): Promise<void>;
}

export interface AcquireLockOptions {
  /** Take the lock even when another process holds it (`--force`). */
  readonly force?: boolean;
}

/** Takes the Diagnosis lock, or refuses while a live holder keeps it. */
export async function acquireLock(
  services: Services,
  dir: string,
  options: AcquireLockOptions,
): Promise<LockHandle> {
  const file = path.join(dir, LOCK_NAME);
  await withFsRetry(services, () => mkdir(dir, { recursive: true }));
  const ours: LockFile = { pid: process.pid, startedMs: services.clock.now() };
  const takeOver = async (): Promise<void> => {
    await withFsRetry(services, () => writeFile(file, `${JSON.stringify(ours)}\n`));
  };

  let handle: FileHandle | null = null;
  try {
    handle = await withFsRetry(services, () => open(file, 'wx'));
  } catch (error) {
    if (!isErrno(error, 'EEXIST')) throw error;
  }
  if (handle !== null) {
    try {
      await handle.writeFile(`${JSON.stringify(ours)}\n`);
    } finally {
      await handle.close();
    }
  } else {
    if (options.force !== true && (await holderIsLive(services, file))) {
      const held = await readLockFile(services, file);
      throw new ApparatusError(
        `${file} is held by another FlakeDx process (pid ${held === null ? 'unknown' : held.pid}); ` +
          `pass --force to take it over`,
      );
    }
    await takeOver();
  }

  let released = false;
  return {
    async release(): Promise<void> {
      if (released) return;
      released = true;
      await withFsRetry(services, () => unlink(file));
    },
  };
}

/** Reads the lock and decides whether its holder still looks alive. */
async function holderIsLive(services: Services, file: string): Promise<boolean> {
  const held = await readLockFile(services, file);
  const now = services.clock.now();
  if (held !== null) {
    if (now - held.startedMs > STALE_LOCK_MS) return false;
    return pidIsAlive(held.pid);
  }
  // No parseable holder: only the file's own age can say the lock was abandoned.
  let mtimeMs: number;
  try {
    mtimeMs = (await withFsRetry(services, () => stat(file))).mtimeMs;
  } catch {
    return false;
  }
  return now - mtimeMs <= STALE_LOCK_MS;
}

async function readLockFile(services: Services, file: string): Promise<LockFile | null> {
  let text: string;
  try {
    text = await withFsRetry(services, () => readFile(file, 'utf8'));
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text) as { pid?: unknown; startedMs?: unknown };
    if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid)) return null;
    if (typeof parsed.startedMs !== 'number' || !Number.isFinite(parsed.startedMs)) return null;
    return { pid: parsed.pid, startedMs: parsed.startedMs };
  } catch {
    return null;
  }
}

/**
 * Whether a pid answers, on this machine, now. Signal 0 delivers nothing: it
 * only asks. On Windows a live process we may not touch answers EPERM, which
 * still means alive.
 */
function pidIsAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

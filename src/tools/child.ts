import { spawn, spawnSync } from 'node:child_process';
import { ApparatusError, ConfigurationError, type Services } from '../core/index.ts';
import type { ChildPlan } from './child-plan.ts';

/** What one child-process execution reports (contracts section 7). */
export interface ChildResult {
  /** From the `exit` event; `null` when the process died to a signal. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** Capped to the first 12000 characters, a truncation line, the last 4000. */
  readonly stdout: string;
  readonly stderr: string;
  /** Measured on the injected clock. */
  readonly durationMs: number;
}

/** What `runChild` launches and where. */
export interface RunChildOptions {
  readonly plan: ChildPlan;
  /** The sandbox: a named command's working directory. */
  readonly cwd: string;
  /** The allowlisted child environment, already built. */
  readonly env: Record<string, string>;
  /** From the manifest's `timeoutMs`. */
  readonly timeoutMs: number;
}

/** How often the runner looks at the injected clock while a child runs. */
const POLL_MS = 20;
/** How long a force-killed child gets to report its `exit` event. */
const KILL_GRACE_MS = 5000;

/**
 * Runs one child process under the contract: stdin closed, stdout and stderr
 * captured separately, completion taken from the `exit` event (never `close` —
 * a detached grandchild can hold the pipes open), and on timeout the whole
 * process tree killed: `taskkill /PID <pid> /T /F` on Windows, the process
 * group on POSIX. Every wait goes through the injected sleeper, and the
 * timeout is measured on the injected clock.
 */
export async function runChild(services: Services, options: RunChildOptions): Promise<ChildResult> {
  const startedAt = services.clock.now();
  const child = launch(options);
  const stdout = new OutputCapture();
  const stderr = new OutputCapture();
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => stdout.append(chunk));
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => stderr.append(chunk));

  let exited = false;
  let exitCode: number | null = null;
  // A holder, so the callbacks' assignments stay visible to the loop below.
  const failure: { error: Error | null } = { error: null };
  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
  });
  child.on('error', (error) => {
    if (!exited && failure.error === null) failure.error = error;
  });

  let timedOut = false;
  while (!exited && failure.error === null) {
    if (services.clock.now() - startedAt >= options.timeoutMs) {
      timedOut = true;
      killTree(child.pid);
      await awaitExitAfterKill(services, () => exited);
      break;
    }
    await services.sleeper.sleep(POLL_MS);
  }
  if (failure.error !== null && !exited) {
    throw new ConfigurationError(`the child could not be started: ${failure.error.message}`, {
      cause: failure.error,
    });
  }
  return {
    exitCode,
    timedOut,
    stdout: stdout.text(),
    stderr: stderr.text(),
    durationMs: services.clock.now() - startedAt,
  };
}

/** Spawns per the plan: a `.cmd`/`.bat` shim through `cmd.exe`, else direct. */
function launch(options: RunChildOptions) {
  const common = {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    // POSIX children lead their own process group, so a timeout can kill the
    // group and any grandchild in it.
    detached: process.platform !== 'win32',
  };
  if (options.plan.kind === 'shell') {
    return spawn(options.plan.shell, options.plan.args, {
      ...common,
      // The command line is already exactly the string cmd must see.
      windowsVerbatimArguments: true,
    });
  }
  return spawn(options.plan.program, options.plan.args, common);
}

/** Kills the process tree: `taskkill /T /F` on Windows, the group on POSIX. */
function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Already gone: the `exit` event is the source of truth.
  }
}

/** Waits for the `exit` event after a force kill, but not forever. */
async function awaitExitAfterKill(services: Services, isExited: () => boolean): Promise<void> {
  const killedAt = services.clock.now();
  while (!isExited()) {
    if (services.clock.now() - killedAt > KILL_GRACE_MS) {
      throw new ApparatusError(`the child process tree could not be killed within ${KILL_GRACE_MS} ms`);
    }
    await services.sleeper.sleep(POLL_MS);
  }
}

/**
 * Captures a stream as it arrives, keeping only what the cap can ever show:
 * the first 12000 characters, the last 4000, and how many were dropped. A
 * hostile child emitting gigabytes cannot grow this.
 */
class OutputCapture {
  private total = 0;
  private head = '';
  private tail = '';

  append(chunk: string): void {
    this.total += chunk.length;
    const room = 12000 - this.head.length;
    if (room > 0) {
      this.head += chunk.slice(0, room);
      chunk = chunk.slice(room);
    }
    if (chunk.length > 0) this.tail = (this.tail + chunk).slice(-4000);
  }

  /** The capped stream, in the same shape `capChildOutput` produces. */
  text(): string {
    if (this.total <= 16000) return this.head + this.tail;
    return `${this.head}\n[truncated ${this.total - 16000} characters]\n${this.tail}`;
  }
}

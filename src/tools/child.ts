import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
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

/** What a child is launched with. */
export interface RunChildOptions {
  readonly plan: ChildPlan;
  /** The sandbox: a named command's working directory. */
  readonly cwd: string;
  /** The allowlisted child environment, already built. */
  readonly env: Record<string, string>;
  /** From the manifest's `timeoutMs`. */
  readonly timeoutMs: number;
}

/** A child process started under the contract, for a caller that talks to it while it runs. */
export interface SpawnedChild {
  /** The process id; undefined when the process could not be started. */
  readonly pid: number | undefined;
  /** True once the `exit` event was seen. */
  readonly exited: boolean;
  /** From the `exit` event: `null` while the child runs, and when it died to a signal. */
  readonly exitCode: number | null;
  /** The signal the child died to, when one did; `null` otherwise. */
  readonly signal: string | null;
  /** Why the child could not be started, when it could not; `null` otherwise. */
  readonly failure: Error | null;
  /** The captured stdout so far, capped as a finished child's is. */
  stdout(): string;
  /** The captured stderr so far, capped as a finished child's is. */
  stderr(): string;
  /** Kills the whole process tree: `taskkill /T /F` on Windows, the group on POSIX. */
  killTree(): void;
  /**
   * A start failure the launch itself raised, thrown as a configuration error
   * naming it. A child that started and exited, however it exited, passes.
   */
  throwIfNotStarted(): void;
}

/** How often the runner looks at the injected clock while a child runs. */
const POLL_MS = 20;
/** How long a force-killed child gets to report its `exit` event. */
const KILL_GRACE_MS = 5000;

/**
 * Starts one child under the contract (contracts section 7): stdin closed,
 * stdout and stderr captured separately, and completion taken from the `exit`
 * event, never `close` — a detached grandchild can hold the pipes open.
 * Nothing here waits: the caller watches the handle, or hands it to the
 * polling loop `runChild` runs.
 */
export function spawnChild(options: RunChildOptions): SpawnedChild {
  return new Handle(launch(options));
}

/**
 * Runs one child process under the contract: `spawnChild`, then a poll on the
 * injected clock until it exits or its timeout passes, when the whole tree is
 * killed. Every wait goes through the injected sleeper, and the timeout is
 * measured on the injected clock.
 */
export async function runChild(services: Services, options: RunChildOptions): Promise<ChildResult> {
  const startedAt = services.clock.now();
  const child = spawnChild(options);
  let timedOut = false;
  while (!child.exited && child.failure === null) {
    if (services.clock.now() - startedAt >= options.timeoutMs) {
      timedOut = true;
      child.killTree();
      await awaitExitAfterKill(services, () => child.exited);
      break;
    }
    await services.sleeper.sleep(POLL_MS);
  }
  child.throwIfNotStarted();
  return {
    exitCode: child.exitCode,
    timedOut,
    stdout: child.stdout(),
    stderr: child.stderr(),
    durationMs: services.clock.now() - startedAt,
  };
}

/** The handle over one launched process: its exit state, its captured output and its tree kill. */
class Handle implements SpawnedChild {
  private readonly child: ChildProcess;
  private readonly stdoutCapture: OutputCapture;
  private readonly stderrCapture: OutputCapture;
  private exitedState = false;
  private code: number | null = null;
  private signalName: string | null = null;
  // A holder, so the callback's assignment stays visible to the poll loop.
  private readonly failureState: { error: Error | null } = { error: null };

  constructor(child: ChildProcess) {
    this.child = child;
    this.stdoutCapture = new OutputCapture();
    this.stderrCapture = new OutputCapture();
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.stdoutCapture.append(chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => this.stderrCapture.append(chunk));
    child.on('exit', (code, signal) => {
      this.exitedState = true;
      this.code = code;
      this.signalName = signal;
    });
    child.on('error', (error) => {
      if (!this.exitedState && this.failureState.error === null) this.failureState.error = error;
    });
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get exited(): boolean {
    return this.exitedState;
  }

  get exitCode(): number | null {
    return this.code;
  }

  get signal(): string | null {
    return this.signalName;
  }

  get failure(): Error | null {
    return this.failureState.error;
  }

  stdout(): string {
    return this.stdoutCapture.text();
  }

  stderr(): string {
    return this.stderrCapture.text();
  }

  killTree(): void {
    const pid = this.child.pid;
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

  /** A start failure the launch itself raised: a configuration error naming it. */
  throwIfNotStarted(): void {
    if (this.failureState.error !== null && !this.exitedState) {
      throw new ConfigurationError(`the child could not be started: ${this.failureState.error.message}`, {
        cause: this.failureState.error,
      });
    }
  }
}

/** Spawns per the plan: a `.cmd`/`.bat` shim through `cmd.exe`, else direct. */
function launch(options: RunChildOptions): ChildProcess {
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

/** Waits for the `exit` event after a force kill, but not forever. */
export async function awaitExitAfterKill(services: Services, isExited: () => boolean): Promise<void> {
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

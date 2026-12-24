import fs from 'node:fs';
import path from 'node:path';
import { ConfigurationError } from '../core/index.ts';
import { buildCommandLine } from './command-line.ts';

/**
 * How one child process is to be launched: either a `.cmd`/`.bat` shim through
 * `cmd.exe /d /s /c` on Windows, or a resolved absolute program spawned
 * directly with no shell (contracts section 7).
 */
export type ChildPlan =
  | { readonly kind: 'shell'; readonly shell: string; readonly args: string[] }
  | { readonly kind: 'direct'; readonly program: string; readonly args: string[] };

/** What `planChild` needs to resolve a program. */
export interface PlanOptions {
  /** Relative programs resolve here: the sandbox the command will run in. */
  readonly sandbox: string;
  /** The `PATH` to search, already read from the parent environment. */
  readonly pathEnv: string;
  /** `process.platform` of this FlakeDx process. */
  readonly platform: string;
  /** `cmd.exe`, from the parent's `COMSPEC`, for the shell route. */
  readonly comspec: string;
  /** Names the command in errors, e.g. `command "run_tests"`. */
  readonly context: string;
}

/**
 * Resolves a manifest argv into a launch plan. The program becomes an absolute
 * path — at manifest load for named commands, so a program that cannot start is
 * found before any Sample runs — and a `.cmd`/`.bat` shim on Windows instead
 * goes through `cmd.exe`, with a command line built only from the manifest's
 * own argv, every argument quoted. No Model-supplied text can appear here: a
 * named command takes no arguments.
 */
/**
 * The plan options every in-process caller builds the same way: the sandbox
 * the child runs in, the parent environment's `PATH` and `COMSPEC`, this
 * process's platform, and the context that names the command in errors.
 */
export function hostPlanOptions(sandbox: string, context: string): PlanOptions {
  return {
    sandbox,
    pathEnv: process.env['PATH'] ?? '',
    platform: process.platform,
    comspec: process.env['ComSpec'] ?? 'cmd.exe',
    context,
  };
}

export function planChild(argv: readonly string[], options: PlanOptions): ChildPlan {
  if (argv.length === 0) {
    throw new ConfigurationError(`${options.context}: argv must not be empty`);
  }
  const program = argv[0];
  const resolved = resolveProgram(program, options);
  if (options.platform === 'win32' && isCmdShim(resolved)) {
    return { kind: 'shell', shell: options.comspec, args: ['/d', '/s', '/c', buildCommandLine(argv)] };
  }
  return { kind: 'direct', program: resolved, args: argv.slice(1) };
}

/**
 * Where the launch happens: absolute programs must exist as given, relative
 * programs resolve against the sandbox, and a bare name is searched in the
 * sandbox first — the child's working directory, as Windows' own search does —
 * then on `PATH` (Windows tries the exact name, then `.exe`, `.cmd`, `.bat`
 * and `.com`).
 */
function resolveProgram(program: string, options: PlanOptions): string {
  if (path.isAbsolute(program)) {
    if (fs.existsSync(program)) return program;
    throw unresolvable(program, options);
  }
  if (program.includes('/') || program.includes('\\')) {
    const resolved = path.resolve(options.sandbox, program);
    if (fs.existsSync(resolved)) return resolved;
    throw unresolvable(program, options);
  }
  const inSandbox = findInDir(options.sandbox, program, options.platform);
  if (inSandbox !== null) return inSandbox;
  const separator = options.platform === 'win32' ? ';' : ':';
  for (const dir of options.pathEnv.split(separator)) {
    if (dir === '') continue;
    const candidate = findInDir(dir, program, options.platform);
    if (candidate !== null) return candidate;
  }
  throw unresolvable(program, options);
}

/** One directory of the `PATH` search. */
function findInDir(dir: string, program: string, platform: string): string | null {
  if (platform === 'win32') {
    for (const extension of ['', '.exe', '.cmd', '.bat', '.com']) {
      const candidate = path.join(dir, `${program}${extension}`);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }
  const candidate = path.join(dir, program);
  return fs.existsSync(candidate) ? candidate : null;
}

/** A `.cmd` or `.bat` shim, whatever case the extension is written in. */
function isCmdShim(resolved: string): boolean {
  return /\.cmd$/i.test(resolved) || /\.bat$/i.test(resolved);
}

function unresolvable(program: string, options: PlanOptions): ConfigurationError {
  return new ConfigurationError(
    `${options.context}: the program "${program}" was not found on PATH or in the workspace`,
  );
}

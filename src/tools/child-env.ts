/**
 * The child-process environment of contracts section 7: an allowlist of
 * operating-system variables, passed through only when the parent actually has
 * them, plus the four `FLAKEDX_*` variables that carry time, randomness, the
 * workspace and the task directory to the child. Nothing else crosses — an API
 * key planted in the parent environment never reaches a child.
 */
export function childEnvironment(
  parentEnv: Record<string, string | undefined>,
  vars: {
    /** The draw seed for this one invocation; the caller draws it fresh. */
    seed: number;
    /** The Sample's clock offset, as its Tape recorded it. */
    clockOffsetMs: number;
    /** The sandbox the child runs in, also its working directory. */
    workspace: string;
    /** The Task directory, for tools that read task files. */
    taskDir: string;
  },
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of OS_VARIABLES) {
    const value = parentEnv[name];
    if (value !== undefined && value !== '') env[name] = value;
  }
  env['FLAKEDX_SEED'] = String(vars.seed);
  env['FLAKEDX_CLOCK_OFFSET_MS'] = String(vars.clockOffsetMs);
  env['FLAKEDX_WORKSPACE'] = vars.workspace;
  env['FLAKEDX_TASK_DIR'] = vars.taskDir;
  return env;
}

/**
 * The allowlist itself, in declaration order. `HOME` and `USERPROFILE` are both
 * listed: whichever the parent has crosses under its own name, so a POSIX child
 * finds `HOME` and a Windows child finds `USERPROFILE`.
 */
export const OS_VARIABLES: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'windir',
  'COMSPEC',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'LANG',
];

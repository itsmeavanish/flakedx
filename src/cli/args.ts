import type { Stage } from '../diagnose/state.ts';

/**
 * The command line's grammar (contracts section 20), as a pure function:
 * `flakedx diagnose <task-dir> [--k N] [--max-stage 0|1a|1b|2] [--provider NAME] [--model ID]
 * [--max-requests N] [--out DIR] [--resume <diagnosis-dir>] [--force]`
 * and `flakedx show <diagnosis-dir>`. A usage error is a value, not a thrown
 * error: the caller prints it and exits 1.
 */

/** The `diagnose` command's options; each is undefined when the flag is absent. */
export interface DiagnoseArgs {
  readonly kind: 'diagnose';
  readonly taskDir: string;
  readonly k?: number;
  readonly maxStage?: Stage;
  readonly provider?: string;
  readonly model?: string;
  readonly maxRequests?: number;
  readonly outDir?: string;
  readonly resumeDir?: string;
  readonly force?: boolean;
  /** Outside the published grammar: points the provider at a stubbed base URL (tests). */
  readonly baseUrl?: string;
  /** Outside the published grammar: where the daily ledger lives (hermetic tests). */
  readonly ledgerPath?: string;
}

/** The `show` command: `open` is false only when `--no-open` was given. */
export interface ShowArgs {
  readonly kind: 'show';
  readonly diagnosisDir: string;
  readonly open: boolean;
}

/** What a command line parses to. */
export type ParsedCommand = DiagnoseArgs | ShowArgs | { readonly kind: 'usage-error'; readonly message: string };

/** The whole grammar, printed beside every usage error. */
export const USAGE = [
  'usage: flakedx diagnose <task-dir> [--k N] [--max-stage 0|1a|1b|2] [--provider NAME] [--model ID]',
  '                   [--max-requests N] [--out DIR] [--resume <diagnosis-dir>] [--force]',
  '       flakedx show <diagnosis-dir> [--no-open]',
].join('\n');

const VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--k',
  '--max-stage',
  '--provider',
  '--model',
  '--max-requests',
  '--out',
  '--resume',
  '--base-url',
  '--ledger-path',
]);

/** The flags that stand alone, each belonging to one command: `--force` to `diagnose`, `--no-open` to `show`. */
const STANDING_FLAGS: Readonly<Record<'diagnose' | 'show', ReadonlySet<string>>> = {
  diagnose: new Set(['--force']),
  show: new Set(['--no-open']),
};
const STAGES: ReadonlySet<string> = new Set(['0', '1a', '1b', '2']);

/** Parses `argv` (without the program name) into one command. */
export function parseArgs(argv: readonly string[]): ParsedCommand {
  if (argv.length === 0) {
    return usage('a command is required');
  }
  const command = argv[0];
  if (command !== 'diagnose' && command !== 'show') {
    return usage(`unknown command "${command}"`);
  }

  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let index = 1; index < argv.length; index++) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      if (positional.length >= 1) return usage(`unexpected argument "${arg}"`);
      positional.push(arg);
      continue;
    }
    // A standing flag said twice is said once.
    if (STANDING_FLAGS[command].has(arg)) {
      flags.set(arg, true);
      continue;
    }
    if (!VALUE_FLAGS.has(arg) || command === 'show') return usage(`unknown flag "${arg}"`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) return usage(`${arg} needs a value`);
    flags.set(arg, value);
    index += 1;
  }

  if (command === 'show') {
    if (positional.length === 0) return usage('show needs a diagnosis directory');
    return { kind: 'show', diagnosisDir: positional[0], open: !flags.has('--no-open') };
  }

  if (positional.length === 0) return usage('diagnose needs a task directory');
  const parsedCount = (flag: string, name: string): number | undefined | { error: string } => {
    const value = flags.get(flag);
    if (typeof value !== 'string') return undefined;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return { error: `${name} must be an integer of at least 1, got "${value}"` };
    }
    return parsed;
  };
  const k = parsedCount('--k', '--k');
  if (typeof k === 'object' && k !== null && 'error' in k) return usage(k.error);
  const maxRequests = parsedCount('--max-requests', '--max-requests');
  if (typeof maxRequests === 'object' && maxRequests !== null && 'error' in maxRequests) {
    return usage(maxRequests.error);
  }
  const maxStage = flags.get('--max-stage');
  if (maxStage !== undefined && maxStage !== true && !STAGES.has(maxStage)) {
    return usage(`--max-stage must be one of 0, 1a, 1b, 2, got "${maxStage}"`);
  }
  const text = (flag: string): string | undefined => {
    const value = flags.get(flag);
    return typeof value === 'string' ? value : undefined;
  };

  return {
    kind: 'diagnose',
    taskDir: positional[0],
    k,
    maxStage: maxStage as Stage | undefined,
    provider: text('--provider'),
    model: text('--model'),
    maxRequests,
    outDir: text('--out'),
    resumeDir: text('--resume'),
    force: flags.get('--force') === true ? true : undefined,
    baseUrl: text('--base-url'),
    ledgerPath: text('--ledger-path'),
  };
}

function usage(message: string): { kind: 'usage-error'; message: string } {
  return { kind: 'usage-error', message };
}

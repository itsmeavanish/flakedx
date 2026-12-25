import { existsSync } from 'node:fs';
import path from 'node:path';
import { FlakeDxError, systemServices } from '../core/index.ts';
import { runDiagnose } from '../diagnose/index.ts';
import { parseArgs, USAGE, type ParsedCommand } from './args.ts';

export { launch, openerFor } from './open.ts';
export type { LaunchResult, Opener } from './open.ts';

/**
 * The command line (contracts section 20): argument parsing and dispatch.
 * Exit codes: 0 complete, 1 usage error, 2 apparatus or configuration
 * failure, 3 incomplete. Production services are created here, at the edge,
 * once per invocation.
 */

/** Where the CLI's words go; the bin entry uses the real console. */
export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

const defaultIo: CliIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

/** Runs one invocation and answers its exit code. Never throws. */
export async function runCli(argv: readonly string[], io: CliIo = defaultIo): Promise<number> {
  const parsed: ParsedCommand = parseArgs(argv);
  if (parsed.kind === 'usage-error') {
    io.err(`flakedx: ${parsed.message}`);
    io.err(USAGE);
    return 1;
  }
  if (parsed.kind === 'show') {
    return show(parsed.diagnosisDir, io);
  }
  try {
    const outcome = await runDiagnose({
      taskDir: parsed.taskDir,
      services: systemServices(),
      outDir: parsed.outDir,
      k: parsed.k,
      maxStage: parsed.maxStage,
      // No provider named means the Task's own Policy Model; a model without a
      // provider means the default provider (contracts section 20).
      provider: parsed.provider ?? (parsed.model !== undefined ? 'groq' : null),
      model: parsed.model ?? null,
      maxRequests: parsed.maxRequests ?? null,
      resumeDir: parsed.resumeDir,
      force: parsed.force,
      baseUrl: parsed.baseUrl,
      ledgerPath: parsed.ledgerPath,
      onProgress: (line) => io.out(line),
    });
    return outcome.exitCode;
  } catch (error) {
    if (error instanceof FlakeDxError) {
      io.err(`flakedx: ${error.class}: ${error.message}`);
      return 2;
    }
    io.err(`flakedx: unexpected failure: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

/** `flakedx show`: prints the artifact paths (ticket 14 opens the HTML). */
function show(diagnosisDir: string, io: CliIo): number {
  const dir = path.resolve(diagnosisDir);
  if (!existsSync(path.join(dir, 'diagnosis.json'))) {
    io.err(`flakedx: configuration: ${dir} holds no Diagnosis (no diagnosis.json)`);
    return 2;
  }
  for (const name of ['request.json', 'diagnosis.json', 'state.json', 'report.md', 'samples', 'experiments']) {
    const file = path.join(dir, name);
    io.out(existsSync(file) ? file : `${file} (absent)`);
  }
  return 0;
}

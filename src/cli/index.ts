import { existsSync } from 'node:fs';
import path from 'node:path';
import { FlakeDxError, systemServices } from '../core/index.ts';
import { readReport, runLiveBenchmark, runOfflineBenchmark, scoreMarkdown, scoreTable } from '../bench/index.ts';
import { runDiagnose } from '../diagnose/index.ts';
import { parseArgs, USAGE, type BenchReportArgs, type ParsedCommand } from './args.ts';
import { HTML_REPORT_FILE, REPORT_FILE } from '../report/index.ts';
import { openWithDefaultApp, type LaunchResult } from './open.ts';

export { launch, openWithDefaultApp, openerFor } from './open.ts';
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

/** How the CLI opens a file with the platform's default opener; production asks the platform. */
export type OpenFile = (file: string) => Promise<LaunchResult>;

/** What `show` needs beyond the console: how to open a file. An edge to the desktop, so a test passes its own rather than opening a window; nothing the measured apparatus consumes is replaced. */
export interface CliDeps {
  readonly open?: OpenFile;
}

const defaultIo: CliIo = {
  out: (line) => console.log(line),
  err: (line) => console.error(line),
};

/** Runs one invocation and answers its exit code. Never throws. */
export async function runCli(argv: readonly string[], io: CliIo = defaultIo, deps: CliDeps = {}): Promise<number> {
  const parsed: ParsedCommand = parseArgs(argv);
  if (parsed.kind === 'usage-error') {
    io.err(`flakedx: ${parsed.message}`);
    io.err(USAGE);
    return 1;
  }
  if (parsed.kind === 'show') {
    return show(parsed, io, deps.open ?? openWithDefaultApp);
  }
  if (parsed.kind === 'bench-report') {
    return guarded(io, () => benchReport(parsed, io));
  }
  if (parsed.kind === 'bench-offline') {
    return guarded(io, async () => {
      const outcome = await runOfflineBenchmark({
        tasksDir: parsed.tasksDir,
        replicates: parsed.replicates,
        outDir: parsed.outDir,
        services: systemServices(),
        onProgress: (line) => io.out(line),
      });
      return outcome.exitCode;
    });
  }
  if (parsed.kind === 'bench-live') {
    return guarded(io, async () => {
      const outcome = await runLiveBenchmark({
        taskDirs: parsed.taskDirs,
        // The default provider is the `diagnose` default (contracts section 20); no model named is its default model.
        provider: parsed.provider ?? 'groq',
        model: parsed.model ?? null,
        k: parsed.k,
        maxRequests: parsed.maxRequests ?? null,
        outDir: parsed.outDir,
        services: systemServices(),
        onProgress: (line) => io.out(line),
        baseUrl: parsed.baseUrl,
        ledgerPath: parsed.ledgerPath,
      });
      return outcome.exitCode;
    });
  }
  return guarded(io, async () => {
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
  });
}

/** Runs one command; a failure that escapes it is reported and is exit 2. */
async function guarded(io: CliIo, run: () => Promise<number>): Promise<number> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FlakeDxError) {
      io.err(`flakedx: ${error.class}: ${error.message}`);
      return 2;
    }
    io.err(`flakedx: unexpected failure: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

/** `flakedx bench report`: the score table from the result files alone. */
async function benchReport(parsed: BenchReportArgs, io: CliIo): Promise<number> {
  const reading = await readReport(parsed.files, systemServices());
  if (!reading.ok) {
    io.err(`flakedx: ${reading.reason}`);
    return 1;
  }
  const text = parsed.markdown === true ? scoreMarkdown(reading.results) : scoreTable(reading.results);
  // Line by line, as everything here is printed; a trailing newline is not a line.
  for (const line of text.replace(/\n$/, '').split('\n')) io.out(line);
  return 0;
}

/**
 * `flakedx show` (contracts section 20): prints the paths of the three
 * reports, then opens the page with the platform's default opener unless
 * told not to. It exits 0 whenever the directory holds a Diagnosis: a page
 * that is absent, or that will not open, is said on stderr and that is all.
 */
async function show(parsed: { readonly diagnosisDir: string; readonly open: boolean }, io: CliIo, openFile: OpenFile): Promise<number> {
  const dir = path.resolve(parsed.diagnosisDir);
  const json = path.join(dir, 'diagnosis.json');
  if (!existsSync(json)) {
    io.err(`flakedx: configuration: ${dir} holds no Diagnosis (no diagnosis.json)`);
    return 2;
  }
  const page = path.join(dir, HTML_REPORT_FILE);
  for (const file of [json, path.join(dir, REPORT_FILE), page]) {
    io.out(existsSync(file) ? file : `${file} (absent)`);
  }
  if (!parsed.open) return 0;
  if (!existsSync(page)) {
    io.err(`flakedx: ${page} is absent: this Diagnosis was written before HTML reports existed, so there is nothing to open.`);
    return 0;
  }
  io.err(`Opening ${page} with the platform's default opener.`);
  const result = await openFile(page);
  if (!result.ok) io.err(`flakedx: could not open ${page}: ${result.reason}`);
  return 0;
}

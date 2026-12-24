import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  ApparatusError,
  BudgetError,
  ConfigurationError,
  DailyLimitError,
  newDiagnosisId,
  newSampleId,
  withFsRetry,
  type JsonValue,
  type Services,
} from '../core/index.ts';
import { AGENT_PROFILE, runSample, type SampleResult } from '../agent/index.ts';
import {
  reverifyRuns,
  REVERIFY_REPEATS,
  type ReverifyEntry,
  type ReverifyResult,
} from '../experiments/index.ts';
import { createBudget, createProviderModel, PRESETS, type Budget } from '../providers/index.ts';
import { REPORT_FILE, diagnosisToMarkdown } from '../report/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { readTape, type Outcome } from '../tape/index.ts';
import { assembleDiagnosis, summarizeRun, type ReverifyFinding } from './assemble.ts';
import { acquireLock } from './lock.ts';
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from './persist.ts';
import {
  buildStateFile,
  deriveState,
  samplesDir,
  type DerivedState,
  type SampleSummary,
  type Stage,
  type StageStatus,
} from './state.ts';
import type { Diagnosis, DiagnoseConfig, DiagnosisRun } from './types.ts';
import { FLAKEDX_VERSION, versionsCompatible } from './version.ts';

/**
 * The orchestrator (contracts sections 17 and 20, ticket 07): create the
 * Diagnosis directory, collect k valid Runs — replacing Voids, aborting on
 * three consecutive ones — persist a state that is always re-derived from the
 * Tapes, and stop cleanly on a budget or a daily limit. Exit codes: 0 the
 * asked-for stage was reached; 3 stopped early by the budget or the allowance;
 * 2 an abort (the three-Void abort returns, other failures throw a
 * FlakeDxError after leaving an honest incomplete record behind).
 */

/** Three consecutive Voids while collecting Runs is an apparatus failure. */
const MAX_CONSECUTIVE_VOIDS = 3;

export interface DiagnoseOptions {
  /** The Task directory, as the command line named it. */
  readonly taskDir: string;
  /** Time, randomness and waiting; production passes systemServices(). */
  readonly services: Services;
  /** Where Diagnosis directories live; `runs/` when omitted. */
  readonly outDir?: string;
  /** How many valid Runs to collect; 10 when omitted. */
  readonly k?: number;
  /** The last stage to run; only `0` is implemented. */
  readonly maxStage?: Stage;
  /** The provider preset name, or null: the Task's own Policy Model. */
  readonly provider?: string | null;
  /** The model id within the provider, or null: the preset's default. */
  readonly model?: string | null;
  /** The Diagnosis-lifetime request cap, or null: no cap. */
  readonly maxRequests?: number | null;
  /** Resume this Diagnosis directory instead of starting one. */
  readonly resumeDir?: string;
  /** Take the lock even when another process holds it. */
  readonly force?: boolean;
  /** The provider's base URL; the preset's when omitted. Tests point this at a local server. */
  readonly baseUrl?: string;
  /** Where the daily ledger lives; `~/.flakedx/ledger.json` when omitted. */
  readonly ledgerPath?: string;
  /** Human output, one line at a time; the CLI wires this to stdout. */
  readonly onProgress?: (line: string) => void;
}

/** What a finished diagnose call came to. */
export interface DiagnoseOutcome {
  /** 0 complete, 3 stopped by budget or daily limit, 2 the three-Void abort. */
  readonly exitCode: 0 | 2 | 3;
  readonly diagnosisDir: string;
  readonly diagnosis: Diagnosis;
}

/** The `request.json` record (contracts section 17). */
interface RequestRecord {
  taskId: string;
  taskHash: string;
  flakedxVersion: string;
  config: DiagnoseConfig;
}

/** Runs one Diagnosis of one Task, start or resume to its end. */
export async function runDiagnose(options: DiagnoseOptions): Promise<DiagnoseOutcome> {
  const k = options.k ?? 10;
  if (!Number.isInteger(k) || k < 1) {
    throw new ConfigurationError(`--k must be an integer of at least 1, got ${k}`);
  }
  const maxStage: Stage = options.maxStage ?? '0';
  if (maxStage !== '0' && maxStage !== '1a') {
    throw new ApparatusError(
      `stage ${maxStage} is not implemented in this version; only --max-stage 0 and --max-stage 1a exist`,
    );
  }
  const provider = options.provider ?? null;
  if (provider !== null && !(provider in PRESETS)) {
    throw new ConfigurationError(
      `no provider named "${provider}"; known: ${Object.keys(PRESETS).join(', ')}`,
    );
  }
  const model = options.model ?? null;
  const services = options.services;
  const progress = (line: string): void => options.onProgress?.(line);

  const task = await loadTask(options.taskDir, services);
  let config: DiagnoseConfig = {
    k,
    maxStage,
    provider,
    model,
    maxRequests: options.maxRequests ?? null,
  };

  // The directory: resumed, or fresh under the out directory with an id drawn
  // from the caller's rng (cryptoRng at the edge, a seeded rng in tests).
  const diagnosisDir =
    options.resumeDir !== undefined
      ? path.resolve(options.resumeDir)
      : path.resolve(options.outDir ?? 'runs', newDiagnosisId(services.rng));

  let state = await deriveState(services, diagnosisDir);
  let record: RequestRecord;

  if (options.resumeDir === undefined) {
    await withFsRetry(services, () => mkdir(diagnosisDir, { recursive: true }));
    record = {
      taskId: task.manifest.id,
      taskHash: task.contentHash,
      flakedxVersion: FLAKEDX_VERSION,
      config: { ...config },
    };
  } else {
    record = await readRecord(services, diagnosisDir);
    if (record.taskHash !== task.contentHash) {
      throw new ConfigurationError(
        `the Task changed since this Diagnosis started (recorded hash ${record.taskHash}, ` +
          `now ${task.contentHash}); start a new Diagnosis instead`,
      );
    }
    if (!versionsCompatible(record.flakedxVersion, FLAKEDX_VERSION)) {
      throw new ConfigurationError(
        `this Diagnosis was recorded by FlakeDx ${record.flakedxVersion} and cannot be ` +
          `resumed by ${FLAKEDX_VERSION}`,
      );
    }
    // The recorded ask is the ask; only the budget cap may be moved, because
    // moving it is how a stopped Diagnosis is allowed to continue.
    if (options.k !== undefined && options.k !== record.config.k) {
      throw new ConfigurationError(
        `--k ${options.k} does not match this Diagnosis's recorded k ${record.config.k}`,
      );
    }
    if (provider !== record.config.provider || model !== record.config.model) {
      throw new ConfigurationError(
        'the provider and model must match the recorded Diagnosis ' +
          `(${record.config.provider ?? 'policy'}${record.config.model === null ? '' : `/${record.config.model}`})`,
      );
    }
    config = { ...config, k: record.config.k, maxStage: record.config.maxStage };
  }

  const lock = await acquireLock(services, diagnosisDir, { force: options.force === true });
  try {
    await withFsRetry(services, () => mkdir(samplesDir(diagnosisDir), { recursive: true }));
    await withFsRetry(services, () => mkdir(path.join(diagnosisDir, 'experiments'), { recursive: true }));
    if (options.resumeDir === undefined) {
      await writeJsonAtomic(services, path.join(diagnosisDir, 'request.json'), asJson(record));
    }

    // The budget spans the Diagnosis's lifetime: what earlier Samples (this
    // process or a previous one) already spent is charged before anything new.
    const budget: Budget | undefined =
      config.maxRequests === null ? undefined : createBudget({ maxRequests: config.maxRequests });
    budget?.charge(state.spent.requests, state.spent.tokens);

    const providerModel =
      provider === null
        ? null
        : await createProviderModel({
            preset: PRESETS[provider],
            services,
            model: model ?? undefined,
            // The profile owns the sampling (ticket 06, contract addition 8).
            sampling: AGENT_PROFILE.sampling,
            baseUrl: options.baseUrl,
            ledgerPath: options.ledgerPath,
            budget,
          });
    // The key, when there is one, must never reach a Tape.
    const secrets = provider === null ? [] : secretsOf(PRESETS[provider].envVar);

    progress(
      `diagnosis ${path.basename(diagnosisDir)}: collecting ${config.k} valid Runs of ` +
        `${task.manifest.id} (${provider === null ? 'policy Model' : `${provider}${model === null ? '' : `/${model}`}`})`,
    );

    let stopReason: string | null = null;
    let aborted = false;
    let consecutiveVoids = 0;

    while (validRuns(state) < config.k) {
      if (budget?.shouldStop() === true) {
        stopReason = 'budget';
        break;
      }
      const sampleId = newSampleId(services.rng);
      let result: SampleResult;
      try {
        result = await runSample({
          task,
          model: providerModel ?? undefined,
          sampleId,
          sampleDir: path.join(samplesDir(diagnosisDir), sampleId),
          services,
          shouldStop: budget?.shouldStop,
          secrets,
        });
      } catch (error) {
        if (error instanceof DailyLimitError || error instanceof BudgetError) {
          stopReason = error instanceof DailyLimitError ? 'daily-limit' : 'budget';
          break;
        }
        // A mid-collection abort still leaves an honest, incomplete record.
        state = await deriveState(services, diagnosisDir);
        await writeDiagnosisFiles({
          services, diagnosisDir, task, config, state, runs: [], complete: false,
          stoppedReason: 'stopped by a failure', reachedStage: '0', reverify: null, stage1a: 'pending',
        });
        throw error;
      }
      // A Policy Model's calls are charged from its result (ticket 06): the
      // provider client charges only itself.
      if (providerModel === null && budget !== undefined) {
        budget.charge(result.requests, result.tokens);
      }
      state = await deriveState(services, diagnosisDir);
      await writeJsonAtomic(
        services,
        path.join(diagnosisDir, 'state.json'),
        buildStateFile(state, 'running'),
      );
      const budgetText =
        budget === undefined ? '' : `, budget ${budget.spent.requests}/${budget.cap.maxRequests} requests`;
      progress(
        `sample ${sampleId} (${result.kind}): ${outcomeText(result.void, result.outcome)}, ` +
          `requests ${result.requests}${budgetText}`,
      );

      if (result.void === 'budget') {
        stopReason = 'budget';
        break;
      }
      if (result.void !== null) {
        consecutiveVoids += 1;
        if (consecutiveVoids >= MAX_CONSECUTIVE_VOIDS) {
          stopReason = 'three consecutive Voids';
          aborted = true;
          break;
        }
      } else {
        consecutiveVoids = 0;
      }
    }

    // ---- Stage 1a: the Verifier replay (spec section J) -------------------
    // Stage 0 decided the Task is worth continuing on (k valid Runs, at least
    // one failing — flaky or all-fail, and the procedure re-checks in both
    // cases). The stage costs no Model requests, so the budget cannot stop it.
    const stage0Complete = stopReason === null;
    const valid = state.samples.filter(
      (sample): sample is SampleSummary & { outcome: Outcome } => sample.outcome !== null,
    );
    const fails = valid.filter((sample) => sample.outcome === 'fail').length;

    let reachedStage: Stage = '0';
    let reverify: ReverifyFinding | null = null;
    let stage1aStatus: StageStatus = 'pending';
    if (stage0Complete && config.maxStage === '1a' && fails > 0) {
      reachedStage = '1a';
      stage1aStatus = 'running';
      progress(`stage 1a: re-verifying ${valid.length} Runs' final workspaces (no model requests)`);
      try {
        const result = await runStage1a(services, diagnosisDir, task, valid, progress);
        for (const problem of result.problems) {
          progress(`stage 1a: Run ${problem.sampleId} could not be re-checked: ${problem.reason}`);
        }
        reverify = {
          flakyVerifier: result.flakyVerifier,
          unstableRuns: [...result.unstableRuns],
          rechecked: result.entries.filter((entry) => entry.repeats.length > 0).length,
        };
        stage1aStatus = 'done';
        progress(
          `stage 1a: the Verifier is ${result.flakyVerifier ? 'flaky' : 'stable'}; ` +
            `${result.unstableRuns.length} of ${valid.length} Runs unstable`,
        );
      } catch (error) {
        // An abort inside Stage 1a still leaves an honest, incomplete record
        // that names the stage it died in.
        state = await deriveState(services, diagnosisDir);
        const partialRuns = await readRunSummaries(services, diagnosisDir, state);
        await writeDiagnosisFiles({
          services, diagnosisDir, task, config, state, runs: partialRuns, complete: false,
          stoppedReason: 'stopped by a failure', reachedStage: '1a', reverify: null, stage1a: 'stopped',
        });
        throw error;
      }
    }

    const complete = stage0Complete;
    const runs = await readRunSummaries(services, diagnosisDir, state);
    const diagnosis = await writeDiagnosisFiles({
      services,
      diagnosisDir,
      task,
      config,
      state,
      runs,
      complete,
      stoppedReason: stopReason,
      reachedStage,
      reverify,
      stage1a: stage1aStatus,
    });
    if (!complete && (stopReason === 'budget' || stopReason === 'daily-limit')) {
      progress(
        `${stopReason === 'budget' ? 'request budget' : 'daily allowance'} exhausted at ` +
          `${validRuns(state)} of ${config.k} Runs; resume with: ` +
          `flakedx diagnose ${options.taskDir} --resume ${diagnosisDir}`,
      );
    }
    if (aborted) {
      progress(`three consecutive Voids aborted the collection at ${validRuns(state)} of ${config.k} Runs`);
    }
    return { exitCode: complete ? 0 : aborted ? 2 : 3, diagnosisDir, diagnosis };
  } finally {
    await lock.release();
  }
}

/** Everything writing the Diagnosis's three files needs, in one place. */
interface WriteDiagnosisInput {
  readonly services: Services;
  readonly diagnosisDir: string;
  readonly task: LoadedTask;
  readonly config: DiagnoseConfig;
  readonly state: DerivedState;
  readonly runs: DiagnosisRun[];
  /** Whether the stage the command asked for was reached. */
  readonly complete: boolean;
  /** Why it stopped, when it is not complete. */
  readonly stoppedReason: string | null;
  /** The last stage the procedure actually reached. */
  readonly reachedStage: Stage;
  /** Stage 1a's finding, or null when Stage 1a did not run. */
  readonly reverify: ReverifyFinding | null;
  /** Stage 1a's status in `state.json`; `pending` when it never started. */
  readonly stage1a: StageStatus;
}

/** Writes `diagnosis.json`, `report.md` and the state's final status. */
async function writeDiagnosisFiles(input: WriteDiagnosisInput): Promise<Diagnosis> {
  const { services, diagnosisDir, task, config, state, runs, complete } = input;
  const diagnosis = assembleDiagnosis({
    diagnosisId: path.basename(diagnosisDir),
    task: { id: task.manifest.id, title: task.manifest.title, hash: task.contentHash },
    config,
    state,
    runs,
    complete,
    stoppedReason: input.stoppedReason,
    reachedStage: input.reachedStage,
    reverify: input.reverify,
  });
  await writeJsonAtomic(
    services,
    path.join(diagnosisDir, 'state.json'),
    buildStateFile(state, complete ? 'done' : 'stopped', input.stage1a),
  );
  await writeJsonAtomic(services, path.join(diagnosisDir, 'diagnosis.json'), asJson(diagnosis));
  await writeTextAtomic(
    services,
    path.join(diagnosisDir, REPORT_FILE),
    diagnosisToMarkdown(diagnosis),
  );
  return diagnosis;
}

/** How many valid Runs the state holds: the loop's goal. */
function validRuns(state: DerivedState): number {
  return state.samples.filter((sample) => sample.outcome !== null).length;
}

function outcomeText(voidReason: string | null, outcome: 'pass' | 'fail' | null): string {
  if (voidReason !== null) return `void (${voidReason})`;
  return outcome ?? 'incomplete';
}

async function readRecord(services: Services, diagnosisDir: string): Promise<RequestRecord> {
  const value = (await readJsonFile(path.join(diagnosisDir, 'request.json'), services)) as {
    taskId?: unknown;
    taskHash?: unknown;
    flakedxVersion?: unknown;
    config?: unknown;
  };
  const config = (value.config ?? {}) as Record<string, unknown>;
  const maxStage = config.maxStage;
  if (
    typeof value.taskId !== 'string' ||
    typeof value.taskHash !== 'string' ||
    typeof value.flakedxVersion !== 'string' ||
    typeof config.k !== 'number' ||
    (maxStage !== '0' && maxStage !== '1a' && maxStage !== '1b' && maxStage !== '2')
  ) {
    throw new ConfigurationError(`${diagnosisDir}${path.sep}request.json is not a Diagnosis request record`);
  }
  return {
    taskId: value.taskId,
    taskHash: value.taskHash,
    flakedxVersion: value.flakedxVersion,
    config: {
      k: config.k,
      maxStage,
      provider: typeof config.provider === 'string' ? config.provider : null,
      model: typeof config.model === 'string' ? config.model : null,
      maxRequests: typeof config.maxRequests === 'number' ? config.maxRequests : null,
    },
  };
}

/** The valid Runs' Step summaries, re-read from their Tapes. */
async function readRunSummaries(
  services: Services,
  diagnosisDir: string,
  state: DerivedState,
): Promise<DiagnosisRun[]> {
  const runs: DiagnosisRun[] = [];
  for (const sample of state.samples) {
    if (sample.outcome === null) continue;
    const read = await readTape(path.join(samplesDir(diagnosisDir), sample.sampleId), services);
    runs.push(await summarizeRun(read));
  }
  return runs;
}

/** The Stage 1a experiment record's file (contracts section 17). */
function reverifyRecordFile(diagnosisDir: string): string {
  return path.join(diagnosisDir, 'experiments', 'reverify.json');
}

/**
 * Runs Stage 1a, or reuses the record a previous process already wrote for
 * exactly these Runs: the record is the result, trusted the way the Tapes are
 * once its shape checks out. A record that is absent, unparseable or does not
 * match the Runs makes the stage simply run again — it costs no requests.
 */
async function runStage1a(
  services: Services,
  diagnosisDir: string,
  task: LoadedTask,
  valid: readonly (SampleSummary & { outcome: Outcome })[],
  progress: (line: string) => void,
): Promise<ReverifyResult> {
  const runIds = valid.map((sample) => sample.sampleId);
  const existing = await readReverifyRecord(services, diagnosisDir);
  if (
    existing !== null &&
    existing.length === runIds.length &&
    existing.every(
      (entry, index) =>
        entry.sampleId === runIds[index] && entry.originalOutcome === valid[index].outcome,
    )
  ) {
    progress('stage 1a: the experiment record on disk already covers these Runs; it is reused');
    const unstableRuns = existing.filter((entry) => entry.unstable).map((entry) => entry.sampleId);
    return {
      entries: existing,
      flakyVerifier: unstableRuns.length > 0,
      unstableRuns,
      // The per-Run reasons are transient; the caveat is re-derived from the
      // record's own repeats.
      problems: [],
    };
  }
  const result = await reverifyRuns({
    task,
    services,
    runs: valid.map((sample) => ({ sampleId: sample.sampleId, outcome: sample.outcome })),
    samplesDir: samplesDir(diagnosisDir),
    reverifyDir: path.join(diagnosisDir, 'experiments', 'reverify'),
  });
  await writeJsonAtomic(services, reverifyRecordFile(diagnosisDir), reverifyRecordJson(result.entries));
  return result;
}

/** The record as `experiments/reverify.json` holds it (contracts section 17). */
function reverifyRecordJson(entries: readonly ReverifyEntry[]): JsonValue {
  return entries.map((entry) => ({
    sampleId: entry.sampleId,
    originalOutcome: entry.originalOutcome,
    repeats: [...entry.repeats],
    unstable: entry.unstable,
  }));
}

/** Reads the record; null when it is absent, unparseable or not well-formed. */
async function readReverifyRecord(
  services: Services,
  diagnosisDir: string,
): Promise<readonly ReverifyEntry[] | null> {
  let value: JsonValue;
  try {
    value = await readJsonFile(reverifyRecordFile(diagnosisDir), services);
  } catch {
    return null;
  }
  return checkedReverifyEntries(value);
}

/** The record's shape, checked as strictly as the state is: exactly the four
 * fields, outcomes in {pass, fail}, five repeats or none (a Run that could not
 * be re-checked), and `unstable` agreeing with its own data. */
function checkedReverifyEntries(value: JsonValue): readonly ReverifyEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: ReverifyEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (Object.keys(record).length !== 4) return null;
    if (
      typeof record['sampleId'] !== 'string' ||
      (record['originalOutcome'] !== 'pass' && record['originalOutcome'] !== 'fail') ||
      typeof record['unstable'] !== 'boolean' ||
      !Array.isArray(record['repeats'])
    ) {
      return null;
    }
    const repeats: Outcome[] = [];
    for (const repeat of record['repeats']) {
      if (repeat !== 'pass' && repeat !== 'fail') return null;
      repeats.push(repeat);
    }
    if (repeats.length !== 0 && repeats.length !== REVERIFY_REPEATS) return null;
    if (repeats.some((outcome) => outcome !== record['originalOutcome']) !== record['unstable']) {
      return null;
    }
    entries.push({
      sampleId: record['sampleId'],
      originalOutcome: record['originalOutcome'],
      repeats,
      unstable: record['unstable'],
    });
  }
  return entries;
}

/** The API key of a live provider, when the environment holds one. */
function secretsOf(envVar: string): string[] {
  const key = process.env[envVar];
  return typeof key === 'string' && key !== '' ? [key] : [];
}

/** The cast the write path needs: the writer's canonical serialisation is the enforcement point. */
function asJson(value: unknown): JsonValue {
  return value as JsonValue;
}

// The module's whole surface: the orchestrator, the pieces tickets 09+ build
// the later stages from, and the types they agree on.
export { FLAKEDX_VERSION, versionsCompatible } from './version.ts';
export { acquireLock, LOCK_NAME, STALE_LOCK_MS } from './lock.ts';
export type { AcquireLockOptions, LockHandle } from './lock.ts';
export { assembleDiagnosis, summarizeRun } from './assemble.ts';
export type { AssembleInput } from './assemble.ts';
export { buildStateFile, deriveState, samplesDir, STAGES } from './state.ts';
export type { DerivedState, SampleSummary, Stage, StageStatus } from './state.ts';
export type {
  Diagnosis,
  DiagnosisAction,
  DiagnosisAttribution,
  DiagnosisRun,
  DiagnosisStep,
  DiagnoseConfig,
  Stage0,
} from './types.ts';
export { readJsonFile, writeJsonAtomic, writeTextAtomic } from './persist.ts';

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
import { createBudget, createProviderModel, PRESETS, type Budget } from '../providers/index.ts';
import { REPORT_FILE, diagnosisToMarkdown } from '../report/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { readTape } from '../tape/index.ts';
import { assembleDiagnosis, summarizeRun, type ReverifyFinding } from './assemble.ts';
import { acquireLock } from './lock.ts';
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from './persist.ts';
import { buildStateFile, deriveState, samplesDir, type DerivedState, type Stage } from './state.ts';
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
  if (maxStage !== '0') {
    throw new ApparatusError(
      `stage ${maxStage} is not implemented in this version; only --max-stage 0 exists`,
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
        await writeDiagnosisFiles(
          services, diagnosisDir, task, config, state, [], false, 'stopped by a failure', '0', null,
        );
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

    const complete = stopReason === null;
    const runs = await readRunSummaries(services, diagnosisDir, state);
    const diagnosis = await writeDiagnosisFiles(
      services,
      diagnosisDir,
      task,
      config,
      state,
      runs,
      complete,
      stopReason,
      '0',
      null,
    );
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

/** Writes `diagnosis.json`, `report.md` and the state's final status. */
async function writeDiagnosisFiles(
  services: Services,
  diagnosisDir: string,
  task: LoadedTask,
  config: DiagnoseConfig,
  state: DerivedState,
  runs: DiagnosisRun[],
  complete: boolean,
  stoppedReason: string | null,
  reachedStage: Stage,
  reverify: ReverifyFinding | null,
): Promise<Diagnosis> {
  const diagnosis = assembleDiagnosis({
    diagnosisId: path.basename(diagnosisDir),
    task: { id: task.manifest.id, title: task.manifest.title, hash: task.contentHash },
    config,
    state,
    runs,
    complete,
    stoppedReason,
    reachedStage,
    reverify,
  });
  await writeJsonAtomic(
    services,
    path.join(diagnosisDir, 'state.json'),
    buildStateFile(state, complete ? 'done' : 'stopped'),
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

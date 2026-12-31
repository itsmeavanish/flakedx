import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  ApparatusError,
  BudgetError,
  canonicalJson,
  ConfigurationError,
  DailyLimitError,
  newDiagnosisId,
  newSampleId,
  withFsRetry,
  type JsonValue,
  type Services,
} from '../core/index.ts';
import { AGENT_PROFILE, AGENT_PROFILE_VERSION, runSample, type SampleResult } from '../agent/index.ts';
import {
  classifyKey,
  collectProbeKeys,
  isMaterial,
  plannedReps,
  probeRequests,
  PROBE_FAILING_REPS,
  PROBE_OTHER_KEYS,
  PROBE_OTHER_REPS,
  unreconstructableReason,
  replayFailingRuns,
  reverifyRuns,
  REVERIFY_REPEATS,
  type KeyClassification,
  type ProbeEntry,
  type ProbeKey,
  type ProbeProblem,
  type ProbeResult,
  type RecordedAnswer,
  type ReplayEntry,
  type ReplaysResult,
  type ReverifyEntry,
  type ReverifyResult,
} from '../experiments/index.ts';
import { createBudget, createProviderModel, PRESETS, type Budget } from '../providers/index.ts';
import { HTML_REPORT_FILE, REPORT_FILE, diagnosisToHtml, diagnosisToMarkdown } from '../report/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { readTape, type Outcome } from '../tape/index.ts';
import { answeredActions, assembleDiagnosis, summarizeRun } from './assemble.ts';
import type { ProbeFinding, ReplayFindingEntry } from './procedure.ts';
import type { AgentIdentity } from './procedure.ts';
import { acquireLock } from './lock.ts';
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from './persist.ts';
import {
  buildStateFile,
  deriveState,
  finishedCost,
  finishedOutcome,
  otherAgentProfiles,
  samplesDir,
  stageAtLeast,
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

/** The config's `scriptedReplays` default: twelve replays per failing Run (spec section H). */
const SCRIPTED_REPLAYS_DEFAULT = 12;

export interface DiagnoseOptions {
  /** The Task directory, as the command line named it. */
  readonly taskDir: string;
  /** Time, randomness and waiting; production passes systemServices(). */
  readonly services: Services;
  /** Where Diagnosis directories live; `runs/` when omitted. */
  readonly outDir?: string;
  /** How many valid Runs to collect; 10 when omitted. */
  readonly k?: number;
  /** The last stage to run; `2` when omitted (contracts section 20's default, now that it exists). */
  readonly maxStage?: Stage;
  /** How many Scripted replays each failing Run gets at stage 1b; 12 when omitted. */
  readonly scriptedReplays?: number;
  /** Live Probe repetitions per key on failing paths at stage 2; 20 when omitted. */
  readonly probeFailingReps?: number;
  /** Live Probe repetitions per key elsewhere at stage 2; 5 when omitted. */
  readonly probeOtherReps?: number;
  /** How many keys off the failing paths stage 2 probes at most; 30 when omitted. */
  readonly probeOtherKeys?: number;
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

/** The profile every Tape of this Task's Diagnosis records: the reference Agent's version, or the external Agent's declared fingerprint (contracts sections 17 and 24.8). */
function agentOf(task: LoadedTask): AgentIdentity {
  const agent = task.manifest.agent;
  return agent === null
    ? { kind: 'reference', profile: AGENT_PROFILE_VERSION }
    : { kind: 'external', profile: agent.profile };
}

/** Who recorded the Samples a resume refuses, each other profile once; a Tape that records none is said so. */
function recordedBy(profiles: readonly (string | null)[], kind: AgentIdentity['kind']): string {
  const named = kind === 'reference' ? "FlakeDx's reference Agent" : 'an external Agent';
  return profiles
    .map((profile) => (profile === null ? 'an Agent whose profile its Tape does not record' : `${named} at profile ${profile}`))
    .join(' and ');
}

/**
 * The values that must never reach a Tape: the provider's key, when there is
 * one, and the values of every variable an external Agent and its Tool runner
 * were declared to receive (contracts sections 24.1 and 24.8). A declared
 * variable the parent does not have contributes nothing.
 */
function secretsOfTask(task: LoadedTask, provider: string | null): string[] {
  const secrets = provider === null ? [] : secretsOf(PRESETS[provider]!.envVar);
  const agent = task.manifest.agent;
  if (agent === null) return secrets;
  const names = [...agent.env, ...(agent.toolRunner?.env ?? [])];
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined && value !== '' && !secrets.includes(value)) secrets.push(value);
  }
  return secrets;
}

/** Runs one Diagnosis of one Task, start or resume to its end. */
export async function runDiagnose(options: DiagnoseOptions): Promise<DiagnoseOutcome> {
  const k = options.k ?? 10;
  if (!Number.isInteger(k) || k < 1) {
    throw new ConfigurationError(`--k must be an integer of at least 1, got ${k}`);
  }
  const maxStage: Stage = options.maxStage ?? '2';
  const scriptedReplays = options.scriptedReplays ?? SCRIPTED_REPLAYS_DEFAULT;
  if (!Number.isInteger(scriptedReplays) || scriptedReplays < 1) {
    throw new ConfigurationError(
      `scriptedReplays must be an integer of at least 1, got ${scriptedReplays}`,
    );
  }
  const probeFailingReps = options.probeFailingReps ?? PROBE_FAILING_REPS;
  if (!Number.isInteger(probeFailingReps) || probeFailingReps < 1) {
    throw new ConfigurationError(
      `probeFailingReps must be an integer of at least 1, got ${probeFailingReps}`,
    );
  }
  const probeOtherReps = options.probeOtherReps ?? PROBE_OTHER_REPS;
  if (!Number.isInteger(probeOtherReps) || probeOtherReps < 1) {
    throw new ConfigurationError(
      `probeOtherReps must be an integer of at least 1, got ${probeOtherReps}`,
    );
  }
  const probeOtherKeys = options.probeOtherKeys ?? PROBE_OTHER_KEYS;
  if (!Number.isInteger(probeOtherKeys) || probeOtherKeys < 0) {
    throw new ConfigurationError(
      `probeOtherKeys must be an integer of at least 0, got ${probeOtherKeys}`,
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
  if (provider !== null && task.manifest.agent !== null) {
    // An external Agent brings its own Model and calls it in its own process
    // (contracts section 24.8): there is nothing here for a preset to answer.
    throw new ConfigurationError(
      `--provider ${provider} was given, and task ${task.manifest.id} names an external Agent: it brings its own Model`,
    );
  }
  let config: DiagnoseConfig = {
    k,
    maxStage,
    provider,
    model,
    maxRequests: options.maxRequests ?? null,
    scriptedReplays,
    probeFailingReps,
    probeOtherReps,
    probeOtherKeys,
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
    // One Diagnosis is the Runs of one Agent (contracts section 17): every Tape
    // says which profile produced it, and Runs of two Agents cannot share a
    // pass rate, a set of verdicts, or the caveat that names one Agent. The
    // profile is the Task's: the reference Agent's version, or the external
    // Agent's declared fingerprint.
    const agent = agentOf(task);
    const foreign = state.samples.filter((sample) => sample.agentProfileVersion !== agent.profile);
    if (foreign.length > 0) {
      throw new ConfigurationError(
        `${foreign.length} of this Diagnosis's ${state.samples.length} Samples ${foreign.length === 1 ? 'was' : 'were'} recorded by ` +
          `${recordedBy(otherAgentProfiles(state, agent.profile), agent.kind)}, not by ${agent.kind === 'reference' ? 'the reference Agent' : 'the external Agent'} at profile ` +
          `${agent.profile} that is running now; a Diagnosis is of one Agent, so start a new Diagnosis instead`,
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
    config = {
      ...config,
      k: record.config.k,
      maxStage: record.config.maxStage,
      scriptedReplays: record.config.scriptedReplays,
      probeFailingReps: record.config.probeFailingReps,
      probeOtherReps: record.config.probeOtherReps,
      probeOtherKeys: record.config.probeOtherKeys,
    };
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
    // The key, when there is one, must never reach a Tape; nor must a value
    // an external Agent was declared to receive.
    const secrets = secretsOfTask(task, provider);

    // The first line says whose Model the Runs cost: a Policy Model's, a
    // provider's, or the external Agent's own.
    const agent = task.manifest.agent;
    progress(
      `diagnosis ${path.basename(diagnosisDir)}: collecting ${config.k} valid Runs of ${task.manifest.id} (` +
        (agent === null
          ? provider === null
            ? 'policy Model'
            : `${provider}${model === null ? '' : `/${model}`}`
          : `external Agent "${agent.profile}"`) +
        ')',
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
        // A mid-collection abort still leaves an honest, incomplete record,
        // with whatever Runs finished so far. Writing it is best effort: the
        // failure that stopped the collection is the error reported.
        try {
          state = await deriveState(services, diagnosisDir);
          await writeDiagnosisFiles({
            services, diagnosisDir, task, config, state, runs: await readRunSummaries(services, diagnosisDir, state),
            complete: false, stoppedReason: 'stopped by a failure', reachedStage: '0', reverify: null, replays: null,
            stage1a: 'pending', stage1b: 'pending', probe: null, stage2: 'pending',
          });
        } catch (recordError) {
          progress(`the incomplete Diagnosis could not be written: ${String(recordError)}`);
        }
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
    const failing = valid.filter((sample) => sample.outcome === 'fail');
    const fails = failing.length;

    let reachedStage: Stage = '0';
    let reverify: readonly ReverifyEntry[] | null = null;
    let stage1aStatus: StageStatus = 'pending';
    if (stage0Complete && stageAtLeast(config.maxStage, '1a') && fails > 0) {
      reachedStage = '1a';
      stage1aStatus = 'running';
      progress(`stage 1a: re-verifying ${valid.length} Runs' final workspaces (no model requests)`);
      try {
        const result = await runStage1a(services, diagnosisDir, task, valid, progress);
        for (const problem of result.problems) {
          progress(`stage 1a: Run ${problem.sampleId} could not be re-checked: ${problem.reason}`);
        }
        reverify = result.entries;
        stage1aStatus = 'done';
        // A stage that re-checked nothing has made no finding: the line says so, not "stable" (review, finding 4).
        const notRechecked = result.entries.filter((entry) => entry.repeats.length === 0).length;
        progress(
          notRechecked === result.entries.length
            ? 'stage 1a: no Run could be re-checked, so the Verifier is neither shown stable nor shown flaky'
            : `stage 1a: the Verifier is ${result.flakyVerifier ? 'flaky' : 'stable'}; ` +
                `${result.unstableRuns.length} of ${valid.length} Runs unstable` +
                (notRechecked > 0 ? `; ${notRechecked} of ${valid.length} Runs could not be re-checked` : ''),
        );
      } catch (error) {
        // An abort inside Stage 1a still leaves an honest, incomplete record
        // that names the stage it died in.
        state = await deriveState(services, diagnosisDir);
        const partialRuns = await readRunSummaries(services, diagnosisDir, state);
        await writeDiagnosisFiles({
          services, diagnosisDir, task, config, state, runs: partialRuns, complete: false,
          stoppedReason: 'stopped by a failure', reachedStage: '1a', reverify: null, stage1a: 'stopped',
          replays: null, stage1b: 'pending', probe: null, stage2: 'pending',
        });
        throw error;
      }
    }

    // ---- Stage 1b: the Scripted replay (spec section J) -------------------
    // Unconditional after 1a: EVERY failing Run gets its replays whatever the
    // re-verify outcome was — the spec's verdict table is what combines the
    // two findings (ticket 12), not the stage's gating. Costs no Model
    // requests, so the budget cannot stop it either.
    let replays: readonly ReplayFindingEntry[] | null = null;
    let replaysResult: ReplaysResult | null = null;
    let stage1bStatus: StageStatus = 'pending';
    if (stage0Complete && stageAtLeast(config.maxStage, '1b') && fails > 0) {
      reachedStage = '1b';
      stage1bStatus = 'running';
      progress(
        `stage 1b: replaying the recorded Actions of ${fails} failing Run(s) ` +
          `${config.scriptedReplays} times each (no model requests)`,
      );
      try {
        const result = await runStage1b(services, diagnosisDir, task, config, failing, secrets, progress);
        replaysResult = result;
        // The procedure compares each replay's answers with its Run's Step by
        // Step, so every replay's Tape is read back once here.
        replays = await readReplayFindings(services, diagnosisDir, result.entries);
        stage1bStatus = 'done';
        const canSucceed = result.entries.filter((entry) => entry.anyPass).length;
        progress(
          `stage 1b: the recorded Actions of ${canSucceed} of ${fails} failing Run(s) ` +
            'passed when re-issued',
        );
        // A Run that was not replayed says so, with why (contracts section 24.7).
        const notReplayed = result.entries.filter((entry) => entry.replayable === false);
        if (notReplayed.length > 0) {
          progress(
            `stage 1b: ${notReplayed.length} failing Run${notReplayed.length === 1 ? ' was' : 's were'} not replayed: ` +
              notReplayed.map((entry) => `${entry.parentSampleId} (${entry.notReplayed})`).join('; '),
          );
        }
      } catch (error) {
        // An abort inside Stage 1b still leaves an honest, incomplete record
        // that names the stage it died in.
        state = await deriveState(services, diagnosisDir);
        const partialRuns = await readRunSummaries(services, diagnosisDir, state);
        await writeDiagnosisFiles({
          services, diagnosisDir, task, config, state, runs: partialRuns, complete: false,
          stoppedReason: 'stopped by a failure', reachedStage: '1b', reverify, replays: null,
          stage1a: 'done', stage1b: 'stopped', probe: null, stage2: 'pending',
        });
        throw error;
      }
    }

    // ---- Stage 2: the Probe (spec section J) ------------------------------
    // After 1b, when the ask reaches it: every recorded question is put to
    // the Environment again and pooled with every answer on the Tapes. Costs
    // no Model requests, so the budget cannot stop it.
    let probe: ProbeFinding | null = null;
    let stage2Status: StageStatus = 'pending';
    if (stage0Complete && stageAtLeast(config.maxStage, '2') && fails > 0 && replaysResult !== null) {
      reachedStage = '2';
      stage2Status = 'running';
      progress('stage 2: probing every recorded question the Environment was asked (no model requests)');
      try {
        const result = await runStage2(
          services, diagnosisDir, task, config, valid, replaysResult, secrets, progress,
        );
        probe = { entries: result.entries, problems: result.problems };
        stage2Status = 'done';
        const material = result.entries.filter(
          (entry) => entry.onFailingPaths && isMaterial(entry.classification),
        ).length;
        const unprobed = result.entries.filter((entry) => entry.classification === 'unprobed').length;
        progress(
          `stage 2: ${result.entries.length} Request key(s) classified; ${material} material on failing ` +
            `paths, ${unprobed} unprobed`,
        );
        for (const problem of result.problems) {
          const tool = result.entries.find((entry) => entry.requestKey === problem.requestKey)?.tool ?? 'a tool';
          progress(`stage 2: the recorded question to "${tool}" could not be probed: ${problem.reason}`);
        }
      } catch (error) {
        // An abort inside Stage 2 still leaves an honest, incomplete record
        // that names the stage it died in.
        state = await deriveState(services, diagnosisDir);
        const partialRuns = await readRunSummaries(services, diagnosisDir, state);
        await writeDiagnosisFiles({
          services, diagnosisDir, task, config, state, runs: partialRuns, complete: false,
          stoppedReason: 'stopped by a failure', reachedStage: '2', reverify, replays,
          stage1a: 'done', stage1b: 'done', probe: null, stage2: 'stopped',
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
      replays,
      probe,
      stage1a: stage1aStatus,
      stage1b: stage1bStatus,
      stage2: stage2Status,
    });
    if (diagnosis.attribution !== null) {
      const { value, counts } = diagnosis.attribution;
      progress(
        `attribution: ${value} (${counts['environment-direct']} environment-direct, ` +
          `${counts['environment-indirect']} environment-indirect, ${counts.model} model of ` +
          `${diagnosis.stage0.fails} failing Run(s))`,
      );
    }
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
  /** Stage 1a's record, or null when Stage 1a did not run. */
  readonly reverify: readonly ReverifyEntry[] | null;
  /** Stage 1b's finding, or null when Stage 1b did not run. */
  readonly replays: readonly ReplayFindingEntry[] | null;
  /** Stage 2's finding, or null when Stage 2 did not run. */
  readonly probe: ProbeFinding | null;
  /** Stage 1a's status in `state.json`; `pending` when it never started. */
  readonly stage1a: StageStatus;
  /** Stage 1b's status in `state.json`; `pending` when it never started. */
  readonly stage1b: StageStatus;
  /** Stage 2's status in `state.json`; `pending` when it never started. */
  readonly stage2: StageStatus;
}

/** Writes `diagnosis.json`, the two reports rendered from it (`report.md`, `report.html`) and the state's final status. */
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
    replays: input.replays,
    probe: input.probe,
    volatileFields: task.manifest.volatileFields,
    agent: agentOf(task),
  });
  await writeJsonAtomic(
    services,
    path.join(diagnosisDir, 'state.json'),
    buildStateFile(state, complete ? 'done' : 'stopped', input.stage1a, input.stage1b, input.stage2),
  );
  await writeJsonAtomic(services, path.join(diagnosisDir, 'diagnosis.json'), asJson(diagnosis));
  await writeTextAtomic(
    services,
    path.join(diagnosisDir, REPORT_FILE),
    diagnosisToMarkdown(diagnosis),
  );
  // The JSON is the record; the page is a view of it, written after it so
  // the two never disagree for longer than one write.
  await writeTextAtomic(
    services,
    path.join(diagnosisDir, HTML_REPORT_FILE),
    diagnosisToHtml(diagnosis),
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
      // A record from before a stage existed names no count; the default is
      // what that Diagnosis was meaning to run.
      scriptedReplays: typeof config.scriptedReplays === 'number' ? config.scriptedReplays : 12,
      probeFailingReps: typeof config.probeFailingReps === 'number' ? config.probeFailingReps : 20,
      probeOtherReps: typeof config.probeOtherReps === 'number' ? config.probeOtherReps : 5,
      probeOtherKeys: typeof config.probeOtherKeys === 'number' ? config.probeOtherKeys : 30,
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

/**
 * Stage 1b's finding as the procedure reads it: the record, with everything
 * about each replay read back from its Tape under
 * `experiments/replays/<parent>/<n>/` — its outcome, its answers, and what it
 * spent, for the cost. A replay's Tape that does not verify cannot be compared
 * with its Run, so it is an apparatus failure, like a Run's; so is one with no
 * finish event, whose time no record holds. (On a resume these make the stage
 * run again instead; this is reached only with Tapes just written.)
 */
async function readReplayFindings(
  services: Services,
  diagnosisDir: string,
  entries: readonly ReplayEntry[],
): Promise<ReplayFindingEntry[]> {
  const out: ReplayFindingEntry[] = [];
  for (const entry of entries) {
    const samples = [];
    for (const [index, sample] of entry.samples.entries()) {
      const read = await readTape(replaySampleDir(diagnosisDir, entry, index), services);
      if (!read.ok) {
        throw new ApparatusError(
          `the Tape of replay ${sample.sampleId} of Run ${entry.parentSampleId} does not verify; its answers cannot be compared`,
        );
      }
      const cost = finishedCost(read);
      const outcome = finishedOutcome(read);
      if (cost === null || outcome === null) {
        throw new ApparatusError(
          `the Tape of replay ${sample.sampleId} of Run ${entry.parentSampleId} has no finish event; what it spent cannot be read`,
        );
      }
      samples.push({
        sampleId: sample.sampleId,
        outcome,
        answers: (await answeredActions(read)).map((one) => one.answer),
        cost,
      });
    }
    out.push({
      parentSampleId: entry.parentSampleId,
      mode: entry.mode,
      samples,
      anyPass: entry.anyPass,
      ...(entry.replayable === false ? { replayable: false, notReplayed: entry.notReplayed } : {}),
    });
  }
  return out;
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
    durationMs: entry.durationMs,
  }));
}

/** The Stage 1b experiment record's file (contracts section 17). */
function replaysRecordFile(diagnosisDir: string): string {
  return path.join(diagnosisDir, 'experiments', 'replays.json');
}

/**
 * Runs Stage 1b, or reuses the record a previous process already wrote for
 * exactly these failing Runs and this replay count. Like Stage 1a, the record
 * is the result once its shape checks out; and, as for no other experiment's
 * record, only while every replay's Tape agrees with it (contracts section
 * 17, amended 2026-12-26). Anything else makes the stage simply run again —
 * it costs no requests.
 */
async function runStage1b(
  services: Services,
  diagnosisDir: string,
  task: LoadedTask,
  config: DiagnoseConfig,
  failing: readonly (SampleSummary & { outcome: Outcome })[],
  secrets: readonly string[],
  progress: (line: string) => void,
): Promise<ReplaysResult> {
  const runIds = failing.map((sample) => sample.sampleId);
  const existing = await readReplaysRecord(services, diagnosisDir);
  if (
    existing !== null &&
    existing.length === runIds.length &&
    existing.every((entry, index) => {
      if (entry.parentSampleId !== runIds[index]) return false;
      // A Run that was not replayed is covered by a record that says so, and
      // made no replay (contracts section 24.7).
      if (entry.replayable === false) return entry.samples.length === 0 && entry.anyPass === false;
      return (
        entry.samples.length === config.scriptedReplays &&
        entry.anyPass === entry.samples.some((sample) => sample.outcome === 'pass')
      );
    })
  ) {
    if (await replaysAgreeWithTapes(services, diagnosisDir, existing)) {
      progress('stage 1b: the experiment record on disk already covers these Runs; it is reused');
      return { entries: existing };
    }
    progress('stage 1b: the experiment record on disk disagrees with a replay Tape; the stage runs again');
  }
  // The stage owns its directory wholesale: a crash inside it leaves replay
  // Tapes beside no record, and those Tapes cannot be rewritten (a Sample
  // directory is fresh, a sandbox id single-use). What is not covered by a
  // trusted record is discarded, exactly as an unfinished Sample is.
  const replaysDir = path.join(diagnosisDir, 'experiments', 'replays');
  await withFsRetry(services, () => rm(replaysDir, { recursive: true, force: true }));
  const result = await replayFailingRuns({
    task,
    services,
    runs: failing.map((sample) => ({ sampleId: sample.sampleId })),
    samplesDir: samplesDir(diagnosisDir),
    replaysDir,
    replays: config.scriptedReplays,
    secrets,
  });
  await writeJsonAtomic(services, replaysRecordFile(diagnosisDir), replaysRecordJson(result.entries));
  return result;
}

/**
 * Whether every replay's Tape says what the record says it came to: the
 * outcome of its `sample_finished`, read as its answers are. A Tape that
 * cannot be read, does not verify, or has no finish says nothing the record
 * can lean on, so there too the record is not trusted.
 */
async function replaysAgreeWithTapes(
  services: Services,
  diagnosisDir: string,
  entries: readonly ReplayEntry[],
): Promise<boolean> {
  for (const entry of entries) {
    for (const [index, sample] of entry.samples.entries()) {
      const read = await readTape(replaySampleDir(diagnosisDir, entry, index), services).catch(() => null);
      if (read === null || !read.ok || finishedOutcome(read) !== sample.outcome) return false;
    }
  }
  return true;
}

/** Where the record's `index`-th replay of a Run has its Tape, under `experiments/replays/<parent>/<n>/`. */
function replaySampleDir(diagnosisDir: string, entry: ReplayEntry, index: number): string {
  return path.join(diagnosisDir, 'experiments', 'replays', entry.parentSampleId, String(index + 1));
}

/** The record as `experiments/replays.json` holds it (contracts sections 17 and 24.7). */
function replaysRecordJson(entries: readonly ReplayEntry[]): JsonValue {
  return entries.map((entry) => ({
    parentSampleId: entry.parentSampleId,
    mode: entry.mode,
    samples: entry.samples.map((sample) => ({ sampleId: sample.sampleId, outcome: sample.outcome })),
    anyPass: entry.anyPass,
    ...(entry.replayable === false ? { replayable: false, notReplayed: entry.notReplayed } : {}),
  }));
}

/** Reads the record; null when it is absent, unparseable or not well-formed. */
async function readReplaysRecord(
  services: Services,
  diagnosisDir: string,
): Promise<readonly ReplayEntry[] | null> {
  let value: JsonValue;
  try {
    value = await readJsonFile(replaysRecordFile(diagnosisDir), services);
  } catch {
    return null;
  }
  return checkedReplayEntries(value);
}

/** The record's shape, checked as strictly as the reverify record: exactly the
 * four section-17 fields (six for a Run that was not replayed, contracts
 * section 24.7), flat mode, well-formed Samples, and `anyPass` agreeing with
 * its own data. */
function checkedReplayEntries(value: JsonValue): readonly ReplayEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: ReplayEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    // A Run that was not replayed carries two more fields, and only then.
    const notReplayed = record['replayable'] === false;
    if (Object.keys(record).length !== (notReplayed ? 6 : 4)) return null;
    if (record['replayable'] !== undefined && record['replayable'] !== false) return null;
    if (notReplayed && typeof record['notReplayed'] !== 'string') return null;
    if (
      typeof record['parentSampleId'] !== 'string' ||
      record['mode'] !== 'flat' ||
      typeof record['anyPass'] !== 'boolean' ||
      !Array.isArray(record['samples'])
    ) {
      return null;
    }
    if (notReplayed && (record['samples'].length !== 0 || record['anyPass'] !== false)) return null;
    const samples: { sampleId: string; outcome: Outcome }[] = [];
    for (const sample of record['samples']) {
      if (typeof sample !== 'object' || sample === null || Array.isArray(sample)) return null;
      const entry = sample as Record<string, unknown>;
      if (Object.keys(entry).length !== 2) return null;
      if (typeof entry['sampleId'] !== 'string') return null;
      if (entry['outcome'] !== 'pass' && entry['outcome'] !== 'fail') return null;
      samples.push({ sampleId: entry['sampleId'], outcome: entry['outcome'] });
    }
    if (samples.some((sample) => sample.outcome === 'pass') !== record['anyPass']) return null;
    entries.push({
      parentSampleId: record['parentSampleId'],
      mode: 'flat',
      samples,
      anyPass: record['anyPass'],
      ...(notReplayed ? { replayable: false, notReplayed: record['notReplayed'] as string } : {}),
    });
  }
  return entries;
}

/** The Stage 2 experiment record's file (contracts section 17). */
function probeRecordFile(diagnosisDir: string): string {
  return path.join(diagnosisDir, 'experiments', 'probe.json');
}

/**
 * Runs Stage 2, or reuses the record a previous process already wrote for
 * exactly these keys: like the stages before it, the record is the result,
 * trusted once its shape checks out AND it covers exactly the keys today's
 * walk of the Tapes answers, in order, with the recorded answers equal and
 * each classification agreeing with its own data. Anything else makes the
 * stage simply run again — it costs no requests.
 */
async function runStage2(
  services: Services,
  diagnosisDir: string,
  task: LoadedTask,
  config: DiagnoseConfig,
  valid: readonly (SampleSummary & { outcome: Outcome })[],
  replays: ReplaysResult,
  secrets: readonly string[],
  progress: (line: string) => void,
): Promise<ProbeResult> {
  const walkView = {
    task,
    services,
    runs: valid.map((sample) => ({ sampleId: sample.sampleId, outcome: sample.outcome })),
    replays: replays.entries.map((entry) => ({
      parentSampleId: entry.parentSampleId,
      samples: entry.samples.map((sample) => ({ sampleId: sample.sampleId })),
    })),
    samplesDir: samplesDir(diagnosisDir),
    replaysDir: path.join(diagnosisDir, 'experiments', 'replays'),
  };
  const collected = await collectProbeKeys(walkView);
  const existing = await readProbeRecord(services, diagnosisDir);
  if (existing !== null && probeRecordMatches(existing, collected, config, task.manifest.volatileFields)) {
    progress('stage 2: the experiment record on disk already covers these keys; it is reused');
    // The problems are transient (progress lines and caveats): re-derived from
    // which keys the cap admitted but no live answer came back for, exactly as
    // a fresh run derives them.
    const plan = plannedReps(
      collected,
      config.probeFailingReps,
      config.probeOtherReps,
      config.probeOtherKeys,
    );
    const problems: ProbeProblem[] = [];
    for (let index = 0; index < existing.length; index += 1) {
      if (plan[index]!.probed && existing[index]!.live.length === 0) {
        const entry = existing[index]!;
        problems.push({ requestKey: entry.requestKey, reason: unreconstructableReason(entry.tool) });
      }
    }
    return { entries: existing, problems };
  }
  // The stage owns its directory wholesale: a crash inside it leaves probe
  // sandboxes beside no record, and a re-run must not trip over them (the
  // same discard-an-unfinished-Sample rule stage 1b applies to its replays).
  const probeDir = path.join(diagnosisDir, 'experiments', 'probe');
  await withFsRetry(services, () => rm(probeDir, { recursive: true, force: true }));
  const result = await probeRequests({
    ...walkView,
    probeDir,
    probeFailingReps: config.probeFailingReps,
    probeOtherReps: config.probeOtherReps,
    probeOtherKeys: config.probeOtherKeys,
    secrets,
  });
  await writeJsonAtomic(services, probeRecordFile(diagnosisDir), probeRecordJson(result.entries));
  return result;
}

/** The record as `experiments/probe.json` holds it (contracts section 17). */
function probeRecordJson(entries: readonly ProbeEntry[]): JsonValue {
  return entries.map((entry) => ({
    requestKey: entry.requestKey,
    questionKey: entry.questionKey,
    tool: entry.tool,
    args: entry.args,
    onFailingPaths: entry.onFailingPaths,
    recorded: entry.recorded.map((answer) => ({
      sampleId: answer.sampleId,
      step: answer.step,
      text: answer.text,
      stateDigest: answer.stateDigest,
      isError: answer.isError,
    })),
    live: entry.live.map((answer) => ({
      text: answer.text,
      stateDigest: answer.stateDigest,
      isError: answer.isError,
    })),
    classification: entry.classification,
    durationMs: entry.durationMs,
  }));
}

/** Reads the record; null when it is absent, unparseable or not well-formed. */
async function readProbeRecord(
  services: Services,
  diagnosisDir: string,
): Promise<readonly ProbeEntry[] | null> {
  let value: JsonValue;
  try {
    value = await readJsonFile(probeRecordFile(diagnosisDir), services);
  } catch {
    return null;
  }
  return checkedProbeEntries(value);
}

/** The five classes a key can carry (contracts section 17's classification). */
const KEY_CLASSES: ReadonlySet<string> = new Set([
  'intermittent',
  'semantic',
  'cosmetic',
  'stable',
  'unprobed',
]);

/** Whether a duration is what the injected clock could have measured: whole milliseconds, none negative. */
function isDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** The record's shape, checked as strictly as the other stages' records:
 *  exactly the nine section-17 fields per entry, well-formed answers, a
 *  classification the five classes know, and a duration the clock could have
 *  measured. A record from before the durations were written has eight fields
 *  and is not trusted: its repetitions cannot be counted. */
function checkedProbeEntries(value: JsonValue): readonly ProbeEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: ProbeEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (Object.keys(record).length !== 9) return null;
    if (
      !isHex64(record['requestKey']) ||
      !isHex64(record['questionKey']) ||
      typeof record['tool'] !== 'string' ||
      typeof record['onFailingPaths'] !== 'boolean' ||
      !KEY_CLASSES.has(String(record['classification'])) ||
      !isDuration(record['durationMs'])
    ) {
      return null;
    }
    const args = record['args'];
    if (args === null || typeof args !== 'object' || Array.isArray(args)) return null;
    if (!Array.isArray(record['recorded']) || !Array.isArray(record['live'])) return null;
    const recorded: RecordedAnswer[] = [];
    for (const answer of record['recorded']) {
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return null;
      const one = answer as Record<string, unknown>;
      if (Object.keys(one).length !== 5) return null;
      if (
        typeof one['sampleId'] !== 'string' ||
        (one['step'] !== null && typeof one['step'] !== 'number') ||
        typeof one['text'] !== 'string' ||
        !isHex64(one['stateDigest']) ||
        typeof one['isError'] !== 'boolean'
      ) {
        return null;
      }
      recorded.push({
        sampleId: one['sampleId'],
        step: one['step'] as number | null,
        text: one['text'],
        stateDigest: one['stateDigest'] as string,
        isError: one['isError'] as boolean,
      });
    }
    const live: { text: string; stateDigest: string; isError: boolean }[] = [];
    for (const answer of record['live']) {
      if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return null;
      const one = answer as Record<string, unknown>;
      if (Object.keys(one).length !== 3) return null;
      if (typeof one['text'] !== 'string' || !isHex64(one['stateDigest']) || typeof one['isError'] !== 'boolean') {
        return null;
      }
      live.push({ text: one['text'], stateDigest: one['stateDigest'] as string, isError: one['isError'] as boolean });
    }
    const classification = record['classification'] as KeyClassification;
    entries.push({
      requestKey: record['requestKey'] as string,
      questionKey: record['questionKey'] as string,
      tool: record['tool'] as string,
      args: args as JsonValue,
      onFailingPaths: record['onFailingPaths'] as boolean,
      recorded,
      live,
      classification,
      durationMs: record['durationMs'],
    });
  }
  return entries;
}

function isHex64(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/**
 * Whether a record on disk already covers exactly the keys today's walk
 * answers, in order, with equal recorded answers, the right number of live
 * repetitions per key, and classifications that agree with their own data.
 */
function probeRecordMatches(
  existing: readonly ProbeEntry[],
  collected: readonly ProbeKey[],
  config: DiagnoseConfig,
  volatileFields: readonly string[],
): boolean {
  if (existing.length !== collected.length) return false;
  // The same cap arithmetic the fresh run used, one answer per key.
  const plan = plannedReps(
    collected,
    config.probeFailingReps,
    config.probeOtherReps,
    config.probeOtherKeys,
  );
  for (let index = 0; index < existing.length; index += 1) {
    const entry = existing[index];
    const key = collected[index];
    if (
      entry.requestKey !== key.requestKey ||
      entry.questionKey !== key.questionKey ||
      entry.tool !== key.tool ||
      entry.onFailingPaths !== key.onFailingPaths ||
      canonicalJson(entry.args) !== canonicalJson(key.args) ||
      entry.recorded.length !== key.recorded.length ||
      !entry.recorded.every((answer, position) => recordedEqual(answer, key.recorded[position]))
    ) {
      return false;
    }
    // A key the cap excluded holds no live answers; a probed key holds exactly
    // its repetitions; a key whose pre-state could not be reconstructed holds
    // none while still within the cap.
    const expected = plan[index]!.probed ? plan[index]!.reps : 0;
    if (entry.live.length !== expected && entry.live.length !== 0) return false;
    if (entry.classification !== classifyKey(entry.recorded, entry.live, volatileFields)) return false;
  }
  return true;
}

/** Whether one recorded answer on the record equals the walk's own. */
function recordedEqual(
  one: RecordedAnswer,
  other: RecordedAnswer | undefined,
): boolean {
  return (
    other !== undefined &&
    one.sampleId === other.sampleId &&
    one.step === other.step &&
    one.text === other.text &&
    one.stateDigest === other.stateDigest &&
    one.isError === other.isError
  );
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

/** The record's shape, checked as strictly as the state is: exactly the five
 *  fields, outcomes in {pass, fail}, five repeats or none (a Run that could not
 *  be re-checked), `unstable` agreeing with its own data, and a duration the
 *  clock could have measured. A record from before the durations were written
 *  has four fields and is not trusted: its re-checks cannot be counted. */
function checkedReverifyEntries(value: JsonValue): readonly ReverifyEntry[] | null {
  if (!Array.isArray(value)) return null;
  const entries: ReverifyEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const record = item as Record<string, unknown>;
    if (Object.keys(record).length !== 5) return null;
    if (
      typeof record['sampleId'] !== 'string' ||
      (record['originalOutcome'] !== 'pass' && record['originalOutcome'] !== 'fail') ||
      typeof record['unstable'] !== 'boolean' ||
      !Array.isArray(record['repeats']) ||
      !isDuration(record['durationMs'])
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
      durationMs: record['durationMs'],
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
export { decideProcedure, decidingStepsSummary } from './procedure.ts';
export type {
  DecidingStepsSummary,
  ProbeFinding,
  ProcedureInput,
  ProcedureResult,
  ReplayFindingEntry,
  ReplayFindingSample,
} from './procedure.ts';
export { buildStateFile, deriveState, finishedCost, finishedOutcome, otherAgentProfiles, samplesDir, stageAtLeast, STAGES } from './state.ts';
export type { DerivedState, SampleCost, SampleSummary, Stage, StageStatus } from './state.ts';
export type {
  AnswerView,
  DecidingAction,
  DecidingStepEvidence,
  DecidingStepKind,
  DetectionLimitTrials,
  Diagnosis,
  DiagnosisAction,
  DiagnosisAttribution,
  DiagnosisCost,
  DiagnosisDecidingStep,
  DiagnosisProbe,
  DiagnosisProbeMaterial,
  DiagnosisReplays,
  DiagnosisReplaysEntry,
  DiagnosisRun,
  DiagnosisStep,
  DiagnoseConfig,
  ModelTrials,
  NextActionView,
  NoNextAction,
  ProbeByClass,
  RunVerdict,
  Stage0,
  StageDuration,
  StepSeparation,
  TapeAnswer,
  Verdict,
} from './types.ts';
export type { Divergence, DivergenceKind } from './divergence.ts';
export { readJsonFile, writeJsonAtomic, writeTextAtomic } from './persist.ts';

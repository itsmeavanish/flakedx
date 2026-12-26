import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import {
  ApparatusError,
  ConfigurationError,
  FlakeDxError,
  isPlainObject,
  withFsRetry,
  type Services,
} from '../core/index.ts';
import {
  FLAKEDX_VERSION,
  acquireLock,
  readJsonFile,
  runDiagnose,
  type DiagnoseConfig,
  type Stage,
} from '../diagnose/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { DEFAULT_TASKS_DIR, discoverTasks } from './discover.ts';
import { factsOf, scoreDiagnosis, type DiagnosisFacts } from './score.ts';
import { liveResult, loadResult, offlineResult, saveResult, taskResultDir } from './results.ts';
import { ATTRIBUTIONS, LIVE_LABEL, LIVE_NOTE, RESULT_FILE, SIMULATION_LABEL, type BenchReplicate } from './types.ts';

/**
 * The offline benchmark (contracts sections 20 and 22): every seeded Task
 * under a directory runs for N replicates with its own Policy Model, each
 * replicate one full Diagnosis on draw seeds of its own, into a result
 * directory that is locked while the benchmark runs.
 *
 * Resume. The result file is rewritten after every replicate and lists every
 * replicate the Task has. On resume the directories are the truth: a
 * replicate whose Diagnosis is complete is never run again; one stopped by
 * the budget or the allowance, or left without a `diagnosis.json` by an
 * interruption, is resumed where it stopped; one that failed is kept as it
 * is. The benchmark never runs a failed replicate again: whether to is a
 * person's decision, made with `flakedx diagnose --resume`, and the next run
 * scores whatever that left on disk.
 */

/** How many replicates each seeded Task gets when `--replicates` is not given. */
export const DEFAULT_REPLICATES = 10;

/** The result directory when `--out` is not given. */
export const DEFAULT_BENCH_OUT_DIR = 'runs/bench/offline';

/** The ask every replicate runs under: what `flakedx diagnose` is given, minus the Task and where the Diagnosis goes. */
export interface ReplicateAsk {
  readonly k: number;
  readonly maxStage: Stage;
  readonly scriptedReplays: number;
  readonly probeFailingReps: number;
  readonly probeOtherReps: number;
  readonly probeOtherKeys: number;
}

/** The ask when none is given: the `diagnose` defaults (contracts section 20), so a replicate is a Diagnosis as `flakedx diagnose` would run it. */
export const DEFAULT_ASK: ReplicateAsk = {
  k: 10,
  maxStage: '2',
  scriptedReplays: 12,
  probeFailingReps: 20,
  probeOtherReps: 5,
  probeOtherKeys: 30,
};

/** What `bench live` adds to the ask: the Model that answers, and what may be spent. */
export interface LiveAsk {
  readonly provider: string;
  readonly model: string | null;
  /** The Diagnosis-lifetime request cap, or null: no cap. */
  readonly maxRequests: number | null;
  /** The provider's base URL and the ledger's path; production leaves both out. */
  readonly baseUrl?: string;
  readonly ledgerPath?: string;
}

/** What `bench live` is given: the named Tasks, the provider, and a result directory. */
export interface LiveBenchOptions {
  readonly taskDirs: readonly string[];
  readonly provider: string;
  /** The model id within the provider; the preset's default when omitted. */
  readonly model?: string | null;
  /** How many valid Runs each Diagnosis collects; 8 when omitted (the live benchmark's k). */
  readonly k?: number;
  /** The request cap of each Diagnosis; no cap when omitted. */
  readonly maxRequests?: number | null;
  /** The result directory; `runs/bench/live` when omitted. Resumed when it already holds results. */
  readonly outDir?: string;
  readonly services: Services;
  readonly onProgress?: (line: string) => void;
  /** Tests point the provider at a local server and the ledger at a scratch file. */
  readonly baseUrl?: string;
  readonly ledgerPath?: string;
}

/** The k of the live benchmark (spec section J). */
export const DEFAULT_LIVE_K = 8;

/** The live benchmark's result directory when `--out` is not given. */
export const DEFAULT_LIVE_OUT_DIR = 'runs/bench/live';

/** What `bench offline` is given. */
export interface OfflineBenchOptions {
  readonly services: Services;
  /** The directory of seeded Tasks; `tasks/` when omitted. */
  readonly tasksDir?: string;
  /** How many replicates each seeded Task gets; 10 when omitted. */
  readonly replicates?: number;
  /** The result directory; `runs/bench/offline` when omitted. Resumed when it already holds results. */
  readonly outDir?: string;
  /** The ask each replicate runs under; the `diagnose` defaults for any left out. */
  readonly ask?: Partial<ReplicateAsk>;
  /** The named Tasks `bench live` runs, instead of a directory of seeded ones; given with `live`. */
  readonly taskDirs?: readonly string[];
  /** Given by `bench live` only, through `runLiveBenchmark`. */
  readonly live?: LiveAsk;
  /** Human output, one line at a time; the CLI wires this to stdout. */
  readonly onProgress?: (line: string) => void;
}

/** One Task's replicates, as the benchmark left them. */
export interface BenchTaskOutcome {
  readonly taskId: string;
  readonly resultFile: string;
  /** Every replicate listed, scored or not. */
  readonly replicates: number;
  readonly complete: number;
  /** Stopped by the budget or the allowance: resumable. */
  readonly incomplete: number;
  /** Aborted or failed: kept as it is. */
  readonly failed: number;
  /** The same as `complete`: only a complete replicate is scored. */
  readonly scored: number;
  readonly attributionCorrect: number;
}

/** A Task found under the directory that the benchmark did not run. */
export interface SkippedTask {
  readonly dir: string;
  readonly reason: string;
  /** Its manifest could not be read or validated, which is a failure of the run; a Task that is merely not seeded is not. */
  readonly unreadable: boolean;
}

/** What a finished `bench offline` call came to. */
export interface OfflineBenchOutcome {
  /** 0 every replicate complete; 3 some stopped by the budget or the allowance; 2 a replicate failed or a Task could not be read. */
  readonly exitCode: 0 | 2 | 3;
  readonly resultDir: string;
  readonly tasks: readonly BenchTaskOutcome[];
  readonly skipped: readonly SkippedTask[];
}

/** The reason the orchestrator writes when a failure escaped a Diagnosis (contracts section 17's record). */
const STOPPED_BY_FAILURE = 'stopped by a failure';

/** Runs the offline benchmark, start or resume to the end of what is asked for; with a live ask, the named Tasks instead. */
export async function runOfflineBenchmark(options: OfflineBenchOptions): Promise<OfflineBenchOutcome> {
  const live = options.live ?? null;
  const replicates = options.replicates ?? (live === null ? DEFAULT_REPLICATES : 1);
  if (!Number.isInteger(replicates) || replicates < 1) {
    throw new ConfigurationError(`--replicates must be an integer of at least 1, got ${replicates}`);
  }
  const services = options.services;
  const ask = theAsk(options.ask);
  const resultDir = path.resolve(options.outDir ?? (live === null ? DEFAULT_BENCH_OUT_DIR : DEFAULT_LIVE_OUT_DIR));
  const progress = (line: string): void => options.onProgress?.(line);

  // What to run: every seeded Task under the directory, or the Tasks a live
  // run names. The machinery after this point is the same for both.
  const skipped: SkippedTask[] = [];
  const named = options.taskDirs;
  const toRun: LoadedTask[] = [];
  if (live === null) {
    if (named !== undefined) throw new ApparatusError('named Tasks reached the offline benchmark without a live ask');
    const tasksDir = path.resolve(options.tasksDir ?? DEFAULT_TASKS_DIR);
    const discovered = await discoverTasks(tasksDir, services);
    skipped.push(
      ...discovered
        .filter((one) => !one.seeded)
        .map((one) => ({ dir: one.dir, reason: one.reason ?? 'not seeded', unreadable: one.loaded === null })),
    );
    toRun.push(...discovered.flatMap((one) => (one.seeded && one.loaded !== null ? [one.loaded] : [])));
    progress(
      `${SIMULATION_LABEL}: it measures the procedure against each Task's stated model of behaviour ` +
        'and is NOT an accuracy on real Models.',
    );
    for (const one of skipped) {
      progress(`${one.unreadable ? 'could not read' : 'skipped'} ${one.dir}: ${one.reason}`);
    }
    if (toRun.length === 0) {
      throw new ConfigurationError(
        `no seeded Task under ${tasksDir}: a Task is seeded when its manifest holds an expected Diagnosis and a policy`,
      );
    }
    progress(
      `${toRun.length} seeded Task(s) under ${tasksDir}; ${replicates} replicate(s) each into ${resultDir}`,
    );
  } else {
    if (named === undefined || named.length === 0) {
      throw new ConfigurationError('bench live names at least one Task directory');
    }
    progress(`${LIVE_LABEL}. ${LIVE_NOTE}`);
    for (const dir of named) {
      const task = await loadTask(dir, services);
      if (task.manifest.expected === null) {
        throw new ConfigurationError(
          `${task.dir}: its manifest names no expected Diagnosis, so a result of it could not be scored`,
        );
      }
      toRun.push(task);
    }
    progress(
      `${toRun.length} Task(s) against ${live.provider}${live.model === null ? ' (preset default)' : `/${live.model}`}; ` +
        `${replicates} replicate(s) each into ${resultDir}`,
    );
  }

  // One benchmark at a time on a result directory, as one process at a time on
  // a Diagnosis directory.
  const lock = await acquireLock(services, resultDir, {});
  const tasks: BenchTaskOutcome[] = [];
  try {
    for (const task of toRun) {
      tasks.push(await runTask(task, { replicates, resultDir, services, ask, progress, live }));
    }
  } finally {
    await lock.release();
  }

  progress(`score with: flakedx bench report ${tasks.map((one) => one.resultFile).join(' ')}`);
  const failed = tasks.some((one) => one.failed > 0) || skipped.some((one) => one.unreadable);
  const exitCode: OfflineBenchOutcome['exitCode'] = failed
    ? 2
    : tasks.some((one) => one.incomplete > 0)
      ? 3
      : 0;
  return { exitCode, resultDir, tasks, skipped };
}

/**
 * `bench live` (ticket 16): the named Tasks, each one Diagnosis against a real
 * Model at k, within a request budget, resumable across daily limits. It is
 * the offline machinery with a live ask, so what it leaves behind — a result
 * directory, one result file per Task — scores with `bench report`.
 */
export async function runLiveBenchmark(options: LiveBenchOptions): Promise<OfflineBenchOutcome> {
  if (options.taskDirs.length === 0) {
    throw new ConfigurationError('bench live names at least one Task directory');
  }
  const k = options.k ?? DEFAULT_LIVE_K;
  if (!Number.isInteger(k) || k < 1) {
    throw new ConfigurationError(`--k must be an integer of at least 1, got ${k}`);
  }
  const maxRequests = options.maxRequests ?? null;
  if (maxRequests !== null && (!Number.isInteger(maxRequests) || maxRequests < 1)) {
    throw new ConfigurationError(`--max-requests must be an integer of at least 1, or left out, got ${maxRequests}`);
  }
  return runOfflineBenchmark({
    services: options.services,
    taskDirs: options.taskDirs,
    live: {
      provider: options.provider,
      model: options.model ?? null,
      maxRequests,
      baseUrl: options.baseUrl,
      ledgerPath: options.ledgerPath,
    },
    replicates: 1,
    outDir: options.outDir ?? DEFAULT_LIVE_OUT_DIR,
    ask: { k },
    onProgress: options.onProgress,
  });
}

/** The ask with the defaults under whatever was left out (an explicit `undefined` is left out). */
function theAsk(given: Partial<ReplicateAsk> | undefined): ReplicateAsk {
  const pick = <K extends keyof ReplicateAsk>(key: K): ReplicateAsk[K] => {
    const value = given?.[key];
    return value === undefined ? DEFAULT_ASK[key] : value;
  };
  return {
    k: pick('k'),
    maxStage: pick('maxStage'),
    scriptedReplays: pick('scriptedReplays'),
    probeFailingReps: pick('probeFailingReps'),
    probeOtherReps: pick('probeOtherReps'),
    probeOtherKeys: pick('probeOtherKeys'),
  };
}

interface TaskContext {
  readonly replicates: number;
  readonly resultDir: string;
  readonly services: Services;
  readonly ask: ReplicateAsk;
  readonly progress: (line: string) => void;
  /** Null offline: the Task's own Policy Model answers. */
  readonly live: LiveAsk | null;
}

/** A replicate the Task already has a directory for. */
interface Slot {
  readonly dir: string;
  /** What its `diagnosis.json` says, or null when it wrote none: interrupted, or not yet scored. */
  onDisk: DiagnosisFacts | null;
  record: BenchReplicate | null;
}

/** Runs one Task's replicates: those it already has reconciled, the resumable ones finished, the rest run. */
async function runTask(task: LoadedTask, context: TaskContext): Promise<BenchTaskOutcome> {
  const { replicates: wanted, resultDir, services, ask, progress, live } = context;
  const taskId = task.manifest.id;
  const expected = expectedDiagnosis(task);
  const dir = taskResultDir(resultDir, taskId);
  await withFsRetry(services, () => mkdir(dir, { recursive: true }));
  const known = new Map(
    ((await loadResult(services, resultDir, taskId))?.replicates ?? []).map((one) => [one.diagnosisId, one] as const),
  );

  // What is already there. A directory holding a `request.json` is a
  // replicate; an empty one is a crash's leftover between two steps.
  const slots: Slot[] = [];
  // Whether a replicate the file lists as unfinished is complete on disk now:
  // the benchmark never returns to a failed one, so a person finished it.
  let finishedByHand = false;
  for (const replicateDir of await replicateDirectories(services, dir)) {
    const diagnosisId = path.basename(replicateDir);
    const onDisk = (await readFacts(services, replicateDir)).facts;
    // A failed replicate keeps the record that names what killed it: the
    // Diagnosis itself records only that a failure stopped it.
    const old = known.get(diagnosisId) ?? null;
    const keepOld =
      onDisk !== null && !onDisk.complete && !isResumable(onDisk.reason) && old !== null && !old.complete;
    if (old !== null && !old.complete && onDisk !== null && onDisk.complete) finishedByHand = true;
    slots.push({
      dir: replicateDir,
      onDisk,
      record: onDisk === null ? null : keepOld ? old : score(onDisk, diagnosisId, expected),
    });
  }

  const owed = Math.max(0, wanted - slots.length);
  progress(
    owed === 0
      ? slots.length > wanted
        ? `${taskId}: ${slots.length} replicates already there, more than the ${wanted} asked for; all are kept`
        : `${taskId}: ${slots.length} of ${wanted} replicates already there; none to run`
      : `${taskId}: ${slots.length} of ${wanted} replicates already there; ${owed} to run`,
  );
  const total = Math.max(wanted, slots.length);
  const save = async (): Promise<void> => {
    const records = slots.map((one) => one.record);
    if (records.some((one) => one === null)) {
      throw new ApparatusError(`${taskId}: a replicate was about to be written to the result file before it had a record`);
    }
    const parts = { taskId, taskHash: task.contentHash, config: configOf(ask, live), replicates: records as BenchReplicate[] };
    await saveResult(
    services,
    resultDir,
    live === null
      ? offlineResult(parts, FLAKEDX_VERSION)
      : liveResult({ ...parts, provider: live.provider, model: live.model }, FLAKEDX_VERSION),
  );
};

  // The resumable ones first: where each stopped, not from the start.
  let ran = false;
  for (const [index, slot] of slots.entries()) {
    if (slot.record !== null && !isResumable(slot.onDisk?.reason ?? null)) continue;
    ran = true;
    slot.record = await diagnose(task, context, { resumeDir: slot.dir, position: index + 1, total });
    slot.onDisk = (await readFacts(services, slot.dir)).facts;
    await save();
  }
  // Then as many more as was asked for.
  while (slots.length < wanted) {
    const slot: Slot = { dir: '', onDisk: null, record: null };
    slots.push(slot);
    ran = true;
    slot.record = await diagnose(task, context, { resumeDir: undefined, position: slots.length, total });
    await save();
  }

  // Nothing ran, and still the file may be stale: a replicate finished by hand
  // was scored again above, and what was re-read is written, so that the file
  // and the closing line agree. Until 2026-12-26 only the line was.
  if (finishedByHand && !ran) await save();

  const records = slots.map((one) => one.record as BenchReplicate);
  const complete = records.filter((one) => one.complete).length;
  const incomplete = records.filter((one) => !one.complete && isResumable(one.stopped)).length;
  const failed = records.length - complete - incomplete;
  const attributionCorrect = records.filter((one) => one.correct === true).length;
  const resultFile = path.join(dir, RESULT_FILE);
  progress(
    `${taskId}: ${complete} of ${records.length} replicate(s) complete` +
      (incomplete > 0 ? `, ${incomplete} stopped by the budget or the allowance` : '') +
      (failed > 0 ? `, ${failed} failed` : '') +
      `; Attribution correct ${attributionCorrect} of ${complete} scored; result ${resultFile}`,
  );
  return {
    taskId,
    resultFile,
    replicates: records.length,
    complete,
    incomplete,
    failed,
    scored: complete,
    attributionCorrect,
  };
}

/** The manifest's expected Diagnosis: a seeded Task has one, and so does a Task `bench live` named, or it was refused. */
function expectedDiagnosis(task: LoadedTask): NonNullable<LoadedTask['manifest']['expected']> {
  const expected = task.manifest.expected;
  if (expected === null) {
    throw new ApparatusError(`task ${task.manifest.id} reached the benchmark without an expected Diagnosis`);
  }
  return expected;
}

function score(onDisk: DiagnosisFacts, diagnosisId: string, expected: NonNullable<LoadedTask['manifest']['expected']>): BenchReplicate {
  return scoreDiagnosis({ diagnosisId, facts: onDisk, expected });
}

/** Whether a stopped Diagnosis is one the benchmark resumes: the budget or the allowance stopped it. */
function isResumable(reason: string | null): boolean {
  return reason === 'budget' || reason === 'daily-limit';
}

function configOf(ask: ReplicateAsk, live: LiveAsk | null): DiagnoseConfig {
  // Offline: the Task's own Policy Model (provider and model null) and no cap.
  if (live === null) return { ...ask, provider: null, model: null, maxRequests: null };
  return { ...ask, provider: live.provider, model: live.model, maxRequests: live.maxRequests };
}

/**
 * Runs one replicate: a fresh Diagnosis in the Task's result directory, or a
 * resumed one where it stopped. A failure that escapes the Diagnosis is
 * recorded only when the Diagnosis itself recorded that a failure stopped it;
 * anything else (a lock held elsewhere, a resume refused) is not this
 * replicate's doing, and stops the benchmark.
 */
async function diagnose(
  task: LoadedTask,
  context: TaskContext,
  where: { readonly resumeDir: string | undefined; readonly position: number; readonly total: number },
): Promise<BenchReplicate> {
  const { services, ask, progress, live } = context;
  const expected = expectedDiagnosis(task);
  const prefix = `${task.manifest.id} ${where.position} of ${where.total}: `;
  const dir = taskResultDir(context.resultDir, task.manifest.id);
  const before = where.resumeDir === undefined ? await replicateDirectories(services, dir) : [];
  let diagnosisDir: string | null = where.resumeDir ?? null;
  let record: BenchReplicate;
  try {
    const outcome = await runDiagnose({
      taskDir: task.dir,
      services,
      // A fresh replicate lands in the Task's result directory at the ask; a
      // resumed one keeps its own directory and its own recorded ask.
      ...(where.resumeDir === undefined ? { outDir: dir, ...ask } : { resumeDir: where.resumeDir }),
      // Offline, the Task's own Policy Model and no cap; live, the Model that
      // answers and what may be spent, on a resume as on a fresh start.
      ...(live === null
        ? { provider: null, model: null, maxRequests: null }
        : {
            provider: live.provider,
            model: live.model,
            maxRequests: live.maxRequests,
            baseUrl: live.baseUrl,
            ledgerPath: live.ledgerPath,
          }),
      onProgress: (line) => progress(`${prefix}${line}`),
    });
    diagnosisDir = outcome.diagnosisDir;
    record = scoreDiagnosis({ diagnosisId: path.basename(diagnosisDir), facts: factsOf(outcome.diagnosis), expected });
  } catch (error) {
    diagnosisDir ??= await theCreatedDirectory(services, before, dir);
    if (diagnosisDir === null) throw error;
    const onDisk = (await readFacts(services, diagnosisDir)).facts;
    if (onDisk === null || onDisk.complete || onDisk.reason !== STOPPED_BY_FAILURE) throw error;
    record = scoreDiagnosis({
      diagnosisId: path.basename(diagnosisDir),
      facts: onDisk,
      expected,
      failure: { class: error instanceof FlakeDxError ? error.class : 'unexpected', message: messageOf(error) },
    });
  }
  progress(`${prefix}${record.diagnosisId}: ${inWords(record)}`);
  return record;
}

/** One replicate in a line: what it said, whether that was the expectation, or why it is not complete. */
function inWords(one: BenchReplicate): string {
  if (!one.complete) {
    return isResumable(one.stopped) ? `incomplete (stopped by ${one.stopped})` : `failed (${one.stopped})`;
  }
  return one.correct === true
    ? `${one.attribution}, as expected`
    : `${one.attribution}, where ${one.expected} was expected`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The one replicate directory a call created: the difference between two listings. Null when it is not exactly one. */
async function theCreatedDirectory(services: Services, before: readonly string[], dir: string): Promise<string | null> {
  const created = (await replicateDirectories(services, dir)).filter((one) => !before.includes(one));
  return created.length === 1 ? created[0] ?? null : null;
}

/** The directories under `dir` that hold a `request.json`: the replicates. Nothing when `dir` is not there. */
async function replicateDirectories(services: Services, dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await withFsRetry(services, () => readdir(dir, { withFileTypes: true }));
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!entry.isDirectory()) continue;
    const at = path.join(dir, entry.name);
    if (existsSync(path.join(at, 'request.json'))) out.push(at);
  }
  return out;
}

/** What a replicate's `diagnosis.json` says, or null when it wrote none. */
async function readFacts(services: Services, diagnosisDir: string): Promise<{ facts: DiagnosisFacts | null }> {
  const file = path.join(diagnosisDir, 'diagnosis.json');
  if (!existsSync(file)) return { facts: null };
  return { facts: factsFromJson(await readJsonFile(file, services), file) };
}

/**
 * The facts scoring reads, from a `diagnosis.json` as it is on disk. Checked
 * field by field, since a file is not a value: anything malformed is an
 * apparatus failure naming the file and the field.
 */
function factsFromJson(value: unknown, file: string): DiagnosisFacts {
  const bad = (field: string): ApparatusError =>
    new ApparatusError(`${file} is not a Diagnosis as this version reads it: field "${field}" is missing or malformed`);
  if (!isPlainObject(value)) throw bad('(the top level)');
  const completeness = value['completeness'];
  if (!isPlainObject(completeness) || typeof completeness['complete'] !== 'boolean') throw bad('completeness.complete');
  const reason = completeness['reason'];
  if (reason !== null && typeof reason !== 'string') throw bad('completeness.reason');
  const rawAttribution = value['attribution'];
  let attribution: DiagnosisFacts['attribution'] = null;
  if (rawAttribution !== null) {
    const one = isPlainObject(rawAttribution) ? rawAttribution['value'] : undefined;
    if (typeof one !== 'string' || !ATTRIBUTIONS.some((known) => known === one)) {
      throw bad('attribution.value');
    }
    attribution = one as DiagnosisFacts['attribution'];
  }
  const rawSteps = value['decidingSteps'];
  if (!Array.isArray(rawSteps)) throw bad('decidingSteps');
  const namedSteps: DiagnosisFacts['namedSteps'][number][] = [];
  for (const [index, entry] of rawSteps.entries()) {
    if (!isPlainObject(entry) || !Array.isArray(entry['actions'])) throw bad(`decidingSteps[${index}].actions`);
    if (entry['actions'].length === 0) continue;
    const actions = entry['actions'].map((action, at): { tool: string; occurrence: number } => {
      if (!isPlainObject(action) || typeof action['tool'] !== 'string') throw bad(`decidingSteps[${index}].actions[${at}].tool`);
      const occurrence = action['occurrence'];
      if (typeof occurrence !== 'number' || !Number.isInteger(occurrence) || occurrence < 1) {
        throw bad(`decidingSteps[${index}].actions[${at}].occurrence`);
      }
      return { tool: action['tool'], occurrence };
    });
    namedSteps.push(actions);
  }
  const rawCost = value['cost'];
  if (!isPlainObject(rawCost)) throw bad('cost');
  const count = (field: string): number => {
    const one = rawCost[field];
    if (typeof one !== 'number' || !Number.isFinite(one) || one < 0) throw bad(`cost.${field}`);
    return one;
  };
  const stage0 = value['stage0'];
  if (!isPlainObject(stage0) || typeof stage0['voids'] !== 'number') throw bad('stage0.voids');
  return {
    complete: completeness['complete'],
    reason,
    attribution,
    namedSteps,
    cost: { requests: count('requests'), tokens: count('tokens'), durationMs: count('durationMs') },
    voids: stage0['voids'],
  };
}

import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  ConfigurationError,
  isPlainObject,
  withFsRetry,
  type JsonValue,
  type Services,
} from '../core/index.ts';
import { readJsonFile, writeJsonAtomic, type DiagnoseConfig } from '../diagnose/index.ts';
import type { Attribution, TaskDecidingStep } from '../task/index.ts';
import { scoreTotals } from './score.ts';
import {
  ATTRIBUTIONS,
  BENCH_SCHEMA_VERSION,
  RESULT_FILE,
  LIVE_LABEL,
  LIVE_NOTE,
  SIMULATION_LABEL,
  SIMULATION_NOTE,
  type BenchCost,
  type BenchReplicate,
  type BenchResult,
} from './types.ts';

/**
 * The result file on disk (contracts section 22, as built in ticket 15): one
 * per Task, at `<result-dir>/<taskId>/result.json`, beside the Diagnosis
 * directories that are its replicates. Written atomically after every
 * replicate, so an interrupted run leaves a whole file listing what it has.
 *
 * Reading is strict, the way a Task manifest is: every field of the shape,
 * nothing else, and nothing that contradicts itself. `bench report` computes
 * from these files alone, so a file that could be read two ways is refused
 * rather than guessed at, naming the file and the field.
 */

/** A Task's directory under a result directory: its result file and its replicates. */
export function taskResultDir(resultDir: string, taskId: string): string {
  return path.join(resultDir, taskId);
}

/** What the benchmark knows when it writes a Task's result file. */
export interface OfflineResultParts {
  readonly taskId: string;
  readonly taskHash: string;
  /** The ask every replicate ran under. */
  readonly config: DiagnoseConfig;
  readonly replicates: readonly BenchReplicate[];
}

/** The offline result file of one Task: its replicates, the label, and the totals scored from them. */
export function offlineResult(parts: OfflineResultParts, flakedxVersion: string): BenchResult {
  return {
    schemaVersion: BENCH_SCHEMA_VERSION,
    taskId: parts.taskId,
    taskHash: parts.taskHash,
    mode: 'offline',
    // Null: the Task's own Policy Model, as every Diagnosis of it records the ask.
    provider: null,
    model: null,
    flakedxVersion,
    label: SIMULATION_LABEL,
    note: SIMULATION_NOTE,
    config: { ...parts.config },
    replicates: parts.replicates.map((one) => ({ ...one, cost: { ...one.cost } })),
    scored: scoreTotals(parts.replicates),
  };
}

/** What the benchmark knows when it writes a live Task's result file. */
export interface LiveResultParts {
  readonly taskId: string;
  readonly taskHash: string;
  /** The ask the Diagnosis ran under. */
  readonly config: DiagnoseConfig;
  readonly provider: string;
  readonly model: string | null;
  readonly replicates: readonly BenchReplicate[];
}

/** The live result file of one Task: its replicates against a real Model, the label, and the totals scored from them. */
export function liveResult(parts: LiveResultParts, flakedxVersion: string): BenchResult {
  return {
    schemaVersion: BENCH_SCHEMA_VERSION,
    taskId: parts.taskId,
    taskHash: parts.taskHash,
    mode: 'live',
    provider: parts.provider,
    model: parts.model,
    flakedxVersion,
    label: LIVE_LABEL,
    note: LIVE_NOTE,
    config: { ...parts.config },
    replicates: parts.replicates.map((one) => ({ ...one, cost: { ...one.cost } })),
    scored: scoreTotals(parts.replicates),
  };
}

/** Writes a Task's result file under `resultDir`, making its directory; answers the file's path. */
export async function saveResult(services: Services, resultDir: string, result: BenchResult): Promise<string> {
  const dir = taskResultDir(resultDir, result.taskId);
  await withFsRetry(services, () => mkdir(dir, { recursive: true }));
  const file = path.join(dir, RESULT_FILE);
  await writeJsonAtomic(services, file, result as unknown as JsonValue);
  return file;
}

/** Reads a Task's result file under `resultDir`; null when the Task has none yet. */
export async function loadResult(
  services: Services,
  resultDir: string,
  taskId: string,
): Promise<BenchResult | null> {
  const file = path.join(taskResultDir(resultDir, taskId), RESULT_FILE);
  if (!existsSync(file)) return null;
  return parseResult(await readJsonFile(file, services), file);
}

// ---- the shape, checked --------------------------------------------------------

const TOP_LEVEL_FIELDS = [
  'schemaVersion', 'taskId', 'taskHash', 'mode', 'provider', 'model', 'flakedxVersion',
  'replicates', 'scored', 'label', 'note', 'config',
] as const;
const REPLICATE_FIELDS = [
  'diagnosisId', 'attribution', 'expected', 'correct', 'decidingExpected', 'decidingActual',
  'decidingRank', 'cost', 'complete', 'stopped', 'decidingNamed', 'voids',
] as const;
const SCORED_FIELDS = ['attributionCorrect', 'attributionTotal', 'decidingCorrect', 'decidingTotal'] as const;
const COST_FIELDS = ['requests', 'tokens', 'durationMs', 'timeIncomplete'] as const;
const CONFIG_FIELDS = [
  'k', 'maxStage', 'provider', 'model', 'maxRequests',
  'scriptedReplays', 'probeFailingReps', 'probeOtherReps', 'probeOtherKeys',
] as const;

const STAGES: readonly string[] = ['0', '1a', '1b', '2'];
const TASK_ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const DIAGNOSIS_ID = /^d-[0-9a-f]{12}$/;

/** Where a field is: the file, and the path of the object that holds it (`replicates[2]`, `config`, or the top level). */
interface At {
  readonly file: string;
  readonly path: string;
}

/** The field's full name in an error: `replicates[2].cost.tokens`, or `taskId` at the top level. */
function name(at: At, field: string): string {
  return at.path === '' ? field : `${at.path}.${field}`;
}

function at(at: At, path: string): At {
  return { file: at.file, path: at.path === '' ? path : `${at.path}.${path}` };
}

/**
 * Parses a result file's JSON, strictly. Every failure is a
 * `ConfigurationError` naming the file and the field.
 */
export function parseResult(value: unknown, file: string): BenchResult {
  if (!isPlainObject(value)) {
    throw new ConfigurationError(`${file}: the result file must be a JSON object, got ${shown(value)}`);
  }
  const top: At = { file, path: '' };
  noUnknown(top, value, TOP_LEVEL_FIELDS);
  if (value['schemaVersion'] !== 1) must(top, 'schemaVersion', '1', value['schemaVersion']);
  const mode = oneOf(top, 'mode', ['offline', 'live'], need(top, value, 'mode')) as BenchResult['mode'];
  const provider = stringOrNull(top, value, 'provider');
  const model = stringOrNull(top, value, 'model');
  const label = text(top, value, 'label');
  // The label says what the result is. An offline file carries the ticket's
  // words verbatim, so nothing softer can be read as the same measurement; a
  // live file may not borrow them.
  if (mode === 'offline' && label !== SIMULATION_LABEL) {
    must(top, 'label', `"${SIMULATION_LABEL}" for an offline result`, label);
  }
  if (mode === 'live' && label === SIMULATION_LABEL) {
    throw new ConfigurationError(
      `${file}: field "label" must not be the offline label for a live result, got ${shown(label)}`,
    );
  }
  const config = parseConfig(value, top);
  // Offline, no provider answered; live, one did. The ask says which Model
  // answered; the file says the same.
  if (mode === 'offline' && provider !== null) must(top, 'provider', 'null for an offline result', provider);
  if (mode === 'live' && provider === null) must(top, 'provider', 'the provider that answered, for a live result', provider);
  if (config.provider !== provider) {
    must(top, 'config.provider', `the file's provider, ${shown(provider)}`, config.provider);
  }
  if (config.model !== model) {
    must(top, 'config.model', `the file's model, ${shown(model)}`, config.model);
  }

  const rawReplicates = need(top, value, 'replicates');
  if (!Array.isArray(rawReplicates)) must(top, 'replicates', 'an array', rawReplicates);
  const replicates = rawReplicates.map((one, index) => parseReplicate(one, at(top, `replicates[${index}]`)));

  // One file is one Task: every replicate expects the same Diagnosis.
  const first = replicates[0];
  for (const [index, one] of replicates.entries()) {
    if (
      first !== undefined &&
      (one.expected !== first.expected ||
        JSON.stringify(one.decidingExpected) !== JSON.stringify(first.decidingExpected))
    ) {
      must(top, `replicates[${index}].expected`, `what replicate 0 expects, ${first.expected}`, one.expected);
    }
  }

  const scored = parseScored(value, top);
  const truth = scoreTotals(replicates);
  for (const field of SCORED_FIELDS) {
    if (scored[field] !== truth[field]) {
      must(top, 'scored', `${name(top, field)} ${truth[field]}, which follows from the replicates`, scored);
    }
  }

  return {
    schemaVersion: BENCH_SCHEMA_VERSION,
    taskId: matching(top, value, 'taskId', TASK_ID),
    taskHash: matching(top, value, 'taskHash', HASH),
    mode,
    provider,
    model,
    flakedxVersion: text(top, value, 'flakedxVersion'),
    label,
    note: text(top, value, 'note'),
    config,
    replicates,
    scored,
  };
}

function parseConfig(value: Record<string, unknown>, top: At): DiagnoseConfig {
  const raw = need(top, value, 'config');
  if (!isPlainObject(raw)) must(top, 'config', 'an object', raw);
  const config = at(top, 'config');
  noUnknown(config, raw, CONFIG_FIELDS);
  return {
    k: count(config, raw, 'k', 1),
    maxStage: oneOf(config, 'maxStage', STAGES, need(config, raw, 'maxStage')) as DiagnoseConfig['maxStage'],
    provider: stringOrNull(config, raw, 'provider'),
    model: stringOrNull(config, raw, 'model'),
    maxRequests: raw['maxRequests'] === null ? null : count(config, raw, 'maxRequests', 1),
    scriptedReplays: count(config, raw, 'scriptedReplays', 1),
    probeFailingReps: count(config, raw, 'probeFailingReps', 1),
    probeOtherReps: count(config, raw, 'probeOtherReps', 1),
    probeOtherKeys: count(config, raw, 'probeOtherKeys', 0),
  };
}

function parseReplicate(value: unknown, where: At): BenchReplicate {
  if (!isPlainObject(value)) mustSelf(where, 'an object', value);
  noUnknown(where, value, REPLICATE_FIELDS);
  const replicate: BenchReplicate = {
    diagnosisId: matching(where, value, 'diagnosisId', DIAGNOSIS_ID),
    attribution: value['attribution'] === null ? null : attribution(where, 'attribution', need(where, value, 'attribution')),
    expected: attribution(where, 'expected', need(where, value, 'expected')),
    correct: booleanOrNull(where, value, 'correct'),
    decidingExpected: stepOrNull(where, value, 'decidingExpected'),
    decidingActual: stepOrNull(where, value, 'decidingActual'),
    decidingRank: value['decidingRank'] === null ? null : count(where, value, 'decidingRank', 1),
    cost: parseCost(value, where),
    complete: boolean(where, value, 'complete'),
    stopped: stringOrNull(where, value, 'stopped'),
    decidingNamed: boolean(where, value, 'decidingNamed'),
    voids: count(where, value, 'voids', 0),
  };
  checkReplicate(replicate, where);
  return replicate;
}

/**
 * Whether a record says one thing and means it. A complete Diagnosis is
 * scored and stopped for nothing; an incomplete one is neither, and reads no
 * Deciding step from its partial evidence.
 */
function checkReplicate(one: BenchReplicate, where: At): void {
  if (one.complete) {
    if (one.correct === null) must(where, 'complete', 'false for a replicate that is not scored', true);
    if (one.attribution === null) must(where, 'complete', 'false for a Diagnosis that has no Attribution', true);
    if (one.stopped !== null) must(where, 'stopped', 'null for a complete replicate', one.stopped);
  } else {
    if (one.correct !== null) must(where, 'complete', 'true for a replicate that is scored', false);
    if (one.stopped === null) must(where, 'stopped', 'why the replicate stopped, for an incomplete one', null);
    if (one.decidingNamed || one.decidingActual !== null || one.decidingRank !== null) {
      must(where, 'decidingNamed', 'false for a replicate that is not scored', one.decidingNamed);
    }
  }
  // `correct` is a judgement of the Attribution against the expectation, not a free field.
  if (one.correct !== null && (one.attribution === one.expected) !== one.correct) {
    must(where, 'correct', String(one.attribution === one.expected), one.correct);
  }
  if (one.decidingExpected === null && one.decidingRank !== null) {
    must(where, 'decidingRank', 'null where no Deciding step is expected', one.decidingRank);
  }
  if (!one.decidingNamed && one.decidingActual !== null) {
    must(where, 'decidingActual', 'null where the Diagnosis names no Deciding step', one.decidingActual);
  }
}

function parseCost(value: Record<string, unknown>, where: At): BenchCost {
  const raw = need(where, value, 'cost');
  if (!isPlainObject(raw)) must(where, 'cost', 'an object', raw);
  const cost = at(where, 'cost');
  noUnknown(cost, raw, COST_FIELDS);
  // A mark, not a flag: it is `true` or absent, so a file from before reads as whole.
  const marked = raw['timeIncomplete'];
  if (marked !== undefined && marked !== true) must(cost, 'timeIncomplete', 'true or absent', marked);
  return {
    requests: count(cost, raw, 'requests', 0),
    tokens: count(cost, raw, 'tokens', 0),
    durationMs: count(cost, raw, 'durationMs', 0),
    ...(marked === true ? { timeIncomplete: true as const } : {}),
  };
}

function parseScored(value: Record<string, unknown>, top: At): BenchResult['scored'] {
  const raw = need(top, value, 'scored');
  if (!isPlainObject(raw)) must(top, 'scored', 'an object', raw);
  const scored = at(top, 'scored');
  noUnknown(scored, raw, SCORED_FIELDS);
  return {
    attributionCorrect: count(scored, raw, 'attributionCorrect', 0),
    attributionTotal: count(scored, raw, 'attributionTotal', 0),
    decidingCorrect: count(scored, raw, 'decidingCorrect', 0),
    decidingTotal: count(scored, raw, 'decidingTotal', 0),
  };
}

// ---- the checks, each naming the file and the field ----------------------------

function must(where: At, field: string, expected: string, got: unknown): never {
  throw new ConfigurationError(
    `${where.file}: field "${name(where, field)}" must be ${expected}, got ${shown(got)}`,
  );
}

/** Fails on the object at `where` itself: `field "replicates[0]" must be an object`. */
function mustSelf(where: At, expected: string, got: unknown): never {
  throw new ConfigurationError(`${where.file}: field "${where.path}" must be ${expected}, got ${shown(got)}`);
}

function need(where: At, record: Record<string, unknown>, field: string): unknown {
  if (record[field] === undefined) {
    throw new ConfigurationError(`${where.file}: field "${name(where, field)}" is missing`);
  }
  return record[field];
}

function noUnknown(where: At, record: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new ConfigurationError(`${where.file}: unknown field "${name(where, key)}"`);
    }
  }
}

function matching(where: At, record: Record<string, unknown>, field: string, pattern: RegExp): string {
  const value = need(where, record, field);
  if (typeof value !== 'string' || !pattern.test(value)) {
    must(where, field, `a string matching ${pattern}`, value);
  }
  return value;
}

function text(where: At, record: Record<string, unknown>, field: string): string {
  const value = need(where, record, field);
  if (typeof value !== 'string' || value === '') must(where, field, 'a non-empty string', value);
  return value;
}

function stringOrNull(where: At, record: Record<string, unknown>, field: string): string | null {
  const value = need(where, record, field);
  if (value === null) return null;
  if (typeof value !== 'string' || value === '') must(where, field, 'a non-empty string or null', value);
  return value;
}

function boolean(where: At, record: Record<string, unknown>, field: string): boolean {
  const value = need(where, record, field);
  if (typeof value !== 'boolean') must(where, field, 'a boolean', value);
  return value;
}

/** `correct`: a boolean for a scored replicate, null for one that is not. */
function booleanOrNull(where: At, record: Record<string, unknown>, field: string): boolean | null {
  const value = need(where, record, field);
  if (value === null) return null;
  if (typeof value !== 'boolean') must(where, field, 'a boolean or null', value);
  return value;
}

function count(where: At, record: Record<string, unknown>, field: string, minimum: number): number {
  const value = need(where, record, field);
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
    must(where, field, `an integer >= ${minimum}`, value);
  }
  return value;
}

function oneOf(where: At, field: string, allowed: readonly string[], value: unknown): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    must(where, field, `one of ${allowed.map((one) => `"${one}"`).join(', ')}`, value);
  }
  return value;
}

function attribution(where: At, field: string, value: unknown): Attribution {
  return oneOf(where, field, ATTRIBUTIONS, value) as Attribution;
}

/** An Action as a Deciding step names it: which tool, and which call of it. */
function stepOrNull(where: At, record: Record<string, unknown>, field: string): TaskDecidingStep | null {
  const value = need(where, record, field);
  if (value === null) return null;
  if (!isPlainObject(value) || Object.keys(value).length !== 2) {
    must(where, field, 'null or an object of exactly { tool, occurrence }', value);
  }
  const tool = value['tool'];
  if (typeof tool !== 'string' || tool === '') {
    must(where, field, 'a Deciding step whose "tool" is a non-empty string', value);
  }
  const occurrence = value['occurrence'];
  if (typeof occurrence !== 'number' || !Number.isInteger(occurrence) || occurrence < 1) {
    must(where, `${field}.occurrence`, 'an integer >= 1', occurrence);
  }
  return { tool, occurrence };
}

function shown(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

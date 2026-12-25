import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigurationError, createRng, createVirtualTime, type Services } from '../core/index.ts';
import {
  BENCH_SCHEMA_VERSION,
  LIVE_LABEL,
  RESULT_FILE,
  SIMULATION_LABEL,
  SIMULATION_NOTE,
  loadResult,
  offlineResult,
  parseResult,
  saveResult,
  taskResultDir,
  type BenchReplicate,
  type BenchResult,
} from './index.ts';

// The result file (contracts section 22, as built): what the benchmark writes
// is what `bench report` reads, and a file that is not that shape is refused
// naming the file and the field, as a Task manifest is.

const STEP = { tool: 'build_report', occurrence: 1 } as const;
const CONFIG = {
  k: 4, maxStage: '2', provider: null, model: null, maxRequests: null,
  scriptedReplays: 2, probeFailingReps: 2, probeOtherReps: 5, probeOtherKeys: 30,
} as const;

/** A replicate record; scored and correct unless told otherwise. */
function aReplicate(overrides: Partial<BenchReplicate> = {}): BenchReplicate {
  return {
    diagnosisId: 'd-000000000001',
    attribution: 'environment-direct',
    expected: 'environment-direct',
    correct: true,
    decidingExpected: STEP,
    decidingActual: STEP,
    decidingRank: 1,
    cost: { requests: 8, tokens: 120, durationMs: 4000 },
    complete: true,
    stopped: null,
    decidingNamed: true,
    voids: 0,
    ...overrides,
  };
}

const CORRECT = aReplicate();
const NOT_FLAKY = aReplicate({
  diagnosisId: 'd-000000000002', attribution: 'not-flaky', correct: false,
  decidingActual: null, decidingRank: null, decidingNamed: false,
});
const STOPPED = aReplicate({
  diagnosisId: 'd-000000000003', attribution: null, correct: null, complete: false, stopped: 'budget',
  decidingActual: null, decidingRank: null, decidingNamed: false,
  cost: { requests: 4, tokens: 60, durationMs: 1500 },
});

/** The file of a small benchmark: two scored replicates, one stopped. */
function aResult(): BenchResult {
  return offlineResult(
    { taskId: 'intermittent-tool-a', taskHash: 'b'.repeat(64), config: CONFIG, replicates: [CORRECT, NOT_FLAKY, STOPPED] },
    '0.1.0',
  );
}

/** What a reader sees: the file as JSON, round-tripped the way disk round-trips it. */
function onDisk(result: BenchResult): Record<string, unknown> {
  return JSON.parse(JSON.stringify(result)) as Record<string, unknown>;
}

/** The `index`-th replicate record of a file on disk. */
function replicatesAt(file: Record<string, unknown>, index: number): Record<string, unknown> {
  return (file['replicates'] as Record<string, unknown>[])[index]!;
}

test('offlineResult is the shape of section 22 as built, with its totals scored from its replicates', () => {
  const result = aResult();
  assert.equal(result.schemaVersion, 1);
  assert.equal(BENCH_SCHEMA_VERSION, 1);
  assert.deepEqual(
    [result.taskId, result.taskHash, result.mode, result.provider, result.model, result.flakedxVersion],
    ['intermittent-tool-a', 'b'.repeat(64), 'offline', null, null, '0.1.0'],
  );
  // The label is the ticket's, verbatim, and the note says what it is not.
  assert.equal(result.label, "simulation against each Task's Policy Model");
  assert.equal(result.label, SIMULATION_LABEL);
  assert.equal(result.note, SIMULATION_NOTE);
  assert.match(result.note, /[Mm]easures the procedure against each Task's stated model of behaviour/);
  assert.match(result.note, /[Nn]ot an accuracy on real Models/);
  assert.deepEqual(result.config, CONFIG);
  // Scored from the three replicates: two complete, one correct. Deciding: two
  // complete replicates expect a step, one names it.
  assert.deepEqual(result.scored, { attributionCorrect: 1, attributionTotal: 2, decidingCorrect: 1, decidingTotal: 2 });
});

test('the file has exactly the fields of section 22 as built, at the top level and in each replicate', () => {
  const file = onDisk(aResult());
  // The contract's ten, then the four the ticket adds. (Sorted the way the
  // file itself sorts its keys: by code unit, so `taskHash` precedes `taskId`.)
  assert.deepEqual(Object.keys(file).sort(), [
    'config', 'flakedxVersion', 'label', 'mode', 'model', 'note', 'provider',
    'replicates', 'schemaVersion', 'scored', 'taskHash', 'taskId',
  ]);
  assert.deepEqual(Object.keys(file['scored'] as object).sort(), [
    'attributionCorrect', 'attributionTotal', 'decidingCorrect', 'decidingTotal',
  ]);
  for (const replicate of file['replicates'] as Record<string, unknown>[]) {
    assert.deepEqual(Object.keys(replicate).sort(), [
      'attribution', 'complete', 'correct', 'cost', 'decidingActual', 'decidingExpected',
      'decidingNamed', 'decidingRank', 'diagnosisId', 'expected', 'stopped', 'voids',
    ]);
    assert.deepEqual(Object.keys(replicate['cost'] as object).sort(), ['durationMs', 'requests', 'tokens']);
  }
});

test('a result file round-trips through disk beside its Task directory, and an absent one is null', async (t) => {
  const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-bench-result-'));
  t.after(() => fs.rmSync(resultDir, { recursive: true, force: true }));
  const time = createVirtualTime();
  const services: Services = { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
  const result = aResult();

  // Nothing is there yet.
  assert.equal(await loadResult(services, resultDir, result.taskId), null);

  const file = await saveResult(services, resultDir, result);
  assert.equal(file, path.join(taskResultDir(resultDir, result.taskId), RESULT_FILE));
  assert.equal(taskResultDir(resultDir, result.taskId), path.join(resultDir, 'intermittent-tool-a'));
  assert.ok(fs.existsSync(file), 'the directory is made where the file goes');
  // One line of JSON, ending in a newline: a file a diff can show.
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.endsWith('\n'), true);
  assert.equal(text.trim().split('\n').length, 1);
  assert.deepEqual(await loadResult(services, resultDir, result.taskId), result);
});

test('parseResult reads the JSON of a file as it is on disk, refusing nothing that is well formed', () => {
  const parsed = parseResult(onDisk(aResult()), 'runs/bench/offline/intermittent-tool-a/result.json');
  assert.deepEqual(parsed, aResult());
});

test('parseResult refuses a file that is not the shape, naming the file and the field', () => {
  const FILE = 'out/result.json';
  const mutate = (change: (file: Record<string, unknown>) => void): unknown => {
    const file = onDisk(aResult());
    change(file);
    return file;
  };
  const cases: [string, unknown, RegExp][] = [
    ['not an object', [1, 2, 3], /out\/result\.json: the result file must be a JSON object/],
    ['an unknown field', mutate((file) => { file['extra'] = 1; }), /unknown field "extra"/],
    ['a missing field', mutate((file) => { delete file['label']; }), /field "label" is missing/],
    ['another schema version', mutate((file) => { file['schemaVersion'] = 2; }), /field "schemaVersion" must be 1/],
    ['a mode outside the two', mutate((file) => { file['mode'] = 'sim'; }), /field "mode"/],
    ['a Task id that cannot be one', mutate((file) => { file['taskId'] = 'Not A Task'; }), /field "taskId"/],
    ['a hash that is not one', mutate((file) => { file['taskHash'] = 'abc'; }), /field "taskHash"/],
    ['a provider spelled as a model', mutate((file) => { file['provider'] = 7; }), /field "provider"/],
    ['an ask that is not a Diagnosis ask', mutate((file) => { (file['config'] as Record<string, unknown>)['k'] = 0; }), /field "config\.k"/],
    ['an ask naming another provider than the file', mutate((file) => { (file['config'] as Record<string, unknown>)['provider'] = 'groq'; }), /field "config\.provider"/],
    ['a replicate that is not an object', mutate((file) => { file['replicates'] = ['d-000000000001']; }), /field "replicates\[0\]" must be an object/],
    ['a replicate id that is not a Diagnosis id', mutate((file) => { replicatesAt(file, 0)['diagnosisId'] = 'oops'; }), /field "replicates\[0\]\.diagnosisId"/],
    ['an Attribution outside the vocabulary', mutate((file) => { replicatesAt(file, 0)['attribution'] = 'Environment'; }), /field "replicates\[0\]\.attribution"/],
    ['a Deciding step without an occurrence', mutate((file) => { replicatesAt(file, 0)['decidingExpected'] = { tool: 'build_report' }; }), /field "replicates\[0\]\.decidingExpected"/],
    ['a cost without tokens', mutate((file) => { replicatesAt(file, 0)['cost'] = { requests: 8, durationMs: 4000 }; }), /field "replicates\[0\]\.cost\.tokens" is missing/],
    ['an unknown field on a replicate', mutate((file) => { replicatesAt(file, 0)['note'] = 'x'; }), /unknown field "replicates\[0\]\.note"/],
  ];
  for (const [what, value, pattern] of cases) {
    assert.throws(() => parseResult(value, FILE), (error: unknown) => {
      assert.ok(error instanceof ConfigurationError, `${what}: a configuration error`);
      assert.match(error.message, pattern);
      return true;
    }, what);
  }
});

test('parseResult refuses a file that contradicts itself, naming the replicate and the field', () => {
  const FILE = 'out/result.json';
  const mutate = (change: (file: Record<string, unknown>) => void): unknown => {
    const file = onDisk(aResult());
    change(file);
    return file;
  };
  const first = (file: Record<string, unknown>): Record<string, unknown> => replicatesAt(file, 0);
  const cases: [string, unknown, RegExp][] = [
    ['a complete replicate marked correct with another Attribution', mutate((file) => { first(file)['attribution'] = 'model'; }), /replicates\[0\]\.correct/],
    ['an incomplete replicate given a verdict', mutate((file) => { first(file)['complete'] = false; first(file)['stopped'] = 'budget'; }), /replicates\[0\]\.complete/],
    ['a complete replicate that also stopped', mutate((file) => { first(file)['stopped'] = 'budget'; }), /replicates\[0\]\.stopped/],
    ['an incomplete replicate with no reason', mutate((file) => { replicatesAt(file, 2)['stopped'] = null; }), /replicates\[2\]\.stopped/],
    ['a rank for a Task that expects no step', mutate((file) => {
      for (const one of file['replicates'] as Record<string, unknown>[]) one['decidingExpected'] = null;
    }), /replicates\[0\]\.decidingRank/],
    ['a named step on a Diagnosis that names none', mutate((file) => { replicatesAt(file, 1)['decidingActual'] = STEP; }), /replicates\[1\]\.decidingActual/],
    ['a not-scored replicate that names a step', mutate((file) => { replicatesAt(file, 2)['decidingNamed'] = true; }), /replicates\[2\]\.decidingNamed/],
    ['replicates of two Tasks in one file', mutate((file) => { replicatesAt(file, 1)['expected'] = 'model'; }), /replicates\[1\]\.expected/],
    ['totals that do not follow from the replicates', mutate((file) => { (file['scored'] as Record<string, unknown>)['attributionCorrect'] = 2; }), /field "scored"/],
  ];
  for (const [what, value, pattern] of cases) {
    assert.throws(() => parseResult(value, FILE), (error: unknown) => {
      assert.ok(error instanceof ConfigurationError, `${what}: a configuration error`);
      assert.match(error.message, pattern);
      return true;
    }, what);
  }
});

test('an offline result file must carry the label verbatim: a file that plays down what it is cannot be scored', () => {
  const file = onDisk(aResult());
  file['label'] = 'accuracy';
  assert.throws(
    () => parseResult(file, 'out/result.json'),
    /field "label" must be "simulation against each Task's Policy Model" for an offline result, got "accuracy"/,
  );
  file['label'] = '';
  assert.throws(() => parseResult(file, 'out/result.json'), /field "label"/);
});

test('a live result file parses by the same shape, and its label is its own to state', () => {
  const file = onDisk(aResult());
  file['mode'] = 'live';
  file['label'] = 'live Model: groq/openai/gpt-oss-20b';
  file['provider'] = 'groq';
  file['model'] = 'openai/gpt-oss-20b';
  (file['config'] as Record<string, unknown>)['provider'] = 'groq';
  (file['config'] as Record<string, unknown>)['model'] = 'openai/gpt-oss-20b';
  const parsed = parseResult(file, 'out/result.json');
  assert.equal(parsed.mode, 'live');
  assert.equal(parsed.provider, 'groq');
  // A live file may not borrow the offline label.
  file['label'] = SIMULATION_LABEL;
  assert.throws(() => parseResult(file, 'out/result.json'), /field "label" must not be the offline label for a live result/);
});

test('the mode and the provider agree: an offline file names none, a live file names one', () => {
  const FILE = 'out/result.json';
  const offline = onDisk(aResult());
  offline['provider'] = 'groq';
  (offline['config'] as Record<string, unknown>)['provider'] = 'groq';
  assert.throws(() => parseResult(offline, FILE), /field "provider" must be null for an offline result, got "groq"/);
  const live = onDisk(aResult());
  live['mode'] = 'live';
  live['label'] = LIVE_LABEL;
  assert.throws(
    () => parseResult(live, FILE),
    /field "provider" must be the provider that answered, for a live result, got null/,
  );
});

test('a cost may say its time is incomplete; anything but true or absent is refused, naming the field', () => {
  const FILE = 'out/result.json';
  const withCost = (timeIncomplete: unknown): unknown => {
    const file = onDisk(aResult());
    replicatesAt(file, 0)['cost'] = { ...(replicatesAt(file, 0)['cost'] as Record<string, unknown>), timeIncomplete };
    return file;
  };
  // True is read as it is, and travels into the replicate.
  const marked = parseResult(withCost(true), FILE);
  assert.equal(marked.replicates[0]?.cost.timeIncomplete, true);
  // A file from before the field existed reads as whole.
  assert.equal('timeIncomplete' in (parseResult(onDisk(aResult()), FILE).replicates[0]?.cost ?? {}), false);
  // Nothing else is accepted for it.
  for (const bad of [false, 'yes', 1, null]) {
    assert.throws(() => parseResult(withCost(bad), FILE), (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.message, /field "replicates\[0\]\.cost\.timeIncomplete" must be true or absent/);
      return true;
    }, String(bad));
  }
});

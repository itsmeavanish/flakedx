import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigurationError, FlakeDxError, createRng, createVirtualTime, type Services } from '../core/index.ts';
import { RESULT_FILE, liveResult, offlineResult, readReport, saveResult, type BenchReplicate, type BenchResult } from './index.ts';

// What `bench report` reads (contracts section 20): the result files it is
// given, each parsed strictly, and nothing else. Two files it will not pool,
// and says so instead of scoring a number.

const STEP = { tool: 'build_report', occurrence: 1 } as const;
const CONFIG = {
  k: 4, maxStage: '2', provider: null, model: null, maxRequests: null,
  scriptedReplays: 2, probeFailingReps: 2, probeOtherReps: 5, probeOtherKeys: 30,
} as const;

function virtualServices(): Services {
  const time = createVirtualTime();
  return { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
}

/** A replicate that was scored and was correct. */
const REPLICATE: BenchReplicate = {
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
};

/** The result file of one offline Task: one replicate, scored and correct. */
function aResult(taskId: string): BenchResult {
  return offlineResult({ taskId, taskHash: 'a'.repeat(64), config: CONFIG, replicates: [REPLICATE] }, '0.1.0');
}

/** The result file of one live Task, as `bench live` writes it: the same replicates under the live label, the Model named. */
function aLiveResult(taskId: string): BenchResult {
  return liveResult(
    {
      taskId,
      taskHash: 'b'.repeat(64),
      config: { ...CONFIG, provider: 'groq', model: 'openai/gpt-oss-20b', maxRequests: 60 },
      provider: 'groq',
      model: 'openai/gpt-oss-20b',
      replicates: [{ ...REPLICATE, diagnosisId: 'd-000000000002' }],
    },
    '0.1.0',
  );
}

test('readReport reads the result files it is given, in order, and nothing else', async (t) => {
  const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-bench-report-'));
  t.after(() => fs.rmSync(resultDir, { recursive: true, force: true }));
  const services = virtualServices();
  const second = await saveResult(services, resultDir, aResult('model-stochastic-a'));
  const first = await saveResult(services, resultDir, aResult('flaky-verifier-a'));
  // No Diagnosis directory is beside either file, and none is looked for: the table is the files' alone.
  const reading = await readReport([second, first], services);
  assert.ok(reading.ok);
  assert.deepEqual(reading.results.map((one) => [one.taskId, one.replicates.length]), [
    ['model-stochastic-a', 1],
    ['flaky-verifier-a', 1],
  ]);
  // Two Tasks whose replicates look alike are pooled: it is the Task that cannot be twice.
  const other = await saveResult(services, path.join(resultDir, 'again'), aResult('intermittent-tool-a'));
  const three = await readReport([first, other], services);
  assert.ok(three.ok);
  assert.equal(three.results.length, 2);
  // No file is nothing to score, and not a fault of the reader's (the command line refuses the empty list first).
  assert.deepEqual(await readReport([], services), { ok: true, results: [] });
});

test('live result files pool with each other, and not with an offline one; the reason names each file as what it is', async (t) => {
  const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-bench-report-live-'));
  t.after(() => fs.rmSync(resultDir, { recursive: true, force: true }));
  const services = virtualServices();
  const offline = await saveResult(services, resultDir, aResult('flaky-verifier-a'));
  const control = await saveResult(services, resultDir, aLiveResult('control-live-a'));
  // Two live files are results of one kind: pooled, as two offline ones are.
  const verifier = await saveResult(services, path.join(resultDir, 'again'), aLiveResult('flaky-verifier-a'));
  const bothLive = await readReport([control, verifier], services);
  assert.ok(bothLive.ok);
  assert.deepEqual(
    bothLive.results.map((one) => [one.taskId, one.mode]),
    [['control-live-a', 'live'], ['flaky-verifier-a', 'live']],
  );
  // A live file and an offline one measure different things.
  const NOT_POOLED = '; a live result and a simulation measure different things and are not pooled in one table';
  assert.deepEqual(await readReport([offline, control], services), {
    ok: false,
    reason: `${control} is a live result file and ${offline} an offline one${NOT_POOLED}`,
  });
  assert.deepEqual(await readReport([control, offline], services), {
    ok: false,
    reason: `${offline} is an offline result file and ${control} a live one${NOT_POOLED}`,
  });
});

test('the same Task twice is not pooled, and the reason names both files and the Task', async (t) => {
  const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-bench-report-twice-'));
  t.after(() => fs.rmSync(resultDir, { recursive: true, force: true }));
  const services = virtualServices();
  const first = await saveResult(services, path.join(resultDir, 'a'), aResult('flaky-verifier-a'));
  const again = await saveResult(services, path.join(resultDir, 'b'), aResult('flaky-verifier-a'));
  const reading = await readReport([first, again], services);
  assert.deepEqual(reading, {
    ok: false,
    reason: `${again} and ${first} are both result files of Task flaky-verifier-a; one Task cannot be pooled twice`,
  });
  // One file named twice is the same case.
  const twice = await readReport([first, first], services);
  assert.equal(twice.ok, false);
  if (!twice.ok) assert.equal(twice.reason, `${first} and ${first} are both result files of Task flaky-verifier-a; one Task cannot be pooled twice`);
});

test('a file that cannot be read, or that is not the shape, stops the reading and names the file', async (t) => {
  const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-bench-report-bad-'));
  t.after(() => fs.rmSync(resultDir, { recursive: true, force: true }));
  const services = virtualServices();
  const good = await saveResult(services, resultDir, aResult('flaky-verifier-a'));
  // Not there: a failure naming the file, not an empty table.
  const missing = path.join(resultDir, 'nowhere', RESULT_FILE);
  await assert.rejects(readReport([good, missing], services), (error: unknown) => {
    assert.ok(error instanceof FlakeDxError, 'a FlakeDx failure');
    assert.match(error.message, /nowhere[/\\]result\.json cannot be read/);
    return true;
  });
  // Not the shape: the strict reader's failure, naming the file and the field.
  const malformed = path.join(resultDir, 'malformed', RESULT_FILE);
  fs.mkdirSync(path.dirname(malformed), { recursive: true });
  fs.writeFileSync(malformed, '{"schemaVersion": 1}\n');
  await assert.rejects(readReport([malformed, good], services), (error: unknown) => {
    assert.ok(error instanceof ConfigurationError, 'a configuration failure');
    assert.match(error.message, /malformed[/\\]result\.json: field "[a-zA-Z.]+" is missing/);
    return true;
  });
});

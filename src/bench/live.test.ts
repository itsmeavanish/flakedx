import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigurationError, createRng, createVirtualTime, type ManualClock, type Services } from '../core/index.ts';
import { GROQ_PRESET, msUntilUtcMidnight, utcDate, type LedgerFile } from '../providers/index.ts';
import {
  LIVE_LABEL,
  SIMULATION_LABEL,
  loadResult,
  parseResult,
  runLiveBenchmark,
  scoreTable,
  type BenchResult,
  type LiveBenchOptions,
} from './index.ts';

// `bench live` through the benchmark's own machinery, against a local server
// that stands for the provider. Nothing here calls a real provider: the key
// is a placeholder, the ledger is a scratch file, and the server counts.

/** Real time that flows through the injected services (children are real); the clock comes back, so a test can move it. */
function realTimeServices(seed: number): { services: Services; clock: ManualClock } {
  const time = createVirtualTime();
  return {
    clock: time.clock,
    services: {
      clock: time.clock,
      rng: createRng(seed),
      sleeper: {
        sleep: (ms) =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              time.clock.advance(ms);
              resolve();
            }, ms);
          }),
      },
    },
  };
}

const NOT_FLAKY = { attribution: 'not-flaky', decidingStep: null };

/**
 * Writes a Task with no Policy Model, so it runs only against a provider: its
 * Model is asked nothing of, and its Verifier passes any workspace.
 */
function writeTask(dir: string, options: { expected?: object | null } = {}): string {
  const id = path.basename(dir);
  fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), 'process.exit(0);\n');
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      title: `Live fixture ${id}`,
      instruction: 'Reply with one word and no tool calls.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 3,
      workspaceTools: [],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 7,
      ...(options.expected === null ? {} : { expected: options.expected ?? NOT_FLAKY }),
    }),
  );
  return dir;
}

function makeDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fdx-live-${prefix}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

interface Stub {
  readonly options: Pick<LiveBenchOptions, 'services' | 'baseUrl' | 'ledgerPath'>;
  /** The clock the services read; a test moves it past a UTC midnight. */
  readonly clock: ManualClock;
  /** The scratch ledger's path: never the author's own ledger. */
  readonly ledgerPath: string;
  /** How many requests reached the server. */
  requests(): number;
}

/** A server that answers every request with a final message: one request a Run. */
async function stubProvider(t: TestContext, seed: number): Promise<Stub> {
  let requests = 0;
  const server: Server = createServer((req, res) => {
    req.on('error', () => undefined);
    res.on('error', () => undefined);
    req.resume();
    req.on('end', () => {
      requests += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        }),
      );
    });
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const scratch = makeDir(t, 'ledger');
  const previousKey = process.env['GROQ_API_KEY'];
  process.env['GROQ_API_KEY'] = 'test-key-not-real';
  t.after(() => {
    if (previousKey === undefined) delete process.env['GROQ_API_KEY'];
    else process.env['GROQ_API_KEY'] = previousKey;
  });
  const time = realTimeServices(seed);
  const ledgerPath = path.join(scratch, 'ledger.json');
  return {
    options: { services: time.services, baseUrl: `http://127.0.0.1:${address.port}`, ledgerPath },
    clock: time.clock,
    ledgerPath,
    requests: () => requests,
  };
}

test('bench live runs each named Task against the provider, writes one live result file per Task, and says what it is first', async (t) => {
  const root = makeDir(t, 'tasks');
  const first = writeTask(path.join(root, 'live-a'));
  const second = writeTask(path.join(root, 'live-b'));
  const stub = await stubProvider(t, 3);
  const outDir = path.join(makeDir(t, 'out'), 'results');
  const lines: string[] = [];

  const outcome = await runLiveBenchmark({
    taskDirs: [first, second],
    provider: 'groq',
    k: 1,
    outDir,
    ...stub.options,
    onProgress: (line) => lines.push(line),
  });

  assert.equal(outcome.exitCode, 0);
  assert.equal(stub.requests(), 2, 'one Run each, one request a Run');
  assert.deepEqual(
    outcome.tasks.map((one) => [one.taskId, one.complete, one.attributionCorrect]),
    [['live-a', 1, 1], ['live-b', 1, 1]],
  );
  const results = outcome.tasks.map((one) =>
    parseResult(JSON.parse(fs.readFileSync(one.resultFile, 'utf8')) as unknown, one.resultFile),
  );
  for (const result of results) {
    assert.equal(result.mode, 'live');
    assert.equal(result.provider, 'groq');
    // Null: the preset's default model, as the Diagnosis records the ask.
    assert.equal(result.model, null);
    assert.equal(result.label, LIVE_LABEL);
    assert.deepEqual(
      result.replicates.map((one) => [one.complete, one.correct, one.attribution]),
      [[true, true, 'not-flaky']],
    );
    assert.equal(result.config.provider, 'groq');
    assert.equal(result.config.k, 1);
  }
  // It never borrows the offline words, in its output or in its table.
  assert.ok(lines[0]?.startsWith(LIVE_LABEL), lines.join('\n'));
  assert.equal(lines.join('\n').includes(SIMULATION_LABEL), false);
  const table = scoreTable(results);
  assert.ok(table.includes(LIVE_LABEL), 'the table says a live result is live');
  assert.equal(table.includes(SIMULATION_LABEL), false, 'and never calls it a simulation');
  assert.ok(
    lines.some((line) => line.startsWith('score with: flakedx bench report ')),
    'it ends with the command that scores its files',
  );
});

test('a Diagnosis stopped by the budget is left as it is with exit 3; the same command resumes it and a finished one runs nothing', async (t) => {
  const root = makeDir(t, 'tasks');
  const taskDir = writeTask(path.join(root, 'live-a'));
  const stub = await stubProvider(t, 5);
  const outDir = path.join(makeDir(t, 'out'), 'results');
  const lines: string[] = [];
  const ask = { taskDirs: [taskDir], provider: 'groq', model: 'stub/model', k: 2, outDir, ...stub.options };

  // One request is allowed and two Runs are asked for: the second Run cannot start.
  const stopped = await runLiveBenchmark({ ...ask, maxRequests: 1, onProgress: (line) => lines.push(line) });
  assert.equal(stopped.exitCode, 3);
  assert.equal(stub.requests(), 1);
  const afterStop = (await loadResult(stub.options.services, outDir, 'live-a')) as BenchResult;
  assert.equal(afterStop.provider, 'groq');
  assert.equal(afterStop.model, 'stub/model');
  assert.deepEqual(afterStop.replicates.map((one) => [one.complete, one.correct, one.stopped]), [[false, null, 'budget']]);
  assert.equal(afterStop.scored.attributionTotal, 0, 'an incomplete replicate is scored nowhere');
  const diagnosisId = afterStop.replicates[0]!.diagnosisId;

  // The same command with the budget raised: where it stopped, not from the start.
  const resumed = await runLiveBenchmark({ ...ask, maxRequests: 5, onProgress: (line) => lines.push(line) });
  assert.equal(resumed.exitCode, 0);
  assert.equal(stub.requests(), 2, 'one more request: the Run that could not start, and nothing repeated');
  const afterResume = (await loadResult(stub.options.services, outDir, 'live-a')) as BenchResult;
  assert.deepEqual(
    afterResume.replicates.map((one) => [one.diagnosisId, one.complete, one.correct]),
    [[diagnosisId, true, true]],
    'the same replicate, finished',
  );

  // A finished result is left alone.
  const again = await runLiveBenchmark({ ...ask, maxRequests: 5, onProgress: (line) => lines.push(line) });
  assert.equal(again.exitCode, 0);
  assert.equal(stub.requests(), 2);
  assert.ok(lines.some((line) => line === 'live-a: 1 of 1 replicates already there; none to run'));
});

test('a Diagnosis stopped by the day’s allowance is left as it is; after UTC midnight the same command finishes it, and yesterday’s charges are not today’s', async (t) => {
  const root = makeDir(t, 'tasks');
  const taskDir = writeTask(path.join(root, 'live-a'));
  const stub = await stubProvider(t, 11);
  const outDir = path.join(makeDir(t, 'out'), 'results');
  const ask = { taskDirs: [taskDir], provider: 'groq', model: 'stub/model', k: 2, outDir, ...stub.options };
  const chargedToday = (): number | undefined =>
    (JSON.parse(fs.readFileSync(stub.ledgerPath, 'utf8')) as LedgerFile).counts['groq']?.['stub/model'];

  // The day's allowance is all but spent: one request is left of the preset's rpd.
  const allowance = GROQ_PRESET.limits.rpd;
  fs.writeFileSync(
    stub.ledgerPath,
    JSON.stringify({
      schemaVersion: 1,
      date: utcDate(stub.clock.now()),
      counts: { groq: { 'stub/model': allowance - 1 } },
    }),
  );

  // The first Run spends the last request; the second is not made.
  const stopped = await runLiveBenchmark(ask);
  assert.equal(stopped.exitCode, 3);
  assert.equal(stub.requests(), 1, 'the one request the allowance had left');
  const afterStop = (await loadResult(stub.options.services, outDir, 'live-a')) as BenchResult;
  assert.deepEqual(
    afterStop.replicates.map((one) => [one.complete, one.stopped]),
    [[false, 'daily-limit']],
  );
  assert.equal(chargedToday(), allowance, 'the request that was made was charged');

  // UTC midnight passes. The ledger still says yesterday's count, which is not today's.
  stub.clock.advance(msUntilUtcMidnight(stub.clock.now()));
  const resumed = await runLiveBenchmark(ask);
  assert.equal(resumed.exitCode, 0);
  assert.equal(stub.requests(), 2, 'the Run that could not start, and nothing repeated');
  const afterResume = (await loadResult(stub.options.services, outDir, 'live-a')) as BenchResult;
  assert.deepEqual(
    afterResume.replicates.map((one) => [one.diagnosisId, one.complete, one.correct]),
    [[afterStop.replicates[0]!.diagnosisId, true, true]],
    'the same replicate, finished',
  );
  assert.equal(chargedToday(), 1, 'today’s ledger counts today’s one request and no other');
});

test('a named Task with no expected Diagnosis is a configuration error before anything runs', async (t) => {
  const root = makeDir(t, 'tasks');
  const taskDir = writeTask(path.join(root, 'live-bare'), { expected: null });
  const stub = await stubProvider(t, 9);
  const outDir = path.join(makeDir(t, 'out'), 'results');

  await assert.rejects(
    runLiveBenchmark({ taskDirs: [taskDir], provider: 'groq', k: 1, outDir, ...stub.options }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.message, /expected Diagnosis/);
      return true;
    },
  );
  assert.equal(stub.requests(), 0);
});

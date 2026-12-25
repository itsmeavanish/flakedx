import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { runCli } from '../cli/index.ts';
import {
  SIMULATION_LABEL,
  discoverTasks,
  loadResult,
  runOfflineBenchmark,
  scoreTable,
  taskResultDir,
} from './index.ts';

// The whole benchmark, as the ticket asks it to be part of the suite: with N
// of 1 over the committed seeded Tasks, on their own Policy Models, with no
// network, in seconds, then `bench report` over the files it wrote. Each
// replicate is a real Diagnosis with real children and real Tapes. The counts
// are the small ones the end-to-end tests use; the defaults themselves are
// what `flakedx bench offline` runs. What is pinned is that every seeded Task
// is found and run, that each record on disk is what its own Diagnosis says,
// and that the table follows from the files alone. Which Attribution a draw
// yields is not pinned here: a Task the procedure reads wrong at some seed is
// a result to report, not a test to fail.

type T = import('node:test').TestContext;

/** The committed Tasks, found the way the benchmark finds them. */
const TASKS = fileURLToPath(new URL('../../tasks/', import.meta.url));

/** The ask each replicate runs under in the suite: small, so the run is seconds. */
const ASK = { k: 4, scriptedReplays: 2, probeFailingReps: 2 } as const;

/** Real time that flows through the injected services (children are real). */
function realTimeServices(seed: number): Services {
  const time = createVirtualTime();
  return {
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
  };
}

/**
 * Makes "needs no network" a checked claim rather than a hope: any attempt to
 * open a socket fails on the spot and is remembered, and the test fails after.
 */
function forbidSockets(t: T): void {
  const prototype = net.Socket.prototype as { connect: unknown };
  const original = prototype.connect;
  const attempts: string[] = [];
  prototype.connect = function (this: unknown, ...args: unknown[]): never {
    attempts.push(args.map((arg) => (typeof arg === 'object' && arg !== null ? '{…}' : String(arg))).join(', '));
    throw new Error(`a test that needs no network tried to open a socket: connect(${attempts.at(-1)})`);
  };
  t.after(() => {
    prototype.connect = original;
    assert.deepEqual(attempts, [], 'no socket was opened');
  });
}

/**
 * Every proportion the table prints has one of these shapes: a count, the n
 * it was computed over (and at most one word naming what is counted), the
 * percentage and its Wilson interval; or a count over nothing with the words
 * "no proportion". Anything else carrying a percent sign fails.
 */
const PROPORTION =
  /\d+ of \d+(?: \w+)? \(\d+\.\d\d%; 95% Wilson \d+\.\d\d% to \d+\.\d\d%\)|\d+ \(\d+\.\d\d% of \d+; 95% Wilson \d+\.\d\d% to \d+\.\d\d%\)|\d+ of \d+(?: \w+)? \(no proportion\)/g;

function assertEveryPercentHasItsN(text: string): void {
  const left = text.replace(PROPORTION, '').replaceAll('Confidence is 95% throughout', '');
  assert.equal(left.includes('%'), false, `a percentage printed without its n and its interval:\n${left}`);
}

test('the whole benchmark at N of 1: every seeded Task one Diagnosis, scored from its own files, and a table from those files alone', async (t) => {
  forbidSockets(t);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-benchmark-n1-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const seeded = (await discoverTasks(TASKS, realTimeServices(1))).filter((one) => one.seeded);
  assert.ok(seeded.length >= 3, 'the committed seeded Tasks are there, and any added since');

  const lines: string[] = [];
  const started = performance.now();
  const outcome = await runOfflineBenchmark({
    tasksDir: TASKS,
    replicates: 1,
    outDir: out,
    // Services seed 1: the same draws every time, so the numbers a run prints can be reproduced.
    services: realTimeServices(1),
    ask: ASK,
    onProgress: (line) => lines.push(line),
  });
  const seconds = (performance.now() - started) / 1000;

  // Every replicate completed: nothing failed, nothing stopped, nothing was skipped.
  assert.equal(outcome.exitCode, 0, lines.join('\n'));
  assert.deepEqual(outcome.skipped, []);
  assert.equal(lines[0], `${SIMULATION_LABEL}: it measures the procedure against each Task's stated model of behaviour and is NOT an accuracy on real Models.`);
  const taskIds = seeded.map((one) => one.loaded?.manifest.id ?? '');
  // One result directory per seeded Task, by id, and nothing else.
  assert.deepEqual(fs.readdirSync(out).sort(), [...taskIds].sort());

  const results = [];
  const summary: string[] = [];
  for (const task of seeded) {
    const taskId = task.loaded?.manifest.id ?? '';
    const expected = task.loaded?.manifest.expected;
    assert.ok(expected !== null && expected !== undefined && task.loaded !== null);
    const result = await loadResult(realTimeServices(1), out, taskId);
    assert.ok(result !== null, `${taskId}: a result file`);
    assert.equal(result.replicates.length, 1, `${taskId}: one replicate`);
    const replicate = result.replicates[0]!;
    // Each record is what its own Diagnosis on disk says, read again here by hand.
    const dir = path.join(taskResultDir(out, taskId), replicate.diagnosisId);
    const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as {
      completeness: { complete: boolean };
      attribution: { value: string } | null;
      stage0: { k: number; voids: number };
      request: { config: { k: number; provider: string | null } };
    };
    assert.equal(replicate.complete, true, `${taskId}: ${replicate.stopped}`);
    assert.equal(diagnosis.completeness.complete, true);
    assert.equal(replicate.attribution, diagnosis.attribution?.value ?? null);
    assert.equal(replicate.correct, replicate.attribution === expected.attribution);
    assert.equal(replicate.expected, expected.attribution);
    assert.equal(replicate.voids, diagnosis.stage0.voids);
    // The replicate was a full Diagnosis at the ask, on the Task's own Policy Model.
    assert.equal(diagnosis.request.config.k, ASK.k);
    assert.equal(diagnosis.request.config.provider, null);
    assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, ASK.k, `${taskId}: k valid Runs, Voids replaced`);
    assert.equal(result.taskHash, task.loaded.contentHash);
    assert.equal(result.label, SIMULATION_LABEL);
    results.push(result);
    // One line per Task for the suite's output: what the draw gave, and whether it was the expectation.
    const step = replicate.decidingExpected;
    summary.push(
      `${taskId}: ${replicate.attribution ?? 'nothing'}, ${replicate.correct ? 'as expected' : `expected ${replicate.expected}`}` +
        (step === null
          ? '; no Deciding step expected'
          : `; Deciding step: ${
              replicate.decidingActual
                ? `named ${replicate.decidingActual.tool} (call ${replicate.decidingActual.occurrence})`
                : 'none named'
            }, expected ${step.tool} (call ${step.occurrence})`),
    );
  }
  t.diagnostic(
    `offline benchmark, N = 1, k = ${ASK.k}, services seed 1, ${seeded.length} Tasks: ${seconds.toFixed(1)} s. ${summary.join(' | ')}`,
  );

  // The table follows from the files alone: the label first, every Task, and
  // no percentage without the n it was computed over.
  const table = scoreTable(results);
  assert.ok(table.startsWith(`FlakeDx offline benchmark: score table\nWhat this is: ${SIMULATION_LABEL}.\n`));
  assert.ok(table.includes('It is NOT an accuracy on real Models.'));
  assert.ok(table.includes(`Per Task (${seeded.length} Tasks; ${seeded.length} replicates, ${seeded.length} scored, 0 not scored)`));
  for (const taskId of taskIds) assert.ok(table.includes(`  ${taskId}\n`), `${taskId} is in the table`);
  assertEveryPercentHasItsN(table);

  // And through the command line, from the same files and nothing else.
  const printed: string[] = [];
  const errored: string[] = [];
  const code = await runCli(['bench', 'report', ...outcome.tasks.map((one) => one.resultFile)], {
    out: (line) => printed.push(line),
    err: (line) => errored.push(line),
  });
  assert.equal(code, 0, errored.join('\n'));
  assert.deepEqual(errored, []);
  assert.equal(printed[0], 'FlakeDx offline benchmark: score table');
  assert.equal(printed[1], `What this is: ${SIMULATION_LABEL}.`);
  assert.ok(printed[2]?.includes('It is NOT an accuracy on real Models.'));
  // What one replicate was, from the files' own ask.
  assert.ok(printed.includes(
    `Each replicate is one Diagnosis at k = ${ASK.k}, max-stage 2 (2 scripted replays per failing Run; 2 and 5 Probe repetitions; ` +
      '30 other keys at most), with no request cap.',
  ));
  assert.equal(printed.at(-1), `Not scored: 0 of ${seeded.length} replicates`);
  assertEveryPercentHasItsN(printed.join('\n'));
});

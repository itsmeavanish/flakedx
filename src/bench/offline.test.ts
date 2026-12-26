import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { runDiagnose } from '../diagnose/index.ts';
import {
  DEFAULT_BENCH_OUT_DIR,
  DEFAULT_REPLICATES,
  DEFAULT_TASKS_DIR,
  RESULT_FILE,
  SIMULATION_LABEL,
  loadResult,
  runOfflineBenchmark,
  scoreTable,
  taskResultDir,
} from './index.ts';

// The offline benchmark (contracts sections 20 and 22): every seeded Task
// under a directory runs for N replicates with its Policy Model, each
// replicate one Diagnosis directory, and an interrupted run resumes without
// repeating a finished replicate. The Tasks here are small fixtures on real
// directories with real children and real Tapes, at counts that keep each run
// short; the committed Tasks run in benchmark.test.ts.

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

const NOT_FLAKY = { attribution: 'not-flaky', decidingStep: null };
const MODEL = { attribution: 'model', decidingStep: null };

/**
 * Writes a Task whose policy writes done.txt and finishes.
 * `voiding`: every Sample is a Void. `breaking`: the policy throws when it is
 * made, so every Sample dies of a failure. `verifierExit`: a deterministic Verifier.
 */
function writeTask(
  dir: string,
  id: string,
  options: { expected?: object; noExpected?: boolean; policy?: 'pass' | 'voiding' | 'breaking' | 'breaking-once' | 'none'; verifierExit?: 0 | 1 } = {},
): string {
  const policy = options.policy ?? 'pass';
  fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), `process.exit(${options.verifierExit ?? 0});\n`);
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      title: `Task ${id}`,
      instruction: 'Write done.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 4,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      ...(options.noExpected ? {} : { expected: options.expected ?? NOT_FLAKY }),
      ...(policy === 'none' ? {} : { policy: './policy.mts' }),
    }),
  );
  const policies = {
    pass: [
      'export default () => {',
      '  let call = 0;',
      '  return {',
      "    meta: { provider: 'policy', model: 'fixture-policy',",
      '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '    complete: async () => {',
      '      call += 1;',
      '      if (call === 1) {',
      '        return {',
      "          decision: { text: 'Writing done.txt.', actions: [{ id: 'c-1', name: 'write_file', args: { path: 'done.txt', content: 'x' } }], malformed: null },",
      '          raw: null,',
      '          usage: { inputTokens: 10, outputTokens: 5 },',
      "          stopReason: 'tool_calls',",
      '        };',
      '      }',
      "      return { decision: { text: 'Done.', actions: [], malformed: null }, raw: null, usage: { inputTokens: 10, outputTokens: 5 }, stopReason: 'end' };",
      '    },',
      '  };',
      '};',
    ],
    voiding: [
      'export default () => ({',
      "  meta: { provider: 'policy', model: 'voiding-policy',",
      '    sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '  complete: async () => {',
      "    const error = new Error('cut off');",
      "    (error as { voidReason?: unknown }).voidReason = 'length';",
      '    throw error;',
      '  },',
      '});',
    ],
    breaking: [
      "export default () => { throw new Error('the policy broke when it was made'); };",
    ],
    // Like `pass`, but the first Model call it is ever asked for fails, as a
    // transport does once and then recovers. The module is loaded once per
    // process, so a resume in the same process finds it working.
    'breaking-once': [
      'let asked = false;',
      'export default () => {',
      '  let call = 0;',
      '  return {',
      "    meta: { provider: 'policy', model: 'breaking-once-policy',",
      '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '    complete: async () => {',
      '      if (!asked) {',
      '        asked = true;',
      "        throw new Error('the provider could not be reached');",
      '      }',
      '      call += 1;',
      '      if (call === 1) {',
      '        return {',
      "          decision: { text: 'Writing done.txt.', actions: [{ id: 'c-1', name: 'write_file', args: { path: 'done.txt', content: 'x' } }], malformed: null },",
      '          raw: null,',
      '          usage: { inputTokens: 10, outputTokens: 5 },',
      "          stopReason: 'tool_calls',",
      '        };',
      '      }',
      "      return { decision: { text: 'Done.', actions: [], malformed: null }, raw: null, usage: { inputTokens: 10, outputTokens: 5 }, stopReason: 'end' };",
      '    },',
      '  };',
      '};',
    ],
  };
  if (policy !== 'none') fs.writeFileSync(path.join(dir, 'policy.mts'), policies[policy].join('\n'));
  return dir;
}

function makeDir(t: import('node:test').TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Every file under `dir`: its relative path and the digest of its bytes. Two equal snapshots are byte-identical trees. */
function snapshot(dir: string): { path: string; sha256: string }[] {
  const out: { path: string; sha256: string }[] = [];
  const walk = (at: string, relative: string): void => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(path.join(at, entry.name), rel);
      else out.push({ path: rel, sha256: createHash('sha256').update(fs.readFileSync(path.join(at, entry.name))).digest('hex') });
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out;
}

/** The Diagnosis directories under a Task's result directory: those holding a `request.json`. */
function replicateDirs(resultDir: string, taskId: string): string[] {
  const at = taskResultDir(resultDir, taskId);
  return fs
    .readdirSync(at, { withFileTypes: true })
    .filter((one) => one.isDirectory() && fs.existsSync(path.join(at, one.name, 'request.json')))
    .map((one) => path.join(at, one.name))
    .sort();
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

test('every seeded Task under the directory runs for N replicates, one Diagnosis directory each, and gets one result file', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-tasks-');
  const out = makeDir(t, 'fdx-bench-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  writeTask(path.join(tasks, 'mid', 'seeded-b'), 'seeded-b', { expected: MODEL });
  // A Task with an expected Diagnosis and no Policy Model: found, said, never run.
  writeTask(path.join(tasks, 'live-only'), 'live-only', { expected: MODEL, policy: 'none' });
  const lines: string[] = [];

  const outcome = await runOfflineBenchmark({
    tasksDir: tasks,
    replicates: 2,
    outDir: out,
    services: realTimeServices(7),
    ask: { k: 2 },
    onProgress: (line) => lines.push(line),
  });

  assert.equal(outcome.exitCode, 0);
  // One result directory per Task, by Task id, each holding its result file and its replicates.
  assert.deepEqual(fs.readdirSync(out).sort(), ['seeded-a', 'seeded-b']);
  assert.equal(fs.existsSync(path.join(out, 'lock')), false, 'a clean exit releases the result directory lock');
  assert.equal(fs.existsSync(path.join(out, 'live-only')), false);
  for (const taskId of ['seeded-a', 'seeded-b']) {
    const replicates = replicateDirs(out, taskId);
    assert.equal(replicates.length, 2, `${taskId}: two replicates, one directory each`);
    for (const dir of replicates) {
      assert.match(path.basename(dir), /^d-[0-9a-f]{12}$/);
      for (const name of ['request.json', 'diagnosis.json', 'state.json', 'report.md']) {
        assert.ok(fs.existsSync(path.join(dir, name)), `${taskId}: ${name}`);
      }
      // Each replicate is a full Diagnosis at the ask: here k = 2, every stage allowed.
      const diagnosis = readJson(path.join(dir, 'diagnosis.json'));
      assert.equal((diagnosis['request'] as { config: { k: number } }).config.k, 2);
      assert.equal((diagnosis['request'] as { config: { provider: string | null } }).config.provider, null, 'the Task\u2019s own Policy Model');
    }
    const result = await loadResult(realTimeServices(1), out, taskId);
    assert.ok(result !== null, `${taskId}: a result file`);
    assert.equal(result.replicates.length, 2);
    // Every draw of these fixtures passes. seeded-a expects not-flaky and gets
    // it; seeded-b expects Model, so each of its replicates is honestly
    // incorrect: recorded as what it said, never bent toward the expectation.
    const right = taskId === 'seeded-a';
    assert.equal(result.replicates.every((one) => one.complete && one.attribution === 'not-flaky'), true);
    assert.equal(result.replicates.every((one) => one.correct === right), true);
    assert.equal(result.replicates[0]?.expected, right ? 'not-flaky' : 'model');
    assert.deepEqual(result.scored, {
      attributionCorrect: right ? 2 : 0, attributionTotal: 2, decidingCorrect: 0, decidingTotal: 0,
    });
    assert.equal(result.mode, 'offline');
    assert.equal(result.label, SIMULATION_LABEL);
    // The ask the replicates ran under: what was given, and the diagnose defaults for the rest.
    assert.deepEqual(result.config, {
      k: 2, maxStage: '2', provider: null, model: null, maxRequests: null,
      scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30,
    });
  }

  // What the run says about itself and about the Tasks it left alone. Tasks
  // run in the walk's order: `mid/` sorts before `seeded-a`.
  assert.deepEqual(
    outcome.tasks.map((one) => [one.taskId, one.replicates, one.complete, one.incomplete, one.failed, one.attributionCorrect, one.scored]),
    [['seeded-b', 2, 2, 0, 0, 0, 2], ['seeded-a', 2, 2, 0, 0, 2, 2]],
  );
  // Found and not seeded, but readable: said so, and not a failure.
  assert.deepEqual(outcome.skipped, [
    { dir: path.join(tasks, 'live-only'), reason: 'declares no Policy Model, so it cannot run offline', unreadable: false },
  ]);
  assert.equal(outcome.resultDir, path.resolve(out));
  // The first line says what this is; the last says how to score it.
  assert.equal(lines[0], `simulation against each Task's Policy Model: it measures the procedure against each Task's stated model of behaviour and is NOT an accuracy on real Models.`);
  assert.ok(lines.some((line) => line === `skipped ${path.join(tasks, 'live-only')}: declares no Policy Model, so it cannot run offline`), lines.join('\n'));
  assert.ok(lines.at(-1)?.startsWith('score with: flakedx bench report '), lines.at(-1));
  for (const file of outcome.tasks.map((one) => one.resultFile)) {
    assert.ok(lines.at(-1)?.includes(file), 'the score command names every result file');
    assert.equal(file, path.join(taskResultDir(out, path.basename(file.replace(/[/\\]result\.json$/, ''))), RESULT_FILE));
  }
  // A line per replicate, in the Task's own words: one that matched, and one that did not.
  assert.ok(lines.some((line) => /^seeded-a 1 of 2: d-[0-9a-f]{12}: not-flaky, as expected$/.test(line)), lines.join('\n'));
  assert.ok(lines.some((line) => /^seeded-b 1 of 2: d-[0-9a-f]{12}: not-flaky, where model was expected$/.test(line)), lines.join('\n'));
  assert.ok(lines.some((line) => /^seeded-b 2 of 2: d-[0-9a-f]{12}: not-flaky, where model was expected$/.test(line)), lines.join('\n'));
  assert.ok(lines.some((line) => /^seeded-b 1 of 2: diagnosis d-[0-9a-f]{12}: collecting 2 valid Runs of seeded-b \(policy Model\)$/.test(line)), 'the Diagnosis\u2019s own progress, prefixed, in its own words');
});

test('the defaults: ten replicates, the tasks/ directory, runs/bench/offline, and the diagnose defaults for the ask', async (t) => {
  assert.equal(DEFAULT_REPLICATES, 10);
  assert.equal(DEFAULT_TASKS_DIR, 'tasks');
  assert.equal(DEFAULT_BENCH_OUT_DIR, 'runs/bench/offline');
  const tasks = makeDir(t, 'fdx-bench-defaults-');
  const out = makeDir(t, 'fdx-bench-defaults-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  // One replicate at the defaults on a fixture that passes at once: the ask recorded is k = 10.
  const outcome = await runOfflineBenchmark({
    tasksDir: tasks,
    replicates: 1,
    outDir: out,
    services: realTimeServices(8),
  });
  assert.equal(outcome.exitCode, 0);
  const result = await loadResult(realTimeServices(1), out, 'seeded-a');
  assert.deepEqual(result?.config, {
    k: 10, maxStage: '2', provider: null, model: null, maxRequests: null,
    scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30,
  });
  // And that is what the Diagnosis itself recorded, so the two cannot drift apart.
  const dir = replicateDirs(out, 'seeded-a')[0]!;
  assert.deepEqual((readJson(path.join(dir, 'request.json')) as { config: unknown }).config, result?.config);
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 10);
});

test('each replicate runs on draw seeds of its own: none is shared with another Sample of the benchmark', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-seeds-');
  const out = makeDir(t, 'fdx-bench-seeds-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  await runOfflineBenchmark({
    tasksDir: tasks, replicates: 3, outDir: out, services: realTimeServices(9), ask: { k: 2 },
  });
  const seeds = new Map<string, string>();
  for (const dir of replicateDirs(out, 'seeded-a')) {
    for (const sample of fs.readdirSync(path.join(dir, 'samples'))) {
      const started = JSON.parse(fs.readFileSync(path.join(dir, 'samples', sample, 'events.jsonl'), 'utf8').split('\n')[0] ?? '{}') as {
        data: { drawSeed: number };
      };
      seeds.set(`${path.basename(dir)}/${sample}`, String(started.data.drawSeed));
    }
  }
  // Three replicates of two Runs: six Samples, six draw seeds, all different.
  assert.equal(seeds.size, 6);
  assert.equal(new Set(seeds.values()).size, 6);
});

test('an interrupted run resumes without repeating a finished replicate, and a finished run repeats nothing at all', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-resume-');
  const out = makeDir(t, 'fdx-bench-resume-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  const first = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(11), ask: { k: 2 },
  });
  assert.equal(first.exitCode, 0);
  const finished = replicateDirs(out, 'seeded-a');
  assert.equal(finished.length, 1);
  const before = snapshot(finished[0]!);

  // Two more were asked for: the finished one is not touched.
  const lines: string[] = [];
  const second = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 3, outDir: out, services: realTimeServices(12), ask: { k: 2 }, onProgress: (line) => lines.push(line),
  });
  assert.equal(second.exitCode, 0);
  const three = replicateDirs(out, 'seeded-a');
  assert.equal(three.length, 3);
  assert.ok(three.includes(finished[0]!));
  assert.deepEqual(snapshot(finished[0]!), before, 'the finished replicate is byte for byte what it was');
  assert.ok(lines.includes('seeded-a: 1 of 3 replicates already there; 2 to run'));

  // The same ask again: nothing runs, and the whole Task directory is byte for byte what it was.
  const wholeBefore = snapshot(taskResultDir(out, 'seeded-a'));
  const linesAgain: string[] = [];
  const third = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 3, outDir: out, services: realTimeServices(13), ask: { k: 2 }, onProgress: (line) => linesAgain.push(line),
  });
  assert.equal(third.exitCode, 0);
  assert.deepEqual(snapshot(taskResultDir(out, 'seeded-a')), wholeBefore);
  assert.ok(linesAgain.includes('seeded-a: 3 of 3 replicates already there; none to run'));
});

test('a replicate stopped by the budget is resumed where it stopped, not begun again; an empty directory is not a replicate', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-budget-');
  const out = makeDir(t, 'fdx-bench-budget-out-');
  const taskDir = writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(14), ask: { k: 2 },
  });
  // A second Diagnosis of the same Task in the same place, stopped by a cap of
  // two requests: one Run of two calls finished, the second never started.
  const stopped = await runDiagnose({
    taskDir, outDir: taskResultDir(out, 'seeded-a'), k: 2, maxRequests: 2, services: realTimeServices(15),
  });
  assert.equal(stopped.exitCode, 3);
  assert.equal(stopped.diagnosis.completeness.reason, 'budget');
  assert.equal(fs.readdirSync(path.join(stopped.diagnosisDir, 'samples')).length, 1);
  // A crash between making a directory and writing its request: empty.
  fs.mkdirSync(path.join(taskResultDir(out, 'seeded-a'), 'd-empty0000001'));

  const outcome = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 2, outDir: out, services: realTimeServices(16), ask: { k: 2 },
  });
  assert.equal(outcome.exitCode, 0);
  // The stopped one finished from where it stopped: two Samples, its first still there.
  assert.equal(fs.readdirSync(path.join(stopped.diagnosisDir, 'samples')).length, 2);
  assert.deepEqual(readJson(path.join(stopped.diagnosisDir, 'diagnosis.json'))['completeness'], { complete: true, reachedStage: '0', reason: null });
  // Exactly two replicates: the empty directory is ignored, and no third was run.
  assert.equal(replicateDirs(out, 'seeded-a').length, 2);
  const result = await loadResult(realTimeServices(1), out, 'seeded-a');
  assert.equal(result?.replicates.length, 2);
  assert.equal(result?.replicates.every((one) => one.complete && one.stopped === null), true);
  assert.equal(result?.replicates.some((one) => one.diagnosisId === path.basename(stopped.diagnosisDir)), true);
});

test('a replicate that failed is kept as it is, counted, and never run again; the exit code says so', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-failed-');
  const out = makeDir(t, 'fdx-bench-failed-out-');
  // Three consecutive Voids abort a Diagnosis: an apparatus failure (exit 2), not a draw.
  writeTask(path.join(tasks, 'voiding'), 'voiding', { expected: MODEL, policy: 'voiding' });
  const first = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(17), ask: { k: 2 },
  });
  assert.equal(first.exitCode, 2);
  const dir = replicateDirs(out, 'voiding')[0]!;
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 3);
  const result = await loadResult(realTimeServices(1), out, 'voiding');
  assert.equal(result?.replicates.length, 1);
  assert.deepEqual(
    [result?.replicates[0]?.complete, result?.replicates[0]?.correct, result?.replicates[0]?.stopped],
    [false, null, 'three consecutive Voids'],
  );
  assert.deepEqual(result?.scored, { attributionCorrect: 0, attributionTotal: 0, decidingCorrect: 0, decidingTotal: 0 });
  assert.deepEqual(
    [first.tasks[0]?.complete, first.tasks[0]?.incomplete, first.tasks[0]?.failed],
    [0, 0, 1],
  );
  // It is not scored, and the table says so rather than dropping it.
  assert.ok(scoreTable([result!]).includes('Not scored: 1 of 1 replicate (100.00%; 95% Wilson 20.65% to 100.00%)'));
  assert.ok(scoreTable([result!]).includes('three consecutive Voids: 1'));

  // The next run leaves it exactly as it is.
  const before = snapshot(dir);
  const again = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(18), ask: { k: 2 },
  });
  assert.equal(again.exitCode, 2);
  assert.deepEqual(snapshot(dir), before);
  assert.equal(replicateDirs(out, 'voiding').length, 1);
});

test('a failed replicate that a person finishes by hand is scored again from what is on disk, and the result file says so', async (t) => {
  // Until 2026-12-26 the next run re-scored such a replicate for its closing
  // line and wrote nothing: the result file kept the failure. Seen on the
  // first live control, whose Diagnosis a transport failure interrupted.
  const tasks = makeDir(t, 'fdx-bench-by-hand-');
  const out = makeDir(t, 'fdx-bench-by-hand-out-');
  const taskDir = writeTask(path.join(tasks, 'once'), 'breaking-once', { policy: 'breaking-once' });
  const first = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(27), ask: { k: 2 },
  });
  assert.equal(first.exitCode, 2);
  const dir = replicateDirs(out, 'breaking-once')[0]!;
  const failed = await loadResult(realTimeServices(1), out, 'breaking-once');
  assert.deepEqual(
    [failed?.replicates[0]?.complete, failed?.replicates[0]?.correct, failed?.replicates[0]?.stopped],
    [false, null, 'a failure: unexpected: the provider could not be reached'],
  );

  // The benchmark never runs a failed replicate again; a person resumes it.
  const byHand = await runDiagnose({ taskDir, resumeDir: dir, services: realTimeServices(28) });
  assert.equal(byHand.exitCode, 0);
  assert.equal(byHand.diagnosis.completeness.complete, true);
  assert.equal(byHand.diagnosis.attribution?.value, 'not-flaky');

  // The same command runs nothing, and what it writes now agrees with what it says.
  const lines: string[] = [];
  const before = snapshot(dir);
  const again = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(29), ask: { k: 2 },
    onProgress: (line) => lines.push(line),
  });
  assert.equal(again.exitCode, 0);
  const said = (text: string): boolean => lines.some((line) => line.includes(text));
  assert.ok(said('breaking-once: 1 of 1 replicates already there; none to run'));
  assert.ok(said('breaking-once: 1 of 1 replicate(s) complete; Attribution correct 1 of 1 scored;'));
  assert.deepEqual(snapshot(dir), before);
  const result = await loadResult(realTimeServices(1), out, 'breaking-once');
  assert.deepEqual(
    [result?.replicates[0]?.complete, result?.replicates[0]?.correct, result?.replicates[0]?.stopped],
    [true, true, null],
  );
  assert.deepEqual(result?.scored, { attributionCorrect: 1, attributionTotal: 1, decidingCorrect: 0, decidingTotal: 0 });
  // And the table no longer names what killed it.
  assert.equal(scoreTable([result!]).includes('could not be reached'), false);
});

test('a Diagnosis that dies of a failure is recorded with what killed it, and the benchmark goes on', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-broke-');
  const out = makeDir(t, 'fdx-bench-broke-out-');
  writeTask(path.join(tasks, 'breaking'), 'breaking', { policy: 'breaking' });
  writeTask(path.join(tasks, 'healthy'), 'healthy');
  const outcome = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(19), ask: { k: 2 },
  });
  assert.equal(outcome.exitCode, 2, 'one failed');
  const broke = await loadResult(realTimeServices(1), out, 'breaking');
  assert.equal(broke?.replicates.length, 1);
  assert.equal(broke?.replicates[0]?.complete, false);
  assert.equal(broke?.replicates[0]?.correct, null);
  assert.equal(
    broke?.replicates[0]?.stopped,
    'a failure: unexpected: the policy broke when it was made',
  );
  // The healthy Task still ran, and is complete.
  const healthy = await loadResult(realTimeServices(1), out, 'healthy');
  assert.equal(healthy?.replicates[0]?.complete, true);
  assert.deepEqual(
    outcome.tasks.map((one) => [one.taskId, one.failed, one.complete]),
    [['breaking', 1, 0], ['healthy', 0, 1]],
  );
});

test('a result directory another process holds is refused, and nothing runs', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-lock-');
  const out = makeDir(t, 'fdx-bench-lock-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  fs.writeFileSync(path.join(out, 'lock'), JSON.stringify({ pid: process.pid, startedMs: Date.now() }));
  await assert.rejects(
    runOfflineBenchmark({ tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(20), ask: { k: 2 } }),
    /held by another FlakeDx process/,
  );
  assert.deepEqual(fs.readdirSync(out), ['lock']);
});

test('no seeded Task under the directory, or a replicates count that is not one, is a configuration failure before anything runs', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-none-');
  const out = makeDir(t, 'fdx-bench-none-out-');
  writeTask(path.join(tasks, 'live-only'), 'live-only', { expected: MODEL, policy: 'none' });
  writeTask(path.join(tasks, 'unscored'), 'unscored', { noExpected: true });
  await assert.rejects(
    runOfflineBenchmark({ tasksDir: tasks, replicates: 1, outDir: path.join(out, 'a'), services: realTimeServices(21), ask: { k: 2 } }),
    (error: unknown) => {
      assert.match((error as Error).message, /no seeded Task under .*: a Task is seeded when its manifest holds an expected Diagnosis and a policy/);
      return true;
    },
  );
  assert.equal(fs.existsSync(path.join(out, 'a')), false, 'nothing was created');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  for (const bad of [0, -1, 1.5]) {
    await assert.rejects(
      runOfflineBenchmark({ tasksDir: tasks, replicates: bad, outDir: path.join(out, 'b'), services: realTimeServices(22), ask: { k: 2 } }),
      (error: unknown) => {
        assert.match((error as Error).message, new RegExp(`--replicates must be an integer of at least 1, got ${bad}`));
        return true;
      },
    );
  }
  assert.equal(fs.existsSync(path.join(out, 'b')), false);
});

test('a Task under the directory that cannot be read stops nothing, is said so, and makes the exit code 2', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-unreadable-');
  const out = makeDir(t, 'fdx-bench-unreadable-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  fs.mkdirSync(path.join(tasks, 'broken'));
  fs.writeFileSync(path.join(tasks, 'broken', 'flakedx.task.json'), '{"schemaVersion": 1, "id": "Broken Id"}');
  const lines: string[] = [];
  const outcome = await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(23), ask: { k: 2 }, onProgress: (line) => lines.push(line),
  });
  // The healthy Task still ran; the run as a whole is not a clean success.
  assert.equal(outcome.exitCode, 2);
  assert.deepEqual(outcome.tasks.map((one) => [one.taskId, one.complete]), [['seeded-a', 1]]);
  assert.equal(outcome.skipped.length, 1);
  assert.equal(outcome.skipped[0]?.unreadable, true);
  assert.equal(outcome.skipped[0]?.dir, path.join(tasks, 'broken'));
  assert.match(outcome.skipped[0]?.reason ?? '', /field "id" must be a string matching/);
  assert.ok(lines.some((line) => line.startsWith(`could not read ${path.join(tasks, 'broken')}: `)), lines.join('\n'));
});

test('a diagnosis.json that is not a Diagnosis stops the benchmark, naming the file and the field: it is never read as a score', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-corrupt-');
  const out = makeDir(t, 'fdx-bench-corrupt-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(24), ask: { k: 2 },
  });
  const dir = replicateDirs(out, 'seeded-a')[0]!;
  const file = path.join(dir, 'diagnosis.json');
  const before = fs.readFileSync(file, 'utf8');
  const diagnosis = JSON.parse(before) as { attribution: { value: string } };
  diagnosis.attribution.value = 'nonsense';
  fs.writeFileSync(file, JSON.stringify(diagnosis));
  await assert.rejects(
    runOfflineBenchmark({ tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(25), ask: { k: 2 } }),
    (error: unknown) => {
      assert.match((error as Error).message, new RegExp(`^${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not a Diagnosis as this version reads it: field "attribution.value"`));
      return true;
    },
  );
  // The result file was not rewritten over the unreadable record.
  const result = await loadResult(realTimeServices(1), out, 'seeded-a');
  assert.equal(result?.replicates[0]?.attribution, 'not-flaky');
});

test('a resume the Diagnosis refuses is not recorded as the replicate\u2019s failure: it stops the benchmark, and nothing is scored twice', async (t) => {
  const tasks = makeDir(t, 'fdx-bench-refused-');
  const out = makeDir(t, 'fdx-bench-refused-out-');
  writeTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  await runOfflineBenchmark({
    tasksDir: tasks, replicates: 1, outDir: out, services: realTimeServices(26), ask: { k: 2 },
  });
  // A replicate a crash left with a request but no Diagnosis, for a Task that has since changed.
  const finished = replicateDirs(out, 'seeded-a')[0]!;
  const interrupted = path.join(taskResultDir(out, 'seeded-a'), 'd-0000000000aa');
  fs.mkdirSync(interrupted);
  const request = readJson(path.join(finished, 'request.json')) as { taskHash: string };
  request.taskHash = 'f'.repeat(64);
  fs.writeFileSync(path.join(interrupted, 'request.json'), JSON.stringify(request));
  const resultFile = path.join(taskResultDir(out, 'seeded-a'), RESULT_FILE);
  const before = fs.readFileSync(resultFile, 'utf8');

  await assert.rejects(
    runOfflineBenchmark({ tasksDir: tasks, replicates: 2, outDir: out, services: realTimeServices(27), ask: { k: 2 } }),
    /the Task changed since this Diagnosis started/,
  );
  // The refusal is the Diagnosis's to make, not a failed replicate: the result file still lists the one finished replicate, as it was.
  assert.equal(fs.readFileSync(resultFile, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(interrupted, 'diagnosis.json')), false);
});

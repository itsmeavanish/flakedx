import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { runSample, type SampleResult } from '../agent/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { TapeWriter, type Outcome } from '../tape/index.ts';
import { reverifyRuns, REVERIFY_REPEATS } from './index.ts';

type T = import('node:test').TestContext;

// Stage 1a's experiment (spec section H, contracts section 17): every Run's
// final workspace is restored and the Verifier runs five more times, each from
// a fresh restore and a fresh child seed. Nothing here calls a network; the
// Tasks run their own Policy Models, and every draw is seeded.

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
 * Real time through the injected services, with the clock and every wait
 * exposed to the test: the clock moves only when a wait is served, and each
 * wait is recorded, so a duration the code reports can be checked against the
 * clock it was measured on.
 */
function timedServices(seed: number): { services: Services; now: () => number; waits: number[] } {
  const time = createVirtualTime();
  const waits: number[] = [];
  return {
    now: () => time.clock.now(),
    waits,
    services: {
      clock: time.clock,
      rng: createRng(seed),
      sleeper: {
        sleep: (ms) =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              waits.push(ms);
              time.clock.advance(ms);
              resolve();
            }, ms);
          }),
      },
    },
  };
}

/** The seeded flakiness, drawn only from the child contract's seed. */
const FLAKY_VERIFIER = [
  'import { readFileSync } from "node:fs";',
  'const seed = Number(process.env.FLAKEDX_SEED ?? "0");',
  'let ok = false;',
  'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
  'if (!ok) process.exit(1);',
  'if (seed % 10 < 3) process.exit(1);',
  'process.exit(0);',
].join('\n');

/** Judges the workspace correctly, then leaves a marker behind: a Verifier with a side effect. */
const MARKER_VERIFIER = [
  'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
  'if (existsSync("marker.txt")) process.exit(1); // a previous Verifier run leaked through',
  'let ok = false;',
  'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
  'writeFileSync("marker.txt", "seen");',
  'process.exit(ok ? 0 : 1);',
].join('\n');

/** Judges the workspace correctly, then destroys it: the kept sandbox loses the file. */
const DESTROYING_VERIFIER = [
  'import { readFileSync, rmSync } from "node:fs";',
  'let ok = false;',
  'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
  'rmSync("answer.txt", { force: true });',
  'process.exit(ok ? 0 : 1);',
].join('\n');

/** A Verifier with no randomness at all. */
const DETERMINISTIC_VERIFIER = [
  'import { readFileSync } from "node:fs";',
  'let ok = false;',
  'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
  'process.exit(ok ? 0 : 1);',
].join('\n');

/** A Task whose policy always writes answer.txt correctly, with the given Verifier. */
async function makeTask(t: T, verifierJs: string): Promise<LoadedTask> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'reverify-test',
      title: 'Reverify test task',
      instruction: 'Write answer.txt containing kumquat, then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 2,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      policy: './policy.mts',
    }),
  );
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), verifierJs);
  fs.writeFileSync(
    path.join(dir, 'policy.mts'),
    [
      'export default () => {',
      '  let call = 0;',
      '  return {',
      "    meta: { provider: 'policy', model: 'reverify-policy',",
      '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '    complete: async () => {',
      '      call += 1;',
      '      if (call === 1) {',
      '        return {',
      '          decision: {',
      "            text: 'Writing answer.txt.',",
      "            actions: [{ id: 'c-1', name: 'write_file', args: { path: 'answer.txt', content: 'kumquat' } }],",
      '            malformed: null,',
      '          },',
      '          raw: null,',
      '          usage: { inputTokens: 10, outputTokens: 5 },',
      "          stopReason: 'tool_calls',",
      '        };',
      '      }',
      '      return {',
      "        decision: { text: 'Done.', actions: [], malformed: null },",
      '        raw: null,',
      '        usage: { inputTokens: 10, outputTokens: 5 },',
      "        stopReason: 'end',",
      '      };',
      '    },',
      '  };',
      '};',
    ].join('\n'),
  );
  return loadTask(dir, realTimeServices(1));
}

/** One Run as Stage 1a receives it: an id and the verdict Stage 0 recorded. */
interface RunDir {
  readonly sampleId: string;
  readonly outcome: Outcome;
}

/** Runs the Task twice, with pinned draw seeds, into `<samplesRoot>/<id>`. */
async function runTwice(task: LoadedTask, samplesRoot: string, drawSeeds: [number, number]): Promise<RunDir[]> {
  const runs: RunDir[] = [];
  for (let index = 0; index < 2; index += 1) {
    const sampleId = `s-rerun0000000${index + 1}`;
    const result: SampleResult = await runSample({
      task,
      sampleId,
      sampleDir: path.join(samplesRoot, sampleId),
      services: realTimeServices(100 + index),
      drawSeed: drawSeeds[index],
    });
    assert.ok(result.outcome !== null, 'the fixture Runs must finish');
    runs.push({ sampleId, outcome: result.outcome });
  }
  return runs;
}

/**
 * The re-check outcomes the child contract promises: one pool forked under the
 * stable label, one fresh seed per invocation, drawn in collection order. This
 * recomputation is independent of the code under test; it pins the contract.
 */
function expectedRepeats(rootSeed: number, runCount: number): Outcome[][] {
  const pool = createRng(rootSeed).fork('flakedx-reverify-seeds');
  return Array.from({ length: runCount }, () =>
    Array.from({ length: REVERIFY_REPEATS }, () => (pool.int(2 ** 32) % 10 < 3 ? 'fail' : 'pass')),
  );
}

test('every Run is restored and re-checked five times, each from a fresh seed', async (t) => {
  const task = await makeTask(t, FLAKY_VERIFIER);
  const samplesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-samples-'));
  t.after(() => fs.rmSync(samplesRoot, { recursive: true, force: true }));
  // drawSeed 6 passes the original Verifier draw; drawSeed 5 fails it.
  const runs = await runTwice(task, samplesRoot, [6, 5]);
  assert.deepEqual(runs.map((run) => run.outcome), ['pass', 'fail']);

  const reverifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-out-'));
  t.after(() => fs.rmSync(reverifyDir, { recursive: true, force: true }));
  const timed = timedServices(1);
  const begunAt = timed.now();
  const result = await reverifyRuns({
    task,
    services: timed.services,
    runs,
    samplesDir: samplesRoot,
    reverifyDir,
  });

  const expected = expectedRepeats(1, runs.length);
  assert.equal(result.entries.length, 2);
  for (const [index, run] of runs.entries()) {
    const entry = result.entries[index];
    assert.equal(entry.sampleId, run.sampleId);
    assert.equal(entry.originalOutcome, run.outcome);
    assert.equal(entry.repeats.length, REVERIFY_REPEATS);
    assert.deepEqual(entry.repeats, expected[index]);
    assert.equal(entry.unstable, expected[index].some((outcome) => outcome !== run.outcome));
    // Each entry says how long its re-checks took: whole milliseconds on the
    // injected clock, and more than none, since five Verifiers really ran.
    assert.ok(Number.isInteger(entry.durationMs), `Run ${run.sampleId}: an integer number of milliseconds`);
    assert.ok(entry.durationMs > 0, `Run ${run.sampleId}: five re-checks took time on the clock`);
  }
  // That time is the clock's own, all of it: across the stage the clock moved
  // by what the entries add up to. A filesystem retry would also move it, and
  // one outside a re-check (the sandbox-creating restore) is not any
  // re-check's; none is expected, and the sum may fall short by no more than
  // what the retries waited.
  const total = result.entries.reduce((sum, one) => sum + one.durationMs, 0);
  const advance = timed.now() - begunAt;
  const poll = Math.min(...timed.waits);
  const retried = timed.waits.filter((ms) => ms > poll).reduce((sum, ms) => sum + ms, 0);
  assert.ok(total <= advance, `the re-checks took ${total} ms of the stage's ${advance} ms`);
  assert.ok(total + retried >= advance, `the stage's ${advance} ms are the re-checks' ${total} ms and at most ${retried} ms of retries`);
  const expectedUnstable = runs
    .filter((run, index) => expected[index].some((outcome) => outcome !== run.outcome))
    .map((run) => run.sampleId);
  assert.deepEqual(result.unstableRuns, expectedUnstable);
  assert.equal(result.flakyVerifier, expectedUnstable.length > 0);

  // The re-check sandbox holds the Run's final workspace, restored from the
  // kept sandbox and the Tape's final snapshot.
  for (const run of runs) {
    const answer = path.join(reverifyDir, run.sampleId, 'answer.txt');
    assert.equal(fs.readFileSync(answer, 'utf8'), 'kumquat');
  }
});

test('each re-check starts from a fresh restore: a Verifier with a side effect still sees a pristine workspace', async (t) => {
  const task = await makeTask(t, MARKER_VERIFIER);
  const samplesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-samples-'));
  t.after(() => fs.rmSync(samplesRoot, { recursive: true, force: true }));
  const runs = await runTwice(task, samplesRoot, [6, 7]);

  const reverifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-out-'));
  t.after(() => fs.rmSync(reverifyDir, { recursive: true, force: true }));
  const result = await reverifyRuns({
    task,
    services: realTimeServices(2),
    runs,
    samplesDir: samplesRoot,
    reverifyDir,
  });

  // Every Verifier execution leaves a marker; the next one fails if it can see
  // it. Without a fresh restore before each re-check, every repeat but the
  // first would have failed.
  for (const entry of result.entries) {
    assert.deepEqual(entry.repeats, ['pass', 'pass', 'pass', 'pass', 'pass']);
    assert.equal(entry.unstable, false);
  }
  assert.equal(result.flakyVerifier, false);
  assert.deepEqual(result.problems, []);
  // And the last Verifier really did leave its marker behind.
  assert.equal(fs.existsSync(path.join(reverifyDir, runs[0].sampleId, 'marker.txt')), true);
});

test('a Verifier that leaves the kept sandbox unable to restore the Run is recorded as re-checked zero times, not an abort', async (t) => {
  const task = await makeTask(t, DESTROYING_VERIFIER);
  const samplesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-samples-'));
  t.after(() => fs.rmSync(samplesRoot, { recursive: true, force: true }));
  const runs = await runTwice(task, samplesRoot, [6, 7]);

  const reverifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-out-'));
  t.after(() => fs.rmSync(reverifyDir, { recursive: true, force: true }));
  const result = await reverifyRuns({
    task,
    services: realTimeServices(5),
    runs,
    samplesDir: samplesRoot,
    reverifyDir,
  });

  // The Run's own Verifier destroyed the workspace it judged, so the Tape's
  // final snapshot cannot be rebuilt: the honest record is zero repeats, not
  // an invented verdict and not a dead Diagnosis.
  assert.deepEqual(result.entries.map((entry) => entry.repeats), [[], []]);
  assert.deepEqual(result.entries.map((entry) => entry.unstable), [false, false]);
  // No re-check ran, so none is timed: the honest duration is zero.
  assert.deepEqual(result.entries.map((entry) => entry.durationMs), [0, 0]);
  assert.equal(result.flakyVerifier, false);
  assert.deepEqual(result.unstableRuns, []);
  assert.deepEqual(result.problems.map((problem) => problem.sampleId), runs.map((run) => run.sampleId));
  for (const problem of result.problems) {
    assert.match(problem.reason, /answer\.txt/);
  }
});

test('a deterministic Verifier reports no Run unstable, and a failing verdict that reproduces as a pass is unstable', async (t) => {
  const task = await makeTask(t, DETERMINISTIC_VERIFIER);
  const samplesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-samples-'));
  t.after(() => fs.rmSync(samplesRoot, { recursive: true, force: true }));
  const runs = await runTwice(task, samplesRoot, [6, 7]);
  assert.deepEqual(runs.map((run) => run.outcome), ['pass', 'pass']);

  const reverifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-out-'));
  t.after(() => fs.rmSync(reverifyDir, { recursive: true, force: true }));
  // Stage 0 recorded a fail for the first Run: the verdict that must not
  // reproduce is the interesting one, whichever way it flips.
  const lied: RunDir[] = runs.map((run, index) => ({
    sampleId: run.sampleId,
    outcome: index === 0 ? 'fail' : 'pass',
  }));
  const result = await reverifyRuns({
    task,
    services: realTimeServices(3),
    runs: lied,
    samplesDir: samplesRoot,
    reverifyDir,
  });

  assert.deepEqual(result.entries[0].repeats, ['pass', 'pass', 'pass', 'pass', 'pass']);
  assert.equal(result.entries[0].unstable, true);
  assert.equal(result.entries[1].unstable, false);
  assert.equal(result.flakyVerifier, true);
  assert.deepEqual(result.unstableRuns, [runs[0].sampleId]);
});

test('a Tape with no snapshot event, and a missing kept sandbox, are apparatus errors naming the Run', async (t) => {
  const task = await makeTask(t, DETERMINISTIC_VERIFIER);
  const samplesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-samples-'));
  t.after(() => fs.rmSync(samplesRoot, { recursive: true, force: true }));

  // A Tape that never snapshotted: the final workspace is not recorded.
  const bare = 's-rerun00000009';
  const services = realTimeServices(4);
  const writer = await TapeWriter.open({
    sampleDir: path.join(samplesRoot, bare),
    services,
    started: {
      sampleId: bare,
      kind: 'run',
      parent: null,
      drawSeed: 1,
      clockOffsetMs: 0,
      agentProfileVersion: 'a2',
      modelIdentity: 'policy/x',
    },
  });
  await writer.finish({ outcome: 'pass', void: null, incomplete: false, requests: 0, tokens: 0 });

  const reverifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-reverify-out-'));
  t.after(() => fs.rmSync(reverifyDir, { recursive: true, force: true }));
  await assert.rejects(
    reverifyRuns({
      task,
      services,
      runs: [{ sampleId: bare, outcome: 'pass' }],
      samplesDir: samplesRoot,
      reverifyDir,
    }),
    /s-rerun00000009.*no snapshot event/,
  );

  // A Tape whose snapshot is recorded but whose kept sandbox is gone: the
  // final workspace cannot be restored, and that is said.
  const lost = 's-rerun00000008';
  const second = await TapeWriter.open({
    sampleDir: path.join(samplesRoot, lost),
    services,
    started: {
      sampleId: lost,
      kind: 'run',
      parent: null,
      drawSeed: 2,
      clockOffsetMs: 0,
      agentProfileVersion: 'a2',
      modelIdentity: 'policy/x',
    },
  });
  await second.append('snapshot', { digest: 'a'.repeat(64), files: [] });
  await second.finish({ outcome: 'pass', void: null, incomplete: false, requests: 0, tokens: 0 });
  await assert.rejects(
    reverifyRuns({
      task,
      services,
      runs: [{ sampleId: lost, outcome: 'pass' }],
      samplesDir: samplesRoot,
      reverifyDir,
    }),
    /kept sandbox of Run s-rerun00000008/,
  );
});

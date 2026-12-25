import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleDiagnosis } from './index.ts';
import { summarizeRun } from './index.ts';
import { deriveSteps, type TapeEvent, type TapeReadResult } from '../tape/index.ts';
import type { DerivedState, SampleSummary } from './index.ts';
import type { DiagnosisRun } from './index.ts';

// The procedure's Stage 0 decision is a pure function of persisted results
// (spec section J): every table row is tested here without running anything.

const TASK = { id: 'fixture-task', title: 'Fixture task', hash: 'a'.repeat(64) };

function summary(sampleId: string, outcome: 'pass' | 'fail' | null, voidReason: string | null): SampleSummary {
  return {
    sampleId,
    kind: 'run',
    outcome,
    void: voidReason,
    incomplete: false,
    requests: 4,
    tokens: 60,
    durationMs: 100,
    finishedAtMs: 0,
  };
}

function stateOf(samples: SampleSummary[], spent = { requests: 0, tokens: 0 }): DerivedState {
  return { samples, discarded: [], spent };
}

function configOf(k: number, maxStage: '0' | '1a' | '1b' = '0'): import('./types.ts').DiagnoseConfig {
  return {
    k,
    maxStage,
    provider: null,
    model: null,
    maxRequests: null,
    scriptedReplays: 12,
    probeFailingReps: 20,
    probeOtherReps: 5,
    probeOtherKeys: 30,
  };
}

const RUN: DiagnosisRun = { sampleId: 's-run000000001', outcome: 'pass', verdict: null, steps: [] };

test('f = 0: not-flaky, with the exact failure bound and the detection limit beside it', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'pass', null), summary('s-v', null, 'length')];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000001',
    task: TASK,
    config: configOf(2),
    state: stateOf(samples, { requests: 13, tokens: 195 }),
    runs: [RUN, { ...RUN, sampleId: 's-b' }],
    complete: true,
    stoppedReason: null,
    reachedStage: '0',
    reverify: null,
    replays: null, probe: null,
  });

  assert.equal(diagnosis.schemaVersion, 1);
  assert.equal(diagnosis.completeness.complete, true);
  assert.equal(diagnosis.completeness.reachedStage, '0');
  assert.equal(diagnosis.completeness.reason, null);
  assert.deepEqual(diagnosis.stage0, {
    k: 2,
    passes: 2,
    fails: 0,
    voids: 1,
    rate: { proportion: 1, lower: 0.3423802271436074, upper: 1 },
    failureBound: 0.7763932022500211,
  });
  assert.equal(diagnosis.attribution?.value, 'not-flaky');
  assert.deepEqual(diagnosis.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 0 });
  assert.deepEqual(diagnosis.detectionLimit?.trials, 2);
  assert.deepEqual(diagnosis.tapes, ['s-a', 's-b', 's-v']);
  assert.deepEqual(diagnosis.cost, { requests: 13, tokens: 195, durationMs: 300 });
  // The reference Agent caveat is always there; no flaky wording when f = 0.
  assert.equal(diagnosis.caveats.some((caveat) => caveat.includes('Flaky')), false);
  assert.equal(
    diagnosis.caveats.includes("Results describe FlakeDx's reference Agent (profile a1), not any other agent."),
    true,
  );
});

test('0 < f < n: the Attribution stays null and the caveat says flaky, exactly', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000002',
    task: TASK,
    config: configOf(3),
    state: stateOf([summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)]),
    runs: [],
    complete: true,
    stoppedReason: null,
    reachedStage: '0',
    reverify: null,
    replays: null, probe: null,
  });

  assert.equal(diagnosis.attribution, null);
  assert.equal(
    diagnosis.caveats.includes('Flaky: 1 of 3 Runs failed. Attribution is decided by stages 1a and above, which this Diagnosis was not asked to run.'),
    true,
  );
  assert.equal(diagnosis.stage0.failureBound, 0.8646496378284161); // failureBound(1, 3)
  assert.equal(diagnosis.stage0.rate?.proportion, 2 / 3);
});

test('f = n: every Run failed; systematic is not pronounced at Stage 0', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000003',
    task: TASK,
    config: configOf(2),
    state: stateOf([summary('s-a', 'fail', null), summary('s-b', 'fail', null)]),
    runs: [],
    complete: true,
    stoppedReason: null,
    reachedStage: '0',
    reverify: null,
    replays: null, probe: null,
  });

  assert.equal(diagnosis.attribution, null);
  assert.equal(
    diagnosis.caveats.includes('All 2 Runs failed. A systematic failure is only pronounced after stages 1a and above, which this Diagnosis was not asked to run.'),
    true,
  );
  assert.equal(diagnosis.stage0.rate?.lower, 0);
  assert.equal(diagnosis.stage0.failureBound, 1);
});

// ---- Stage 1a: the re-verify finding in the Diagnosis ---------------------

test('stage 1a ran: the re-verify finding is recorded and the flaky reading is bare', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000006',
    task: TASK,
    config: configOf(3, '1a'),
    state: stateOf([summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)]),
    runs: [],
    complete: true,
    stoppedReason: null,
    reachedStage: '1a',
    reverify: { flakyVerifier: true, unstableRuns: ['s-a', 's-b'], rechecked: 3 },
    replays: null, probe: null,
  });

  assert.equal(diagnosis.completeness.reachedStage, '1a');
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: true, unstableRuns: ['s-a', 's-b'] });
  // The stage-0 reading no longer defers to stages this Diagnosis already ran,
  // and the finding lives in the `reverify` field for the report to render,
  // not duplicated as a caveat.
  assert.equal(diagnosis.caveats.includes('Flaky: 1 of 3 Runs failed.'), true);
  assert.equal(
    diagnosis.caveats.some((caveat) => caveat.startsWith('Flaky: 1 of 3 Runs failed. Attribution')),
    false,
  );
  assert.equal(diagnosis.caveats.some((caveat) => caveat.includes('Verifier is flaky')), false);
  // The verdict is ticket 12's to assign; nothing is pronounced early.
  assert.equal(diagnosis.attribution, null);
  assert.equal(diagnosis.runs.length, 0);
});

test('stage 1a ran and the Verifier is stable: the finding says so', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000007',
    task: TASK,
    config: configOf(2, '1a'),
    state: stateOf([summary('s-a', 'fail', null), summary('s-b', 'fail', null)]),
    runs: [],
    complete: true,
    stoppedReason: null,
    reachedStage: '1a',
    reverify: { flakyVerifier: false, unstableRuns: [], rechecked: 2 },
    replays: null, probe: null,
  });

  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [] });
  assert.equal(
    diagnosis.caveats.includes('All 2 Runs failed. A systematic failure is only pronounced after stages 1b and above, which this Diagnosis was not asked to run.'),
    true,
  );
  assert.equal(diagnosis.caveats.some((caveat) => caveat.includes('Verifier is stable')), false);
});

test('Runs whose final workspace could not be restored are a caveat, not a silence', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000008',
    task: TASK,
    config: configOf(3, '1a'),
    state: stateOf([summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)]),
    runs: [],
    complete: true,
    stoppedReason: null,
    reachedStage: '1a',
    reverify: { flakyVerifier: true, unstableRuns: ['s-b'], rechecked: 2 },
    replays: null, probe: null,
  });

  assert.equal(
    diagnosis.caveats.includes('1 of 3 Runs could not be re-checked: their final workspace could not be restored from what the Verifier left behind.'),
    true,
  );
});

// ---- Stage 1b: the Scripted replay finding in the Diagnosis ---------------

test('stage 1b ran: the finding is recorded per failing Run, and the verdict stays ticket 12\u2019s', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000010',
    task: TASK,
    config: configOf(3, '1b'),
    state: stateOf([summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'fail', null)]),
    runs: [],
    complete: true,
    stoppedReason: null,
    reachedStage: '1b',
    reverify: { flakyVerifier: false, unstableRuns: [], rechecked: 3 },
    replays: {
      count: 12,
      entries: [
        { parentSampleId: 's-b', passes: 0, anyPass: false },
        { parentSampleId: 's-c', passes: 5, anyPass: true },
      ],
    },
    probe: null,
  });

  assert.equal(diagnosis.completeness.reachedStage, '1b');
  assert.deepEqual(diagnosis.replays, {
    count: 12,
    entries: [
      { parentSampleId: 's-b', passes: 0, anyPass: false },
      { parentSampleId: 's-c', passes: 5, anyPass: true },
    ],
  });
  // The flaky reading stands bare: the findings live in their fields, and the
  // per-Run verdict that would combine them is stage 2's evidence plus the
  // procedure's verdict table.
  assert.equal(diagnosis.caveats.includes('Flaky: 2 of 3 Runs failed.'), true);
  assert.equal(
    diagnosis.caveats.some((caveat) => caveat.startsWith('Flaky: 2 of 3 Runs failed. Attribution')),
    false,
  );
  assert.equal(diagnosis.attribution, null);
});

test('stage 1b ran on an all-fail Task: systematic still waits for stage 2', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000011',
    task: TASK,
    config: configOf(2, '1b'),
    state: stateOf([summary('s-a', 'fail', null), summary('s-b', 'fail', null)]),
    runs: [],
    complete: true,
    stoppedReason: null,
    reachedStage: '1b',
    reverify: { flakyVerifier: false, unstableRuns: [], rechecked: 2 },
    replays: {
      count: 12,
      entries: [
        { parentSampleId: 's-a', passes: 0, anyPass: false },
        { parentSampleId: 's-b', passes: 12, anyPass: true },
      ],
    },
    probe: null,
  });

  // Stage 2 exists now (ticket 11): the reading names the ask, not the version.
  assert.equal(
    diagnosis.caveats.includes('All 2 Runs failed. A systematic failure is only pronounced after stage 2 and above, which this Diagnosis was not asked to run.'),
    true,
  );
});

test('stage 1b began but did not complete: no finding, and the reading says so', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000012',
    task: TASK,
    config: configOf(2, '1b'),
    state: stateOf([summary('s-a', 'fail', null), summary('s-b', 'fail', null)]),
    runs: [],
    complete: false,
    stoppedReason: 'stopped by a failure',
    reachedStage: '1b',
    reverify: { flakyVerifier: false, unstableRuns: [], rechecked: 2 },
    replays: null, probe: null,
  });

  assert.equal(diagnosis.replays, null);
  assert.equal(
    diagnosis.caveats.includes('All 2 Runs failed. A systematic failure is only pronounced after stages 1b and above, which began but did not complete.'),
    true,
  );
  assert.equal(diagnosis.completeness.complete, false);
});

test('an incomplete Diagnosis keeps its numbers and names why it stopped', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000004',
    task: TASK,
    config: configOf(3),
    state: stateOf([summary('s-a', 'pass', null)], { requests: 4, tokens: 60 }),
    runs: [],
    complete: false,
    stoppedReason: 'budget',
    reachedStage: '0',
    reverify: null,
    replays: null, probe: null,
  });

  assert.equal(diagnosis.completeness.complete, false);
  assert.equal(diagnosis.completeness.reachedStage, '0');
  assert.equal(diagnosis.completeness.reason, 'budget');
  assert.equal(diagnosis.caveats.includes('Incomplete: the request budget ran out before Stage 0 could finish.'), true);
  assert.equal(diagnosis.stage0.k, 3);
  assert.equal(diagnosis.stage0.passes, 1);
});

test('a budget Void is not a replaced Void, and with no Run at all no rate is invented', () => {
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000005',
    task: TASK,
    config: configOf(2),
    state: stateOf([summary('s-x', null, 'budget')], { requests: 1, tokens: 0 }),
    runs: [],
    complete: false,
    stoppedReason: 'budget',
    reachedStage: '0',
    reverify: null,
    replays: null, probe: null,
  });

  assert.equal(diagnosis.stage0.voids, 0);
  assert.equal(diagnosis.stage0.rate, null);
  assert.equal(diagnosis.stage0.failureBound, null);
  assert.equal(diagnosis.detectionLimit, null);
  assert.equal(diagnosis.attribution, null);
  assert.equal(
    diagnosis.caveats.includes('No valid Run completed, so no pass rate or bound is computed.'),
    true,
  );
});

// ---- summarizeRun: a Run's Steps, from its Tape -------------------------

function event(seq: number, kind: TapeEvent['kind'], data: unknown, step: number | null = null): TapeEvent {
  return { seq, prev: 'genesis', hash: `h${seq}`, t: seq, step, kind, data: data as never };
}

function readOf(events: TapeEvent[], readBlob: (hash: string) => Promise<string> = async () => ''): TapeReadResult {
  return { ok: true, events, steps: deriveSteps(events), tornTail: null, firstBadEvent: null, readBlob };
}

test('summarizeRun derives Steps with per-tool occurrences and resolved blob references', async () => {
  const read = readOf(
    [
      event(1, 'sample_started', { sampleId: 's-run000000001', kind: 'run', outcome: null }),
      event(2, 'model_response', {}, 1),
      event(3, 'action', { toolCallId: 'c-1', name: 'read_file', args: { path: 'a.txt' } }, 1),
      event(4, 'observation', { toolCallId: 'c-1', name: 'read_file', content: 'first', isError: false }, 1),
      event(5, 'model_response', {}, 2),
      event(6, 'action', { toolCallId: 'c-2', name: 'read_file', args: { path: { blob: 'b-args', bytes: 5 } } }, 2),
      event(7, 'observation', { toolCallId: 'c-2', name: 'read_file', content: { blob: 'b-obs', bytes: 6 }, isError: false }, 2),
      event(8, 'model_response', {}, 3),
      event(9, 'action', { toolCallId: 'c-3', name: 'run_tests', args: {} }, 3),
      event(10, 'observation', { toolCallId: 'c-3', name: 'run_tests', content: 'exit 1', isError: true }, 3),
      event(11, 'sample_finished', { outcome: 'fail', void: null }, 3),
    ],
    async (hash) => (hash === 'b-args' ? 'b.txt' : 'second'),
  );

  const run = await summarizeRun(read);
  assert.equal(run.sampleId, 's-run000000001');
  assert.equal(run.outcome, 'fail');
  assert.equal(run.verdict, null);
  assert.equal(run.steps.length, 3);
  assert.deepEqual(run.steps[0].actions, [{ name: 'read_file', args: { path: 'a.txt' }, occurrence: 1 }]);
  assert.deepEqual(run.steps[0].observations, ['first']);
  assert.equal(run.steps[0].isError, false);
  // The second call of the same tool is occurrence 2, whatever its Step.
  assert.deepEqual(run.steps[1].actions, [{ name: 'read_file', args: { path: 'b.txt' }, occurrence: 2 }]);
  assert.deepEqual(run.steps[1].observations, ['second']);
  assert.equal(run.steps[2].isError, true);
});

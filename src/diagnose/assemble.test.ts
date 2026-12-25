import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '../core/index.ts';
import type { ReverifyEntry } from '../experiments/index.ts';
import { assembleDiagnosis } from './index.ts';
import { summarizeRun } from './index.ts';
import { BLOB_INLINE_MAX_BYTES, deriveSteps, type TapeEvent, type TapeReadResult } from '../tape/index.ts';
import type { DerivedState, DiagnosisRun, SampleSummary } from './index.ts';

// Stage 0's reading and the placing of the procedure's decision into the
// Diagnosis (contracts section 18): pure functions of persisted results, so
// every case is decided here without running anything. The decision itself is
// procedure.test.ts's; this file checks that the Diagnosis carries it.

const TASK = { id: 'fixture-task', title: 'Fixture task', hash: 'a'.repeat(64) };

const AGENT_CAVEAT = "Results describe FlakeDx's reference Agent (profile a2), not any other agent.";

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

type Stage = '0' | '1a' | '1b' | '2';

function configOf(k: number, maxStage: Stage = '0'): import('./index.ts').DiagnoseConfig {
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

/** One bare Run per valid Sample: no Steps, so the procedure has no key to read and the Tests stay about the placing. */
function runsOf(samples: readonly SampleSummary[]): DiagnosisRun[] {
  return samples
    .filter((sample) => sample.outcome !== null)
    .map((sample) => ({ sampleId: sample.sampleId, outcome: sample.outcome ?? 'pass', verdict: null, steps: [] }));
}

/** Stage 1a's record: every verdict reproduces, except the unstable Runs' (one repeat differs). */
function reverifyOf(samples: readonly SampleSummary[], unstable: readonly string[] = []): ReverifyEntry[] {
  return runsOf(samples).map((run) => {
    const isUnstable = unstable.includes(run.sampleId);
    return {
      sampleId: run.sampleId,
      originalOutcome: run.outcome,
      repeats: Array.from({ length: 5 }, (_, index) =>
        isUnstable && index === 0 ? (run.outcome === 'pass' ? 'fail' : 'pass') : run.outcome,
      ),
      unstable: isUnstable,
    };
  });
}

/** Stage 1b's finding: twelve failing replays per failing Run, unless a Run's outcomes are given. */
function replaysOf(
  samples: readonly SampleSummary[],
  outcomesByRun: Readonly<Record<string, readonly ('pass' | 'fail')[]>> = {},
): import('./index.ts').ReplayFindingEntry[] {
  return runsOf(samples)
    .filter((run) => run.outcome === 'fail')
    .map((run) => {
      const outcomes = outcomesByRun[run.sampleId] ?? Array.from({ length: 12 }, () => 'fail' as const);
      return {
        parentSampleId: run.sampleId,
        mode: 'flat' as const,
        samples: outcomes.map((outcome, index) => ({ sampleId: `r-${run.sampleId}-${index + 1}`, outcome, answers: [] })),
        anyPass: outcomes.includes('pass'),
      };
    });
}

test('f = 0: not-flaky, with the exact failure bound and the detection limit beside it', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'pass', null), summary('s-v', null, 'length')];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000001',
    task: TASK,
    config: configOf(2),
    state: stateOf(samples, { requests: 13, tokens: 195 }),
    runs: runsOf(samples),
    complete: true,
    stoppedReason: null,
    reachedStage: '0',
    reverify: null,
    replays: null,
    probe: null,
    volatileFields: [],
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
  assert.deepEqual(diagnosis.attribution, {
    value: 'not-flaky',
    perRun: [],
    counts: { 'environment-direct': 0, 'environment-indirect': 0, model: 0 },
  });
  // No Model verdict: the Detection limit is Stage 0's, over the valid Runs
  // (1 - q^(1/2) by the contract's definition, to the last digit the closed form allows).
  assert.equal(diagnosis.detectionLimit?.trials, 2);
  assert.ok(Math.abs((diagnosis.detectionLimit?.at50 ?? 0) - (1 - 0.5 ** (1 / 2))) < 1e-15);
  assert.ok(Math.abs((diagnosis.detectionLimit?.at95 ?? 0) - (1 - 0.05 ** (1 / 2))) < 1e-15);
  assert.deepEqual(diagnosis.decidingSteps, []);
  assert.deepEqual(diagnosis.runs.map((run) => run.verdict), [null, null]);
  assert.deepEqual(diagnosis.tapes, ['s-a', 's-b', 's-v']);
  assert.deepEqual(diagnosis.cost, { requests: 13, tokens: 195, durationMs: 300 });
  // The reference Agent caveat is always there; no flaky wording when f = 0.
  assert.deepEqual(diagnosis.caveats, [AGENT_CAVEAT]);
});

test('0 < f < n at Stage 0: undetermined, with the flaky reading and the stages that did not run', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000002',
    task: TASK,
    config: configOf(3),
    state: stateOf(samples),
    runs: runsOf(samples),
    complete: true,
    stoppedReason: null,
    reachedStage: '0',
    reverify: null,
    replays: null,
    probe: null,
    volatileFields: [],
  });

  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.deepEqual(diagnosis.attribution?.perRun.map((one) => one.verdict), [null]);
  assert.equal(diagnosis.runs.find((run) => run.sampleId === 's-b')?.verdict, null);
  assert.deepEqual(diagnosis.caveats, [
    'Flaky: 1 of 3 Runs failed.',
    'Attribution undetermined: 1 of 1 failing Run has no verdict (s-b).',
    'Stages 1a (Verifier replay), 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.',
    AGENT_CAVEAT,
  ]);
  assert.equal(diagnosis.stage0.failureBound, 0.8646496378284161); // failureBound(1, 3)
  assert.equal(diagnosis.stage0.rate?.proportion, 2 / 3);
});

test('f = n at Stage 0: every Run failed; undetermined, systematic not yet pronounced', () => {
  const samples = [summary('s-a', 'fail', null), summary('s-b', 'fail', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000003',
    task: TASK,
    config: configOf(2),
    state: stateOf(samples),
    runs: runsOf(samples),
    complete: true,
    stoppedReason: null,
    reachedStage: '0',
    reverify: null,
    replays: null,
    probe: null,
    volatileFields: [],
  });

  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.equal(diagnosis.caveats.includes('All 2 Runs failed.'), true);
  assert.equal(diagnosis.stage0.rate?.lower, 0);
  assert.equal(diagnosis.stage0.failureBound, 1);
});

test('a Diagnosis whose Run summaries do not cover the valid Samples refuses to assemble', () => {
  const samples = [summary('s-a', 'fail', null)];
  assert.throws(
    () =>
      assembleDiagnosis({
        diagnosisId: 'd-000000000009',
        task: TASK,
        config: configOf(1),
        state: stateOf(samples),
        runs: [],
        complete: true,
        stoppedReason: null,
        reachedStage: '0',
        reverify: null,
        replays: null,
        probe: null,
        volatileFields: [],
      }),
    /the Run summaries cover 0 of the 1 valid Runs/,
    'an Attribution decided over Runs the Stage 0 counts do not name would be a contradiction',
  );
});

// ---- Stage 1a: the re-verify finding and what it already decides ------------

test('stage 1a ran: the finding is recorded, and an unstable failing Run is Environment (direct) on the spot', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000006',
    task: TASK,
    config: configOf(3, '1a'),
    state: stateOf(samples),
    runs: runsOf(samples),
    complete: true,
    stoppedReason: null,
    reachedStage: '1a',
    reverify: reverifyOf(samples, ['s-b']),
    replays: null,
    probe: null,
    volatileFields: [],
  });

  assert.equal(diagnosis.completeness.reachedStage, '1a');
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: true, unstableRuns: ['s-b'] });
  // Decisive at stage 1a: a verdict that did not reproduce is Environment
  // (direct) whatever the later stages would have said.
  assert.equal(diagnosis.attribution?.value, 'environment-direct');
  assert.equal(diagnosis.runs.find((run) => run.sampleId === 's-b')?.verdict, 'environment-direct');
  assert.deepEqual(
    diagnosis.decidingSteps,
    [{ sampleId: 's-b', kind: 'verifier', actions: [], evidence: { kind: 'verifier', repeats: ['pass', 'fail', 'fail', 'fail', 'fail'] } }],
  );
  // The finding lives in the `reverify` field for the report to render, not
  // duplicated as a caveat; what is a caveat is the stage that did not run.
  assert.deepEqual(diagnosis.caveats, [
    'Stages 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.',
    AGENT_CAVEAT,
  ]);
  assert.equal(diagnosis.caveats.some((caveat) => caveat.includes('Verifier is flaky')), false);
});

test('stage 1a ran and nothing is unstable: the finding says so, and the Runs stay undecided', () => {
  const samples = [summary('s-a', 'fail', null), summary('s-b', 'fail', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000007',
    task: TASK,
    config: configOf(2, '1a'),
    state: stateOf(samples),
    runs: runsOf(samples),
    complete: true,
    stoppedReason: null,
    reachedStage: '1a',
    reverify: reverifyOf(samples),
    replays: null,
    probe: null,
    volatileFields: [],
  });

  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [] });
  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.deepEqual(diagnosis.attribution?.perRun[0]?.basis, ['verifier verdict reproduced (0 of 5 repeats differed)', 'no verdict: stages 1b (Scripted replay) and 2 (Probe) did not run']);
  assert.equal(diagnosis.caveats.some((caveat) => caveat.includes('Verifier is stable')), false);
});

test('Runs whose final workspace could not be restored are a caveat, not a silence', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)];
  const reverify = reverifyOf(samples, ['s-b']);
  reverify[0] = { sampleId: 's-a', originalOutcome: 'pass', repeats: [], unstable: false };
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000008',
    task: TASK,
    config: configOf(3, '1a'),
    state: stateOf(samples),
    runs: runsOf(samples),
    complete: true,
    stoppedReason: null,
    reachedStage: '1a',
    reverify,
    replays: null,
    probe: null,
    volatileFields: [],
  });

  assert.equal(
    diagnosis.caveats.includes('1 of 3 Runs could not be re-checked: their final workspace could not be restored from what the Verifier left behind.'),
    true,
  );
});

// ---- Stage 1b: the Scripted replay finding in the Diagnosis -----------------

test('stage 1b ran: the finding is recorded per failing Run, and a passing replay is Environment (direct) on the spot', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'fail', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000010',
    task: TASK,
    config: configOf(3, '1b'),
    state: stateOf(samples),
    runs: runsOf(samples),
    complete: true,
    stoppedReason: null,
    reachedStage: '1b',
    reverify: reverifyOf(samples),
    replays: replaysOf(samples, { 's-c': Array.from({ length: 12 }, (_, index) => (index < 5 ? 'pass' : 'fail')) }),
    probe: null,
    volatileFields: [],
  });

  assert.equal(diagnosis.completeness.reachedStage, '1b');
  assert.deepEqual(diagnosis.replays, {
    count: 12,
    entries: [
      { parentSampleId: 's-b', passes: 0, anyPass: false },
      { parentSampleId: 's-c', passes: 5, anyPass: true },
    ],
  });
  assert.equal(diagnosis.runs.find((run) => run.sampleId === 's-b')?.verdict, null);
  assert.equal(diagnosis.runs.find((run) => run.sampleId === 's-c')?.verdict, 'environment-direct');
  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.equal(
    diagnosis.caveats.includes('Attribution undetermined: 1 of 2 failing Runs has no verdict (s-b); s-c is environment-direct.'),
    true,
  );
  assert.equal(
    diagnosis.caveats.includes('Stage 2 (Probe) did not run: this Diagnosis was not asked to run it.'),
    true,
  );
});

test('stage 1b began but did not complete: no finding, and the caveat says so', () => {
  const samples = [summary('s-a', 'fail', null), summary('s-b', 'fail', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000012',
    task: TASK,
    config: configOf(2, '1b'),
    state: stateOf(samples),
    runs: runsOf(samples),
    complete: false,
    stoppedReason: 'stopped by a failure',
    reachedStage: '1b',
    reverify: reverifyOf(samples),
    replays: null,
    probe: null,
    volatileFields: [],
  });

  assert.equal(diagnosis.replays, null);
  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.equal(
    diagnosis.caveats.includes('Stage 1b (Scripted replay) began but did not complete; none of its evidence is available.'),
    true,
  );
  assert.equal(diagnosis.completeness.complete, false);
});

test('an incomplete Diagnosis keeps its numbers and names why it stopped', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-f', 'fail', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000004',
    task: TASK,
    config: configOf(3),
    state: stateOf(samples, { requests: 4, tokens: 60 }),
    runs: runsOf(samples),
    complete: false,
    stoppedReason: 'budget',
    reachedStage: '0',
    reverify: null,
    replays: null,
    probe: null,
    volatileFields: [],
  });

  assert.equal(diagnosis.completeness.complete, false);
  assert.equal(diagnosis.completeness.reachedStage, '0');
  assert.equal(diagnosis.completeness.reason, 'budget');
  assert.equal(diagnosis.caveats.includes('Incomplete: the request budget ran out before Stage 0 could finish.'), true);
  assert.equal(diagnosis.caveats.includes('Flaky: 1 of 2 Runs failed.'), true);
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
    replays: null,
    probe: null,
    volatileFields: [],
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

// ---- summarizeRun: a Run's Steps, with each Action's own answer, from its Tape

function event(seq: number, kind: TapeEvent['kind'], data: unknown, step: number | null = null): TapeEvent {
  return { seq, prev: 'genesis', hash: `h${seq}`, t: seq, step, kind, data: data as never };
}

function snapshot(seq: number, digest: string, step: number | null = null): TapeEvent {
  return event(seq, 'snapshot', { digest, files: [] }, step);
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
  assert.deepEqual(run.steps[0].actions, [
    { name: 'read_file', args: { path: 'a.txt' }, occurrence: 1, text: 'first', isError: false, preStateDigest: null, postStateDigest: null },
  ]);
  assert.deepEqual(run.steps[0].observations, ['first']);
  assert.equal(run.steps[0].isError, false);
  // The second call of the same tool is occurrence 2, whatever its Step.
  assert.deepEqual(run.steps[1].actions, [
    { name: 'read_file', args: { path: 'b.txt' }, occurrence: 2, text: 'second', isError: false, preStateDigest: null, postStateDigest: null },
  ]);
  assert.deepEqual(run.steps[1].observations, ['second']);
  assert.equal(run.steps[2].isError, true);
});

test('summarizeRun pairs each Action with its own answer, an opaque call with the snapshots taken around it', async () => {
  const pre = 'a'.repeat(64);
  const post = 'b'.repeat(64);
  const read = readOf([
    event(1, 'sample_started', { sampleId: 's-run000000002', kind: 'run' }),
    snapshot(2, pre),
    // A malformed decision: error Observations on no Action, and the Step counts.
    event(3, 'model_response', {}, 1),
    event(4, 'observation', { toolCallId: null, name: null, content: 'malformed decision: unknown tool "nope"', isError: true }, 1),
    event(5, 'model_response', {}, 2),
    event(6, 'action', { toolCallId: 'c-1', name: 'build', args: {} }, 2),
    snapshot(7, pre, 2),
    snapshot(8, post, 2),
    event(9, 'observation', { toolCallId: 'c-1', name: 'build', content: 'exit code 0', isError: false }, 2),
    event(10, 'action', { toolCallId: 'c-2', name: 'write_file', args: { path: 'x', content: 'y' } }, 2),
    event(11, 'observation', { toolCallId: 'c-2', name: 'write_file', content: 'wrote 1 bytes to x', isError: false }, 2),
    event(12, 'sample_finished', { outcome: 'pass', void: null }, 2),
  ]);

  const run = await summarizeRun(read);
  assert.deepEqual(run.steps[0].actions, []);
  assert.deepEqual(run.steps[0].observations, ['malformed decision: unknown tool "nope"']);
  assert.deepEqual(
    run.steps[1].actions.map((one) => [one.name, one.occurrence, one.text, one.isError, one.preStateDigest, one.postStateDigest]),
    [
      ['build', 1, 'exit code 0', false, pre, post],
      ['write_file', 1, 'wrote 1 bytes to x', false, null, null],
    ],
  );
  // Every Observation of the Step stays on the Step, in order.
  assert.deepEqual(run.steps[1].observations, ['exit code 0', 'wrote 1 bytes to x']);
});

test('the args an Action carries are whatever the Tape holds, cast as JSON for the Diagnosis', async () => {
  const args: JsonValue = { path: 'a.txt' };
  const read = readOf([
    event(1, 'sample_started', { sampleId: 's-run000000001', kind: 'run' }),
    event(2, 'model_response', {}, 1),
    event(3, 'action', { toolCallId: 'c-1', name: 'read_file', args }, 1),
    event(4, 'observation', { toolCallId: 'c-1', name: 'read_file', content: 'x', isError: false }, 1),
  ]);
  const run = await summarizeRun(read);
  assert.deepEqual(run.steps[0].actions[0]?.args, args);
});

test("a Step's words are read through the Tape's blobs: a reply too long to sit inline in a Tape's events is still read as its words, as message and as text", async () => {
  // The Tape moves any string over BLOB_INLINE_MAX_BYTES out of its events
  // and into a blob, leaving a reference in place. Read raw, that reference
  // is not a string, and so long a reply would be taken for none (contracts
  // section 18).
  const long = 'x'.repeat(BLOB_INLINE_MAX_BYTES + 1);
  const read = readOf(
    [
      event(1, 'sample_started', { sampleId: 's-run000000001', kind: 'run' }),
      event(2, 'model_response', { decision: { text: { blob: 'b-said', bytes: long.length }, actions: [] } }, 1),
      event(3, 'sample_finished', { outcome: 'pass', void: null }, 1),
    ],
    async () => long,
  );

  const step = (await summarizeRun(read)).steps[0]!;
  assert.equal(step.message, long, "the Step's message is the reply, whole");
  assert.equal(step.text, long, "and so is the reply's text the divergence quotes");
});

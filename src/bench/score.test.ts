import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Diagnosis } from '../diagnose/index.ts';
import type { Attribution, TaskDecidingStep, TaskExpected } from '../task/index.ts';
import {
  aggregateResults,
  factsOf,
  proportion,
  scoreDiagnosis,
  scoreTotals,
  type BenchReplicate,
  type BenchResult,
  type DiagnosisFacts,
} from './index.ts';

// Scoring is pure: nothing here reads a file, a clock or a randomness source.
// Every expected number is worked out by hand in a comment beside the
// assertion, from the definition in contracts section 22, never from the code
// under test. The Wilson literals below were each worked from the textbook
// formula with z = 1.9599639845400545 and z^2 = 3.8414588207 (the published
// quantile, not something this package derives):
//   centre = (p + z^2/2n) / (1 + z^2/n)
//   half   = z / (1 + z^2/n) * sqrt(p(1-p)/n + z^2/4n^2)

const EXPECT_DIRECT: TaskExpected = {
  attribution: 'environment-direct',
  decidingStep: { tool: 'build_report', occurrence: 1 },
  via: 'replay',
};
const EXPECT_MODEL: TaskExpected = { attribution: 'model', decidingStep: null, via: null };
const STEP = { tool: 'build_report', occurrence: 1 } as const satisfies TaskDecidingStep;

/** What scoring reads of one Diagnosis, free to override. */
function facts(overrides: Partial<DiagnosisFacts> = {}): DiagnosisFacts {
  return {
    complete: true,
    reason: null,
    attribution: 'environment-direct',
    namedSteps: [[{ tool: 'build_report', occurrence: 1 }]],
    cost: { requests: 8, tokens: 120, durationMs: 4000 },
    voids: 0,
    ...overrides,
  };
}

/** Scores one Diagnosis `d-000000000001` of the fixture. */
function score(of: DiagnosisFacts | null, expected: TaskExpected, failure?: { class: string; message: string }): BenchReplicate {
  return scoreDiagnosis({ diagnosisId: 'd-000000000001', facts: of, expected, failure });
}

// ---- what scoring reads of a Diagnosis ----------------------------------------

test('factsOf reads a Diagnosis: its completeness, its Attribution, the steps its entries name, its cost and its Voids', () => {
  const entry = (
    sampleId: string,
    actions: readonly TaskDecidingStep[],
  ): Diagnosis['decidingSteps'][number] => ({
    sampleId,
    kind: actions.length > 0 ? 'replay' : 'none',
    actions,
    evidence: { kind: 'none', route: 'replay', note: '' },
  });
  const diagnosis: Diagnosis = {
    schemaVersion: 1,
    diagnosisId: 'd-00000000000a',
    task: { id: 'fixture', title: 'Fixture', hash: 'a'.repeat(64) },
    request: {
      config: {
        k: 4, maxStage: '2', provider: null, model: null, maxRequests: null,
        scriptedReplays: 2, probeFailingReps: 2, probeOtherReps: 5, probeOtherKeys: 30,
      },
    },
    completeness: { complete: false, reachedStage: '2', reason: 'budget' },
    stage0: { k: 4, passes: 3, fails: 1, voids: 2, rate: null, failureBound: null },
    reverify: { flakyVerifier: false, unstableRuns: [] },
    replays: null,
    probe: null,
    runs: [],
    attribution: {
      value: 'environment-direct',
      perRun: [{ sampleId: 's-1', verdict: 'environment-direct', basis: ['x'], detectionLimit: null, trials: null, caveats: [] }],
      counts: { 'environment-direct': 1, 'environment-indirect': 0, model: 0 },
    },
    // Two entries name Actions; the Verifier's entry and a Model verdict's name none.
    decidingSteps: [
      { sampleId: 's-1', kind: 'verifier', actions: [], evidence: { kind: 'verifier', repeats: ['pass', 'fail'] } },
      entry('s-1', [{ tool: 'build_report', occurrence: 1 }]),
      entry('s-2', []),
      entry('s-3', [{ tool: 'run_tests', occurrence: 2 }, { tool: 'write_file', occurrence: 1 }]),
    ],
    caveats: [],
    detectionLimit: null,
    cost: { requests: 14, tokens: 210, durationMs: 9000, durationByStage: [], uncounted: [] },
    tapes: ['s-1', 's-2', 's-3'],
  };
  assert.deepEqual(factsOf(diagnosis), {
    complete: false,
    reason: 'budget',
    attribution: 'environment-direct',
    // Only the two entries that name Actions, each list in the Diagnosis's order.
    namedSteps: [
      [{ tool: 'build_report', occurrence: 1 }],
      [{ tool: 'run_tests', occurrence: 2 }, { tool: 'write_file', occurrence: 1 }],
    ],
    cost: { requests: 14, tokens: 210, durationMs: 9000 },
    voids: 2,
  });
  // Ticket 27 gave the Diagnosis's cost two fields of its own. The result file keeps
  // its three, and carries one fact across: whether the time is whole.
  assert.equal('durationByStage' in factsOf(diagnosis).cost, false);
  const leftOut = {
    ...diagnosis,
    cost: { ...diagnosis.cost, uncounted: ['Stage 2 began and did not complete'] },
  };
  assert.deepEqual(factsOf(leftOut).cost, {
    requests: 14,
    tokens: 210,
    durationMs: 9000,
    timeIncomplete: true,
  });
});

// ---- one Diagnosis, scored ----------------------------------------------------

test('a complete Diagnosis that says what the manifest expects is correct', () => {
  const replicate = score(facts(), EXPECT_DIRECT);
  assert.equal(replicate.diagnosisId, 'd-000000000001');
  assert.equal(replicate.complete, true);
  assert.equal(replicate.attribution, 'environment-direct');
  assert.equal(replicate.expected, 'environment-direct');
  // correct = (attribution === expected) = ('environment-direct' === 'environment-direct')
  assert.equal(replicate.correct, true);
  assert.equal(replicate.stopped, null);
  assert.deepEqual(replicate.cost, { requests: 8, tokens: 120, durationMs: 4000 });
  assert.equal(replicate.voids, 0);
  // One named list, [build_report (call 1)]: every list is the same single Action.
  assert.equal(replicate.decidingNamed, true);
  assert.deepEqual(replicate.decidingExpected, STEP);
  assert.deepEqual(replicate.decidingActual, STEP);
  // The expected step is in the first (and only) list: rank 1.
  assert.equal(replicate.decidingRank, 1);
});

test('a complete Diagnosis that says something else is incorrect, and says what it said', () => {
  // A draw where every Run passed: the procedure honestly answers not-flaky
  // where the manifest expects Environment (direct). That is a miss.
  const replicate = score(
    facts({ attribution: 'not-flaky', namedSteps: [], cost: { requests: 8, tokens: 120, durationMs: 3000 } }),
    EXPECT_DIRECT,
  );
  // correct = ('not-flaky' === 'environment-direct')
  assert.equal(replicate.correct, false);
  assert.equal(replicate.attribution, 'not-flaky');
  assert.equal(replicate.complete, true);
  // A step was expected; the Diagnosis names none.
  assert.equal(replicate.decidingNamed, false);
  assert.equal(replicate.decidingActual, null);
  assert.equal(replicate.decidingRank, null);
  assert.deepEqual(replicate.decidingExpected, STEP);
});

test('an incomplete Diagnosis is not scored: correct is null, and stopped says why', () => {
  const replicate = score(
    facts({ complete: false, reason: 'budget', attribution: null, namedSteps: [], cost: { requests: 4, tokens: 60, durationMs: 1500 } }),
    EXPECT_DIRECT,
  );
  assert.equal(replicate.complete, false);
  assert.equal(replicate.correct, null, 'never scored, so never right or wrong');
  assert.equal(replicate.stopped, 'budget', "the Diagnosis's own word");
  assert.equal(replicate.attribution, null);
  // Not scored means not scored: no Deciding step is read from partial evidence.
  assert.equal(replicate.decidingNamed, false);
  assert.equal(replicate.decidingActual, null);
  assert.equal(replicate.decidingRank, null);
  // Its cost is still its cost: what was spent, was spent.
  assert.deepEqual(replicate.cost, { requests: 4, tokens: 60, durationMs: 1500 });
});

test('a Diagnosis that failed names the class and message of what stopped it', () => {
  const replicate = score(facts({ complete: false, reason: 'stopped by a failure' }), EXPECT_DIRECT, {
    class: 'apparatus',
    message: 'the Tape of replay s-1 of Run s-2 does not verify',
  });
  assert.equal(replicate.complete, false);
  assert.equal(replicate.correct, null);
  assert.equal(
    replicate.stopped,
    'a failure: apparatus: the Tape of replay s-1 of Run s-2 does not verify',
  );
});

test('a Diagnosis that wrote nothing is an unscored replicate with no cost', () => {
  const replicate = score(null, EXPECT_DIRECT, {
    class: 'configuration',
    message: 'the verifier could not be started',
  });
  assert.equal(replicate.diagnosisId, 'd-000000000001', 'the directory still names the replicate');
  assert.equal(replicate.complete, false);
  assert.equal(replicate.correct, null);
  assert.equal(replicate.attribution, null);
  assert.deepEqual(replicate.cost, { requests: 0, tokens: 0, durationMs: 0 });
  assert.equal(replicate.voids, 0);
  assert.equal(replicate.stopped, 'a failure: configuration: the verifier could not be started');
});

test('the Voids that were replaced are carried, not lost', () => {
  const replicate = score(facts({ voids: 2 }), EXPECT_DIRECT);
  assert.equal(replicate.voids, 2);
});

// ---- the Deciding step of a whole Diagnosis -----------------------------------

test('the Deciding step: several failing Runs that all name the same step name it once', () => {
  const replicate = score(facts({ namedSteps: [[STEP], [STEP]] }), EXPECT_DIRECT);
  // Named lists: [[build_report 1], [build_report 1]]. All the same single Action.
  assert.equal(replicate.decidingNamed, true);
  assert.deepEqual(replicate.decidingActual, STEP);
  // The expected step is in list 1 (and list 2): the first is rank 1.
  assert.equal(replicate.decidingRank, 1);
});

test('the Deciding step: failing Runs that disagree name no single step, and the rank still says where the expected one sits', () => {
  const RUN_TESTS = { tool: 'run_tests', occurrence: 2 } as const satisfies TaskDecidingStep;
  // Named lists: [[run_tests 2], [build_report 1]]. Not all the same: no single step.
  const first = score(facts({ namedSteps: [[RUN_TESTS], [STEP]] }), EXPECT_DIRECT);
  assert.equal(first.decidingNamed, true);
  assert.equal(first.decidingActual, null);
  // The expected step (build_report 1) is in list 2: rank 2.
  assert.equal(first.decidingRank, 2);

  // Named lists: [[build_report 1], [run_tests 2]]. Still no single step …
  const second = score(facts({ namedSteps: [[STEP], [RUN_TESTS]] }), EXPECT_DIRECT);
  assert.equal(second.decidingActual, null);
  // … but the expected step is now in list 1: rank 1.
  assert.equal(second.decidingRank, 1);
});

test('the Deciding step: a step the Diagnosis does not name at all has no rank, though others are named', () => {
  const RUN_TESTS = { tool: 'run_tests', occurrence: 1 } as const satisfies TaskDecidingStep;
  // Named lists: [[run_tests 1]]. A single step, and not the expected one.
  const replicate = score(facts({ namedSteps: [[RUN_TESTS]] }), EXPECT_DIRECT);
  assert.equal(replicate.decidingNamed, true);
  assert.deepEqual(replicate.decidingActual, RUN_TESTS);
  // build_report 1 is in no list: no rank.
  assert.equal(replicate.decidingRank, null);
});

test('the Deciding step: an entry naming several Actions is a named step but no single one', () => {
  const RUN_TESTS = { tool: 'run_tests', occurrence: 1 } as const satisfies TaskDecidingStep;
  // Named lists: [[run_tests 1, build_report 1]]. One list, two Actions: no single step.
  const replicate = score(facts({ namedSteps: [[RUN_TESTS, STEP]] }), EXPECT_DIRECT);
  assert.equal(replicate.decidingNamed, true);
  assert.equal(replicate.decidingActual, null);
  // The expected step is inside list 1: rank 1.
  assert.equal(replicate.decidingRank, 1);
});

test('the Deciding step: where none is expected, none named is agreement and one named is not', () => {
  const agreeing = score(facts({ attribution: 'model', namedSteps: [] }), EXPECT_MODEL);
  assert.equal(agreeing.decidingNamed, false);
  assert.equal(agreeing.decidingActual, null);
  assert.equal(agreeing.decidingRank, null, 'nothing is expected, so nothing has a rank');

  const falselyNamed = score(
    facts({ attribution: 'model', namedSteps: [[{ tool: 'run_tests', occurrence: 1 }]] }),
    EXPECT_MODEL,
  );
  // A step named where none was expected: a false alarm, visible as one.
  assert.equal(falselyNamed.decidingNamed, true);
  assert.deepEqual(falselyNamed.decidingActual, { tool: 'run_tests', occurrence: 1 });
  assert.equal(falselyNamed.decidingRank, null, 'nothing is expected, so nothing has a rank');
});

// ---- the totals of a file ------------------------------------------------------

/** A replicate record as the result file holds it; unscored unless told otherwise. */
function aReplicate(overrides: Partial<BenchReplicate> = {}): BenchReplicate {
  return {
    diagnosisId: 'd-000000000001',
    attribution: 'environment-direct',
    expected: 'environment-direct',
    correct: true,
    decidingExpected: STEP,
    decidingActual: STEP,
    decidingRank: 1,
    cost: { requests: 20, tokens: 300, durationMs: 1000 },
    complete: true,
    stopped: null,
    decidingNamed: true,
    voids: 0,
    ...overrides,
  };
}

test('scoreTotals counts what is complete, and only what is complete', () => {
  const scored = scoreTotals([
    aReplicate({ diagnosisId: 'd-01' }),
    aReplicate({ diagnosisId: 'd-02' }),
    // A not-flaky draw: incorrect, and no Deciding step named.
    aReplicate({ diagnosisId: 'd-03', attribution: 'not-flaky', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false }),
    // Stopped by the budget: not scored.
    aReplicate({ diagnosisId: 'd-04', attribution: null, correct: null, decidingActual: null, decidingRank: null, decidingNamed: false, complete: false, stopped: 'budget', cost: { requests: 4, tokens: 60, durationMs: 500 } }),
  ]);
  // Complete replicates: d-01, d-02, d-03 = 3. Correct: d-01, d-02 = 2.
  assert.deepEqual([scored.attributionCorrect, scored.attributionTotal], [2, 3]);
  // decidingTotal counts the complete replicates in which a side names a step:
  //   d-01, d-02, d-03 each expect one = 3 (d-04 is not complete).
  // decidingCorrect counts those whose decidingActual equals decidingExpected:
  //   d-01, d-02 = 2 (d-03 names none).
  assert.deepEqual([scored.decidingCorrect, scored.decidingTotal], [2, 3]);
});

test('scoreTotals: a replicate where neither side names a Deciding step is a trivial match and counts in neither deciding number', () => {
  const none = {
    attribution: 'model', expected: 'model', correct: true,
    decidingExpected: null, decidingActual: null, decidingRank: null, decidingNamed: false,
  } as const;
  const scored = scoreTotals([
    aReplicate({ ...none, diagnosisId: 'd-01' }),
    aReplicate({ ...none, diagnosisId: 'd-02' }),
    aReplicate({ diagnosisId: 'd-03' }),
  ]);
  // Complete: 3, correct: 3 (two are the trivial none-for-none).
  assert.deepEqual([scored.attributionCorrect, scored.attributionTotal], [3, 3]);
  // A side names a step only in d-03: decidingTotal = 1; it agrees: decidingCorrect = 1.
  assert.deepEqual([scored.decidingCorrect, scored.decidingTotal], [1, 1]);
});

test('scoreTotals over nothing is zeros, never a thrown error', () => {
  assert.deepEqual(scoreTotals([]), { attributionCorrect: 0, attributionTotal: 0, decidingCorrect: 0, decidingTotal: 0 });
});

// ---- a proportion and its interval ---------------------------------------------

test('proportion is the Wilson interval of k over n, and no proportion at all over nothing', () => {
  // 7 of 10: the value the statistics module publishes as its reference,
  // rate(7, 10) = [0.39678, 0.89221], which its own tests work by hand.
  const seven = proportion(7, 10);
  assert.equal(seven.k, 7);
  assert.equal(seven.n, 10);
  assert.ok(Math.abs((seven.proportion ?? 0) - 0.7) < 1e-12);
  assert.ok(Math.abs((seven.interval?.lower ?? 0) - 0.3967781475) < 1e-6);
  assert.ok(Math.abs((seven.interval?.upper ?? 0) - 0.8922087326) < 1e-6);
  // 0 of 0 is a count, not a proportion: nothing is printed over nothing, and nothing throws.
  assert.deepEqual(proportion(0, 0), { k: 0, n: 0, proportion: null, interval: null });
  // 0 of 3 is a real proportion: the exact Wilson lower end is 0 for p-hat 0.
  const none = proportion(0, 3);
  assert.equal(none.proportion, 0);
  assert.ok(Math.abs(none.interval?.lower ?? 1) <= 1e-12);
  // By hand:
  //   denominator = 1 + z^2/3 = 1 + 1.2804862736 = 2.2804862736
  //   centre      = (0 + z^2/6) / denominator = 0.6402431368 / 2.2804862736 = 0.2807485
  //   half-width  = z / denominator * sqrt(0 + z^2/36) = 0.8594500 * sqrt(0.1067071895)
  //               = 0.8594500 * 0.3266607 = 0.2807485   (for p-hat 0 the half-width is the centre)
  //   interval    = 0.2807485 - 0.2807485 to 0.2807485 + 0.2807485 = 0 to 0.5614970
  assert.ok(Math.abs((none.interval?.upper ?? 0) - 0.5614970) < 1e-4, `upper was ${none.interval?.upper}`);
});

// ---- the aggregate of several files -------------------------------------------

const CONFIG = {
  k: 10, maxStage: '2', provider: null, model: null, maxRequests: null,
  scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30,
} as const;

/** A result file as `bench report` reads it, from replicates. */
function aResult(
  taskId: string,
  expected: Attribution,
  decidingStep: TaskDecidingStep | null,
  replicates: readonly BenchReplicate[],
): BenchResult {
  return {
    schemaVersion: 1,
    taskId,
    taskHash: taskId.padEnd(64, '0'),
    mode: 'offline',
    provider: null,
    model: null,
    flakedxVersion: '0.1.0',
    label: "simulation against each Task's Policy Model",
    note: 'note',
    config: CONFIG,
    replicates: replicates.map((one) => ({ ...one, expected, decidingExpected: decidingStep })),
    scored: { attributionCorrect: 0, attributionTotal: 0, decidingCorrect: 0, decidingTotal: 0 },
  };
}

test('aggregateResults pools four synthetic files: every count by hand', () => {
  const LOOKUP = { tool: 'lookup_code', occurrence: 1 } as const satisfies TaskDecidingStep;
  const alpha = aResult('alpha', 'environment-direct', STEP, [
    // r1, r2: correct, the step named. r3: every Run passed, not-flaky.
    aReplicate({ diagnosisId: 'r1', cost: { requests: 20, tokens: 300, durationMs: 1000 }, voids: 1 }),
    aReplicate({ diagnosisId: 'r2', cost: { requests: 20, tokens: 300, durationMs: 1000 } }),
    aReplicate({ diagnosisId: 'r3', attribution: 'not-flaky', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false, cost: { requests: 20, tokens: 300, durationMs: 1000 } }),
  ]);
  const beta = aResult('beta', 'model', null, [
    aReplicate({ diagnosisId: 'r4', attribution: 'model', decidingActual: null, decidingRank: null, decidingNamed: false, cost: { requests: 30, tokens: 450, durationMs: 2000 } }),
    aReplicate({ diagnosisId: 'r5', attribution: 'systematic', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false, cost: { requests: 30, tokens: 450, durationMs: 2000 } }),
    // r6: stopped by the budget after two Runs.
    aReplicate({ diagnosisId: 'r6', attribution: 'undetermined', correct: null, decidingActual: null, decidingRank: null, decidingNamed: false, complete: false, stopped: 'budget', cost: { requests: 4, tokens: 60, durationMs: 500 } }),
  ]);
  const gamma = aResult('gamma', 'environment-indirect', LOOKUP, [
    aReplicate({ diagnosisId: 'r7', attribution: 'environment-indirect', decidingActual: LOOKUP, decidingRank: 1, cost: { requests: 40, tokens: 600, durationMs: 3000 } }),
    // r8: read as Model; its failing Runs name steps that disagree, so no single one.
    aReplicate({ diagnosisId: 'r8', attribution: 'model', correct: false, decidingActual: null, decidingRank: 1, decidingNamed: true, cost: { requests: 40, tokens: 600, durationMs: 3000 } }),
  ]);
  const delta = aResult('delta', 'model', null, [
    // r10: read as Environment (direct), with a step named where none was expected.
    aReplicate({ diagnosisId: 'r10', attribution: 'environment-direct', correct: false, decidingActual: { tool: 'run_tests', occurrence: 1 }, decidingRank: null, decidingNamed: true, cost: { requests: 50, tokens: 750, durationMs: 4000 } }),
    // r11: three consecutive Voids aborted it.
    aReplicate({ diagnosisId: 'r11', attribution: null, correct: null, decidingActual: null, decidingRank: null, decidingNamed: false, complete: false, stopped: 'three consecutive Voids', cost: { requests: 3, tokens: 45, durationMs: 200 } }),
  ]);

  const aggregate = aggregateResults([alpha, beta, gamma, delta]);

  // Replicates: 3 + 3 + 2 + 2 = 10. Not scored: r6, r11 = 2. Scored: 8.
  assert.equal(aggregate.all.replicates, 10);
  assert.equal(aggregate.all.notScored, 2);
  assert.equal(aggregate.all.scored, 8);
  // Attribution correct: r1, r2 (alpha) + r4 (beta) + r7 (gamma) + none (delta) = 4.
  assert.equal(aggregate.all.attributionCorrect, 4);
  assert.deepEqual([aggregate.all.correct.k, aggregate.all.correct.n], [4, 8]);
  // Why they stopped, each reason once, in alphabetical order:
  // budget 1 (r6), three consecutive Voids 1 (r11).
  assert.deepEqual(aggregate.all.stopped, [
    { reason: 'budget', count: 1 },
    { reason: 'three consecutive Voids', count: 1 },
  ]);

  // The matrix. Rows are the expected values present, columns the actual ones
  // present among scored replicates, both in the Attribution type's order.
  assert.deepEqual(aggregate.matrix.expected, ['environment-direct', 'environment-indirect', 'model']);
  assert.deepEqual(aggregate.matrix.actual, ['not-flaky', 'systematic', 'environment-direct', 'environment-indirect', 'model']);
  //   expected \ actual     not-flaky  systematic  env-direct  env-indirect  model
  //   environment-direct           1           0           2             0      0     (r3 | - | r1, r2 | - | -)
  //   environment-indirect         0           0           0             1      1     (- | - | - | r7 | r8)
  //   model                        0           1           1             0      1     (- | r5 | r10 | - | r4)
  assert.deepEqual(aggregate.matrix.counts, [
    [1, 0, 2, 0, 0],
    [0, 0, 0, 1, 1],
    [0, 1, 1, 0, 1],
  ]);

  // The Deciding step over the 8 scored replicates, each in exactly one count:
  //   both sides name a step: r1, r2 (alpha) + r7, r8 (gamma) = 4; agreeing: r1, r2, r7 = 3
  //     (r8 names steps but no single one);
  //   a step expected and none named: r3 = 1;
  //   none expected and one named: r10 = 1;
  //   neither: r4, r5 = 2.
  //   4 + 1 + 1 + 2 = 8.
  assert.deepEqual(aggregate.all.deciding, {
    bothName: 4, bothNameAgree: 3, expectedOnly: 1, actualOnly: 1, neither: 2, noSingle: 1,
  });
  // The agreement is reported over exactly those 4: 3 of 4.
  assert.deepEqual([aggregate.all.decidingAgreement.k, aggregate.all.decidingAgreement.n], [3, 4]);

  // Cost, every replicate listed, scored or not:
  //   requests 20*3 + (30 + 30 + 4) + 40*2 + (50 + 3) = 60 + 64 + 80 + 53 = 257
  //   tokens   300*3 + (450 + 450 + 60) + 600*2 + (750 + 45) = 900 + 960 + 1200 + 795 = 3855
  //   durationMs 1000*3 + (2000 + 2000 + 500) + 3000*2 + (4000 + 200) = 3000 + 4500 + 6000 + 4200 = 17700
  assert.deepEqual(aggregate.all.cost, { requests: 257, tokens: 3855, durationMs: 17700 });
  // Voids replaced: alpha r1 = 1, nowhere else.
  assert.equal(aggregate.all.voids, 1);

  // Per Task, in the order given.
  assert.deepEqual(
    aggregate.tasks.map((one) => [
      one.taskId,
      one.replicates, one.scored, one.attributionCorrect,
      [one.deciding.bothName, one.deciding.bothNameAgree, one.deciding.expectedOnly, one.deciding.actualOnly, one.deciding.neither],
    ]),
    [
      // alpha: 3 replicates, 3 scored, 2 correct; both name 2 (agree 2), expected only 1.
      ['alpha', 3, 3, 2, [2, 2, 1, 0, 0]],
      // beta: 3 replicates, 2 scored (r6 stopped), 1 correct; neither 2.
      ['beta', 3, 2, 1, [0, 0, 0, 0, 2]],
      // gamma: 2 replicates, 2 scored, 1 correct; both name 2 (agree 1).
      ['gamma', 2, 2, 1, [2, 1, 0, 0, 0]],
      // delta: 2 replicates, 1 scored (r11 failed), 0 correct; none expected, one named: 1.
      ['delta', 2, 1, 0, [0, 0, 0, 1, 0]],
    ],
  );
  // beta is the only Task with a replicate not scored.
  assert.deepEqual(aggregate.tasks[1]?.stopped, [{ reason: 'budget', count: 1 }]);
});

test('aggregateResults: each correct proportion carries its n and its Wilson interval; an empty pool carries none', () => {
  const [alpha, beta] = [
    aResult('alpha', 'environment-direct', STEP, [
      aReplicate({ diagnosisId: 'r1' }),
      aReplicate({ diagnosisId: 'r2' }),
      // Three of five are not-flaky draws.
      aReplicate({ diagnosisId: 'r3', attribution: 'not-flaky', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false }),
      aReplicate({ diagnosisId: 'r4', attribution: 'not-flaky', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false }),
      aReplicate({ diagnosisId: 'r5', attribution: 'not-flaky', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false }),
    ]),
    aResult('beta', 'model', null, [aReplicate({ diagnosisId: 'r6', attribution: 'model', decidingActual: null, decidingRank: null, decidingNamed: false })]),
  ];
  const aggregate = aggregateResults([alpha, beta]);

  // alpha: 2 of 5 correct. Wilson by hand:
  //   denominator = 1 + z^2/5 = 1 + 0.7682917641 = 1.7682917641
  //   centre      = (0.4 + z^2/10) / denominator = (0.4 + 0.3841458821) / 1.7682917641
  //               = 0.7841458821 / 1.7682917641 = 0.4434482
  //   half-width  = z / denominator * sqrt(0.4*0.6/5 + z^2/(4*25))
  //               = 1.1083940 * sqrt(0.048 + 0.0384145882) = 1.1083940 * sqrt(0.0864145882)
  //               = 1.1083940 * 0.2939636 = 0.3258275
  //   interval    = 0.4434482 - 0.3258275 to 0.4434482 + 0.3258275 = 0.1176207 to 0.7692757
  const alphaTally = aggregate.tasks[0];
  assert.ok(alphaTally !== undefined);
  assert.deepEqual([alphaTally.correct.n, alphaTally.correct.k], [5, 2]);
  assert.ok(Math.abs((alphaTally.correct.proportion ?? 0) - 0.4) < 1e-12);
  assert.ok(Math.abs((alphaTally.correct.interval?.lower ?? 0) - 0.1176207) < 1e-4, `lower was ${alphaTally.correct.interval?.lower}`);
  assert.ok(Math.abs((alphaTally.correct.interval?.upper ?? 0) - 0.7692757) < 1e-4, `upper was ${alphaTally.correct.interval?.upper}`);

  // All: 3 of 6 correct. Wilson by hand:
  //   denominator = 1 + z^2/6 = 1 + 0.6402431368 = 1.6402431368
  //   centre      = (0.5 + z^2/12) / denominator = (0.5 + 0.3201215684) / 1.6402431368
  //               = 0.8201215684 / 1.6402431368 = 0.5   (exact at one half)
  //   half-width  = z / denominator * sqrt(0.25/6 + z^2/(4*36))
  //               = 1.1949228 * sqrt(0.0416667 + 0.0266767974) = 1.1949228 * sqrt(0.0683434641)
  //               = 1.1949228 * 0.2614258 = 0.3123837
  //   interval    = 0.5 - 0.3123837 to 0.5 + 0.3123837 = 0.1876163 to 0.8123837
  assert.deepEqual([aggregate.all.correct.n, aggregate.all.correct.k], [6, 3]);
  assert.ok(Math.abs((aggregate.all.correct.interval?.lower ?? 0) - 0.1876163) < 1e-4, `lower was ${aggregate.all.correct.interval?.lower}`);
  assert.ok(Math.abs((aggregate.all.correct.interval?.upper ?? 0) - 0.8123837) < 1e-4, `upper was ${aggregate.all.correct.interval?.upper}`);

  // The Deciding step over replicates where both sides name one: alpha's r1, r2 = 2, both agree.
  //   denominator = 1 + z^2/2 = 1 + 1.9207294103 = 2.9207294103
  //   centre      = (1 + z^2/4) / denominator = (1 + 0.9603647052) / 2.9207294103
  //               = 1.9603647052 / 2.9207294103 = 0.6711901
  //   half-width  = z / denominator * sqrt(1*0/2 + z^2/(4*4)) = 0.6710529 * sqrt(0.2400911763)
  //               = 0.6710529 * 0.4899910 = 0.3288099
  //   interval    = 0.6711901 - 0.3288099 to 0.6711901 + 0.3288099 = 0.3423802 to 1.0
  const both = aggregate.all.decidingAgreement;
  assert.deepEqual([both.n, both.k], [2, 2]);
  assert.ok(Math.abs((both.interval?.lower ?? 0) - 0.3423802) < 1e-4, `lower was ${both.interval?.lower}`);

  // An empty pool has no proportion at all: n is 0 and the interval is null, never a number over nothing.
  const empty = aggregateResults([]);
  assert.deepEqual(empty.all, {
    replicates: 0, scored: 0, notScored: 0, attributionCorrect: 0,
    correct: { k: 0, n: 0, proportion: null, interval: null },
    deciding: { bothName: 0, bothNameAgree: 0, expectedOnly: 0, actualOnly: 0, neither: 0, noSingle: 0 },
    decidingAgreement: { k: 0, n: 0, proportion: null, interval: null },
    cost: { requests: 0, tokens: 0, durationMs: 0 },
    voids: 0,
    stopped: [],
  });
  assert.deepEqual(empty.matrix, { expected: [], actual: [], counts: [] });
  assert.deepEqual(empty.tasks, []);
});

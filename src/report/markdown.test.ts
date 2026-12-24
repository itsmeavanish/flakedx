import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleDiagnosis } from '../diagnose/assemble.ts';
import type { DerivedState, SampleSummary } from '../diagnose/state.ts';
import type { Diagnosis, DiagnosisRun } from '../diagnose/types.ts';
import { diagnosisToMarkdown } from './index.ts';

// The Markdown report is generated from the JSON by a pure function
// (contracts section 21): nothing here runs anything.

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

function diagnosisOf(samples: SampleSummary[], runs: DiagnosisRun[] = [], complete = true): Diagnosis {
  return assembleDiagnosis({
    diagnosisId: 'd-000000000001',
    task: TASK,
    config: { k: 2, maxStage: '0', provider: null, model: null, maxRequests: null, scriptedReplays: 12 },
    state: { samples, discarded: [], spent: { requests: 9, tokens: 135 } } satisfies DerivedState,
    runs,
    complete,
    stoppedReason: complete ? null : 'budget',
    reachedStage: '0',
    reverify: null,
    replays: null,
  });
}

/** A Diagnosis whose Stage 1a ran, with the given finding. */
function diagnosisOf1a(
  samples: SampleSummary[],
  runs: DiagnosisRun[],
  reverify: { flakyVerifier: boolean; unstableRuns: string[] },
): Diagnosis {
  return assembleDiagnosis({
    diagnosisId: 'd-000000000009',
    task: TASK,
    config: { k: samples.length, maxStage: '1a', provider: null, model: null, maxRequests: null, scriptedReplays: 12 },
    state: { samples, discarded: [], spent: { requests: 9, tokens: 135 } } satisfies DerivedState,
    runs,
    complete: true,
    stoppedReason: null,
    reachedStage: '1a',
    reverify: {
      ...reverify,
      rechecked: samples.filter((sample) => sample.outcome !== null).length,
    },
    replays: null,
  });
}

/** A Diagnosis whose Stage 1b ran, with the given per-failing-Run findings. */
function diagnosisOf1b(
  samples: SampleSummary[],
  runs: DiagnosisRun[],
  replays: { count: number; entries: Array<{ parentSampleId: string; passes: number; anyPass: boolean }> },
): Diagnosis {
  return assembleDiagnosis({
    diagnosisId: 'd-000000000020',
    task: TASK,
    config: { k: samples.length, maxStage: '1b', provider: null, model: null, maxRequests: null, scriptedReplays: replays.count },
    state: { samples, discarded: [], spent: { requests: 9, tokens: 135 } } satisfies DerivedState,
    runs,
    complete: true,
    stoppedReason: null,
    reachedStage: '1b',
    reverify: {
      flakyVerifier: false,
      unstableRuns: [],
      rechecked: samples.filter((sample) => sample.outcome !== null).length,
    },
    replays,
  });
}

test('the all-pass report shows k, counts, the Wilson interval and both exact bounds', () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf([summary('s-a', 'pass', null), summary('s-b', 'pass', null), summary('s-v', null, 'length')]),
  );

  assert.match(markdown, /Not flaky: 0 of 2 Runs failed/);
  assert.match(markdown, /\| k asked \| 2 \|/);
  assert.match(markdown, /\| passes \| 2 \|/);
  assert.match(markdown, /\| fails \| 0 \|/);
  assert.match(markdown, /\| Voids \(replaced\) \| 1 \|/);
  assert.match(markdown, /1\.0000 \(95% Wilson interval 0\.3424 to 1\.0000\)/);
  // Both directions of the unseen Outcome's rate, both exact: with 0 failures
  // in 2, the failure rate is at most 0.7764; the pass rate, at most 1.
  assert.match(markdown, /failure rate is at most 0\.7764/);
  assert.match(markdown, /pass rate is at most 1\.0000/);
  assert.match(markdown, /95% confidence \(one-sided\)/);
  assert.match(markdown, /detection limit/i);
  assert.match(markdown, /requests: 9/);
  assert.match(markdown, /tokens: 135/);
  assert.match(markdown, /reference Agent \(profile a1\)/);
});

test('the all-fail report shows the exact bounds in both directions too', () => {
  const markdown = diagnosisToMarkdown(diagnosisOf([summary('s-a', 'fail', null), summary('s-b', 'fail', null)]));

  assert.match(markdown, /All 2 Runs failed/);
  assert.match(markdown, /pass rate is at most 0\.7764/);
  assert.match(markdown, /failure rate is at most 1\.0000/);
  assert.match(markdown, /0\.0000 \(95% Wilson interval 0\.0000 to 0\.6576\)/);
});

test('the flaky report names the pending attribution', () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf([summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)]),
  );
  assert.match(markdown, /Flaky: 1 of 3 Runs failed/);
  assert.match(markdown, /Attribution is decided by stages 1a and above/);
});

test("stage 1a ran and found a flaky Verifier: the report shows the stage, its result and the unstable Runs", () => {
  const runs: DiagnosisRun[] = [
    { sampleId: 's-a', outcome: 'pass', verdict: null, steps: [] },
    { sampleId: 's-b', outcome: 'fail', verdict: null, steps: [] },
    { sampleId: 's-c', outcome: 'pass', verdict: null, steps: [] },
  ];
  const markdown = diagnosisToMarkdown(
    diagnosisOf1a(
      [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)],
      runs,
      { flakyVerifier: true, unstableRuns: ['s-a', 's-b'] },
    ),
  );

  assert.match(markdown, /## Stage 1a — Verifier replay/);
  assert.match(markdown, /- Complete: reached stage 1a/);
  assert.match(markdown, /The Verifier is flaky: 2 of 3 Runs' verdicts did not reproduce over five re-checks each\./);
  assert.match(markdown, /- s-a — original verdict pass/);
  assert.match(markdown, /- s-b — original verdict fail/);
  // The headline carries the finding, and the flaky reading stands bare.
  assert.match(markdown, /Flaky: 1 of 3 Runs failed\. The Verifier is flaky: 2 of 3 verdicts did not reproduce\./);
});

test("stage 1a ran and the Verifier is stable: the report says so and lists nothing", () => {
  const runs: DiagnosisRun[] = [{ sampleId: 's-a', outcome: 'fail', verdict: null, steps: [] }];
  const markdown = diagnosisToMarkdown(
    diagnosisOf1a([summary('s-a', 'fail', null)], runs, { flakyVerifier: false, unstableRuns: [] }),
  );

  assert.match(markdown, /## Stage 1a — Verifier replay/);
  assert.match(markdown, /The Verifier is stable: every Run's verdict reproduced over five re-checks from a fresh restore\./);
  assert.match(markdown, /No Run is verifier-unstable\./);
  assert.doesNotMatch(markdown, /original verdict/);
});

test("stage 1b ran: the report shows each failing Run's replay counts, anyPass and the exact bound", () => {
  const runs: DiagnosisRun[] = [
    { sampleId: 's-a', outcome: 'pass', verdict: null, steps: [] },
    { sampleId: 's-b', outcome: 'fail', verdict: null, steps: [] },
    { sampleId: 's-c', outcome: 'fail', verdict: null, steps: [] },
  ];
  const markdown = diagnosisToMarkdown(
    diagnosisOf1b(
      [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'fail', null)],
      runs,
      {
        count: 12,
        entries: [
          { parentSampleId: 's-b', passes: 0, anyPass: false },
          { parentSampleId: 's-c', passes: 7, anyPass: true },
        ],
      },
    ),
  );

  assert.match(markdown, /## Stage 1b — Scripted replay/);
  assert.match(markdown, /- Complete: reached stage 1b/);
  // The stage 1a section still renders its own finding.
  assert.match(markdown, /## Stage 1a — Verifier replay/);
  assert.match(markdown, /The Verifier is stable/);
  assert.match(markdown, /- Run s-b: 0 of 12 replays passed — the Actions fail on their own; the replay pass rate is at most 0\.2209 \(95%, one-sided\)\./);
  assert.match(markdown, /- Run s-c: 7 of 12 replays passed — the Run's Actions can succeed; the Environment decided its Outcome\./);
});

test('stage 1b with a smaller count prints the bound for that count, not twelve\u2019s', () => {
  const runs: DiagnosisRun[] = [{ sampleId: 's-a', outcome: 'fail', verdict: null, steps: [] }];
  const markdown = diagnosisToMarkdown(
    diagnosisOf1b([summary('s-a', 'fail', null)], runs, {
      count: 3,
      entries: [{ parentSampleId: 's-a', passes: 0, anyPass: false }],
    }),
  );
  // failureBound(0, 3) = 0.6316: three replays can only bound the pass rate that loosely.
  assert.match(markdown, /- Run s-a: 0 of 3 replays passed — the Actions fail on their own; the replay pass rate is at most 0\.6316 \(95%, one-sided\)\./);
  // The all-fail headline names the next stage that could prove otherwise.
  assert.match(markdown, /All 1 Runs failed. Not yet called systematic: stages 2 and above can prove otherwise\./);
});

test('a Diagnosis that stopped inside stage 1b records no finding for it', () => {
  const samples = [summary('s-a', 'fail', null)];
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000021',
    task: TASK,
    config: { k: 1, maxStage: '1b', provider: null, model: null, maxRequests: null, scriptedReplays: 12 },
    state: { samples, discarded: [], spent: { requests: 9, tokens: 135 } } satisfies DerivedState,
    runs: [],
    complete: false,
    stoppedReason: 'stopped by a failure',
    reachedStage: '1b',
    reverify: { flakyVerifier: false, unstableRuns: [], rechecked: 1 },
    replays: null,
  });
  const markdown = diagnosisToMarkdown(diagnosis);
  assert.match(markdown, /## Stage 1b — Scripted replay/);
  assert.match(markdown, /Stage 1b began but did not complete; no finding is recorded\./);
  assert.doesNotMatch(markdown, /replay pass rate is at most/);
});

test('an incomplete report says so and invents no rate', () => {
  const markdown = diagnosisToMarkdown(diagnosisOf([summary('s-x', null, 'budget')], [], false));
  assert.match(markdown, /Incomplete: the request budget ran out/);
  assert.match(markdown, /No valid Run completed/);
  assert.doesNotMatch(markdown, /Wilson interval/);
});

test('every piece of Model and tool text sits in a fence that holds it', () => {
  const hostile = [
    'before',
    '```',
    '`````',
    'a line of backticks: ````',
    'after',
  ].join('\n');
  const run: DiagnosisRun = {
    sampleId: 's-a',
    outcome: 'pass',
    verdict: null,
    steps: [
      {
        step: 1,
        actions: [{ name: 'run_tests', args: { command: 'x' }, occurrence: 1 }],
        observations: [hostile],
        isError: false,
      },
    ],
  };
  const markdown = diagnosisToMarkdown(diagnosisOf([summary('s-a', 'pass', null)], [run]));

  // The observation's text is fenced with a longer fence than any run inside it.
  assert.ok(markdown.includes('`````text\n' + hostile + '\n`````'));
  // And the args are fenced JSON.
  assert.match(markdown, /```json[\s\S]*?"command": "x"[\s\S]*?```/);
  assert.match(markdown, /### Run s-a — pass/);
  assert.match(markdown, /run_tests \(call 1\)/);
});

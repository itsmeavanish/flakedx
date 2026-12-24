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
    config: { k: 2, maxStage: '0', provider: null, model: null, maxRequests: null },
    state: { samples, discarded: [], spent: { requests: 9, tokens: 135 } } satisfies DerivedState,
    runs,
    complete,
    stoppedReason: complete ? null : 'budget',
    reachedStage: '0',
    reverify: null,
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

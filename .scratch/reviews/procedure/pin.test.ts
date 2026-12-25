// Tests that would pin the review's findings in the suite. They assert the behaviour the
// review says the code SHOULD have, so every one of them fails on main today. Run with:
//   node --test .scratch/reviews/procedure/pin.test.ts
// To move one into src/diagnose/, change the import paths to './index.ts' and
// '../experiments/index.ts', and use the fixture builders of procedure.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '../../../src/core/index.ts';
import { requestKey, type ProbeEntry } from '../../../src/experiments/index.ts';
import { assembleDiagnosis, decideProcedure, type DiagnosisAction, type DiagnosisRun, type DiagnosisStep, type ProcedureInput } from '../../../src/diagnose/index.ts';
import { diagnosisToMarkdown } from '../../../src/report/index.ts';

const PRE = '1'.repeat(64);
const POST = '2'.repeat(64);

/** An Action with its answer: opaque (snapshotted) unless `opaque` is false. */
function action(name: string, args: JsonValue, text: string, opaque = true): DiagnosisAction {
  return { name, args, occurrence: 0, text, isError: false, preStateDigest: opaque ? PRE : null, postStateDigest: opaque ? POST : null };
}

/** One Step: its Actions, and the Observations that answered them. */
function step(number: number, actions: readonly DiagnosisAction[]): DiagnosisStep {
  return { step: number, actions: [...actions], observations: actions.map((one) => one.text), isError: false };
}

/** A Run, its occurrences counted per tool over the whole Run as summarizeRun counts them. */
function run(sampleId: string, outcome: 'pass' | 'fail', steps: readonly DiagnosisStep[], stopped: 'final' | 'step-limit' = 'final'): DiagnosisRun {
  const seen = new Map<string, number>();
  return {
    sampleId,
    outcome,
    verdict: null,
    stopped,
    steps: steps.map((one) => ({
      ...one,
      actions: one.actions.map((oneAction) => {
        const occurrence = (seen.get(oneAction.name) ?? 0) + 1;
        seen.set(oneAction.name, occurrence);
        return { ...oneAction, occurrence };
      }),
    })),
  };
}

const CURRENT = 'the registry recommends 4.21.0';
const STALE = 'the registry recommends 4.19.2';
const WROTE = 'wrote 6 bytes to runtime.txt';
const lookup = (answer: string): DiagnosisAction => action('lookup_runtime', {}, answer);
const write = (version: string): DiagnosisAction => action('write_file', { path: 'runtime.txt', content: version }, WROTE, false);

const semanticLookup: ProbeEntry = {
  requestKey: requestKey('lookup_runtime', {}, PRE),
  questionKey: 'q'.repeat(64),
  tool: 'lookup_runtime',
  args: {},
  onFailingPaths: true,
  recorded: [{ sampleId: 's-f', step: 1, text: STALE, stateDigest: POST, isError: false }],
  live: Array.from({ length: 20 }, () => ({ text: CURRENT, stateDigest: POST, isError: false })),
  classification: 'semantic',
  durationMs: 400,
};

/** A complete Diagnosis at stage 2: every verdict reproduces, no replay passes. */
function inputOf(runs: readonly DiagnosisRun[], overrides: Partial<ProcedureInput> = {}): ProcedureInput {
  return {
    runs,
    reverify: runs.map((one) => ({ sampleId: one.sampleId, originalOutcome: one.outcome, repeats: Array<'pass' | 'fail'>({ length: 5 }, () => one.outcome), unstable: false, durationMs: 50 })),
    replays: runs
      .filter((one) => one.outcome === 'fail')
      .map((one) => {
        const samples = Array.from({ length: 12 }, (_, index) => ({
          sampleId: `r-${one.sampleId}-${index + 1}`,
          outcome: 'fail' as const,
          cost: { requests: 0, tokens: 0, durationMs: 30 },
          answers: one.steps.flatMap((aStep) => aStep.actions).map((parent) => ({ ...parent })),
        }));
        return { parentSampleId: one.sampleId, mode: 'flat' as const, samples, anyPass: false };
      }),
    probe: { entries: [semanticLookup], problems: [] },
    config: { k: runs.length, maxStage: '2', provider: null, model: null, maxRequests: null, scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30 },
    completeness: { complete: true, reachedStage: '2', reason: null },
    volatileFields: [],
    ...overrides,
  };
}

// ---- Finding 1 --------------------------------------------------------------------------
test('an Action that shares the call\'s Step was requested before the answer: no Reaction split', () => {
  const sameDecision = (sampleId: string, outcome: 'pass' | 'fail', answer: string, version: string): DiagnosisRun => run(sampleId, outcome, [step(1, [lookup(answer), write(version)])]);
  const result = decideProcedure(inputOf([sameDecision('s-p', 'pass', CURRENT, '4.21.0'), sameDecision('s-f', 'fail', STALE, '4.19.2')]));
  // The Model asked for the write in the decision that asked the registry: nothing reacted.
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.match(result.attribution?.perRun[0]?.caveats.join(' ') ?? '', /no Reaction split/);
});

// ---- Finding 3 --------------------------------------------------------------------------
test('a Run stopped at its Step limit right after the call has no Reaction split', () => {
  const failing = run('s-f', 'fail', [step(1, [lookup(STALE)])], 'step-limit');
  const passing = run('s-p', 'pass', [step(1, [lookup(CURRENT)]), step(2, [write('4.21.0')])]);
  const result = decideProcedure(inputOf([passing, failing]));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.match(result.attribution?.perRun[0]?.caveats.join(' ') ?? '', /Step limit/);
});

// ---- Finding 9 --------------------------------------------------------------------------
test('a steered verdict on a Run whose Verifier could not be re-checked says so', () => {
  const failing = run('s-f', 'fail', [step(1, [lookup(STALE)]), step(2, [write('4.19.2')])]);
  const passing = run('s-p', 'pass', [step(1, [lookup(CURRENT)]), step(2, [write('4.21.0')])]);
  const input = inputOf([passing, failing]);
  const result = decideProcedure({ ...input, reverify: input.reverify!.map((one) => (one.sampleId === 's-f' ? { ...one, repeats: [], unstable: false, durationMs: 0 } : one)) });
  assert.equal(result.attribution?.perRun[0]?.verdict, 'environment-indirect');
  assert.match(result.attribution?.perRun[0]?.caveats.join(' ') ?? '', /could not be re-checked/);
});

// ---- Finding 7 --------------------------------------------------------------------------
test('the Detection limit counts a replay once, not again as the answer it recorded', () => {
  // Both Runs write the same thing next, so the key does not steer: this is about the count.
  const failing = run('s-f', 'fail', [step(1, [lookup(STALE)]), step(2, [write('4.21.0')])]);
  const passing = run('s-p', 'pass', [step(1, [lookup(CURRENT)]), step(2, [write('4.21.0')])]);
  const input = inputOf([passing, failing]);
  // The pool as the Probe builds it: the failing Run, the passing Run, and the 12 replays.
  const recorded = [
    semanticLookup.recorded[0]!,
    { sampleId: 's-p', step: 1, text: CURRENT, stateDigest: POST, isError: false },
    ...input.replays![0]!.samples.map((one) => ({ sampleId: one.sampleId, step: null, text: STALE, stateDigest: POST, isError: false })),
  ];
  const result = decideProcedure({ ...input, probe: { entries: [{ ...semanticLookup, recorded }], problems: [] } });
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  // 12 replays, 20 live probes, and the 2 recorded answers that were not a replay's.
  assert.deepEqual(result.attribution?.perRun[0]?.trials, { replays: 12, liveProbes: 20, recordedAnswers: 2 });
});

// ---- Finding 6 --------------------------------------------------------------------------
test('the Detection limit sentence does not say that at95 is missed in 19 of 20', () => {
  const wrote = (sampleId: string, outcome: 'pass' | 'fail'): DiagnosisRun => run(sampleId, outcome, [step(1, [action('write_file', { path: 'answer.txt', content: 'kumquat' }, 'wrote 7 bytes to answer.txt', false)])]);
  const runs = [wrote('s-p', 'pass'), wrote('s-f', 'fail')];
  const input = inputOf(runs, { probe: { entries: [], problems: [] } });
  const diagnosis = assembleDiagnosis({
    diagnosisId: 'd-000000000000',
    task: { id: 't', title: 'T', hash: 'a'.repeat(64) },
    config: input.config,
    state: {
      samples: runs.map((one, index) => ({ sampleId: one.sampleId, kind: 'run', outcome: one.outcome, void: null, incomplete: false, requests: 2, tokens: 20, durationMs: 10, finishedAtMs: index })),
      discarded: [],
      spent: { requests: 4, tokens: 40 },
    },
    runs,
    complete: true,
    stoppedReason: null,
    reachedStage: '2',
    reverify: input.reverify,
    replays: input.replays,
    probe: input.probe,
    volatileFields: [],
  });
  const line = diagnosisToMarkdown(diagnosis).split('\n').find((one) => one.includes('Detection limit over 12 trials')) ?? '';
  // (1 - 0.2209)^12 is 0.05: that rate is missed about once in 20 and found in 19.
  assert.doesNotMatch(line, /0\.2209 in 19 of 20 diagnoses\.$/);
});

// ---- Finding 2: after the spec amendment -------------------------------------------------
test('a failing Run whose re-checks mostly confirm the fail is not put down to the Verifier alone', () => {
  const wrote = (sampleId: string, outcome: 'pass' | 'fail', word: string): DiagnosisRun => run(sampleId, outcome, [step(1, [action('write_file', { path: 'answer.txt', content: word }, `wrote ${word.length} bytes to answer.txt`, false)])]);
  const input = inputOf([wrote('s-p', 'pass', 'kumquat'), wrote('s-f', 'fail', 'durian')], { probe: { entries: [], problems: [] } });
  const result = decideProcedure({ ...input, reverify: input.reverify!.map((one) => (one.sampleId === 's-f' ? { ...one, repeats: ['fail', 'fail', 'pass', 'fail', 'fail'], unstable: true } : one)) });
  // The Verifier is flaky on this workspace, and said fail four times in five.
  assert.notEqual(result.attribution?.perRun[0]?.verdict, 'environment-direct');
});

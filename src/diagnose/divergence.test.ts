import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '../core/index.ts';
import { divergenceOf } from './divergence.ts';
import type { DiagnosisRun, DiagnosisStep } from './types.ts';

// The divergence is a pure function of the recorded Runs: where a failing Run
// first differs from every passing Run, and how. It describes; it never
// decides a verdict. The cases are the shapes seen live on 2026-12-25.

function call(step: number, name: string, args: JsonValue): DiagnosisStep {
  return {
    step,
    actions: [{ name, args, text: 'ok', isError: false, preStateDigest: null, postStateDigest: null, occurrence: 1 }],
    observations: ['ok'],
    isError: false,
  };
}

function reply(step: number, text: string | null): DiagnosisStep {
  return { step, actions: [], observations: [], isError: false, text };
}

function malformed(step: number): DiagnosisStep {
  return { step, actions: [], observations: ['malformed decision: provider-rejected: tool call validation failed'], isError: true };
}

function run(
  sampleId: string,
  outcome: 'pass' | 'fail',
  steps: DiagnosisStep[],
  stopped: 'final' | 'step-limit' = 'final',
): DiagnosisRun {
  return { sampleId, outcome, verdict: null, steps, stopped };
}

const read = (step: number, path: string): DiagnosisStep => call(step, 'read_file', { path });
const writes = (step: number, total: string): DiagnosisStep =>
  call(step, 'write_file', { content: total, path: 'total.txt' });

// The control Task as it ran live: three reads, the write, a reply.
const passing = [
  run('s-pass-1', 'pass', [read(1, 'rules.txt'), read(2, 'cart.txt'), read(3, 'prices.txt'), writes(4, '93.84'), reply(5, 'Total written to total.txt.')]),
  run('s-pass-2', 'pass', [read(1, 'rules.txt'), read(2, 'cart.txt'), read(3, 'prices.txt'), writes(4, '93.84'), reply(5, 'Done.')]),
];

test('a Run that replied where every passing Run acted diverges there, and its reply is quoted', () => {
  // Live on 2026-12-25: the Model computed the right total and said it instead
  // of writing the file.
  const failing = run('s-fail', 'fail', [
    read(1, 'rules.txt'),
    read(2, 'cart.txt'),
    read(3, 'prices.txt'),
    reply(4, 'The order total is **93.84**.'),
  ]);
  assert.deepEqual(divergenceOf(failing, passing), {
    kind: 'reply',
    step: 4,
    run: 'replied with no tool call',
    text: 'The order total is **93.84**.',
    passing: ['write_file({"content":"93.84","path":"total.txt"})'],
    comparedWith: 2,
  });
});

test('a Run that acted differently diverges at that Step, beside what the passing Runs did', () => {
  const failing = run('s-fail', 'fail', [
    read(1, 'rules.txt'),
    read(2, 'cart.txt'),
    read(3, 'prices.txt'),
    writes(4, '75.75'),
    reply(5, 'Done.'),
  ]);
  assert.deepEqual(divergenceOf(failing, passing), {
    kind: 'action',
    step: 4,
    run: 'write_file({"content":"75.75","path":"total.txt"})',
    text: null,
    // Each distinct description once, however many passing Runs share it.
    passing: ['write_file({"content":"93.84","path":"total.txt"})'],
    comparedWith: 2,
  });
});

test('a Run with a Malformed decision diverges at that Step', () => {
  const failing = run('s-fail', 'fail', [
    read(1, 'rules.txt'),
    malformed(2),
    read(3, 'cart.txt'),
    read(4, 'prices.txt'),
  ], 'step-limit');
  const found = divergenceOf(failing, passing);
  assert.equal(found.kind, 'malformed');
  assert.equal(found.step, 2);
  assert.equal(found.run, 'a decision that could not be executed');
  // The error the loop gave the Model is kept as the Run's own words.
  assert.match(found.text ?? '', /malformed decision: provider-rejected/);
  assert.deepEqual(found.passing, ['read_file({"path":"cart.txt"})']);
});

test('the earliest Step at which no passing Run matches is the one named', () => {
  const failing = run('s-fail', 'fail', [read(1, 'rules.txt'), malformed(2), read(3, 'cart.txt'), writes(4, '1.00')], 'step-limit');
  assert.equal(divergenceOf(failing, passing).step, 2);
});

test('a Run that ran out of Steps diverges after its last Step, where passing Runs went on', () => {
  const failing = run('s-fail', 'fail', [read(1, 'rules.txt'), read(2, 'cart.txt'), read(3, 'prices.txt')], 'step-limit');
  assert.deepEqual(divergenceOf(failing, passing), {
    kind: 'step-limit',
    step: 4,
    run: 'the Run had reached its Step limit and stopped',
    text: null,
    passing: ['write_file({"content":"93.84","path":"total.txt"})'],
    comparedWith: 2,
  });
});

test('one passing Run that did the same thing there means the Step does not separate', () => {
  // A passing Run that made the same calls with the same arguments defeats
  // "every passing Run", even where another passing Run differs.
  const sameCall = run('s-pass-3', 'pass', [
    read(1, 'rules.txt'),
    read(2, 'prices.txt'),
    read(3, 'prices.txt'),
    writes(4, '93.84'),
    reply(5, 'Done.'),
  ]);
  const failing = run('s-fail', 'fail', [
    read(1, 'rules.txt'),
    read(2, 'prices.txt'),
    read(3, 'prices.txt'),
    writes(4, '93.84'),
    reply(5, 'Done.'),
  ]);
  // Same Actions as s-pass-3 at every Step: nothing separates it from every
  // passing Run, even though s-pass-1 read a different file at Step 2.
  assert.equal(divergenceOf(failing, [passing[0]!, sameCall]).kind, 'none');
  assert.equal(divergenceOf(failing, [passing[0]!, sameCall]).step, null);
});

test('with no passing Run to compare with, there is no divergence to name', () => {
  const failing = run('s-fail', 'fail', [read(1, 'rules.txt')], 'step-limit');
  const found = divergenceOf(failing, []);
  assert.equal(found.kind, 'none');
  assert.equal(found.comparedWith, 0);
});

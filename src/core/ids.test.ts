import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRng, newDiagnosisId, newSampleId, newToolCallId, type Rng } from './index.ts';

/** An Rng that answers `int` from a script, so an expected id can be a literal. */
function scriptedRng(digits: number[]): Rng {
  let position = 0;
  return {
    next: () => {
      throw new Error('an identifier must not call next()');
    },
    int: (maxExclusive) => {
      assert.equal(maxExclusive, 16);
      return digits[position++];
    },
    fork: () => {
      throw new Error('an identifier must not fork');
    },
  };
}

test('an identifier is its prefix plus the hex digits the Rng supplies', () => {
  assert.equal(
    newSampleId(scriptedRng([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])),
    's-0123456789ab',
  );
  assert.equal(newDiagnosisId(scriptedRng([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4])), 'd-fedcba987654');
  assert.equal(newToolCallId(scriptedRng([10, 11, 12, 13, 14, 15, 0, 1])), 'c-abcdef01');
});

test('identifiers from a seeded Rng match the reference', () => {
  assert.equal(newSampleId(createRng(7)), 's-7063f09e7e68');
});

test('identifiers match their formats and do not repeat', () => {
  const rng = createRng(1);
  assert.match(newSampleId(rng), /^s-[0-9a-f]{12}$/);
  assert.match(newDiagnosisId(rng), /^d-[0-9a-f]{12}$/);
  assert.match(newToolCallId(rng), /^c-[0-9a-f]{8}$/);
  const samples = Array.from({ length: 500 }, () => newSampleId(rng));
  const calls = Array.from({ length: 500 }, () => newToolCallId(rng));
  assert.equal(new Set(samples).size, 500);
  assert.equal(new Set(calls).size, 500);
});

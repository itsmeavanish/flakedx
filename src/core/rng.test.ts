import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { createRng, cryptoRng, type Rng } from './index.ts';

// Every literal below is the output of an independent reference: a line-by-line
// transcription of PractRand's Raw::sfc32 (src/RNGs/sfc.cpp), seeded and forked
// as contracts section 4 says. Nothing here recomputes them, so a change to the
// generator cannot be hidden by changing the test the same way.

const draws = (rng: Rng, count: number): number[] =>
  Array.from({ length: count }, () => rng.next());

test('createRng(1) reproduces the reference sfc32 sequence', () => {
  assert.deepEqual(draws(createRng(1), 4), [
    0.2370455851778388,
    0.1854703698772937,
    0.9071344502735883,
    0.4216026640497148,
  ]);
});

test('two Rngs from one seed draw the same sequence', () => {
  assert.deepEqual(draws(createRng(20261222), 100), draws(createRng(20261222), 100));
});

test('the edge seeds 0 and 2^32 - 1 reproduce the reference sequences', () => {
  assert.equal(draws(createRng(0), 1)[0], 0.09430853161029518);
  assert.equal(draws(createRng(4294967295), 1)[0], 0.7100057834759355);
});

test('neighbouring seeds draw different sequences', () => {
  assert.notDeepEqual(draws(createRng(1), 4), draws(createRng(2), 4));
});

const ints = (rng: Rng, maxExclusive: number, count: number): number[] =>
  Array.from({ length: count }, () => rng.int(maxExclusive));

test('int(maxExclusive) reproduces the reference sequences', () => {
  assert.deepEqual(ints(createRng(7), 16, 12), [7, 0, 6, 3, 15, 0, 9, 14, 7, 14, 6, 8]);
  assert.deepEqual(ints(createRng(7), 6, 8), [5, 0, 0, 3, 5, 4, 5, 2]);
  assert.deepEqual(ints(createRng(7), 4294967296, 3), [3693153671, 3480768, 1023731382]);
});

test('int(maxExclusive) stays an integer inside [0, maxExclusive) for every range', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 4294967296 }),
      fc.integer({ min: 0, max: 4294967295 }),
      (maxExclusive, seed) => {
        const value = createRng(seed).int(maxExclusive);
        return Number.isInteger(value) && value >= 0 && value < maxExclusive;
      },
    ),
  );
});

test('int(maxExclusive) covers its whole range over many draws', () => {
  const seen = new Set(ints(createRng(3), 7, 7000));
  assert.deepEqual([...seen].sort(), [0, 1, 2, 3, 4, 5, 6]);
});

// Without this guard `int(0)` spins forever in the rejection loop, and no
// test timeout can interrupt a synchronous loop.
test('int rejects a maxExclusive that is not an integer from 1 to 2^32', () => {
  for (const maxExclusive of [0, -1, 1.5, 4294967297, Number.NaN]) {
    assert.throws(() => createRng(1).int(maxExclusive), RangeError);
  }
});

test('createRng rejects a seed that is not an integer in [0, 2^32)', () => {
  for (const seed of [-1, 1.5, 4294967296, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => createRng(seed), RangeError);
  }
});

// Reference output of the stream forked from seed 42 under the label "policy".
const POLICY_STREAM = [
  0.13862540246918797,
  0.8348201506305486,
  0.09963387693278491,
  0.7411486913915724,
];

test('fork(label) draws the reference stream for that seed and label', () => {
  assert.deepEqual(draws(createRng(42).fork('policy'), 4), POLICY_STREAM);
});

test('two forks of one parent draw independent sequences', () => {
  const parent = createRng(42);
  assert.notDeepEqual(draws(parent.fork('verifier'), 8), draws(parent.fork('policy'), 8));
});

test('what one fork draws never changes a sibling fork', () => {
  const parent = createRng(42);
  const verifier = parent.fork('verifier');
  const policy = parent.fork('policy');
  draws(verifier, 17);
  assert.deepEqual(draws(policy, 4), POLICY_STREAM);
});

test('what the parent draws never changes a fork', () => {
  const parent = createRng(42);
  draws(parent, 5);
  assert.deepEqual(draws(parent.fork('policy'), 4), POLICY_STREAM);
});

test('forking never changes the parent', () => {
  const parent = createRng(42);
  parent.fork('verifier');
  parent.fork('policy');
  assert.deepEqual(draws(parent, 4), [
    0.5981074164155871,
    0.2403169795870781,
    0.7732958537526429,
    0.8263466742355376,
  ]);
});

test('forking the same label again gives the same stream again', () => {
  const parent = createRng(42);
  assert.deepEqual(draws(parent.fork('tool-0'), 4), draws(parent.fork('tool-0'), 4));
});

test('a fork of a fork depends on both labels', () => {
  assert.deepEqual(draws(createRng(1).fork('sample').fork('3'), 4), [
    0.71838872670196,
    0.7912509019952267,
    0.027600691420957446,
    0.31404350278899074,
  ]);
  assert.deepEqual(draws(createRng(1).fork('other').fork('3'), 4), [
    0.9351782808080316,
    0.9044258447829634,
    0.19562111794948578,
    0.9013014615047723,
  ]);
});

test('next() stays inside [0, 1) over many draws', () => {
  const values = draws(createRng(1234), 10000);
  assert.ok(values.every((value) => value >= 0 && value < 1));
});

test('cryptoRng() draws from a fresh seed each time', () => {
  assert.notDeepEqual(draws(cryptoRng(), 4), draws(cryptoRng(), 4));
});

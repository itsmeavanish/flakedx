import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALPHA, CONFIDENCE_LEVEL, rate } from './index.ts';

// Every expected literal below comes from an independent computation, never
// from this module:
// - Wilson values from the textbook formula worked with the published normal
//   quantile Phi^-1(0.975) = 1.9599639845400545 (the value statistics texts
//   and statsmodels print, not something this module derives).
// - The failure-bound reference from bisection on a binomial CDF summed
//   directly from the pmf with BigInt-scaled arithmetic.
// The properties file cross-checks the same behaviour over ranges of inputs.

test('the confidence level is 95% and alpha is its complement', () => {
  assert.equal(ALPHA, 0.05);
  assert.equal(CONFIDENCE_LEVEL, 0.95);
});

test('rate(7, 10) gives the published Wilson interval at 95%', () => {
  const r = rate(7, 10);
  assert.equal(r.proportion, 0.7);
  // Worked from the formula: with z = 1.9599639845400545, z^2 = 3.8414588207,
  //   centre = (0.7 + z^2/20) / (1 + z^2/10) = 0.6444934399,
  //   half-width = z / (1 + z^2/10) * sqrt(0.7*0.3/10 + z^2/400) = 0.2477152925.
  assert.ok(Math.abs(r.lower - 0.3967781475) < 1e-8, `lower was ${r.lower}`);
  assert.ok(Math.abs(r.upper - 0.8922087326) < 1e-8, `upper was ${r.upper}`);
  // The band the ticket publishes, with its tolerance.
  assert.ok(Math.abs(r.lower - 0.397) <= 0.002);
  assert.ok(Math.abs(r.upper - 0.892) <= 0.002);
});

test('rate(0, 12) and rate(12, 12) degenerate to the known endpoints', () => {
  const none = rate(0, 12);
  assert.equal(none.proportion, 0);
  // For p-hat 0 the Wilson interval is exactly [0, z^2 / (n + z^2)]:
  // the half-width cancels the z^2/(2n) term. Rounding may leave 1e-17.
  assert.ok(Math.abs(none.lower) <= 1e-12, `lower was ${none.lower}`);
  assert.ok(Math.abs(none.upper - 0.2424940067) < 1e-8, `upper was ${none.upper}`);
  const all = rate(12, 12);
  assert.equal(all.proportion, 1);
  // By the same algebra, mirrored: [n / (n + z^2), 1].
  assert.ok(Math.abs(all.lower - 0.7575059933) < 1e-8, `lower was ${all.lower}`);
  assert.ok(Math.abs(all.upper - 1) <= 1e-12, `upper was ${all.upper}`);
});

test('rate rejects counts out of range or not integers', () => {
  assert.throws(() => rate(-1, 10), RangeError);
  assert.throws(() => rate(11, 10), RangeError);
  assert.throws(() => rate(0, 0), RangeError);
  assert.throws(() => rate(2.5, 10), RangeError);
  assert.throws(() => rate(Number.NaN, 10), RangeError);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { ALPHA, CONFIDENCE_LEVEL, detectionLimit, failureBound, rate } from './index.ts';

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

// P(X <= k) for X ~ Binomial(n, p), each pmf term evaluated in log space so
// that bounds near 1 with large n do not underflow. This is the independent
// method: it shares no code with the incomplete beta route the module takes.
function binomialCdfAtMost(k: number, n: number, p: number): number {
  const lnP = Math.log(p);
  const lnQ = Math.log(1 - p);
  let lnChoose = 0;
  let sum = Math.exp(n * lnQ);
  for (let i = 1; i <= k; i += 1) {
    lnChoose += Math.log((n - i + 1) / i);
    sum += Math.exp(lnChoose + i * lnP + (n - i) * lnQ);
  }
  return sum;
}

test('failureBound(0, n) equals the closed form 1 - alpha^(1/n)', () => {
  // With zero failures the exact one-sided bound solves (1 - p)^n = alpha.
  assert.ok(Math.abs(failureBound(0, 12) - (1 - 0.05 ** (1 / 12))) < 1e-12);
  assert.ok(Math.abs(failureBound(0, 8) - (1 - 0.05 ** (1 / 8))) < 1e-12);
  // The values the ticket publishes, with its tolerance.
  assert.ok(Math.abs(failureBound(0, 12) - 0.221) <= 0.002);
  assert.ok(Math.abs(failureBound(0, 8) - 0.312) <= 0.002);
});

test('failureBound(3, 12) is the exact upper bound the binomial verifies', () => {
  const bound = failureBound(3, 12);
  // Independent reference: bisection on a BigInt-scaled, directly summed
  // binomial CDF. (The ticket's printed 0.5403 contradicts its own
  // verification method; see the ticket's comments section.)
  assert.ok(Math.abs(bound - 0.5273266036) < 1e-8, `bound was ${bound}`);
  // The ticket's own check: at the bound, P(X <= 3) is exactly alpha, so a
  // misbehaviour rate this high leaves a 95% chance of at least one hit.
  assert.ok(
    Math.abs(binomialCdfAtMost(3, 12, bound) - ALPHA) < 1e-9,
    `P(X <= 3) was ${binomialCdfAtMost(3, 12, bound)}`,
  );
});

test('every failureBound is an exact bound for the binomial it summarises', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 400 }),
      fc.integer({ min: 1, max: 400 }),
      (failures, more) => {
        const n = failures + more; // more >= 1, so failures < n always
        // At the bound, P(X <= failures) is exactly alpha: the bound is
        // exact, not approximate.
        return Math.abs(binomialCdfAtMost(failures, n, failureBound(failures, n)) - ALPHA) < 1e-8;
      },
    ),
  );
});

test('failureBound covers its whole domain', () => {
  assert.equal(failureBound(12, 12), 1);
  assert.equal(failureBound(1, 1), 1);
  assert.ok(failureBound(0, 1) > 0.94 && failureBound(0, 1) < 0.96);
  assert.throws(() => failureBound(-1, 12), RangeError);
  assert.throws(() => failureBound(13, 12), RangeError);
  assert.throws(() => failureBound(0, 0), RangeError);
  assert.throws(() => failureBound(1.5, 12), RangeError);
});

test('detectionLimit(20) gives about 3.4% at 50% and 13.9% at 95%', () => {
  const { at50, at95 } = detectionLimit(20);
  assert.ok(Math.abs(at50 - 0.034) <= 0.002, `at50 was ${at50}`);
  assert.ok(Math.abs(at95 - 0.139) <= 0.002, `at95 was ${at95}`);
});

test('detectionLimit matches the closed form for any trial count', () => {
  // The rate with a q chance of staying unseen over t independent trials
  // solves (1 - rate)^t = q, so rate = 1 - q^(1/t).
  for (const trials of [1, 12, 40, 7, 100]) {
    const { at50, at95 } = detectionLimit(trials);
    assert.ok(Math.abs(at50 - (1 - 0.5 ** (1 / trials))) < 1e-15);
    assert.ok(Math.abs(at95 - (1 - 0.05 ** (1 / trials))) < 1e-15);
  }
  // One trial: a coin is caught half the time, a 95% rate almost surely.
  assert.deepEqual(detectionLimit(1), { at50: 0.5, at95: 0.95 });
});

test('detectionLimit rejects a trial count below one', () => {
  assert.throws(() => detectionLimit(0), RangeError);
  assert.throws(() => detectionLimit(-5), RangeError);
  assert.throws(() => detectionLimit(2.5), RangeError);
});

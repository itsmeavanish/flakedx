import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { detectionLimit, failureBound, rate } from './index.ts';

// Property tests over the same public surface the example tests pin. The
// tolerances absorb only floating-point rounding; every inequality is
// mathematically strict.

test('the Wilson interval contains the proportion and stays inside [0, 1]', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 400 }),
      fc.integer({ min: 1, max: 400 }),
      (passes, more) => {
        const n = passes + more;
        const { proportion, lower, upper } = rate(passes, n);
        return (
          lower - 1e-12 <= proportion &&
          proportion <= upper + 1e-12 &&
          lower >= -1e-12 &&
          upper <= 1 + 1e-12
        );
      },
    ),
  );
});

test('the Wilson interval shrinks as n grows at a fixed proportion', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 300 }),
      fc.integer({ min: 1, max: 300 }),
      fc.integer({ min: 2, max: 6 }),
      (passes, more, factor) => {
        const n = passes + more;
        const small = rate(passes, n);
        const large = rate(passes * factor, n * factor);
        return large.upper - large.lower < small.upper - small.lower;
      },
    ),
  );
});

test('failureBound rises with failures and stays between failures/n and 1', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 120 }), (n) => {
      let previous = 0;
      for (let failures = 0; failures <= n; failures += 1) {
        const bound = failureBound(failures, n);
        if (bound < previous - 1e-12 || bound < failures / n - 1e-12 || bound > 1 + 1e-12) {
          return false;
        }
        previous = bound;
      }
      return previous === 1;
    }),
  );
});

test('failureBound falls as n grows at a fixed number of failures', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 60 }),
      fc.integer({ min: 1, max: 300 }),
      (failures, more) => {
        const n = failures + more;
        return failureBound(failures, n + 1) < failureBound(failures, n);
      },
    ),
  );
});

test('detectionLimit stays ordered inside (0, 1) and falls with trials', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 5000 }), (trials) => {
      const { at50, at95 } = detectionLimit(trials);
      return at50 > 0 && at95 < 1 && at50 < at95;
    }),
  );
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 2000 }), (trials) => {
      const here = detectionLimit(trials);
      const next = detectionLimit(trials + 1);
      return next.at50 < here.at50 && next.at95 < here.at95;
    }),
  );
});

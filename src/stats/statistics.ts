// Statistics (contracts section 16). Pure: no I/O, no clock, no randomness,
// no knowledge of experiments and no early-stopping rule — only the numbers
// FlakeDx prints about certainty. Confidence is 95% throughout, defined once
// here and printed once in each report.
import { betaQuantile, inverseErrorFunction } from './numerics.ts';

/** One minus the confidence level. Every interval and bound derives from it. */
export const ALPHA = 0.05;

/** The confidence level of every interval and bound: 95%. */
export const CONFIDENCE_LEVEL = 1 - ALPHA;

// The two-sided normal quantile z_{1 - alpha/2}. Derived from alpha through
// the inverse error function rather than hardcoded: z = sqrt(2) erfinv(1 - alpha).
const Z = Math.SQRT2 * inverseErrorFunction(1 - ALPHA);

/** A pass proportion together with its Wilson score interval. */
export interface Rate {
  /** The proportion itself: passes / n. */
  proportion: number;
  /** Lower end of the Wilson score interval at the confidence level. */
  lower: number;
  /** Upper end of the Wilson score interval at the confidence level. */
  upper: number;
}

/**
 * The pass proportion with its two-sided Wilson score interval at
 * CONFIDENCE_LEVEL. The Wilson interval stays inside [0, 1] and always
 * contains the proportion, unlike the plain normal approximation.
 */
export function rate(passes: number, n: number): Rate {
  requireCount('rate: passes', passes, 0);
  requireCount('rate: n', n, 1);
  if (passes > n) {
    throw new RangeError(`rate: passes must not exceed n, got passes ${passes} and n ${n}`);
  }
  const proportion = passes / n;
  const z2 = Z * Z;
  const denominator = 1 + z2 / n;
  const centre = (proportion + z2 / (2 * n)) / denominator;
  const halfWidth =
    (Z / denominator) *
    Math.sqrt((proportion * (1 - proportion)) / n + z2 / (4 * n * n));
  return { proportion, lower: centre - halfWidth, upper: centre + halfWidth };
}

function requireCount(name: string, value: number, minimum: number): void {
  if (!Number.isInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be an integer of at least ${minimum}, got ${value}`);
  }
}

/**
 * The one-sided exact (Clopper-Pearson) upper bound on the failure
 * probability at CONFIDENCE_LEVEL: the largest failure rate p such that
 * failures or fewer failures in n trials still has probability alpha. It is
 * the 1 - alpha quantile of Beta(failures + 1, n - failures), solved through
 * the regularised incomplete beta function. The only bound function in the
 * codebase; every bound in every report comes from here.
 */
export function failureBound(failures: number, n: number): number {
  requireCount('failureBound: failures', failures, 0);
  requireCount('failureBound: n', n, 1);
  if (failures > n) {
    throw new RangeError(
      `failureBound: failures must not exceed n, got failures ${failures} and n ${n}`,
    );
  }
  if (failures === n) {
    return 1;
  }
  return betaQuantile(1 - ALPHA, failures + 1, n - failures);
}

/**
 * The Detection limit (CONTEXT.md): the misbehaviour rate with a given
 * chance of at least one hit in `trials` independent trials — at50 for a
 * 50% chance, at95 for a 95% chance. The rate whose probability of staying
 * unseen over the trials is 0.5 or alpha, that is 1 - q^(1/trials).
 */
export function detectionLimit(trials: number): DetectionLimit {
  requireCount('detectionLimit: trials', trials, 1);
  return { at50: unseenRate(0.5, trials), at95: unseenRate(ALPHA, trials) };
}

/** The Detection limit shape; contracts section 18 embeds it beside `trials`. */
export interface DetectionLimit {
  /** The rate with a 50% chance of at least one hit in the trials. */
  at50: number;
  /** The rate with a 95% chance of at least one hit in the trials. */
  at95: number;
}

/** 1 - q^(1/trials): the rate that stays unseen with probability q. */
function unseenRate(q: number, trials: number): number {
  return 1 - Math.exp(Math.log(q) / trials);
}

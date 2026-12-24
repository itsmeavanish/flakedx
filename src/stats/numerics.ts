// The special functions the statistics module needs beyond Math.*, written
// here because the package has no runtime dependencies. Nothing in this file
// is part of the module's public surface; only statistics.ts imports it.

// Acklam's rational approximation of the inverse normal CDF: central
// rational form plus tail forms. Maximum relative error 1.15e-9 over the
// open interval (0, 1), which is far inside the 1e-6 precision this module
// promises.
const ACKLAM_A = [
  -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
  1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
];
const ACKLAM_B = [
  -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
  6.680131188771972e1, -1.328068155288572e1,
];
const ACKLAM_C = [
  -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
  -2.549732539343734, 4.374664141464968, 2.938163982698783,
];
const ACKLAM_D = [
  7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
  3.754408661907416,
];

/** The inverse standard normal CDF, by Acklam's approximation. */
export function inverseNormalCdf(p: number): number {
  if (p <= 0 || p >= 1) {
    throw new RangeError(`inverseNormalCdf: p must be inside (0, 1), got ${p}`);
  }
  const tail = 0.02425;

  if (p < tail) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
      ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1)
    );
  }
  if (p <= 1 - tail) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((ACKLAM_A[0] * r + ACKLAM_A[1]) * r + ACKLAM_A[2]) * r + ACKLAM_A[3]) * r + ACKLAM_A[4]) * r + ACKLAM_A[5]) * q) /
      (((((ACKLAM_B[0] * r + ACKLAM_B[1]) * r + ACKLAM_B[2]) * r + ACKLAM_B[3]) * r + ACKLAM_B[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((ACKLAM_C[0] * q + ACKLAM_C[1]) * q + ACKLAM_C[2]) * q + ACKLAM_C[3]) * q + ACKLAM_C[4]) * q + ACKLAM_C[5]) /
    ((((ACKLAM_D[0] * q + ACKLAM_D[1]) * q + ACKLAM_D[2]) * q + ACKLAM_D[3]) * q + 1)
  );
}

/**
 * The inverse error function, composed from the inverse normal CDF:
 * erf(y) = 2 Phi(y sqrt(2)) - 1, so erfinv(x) = Phi^-1((x + 1) / 2) / sqrt(2).
 * Carries the same 1.15e-9 relative error as the normal inverse.
 */
export function inverseErrorFunction(x: number): number {
  if (x <= -1 || x >= 1) {
    throw new RangeError(`inverseErrorFunction: x must be inside (-1, 1), got ${x}`);
  }
  return inverseNormalCdf((x + 1) / 2) / Math.SQRT2;
}

// Lanczos coefficients for g = 7, n = 9, the set shared by the standard
// implementations of lgamma.
const LANCZOS = [
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

/** log Gamma(x) by the Lanczos approximation; relative error below 1e-13. */
export function logGamma(x: number): number {
  if (x <= 0) {
    throw new RangeError(`logGamma: x must be positive, got ${x}`);
  }
  if (x < 0.5) {
    // Reflection formula; the symmetry branch of incompleteBeta never calls
    // this with arguments below 1, but logGamma stays correct on its own.
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }
  x -= 1;
  let sum = LANCZOS[0];
  for (let i = 1; i < LANCZOS.length; i += 1) {
    sum += LANCZOS[i] / (x + i);
  }
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(sum);
}

/**
 * The regularised incomplete beta function I_x(a, b): the continued fraction
 * evaluated with Lentz's modified method, taken in the half where it
 * converges and mirrored by the symmetry relation I_x(a, b) = 1 - I_{1-x}(b, a).
 * Accurate to double precision for the small integer a and b this module
 * uses (at most a few hundred).
 */
export function incompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) {
    return 0;
  }
  if (x >= 1) {
    return 1;
  }
  const logBeta = logGamma(a) + logGamma(b) - logGamma(a + b);
  const front = Math.exp(a * Math.log(x) + b * Math.log(1 - x) - logBeta);
  // x < (a + 1) / (a + b + 2) is the fraction's convergence region.
  if (x < (a + 1) / (a + b + 2)) {
    return (front * betaFraction(a, b, x)) / a;
  }
  return 1 - (front * betaFraction(b, a, 1 - x)) / b;
}

/** The continued fraction of I_x(a, b), Lentz's modified method. */
function betaFraction(a: number, b: number, x: number): number {
  const maxIterations = 300;
  const epsilon = 3e-16;
  const tiny = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) {
    d = tiny;
  }
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIterations; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) {
      d = tiny;
    }
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) {
      c = tiny;
    }
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) {
      d = tiny;
    }
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) {
      c = tiny;
    }
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < epsilon) {
      return h;
    }
  }
  throw new Error(
    `incompleteBeta: the continued fraction did not converge for a ${a}, b ${b}, x ${x}`,
  );
}

/**
 * The p-quantile of the Beta(a, b) distribution: the x with I_x(a, b) = p.
 * I_x is strictly increasing in x, so plain bisection is used; two hundred
 * halvings run past double precision, so the result is exact to the last bit.
 */
export function betaQuantile(p: number, a: number, b: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 200; i += 1) {
    const mid = (lo + hi) / 2;
    if (mid === lo || mid === hi) {
      break;
    }
    if (incompleteBeta(mid, a, b) < p) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

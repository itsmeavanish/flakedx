import { randomInt } from 'node:crypto';

/**
 * A source of randomness. Every draw is reproducible from the seed and the
 * labels used to fork, so a recorded draw seed replays a Sample exactly.
 */
export interface Rng {
  /** A number in [0, 1) with 32 bits of resolution. */
  next(): number;
  /** A uniform integer in [0, maxExclusive). */
  int(maxExclusive: number): number;
  /** A stream independent of this one and of every sibling, named by `label`. */
  fork(label: string): Rng;
}

/** 2 ** 32: every word of the generator is below it, and all arithmetic wraps at it. */
const MODULUS = 4294967296;
/** The fractional part of the golden ratio, as 32 bits; used once, to spread the seed. */
const GOLDEN_RATIO = 0x9e3779b9;

/** MurmurHash3's fmix32: a bijection on 32 bits that spreads nearby inputs apart. */
function mix(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  return (h ^ (h >>> 15)) >>> 0;
}

/** A deterministic `Rng`. `seed` is an integer in [0, 2^32). */
export function createRng(seed: number): Rng {
  if (!Number.isInteger(seed) || seed < 0 || seed >= MODULUS) {
    throw new RangeError(`Rng seed must be an integer in [0, 2^32), not ${seed}`);
  }

  // sfc32 (Blackman and Vigna, 2021), stepped as PractRand's Raw::sfc32.
  let a = 0;
  let b = seed;
  let c = mix(seed ^ GOLDEN_RATIO);
  let counter = 1;

  /** One raw 32-bit word: sfc32's step. */
  const word = (): number => {
    const t = (a + b + counter) >>> 0;
    counter = (counter + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = (((c << 21) | (c >>> 11)) + t) >>> 0;
    return t;
  };
  // PractRand discards this many outputs after seeding.
  for (let i = 0; i < 12; i++) word();

  return {
    next: () => word() / MODULUS,
    int: (maxExclusive: number): number => {
      if (!Number.isInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > MODULUS) {
        throw new RangeError(
          `maxExclusive must be an integer from 1 to 2^32, not ${maxExclusive}`,
        );
      }
      // Rejection sampling: the words below the last multiple of maxExclusive
      // map onto the range uniformly; the rest are discarded.
      const limit = MODULUS - (MODULUS % maxExclusive);
      for (;;) {
        const value = word();
        if (value < limit) return value % maxExclusive;
      }
    },
    fork: (label: string): Rng => createRng(childSeed(seed, label)),
  };
}

/**
 * An `Rng` seeded once from a cryptographic source. Production code calls this
 * at the edge and passes the result down; tests pass `createRng(seed)`.
 */
export function cryptoRng(): Rng {
  return createRng(randomInt(0, MODULUS));
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * The seed of the stream a parent forks under `label`: FNV-1a over the label's
 * UTF-8 bytes, started from the parent's own seed, then mixed. It reads nothing
 * but the two, so a fork depends on its lineage and on no draw.
 */
function childSeed(seed: number, label: string): number {
  let hash = (seed ^ FNV_OFFSET) >>> 0;
  for (const byte of new TextEncoder().encode(label)) {
    hash = Math.imul(hash ^ byte, FNV_PRIME) >>> 0;
  }
  return mix(hash);
}

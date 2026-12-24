import { cryptoRng } from './rng.ts';
import type { Rng } from './rng.ts';

/** The time now, in integer milliseconds since the epoch. */
export interface Clock {
  now(): number;
}

/** Waits for `ms` milliseconds. */
export interface Sleeper {
  sleep(ms: number): Promise<void>;
}

/** Time, randomness and waiting, handed to every module that needs them. */
export interface Services {
  clock: Clock;
  rng: Rng;
  sleeper: Sleeper;
}

/**
 * The services production code uses: the system clock, an `Rng` seeded from a
 * cryptographic source and a real timer. The only place these are read.
 */
export function systemServices(): Services {
  return {
    clock: { now: () => Date.now() },
    rng: cryptoRng(),
    sleeper: { sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)) },
  };
}

/** A `Clock` whose time moves only when something says so. */
export interface ManualClock extends Clock {
  advance(ms: number): void;
}

/** A clock and a sleeper that share one virtual time, for tests. */
export interface VirtualTime {
  clock: ManualClock;
  sleeper: Sleeper;
  /** Every wait asked of `sleeper`, in milliseconds, in order. */
  sleeps: number[];
}

/**
 * Virtual time for tests: `sleep(ms)` returns at once, records `ms` and moves
 * the clock forward by `ms`. Nothing here waits or reads a real clock.
 */
export function createVirtualTime(startMs = 0): VirtualTime {
  let now = startMs;
  const sleeps: number[] = [];
  return {
    clock: {
      now: () => now,
      advance: (ms) => {
        now += ms;
      },
    },
    sleeper: {
      sleep: (ms) => {
        sleeps.push(ms);
        now += ms;
        return Promise.resolve();
      },
    },
    sleeps,
  };
}

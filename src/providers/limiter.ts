import { ApparatusError, type Services } from '../core/index.ts';
import type { ProviderLimits } from './presets.ts';

/**
 * The per-minute limiter (contracts section 11), keyed by provider and model:
 * a token bucket for requests and one for tokens, on the injected clock and
 * sleeper. Tokens are estimated before a call — the request body's characters
 * divided by four, plus the maximum output — and reconciled after it with the
 * usage the provider reported.
 *
 * The request bucket's capacity is one, not `rpm`: a capacity-`rpm` bucket
 * would allow a burst of `rpm` requests at once and then another `rpm` near a
 * window edge, which the provider's own sliding window refuses even though our
 * bucket felt full. Capacity one paces a request every 60 000/rpm ms, which no
 * window can catch; the 429 wait-and-retry row is the backstop, not the plan.
 */

/** What a limiter bucket is keyed by: one provider, one model. */
export interface LimiterKey {
  readonly provider: string;
  readonly model: string;
}

/** The per-minute limits the limiter acts on; `rpd` is the ledger's business. */
export type MinuteLimits = Pick<ProviderLimits, 'rpm' | 'tpm'>;

/** The limiter's public surface. */
export interface RateLimiter {
  /**
   * Waits, through the injected sleeper, until one request and
   * `estimatedTokens` fit under both per-minute limits, then charges both.
   * A request that could never fit `tpm` aborts with guidance instead of
   * waiting forever (contracts section 12's apparatus row).
   */
  acquire(key: LimiterKey, limits: MinuteLimits, estimatedTokens: number): Promise<void>;
  /**
   * Replaces the pre-call estimate with the usage the provider reported; the
   * balance may go negative when the call spent more than estimated, which
   * honestly delays the next call.
   */
  reconcile(key: LimiterKey, actualTokens: number): void;
}

/** Deficits below this are floating-point dust, not a wait. */
const EPSILON = 1e-9;

/** One (provider, model) key's two buckets and their shared clock mark. */
interface BucketState {
  requests: number;
  tokens: number;
  lastMs: number;
  pendingEstimate: number | null;
}

/** Creates a limiter on the injected services. */
export function createLimiter(services: Services): RateLimiter {
  const states = new Map<string, BucketState>();
  return {
    async acquire(key, limits, estimatedTokens) {
      if (estimatedTokens > limits.tpm) {
        throw new ApparatusError(
          `a request estimated at ${estimatedTokens} tokens can never fit the provider's ` +
            `per-minute token limit of ${limits.tpm}: cap max_tokens, shrink the observations, ` +
            `or send less conversation in one request`,
        );
      }
      for (;;) {
        const now = services.clock.now();
        const state = stateFor(states, key);
        refill(state, limits, now);
        const requestDeficit = 1 - state.requests;
        const tokenDeficit = estimatedTokens - state.tokens;
        if (requestDeficit <= EPSILON && tokenDeficit <= EPSILON) {
          state.requests = Math.max(0, state.requests - 1);
          state.tokens -= estimatedTokens;
          state.pendingEstimate = estimatedTokens;
          return;
        }
        const waitRequests =
          requestDeficit > EPSILON ? Math.ceil((requestDeficit * 60_000) / limits.rpm) : 0;
        const waitTokens =
          tokenDeficit > EPSILON ? Math.ceil((tokenDeficit * 60_000) / limits.tpm) : 0;
        // Both refill while we sleep, and the longer wait covers the shorter.
        await services.sleeper.sleep(Math.max(waitRequests, waitTokens));
      }
    },
    reconcile(key, actualTokens) {
      const state = states.get(bucketKey(key));
      if (state === undefined || state.pendingEstimate === null) return;
      state.tokens += state.pendingEstimate - actualTokens;
      state.pendingEstimate = null;
    },
  };
}

/** Refills both buckets to the clock's now, capped at their capacities. */
function refill(state: BucketState, limits: MinuteLimits, now: number): void {
  const elapsedMs = Math.max(0, now - state.lastMs);
  state.requests = Math.min(1, state.requests + (limits.rpm * elapsedMs) / 60_000);
  state.tokens = Math.min(limits.tpm, state.tokens + (limits.tpm * elapsedMs) / 60_000);
  state.lastMs = now;
}

function stateFor(states: Map<string, BucketState>, key: LimiterKey): BucketState {
  const existing = states.get(bucketKey(key));
  if (existing !== undefined) return existing;
  // A key's first call is unpaced: `lastMs` is set on the first refill, so
  // no imaginary past is charged to it.
  const state: BucketState = {
    requests: 1,
    tokens: Number.POSITIVE_INFINITY,
    lastMs: 0,
    pendingEstimate: null,
  };
  states.set(bucketKey(key), state);
  return state;
}

/** One unambiguous key string: model ids contain slashes themselves. */
function bucketKey(key: LimiterKey): string {
  return JSON.stringify([key.provider, key.model]);
}

import {
  ApparatusError,
  BudgetError,
  ConfigurationError,
  DailyLimitError,
  RateLimitError,
  TransportError,
  type Services,
} from '../core/index.ts';
import { NOT_RESENT, type ModelPort, type ModelRequest, type ModelResponse, type Sampling } from '../agent/index.ts';
import { buildRequestBody, estimateRequestTokens } from './body.ts';
import { parseResponse, type ParsedResponse } from './parse.ts';
import { createLimiter, type LimiterKey, type RateLimiter } from './limiter.ts';
import { DailyLedger, defaultLedgerPath, msUntilUtcMidnight } from './ledger.ts';
import type { Budget } from './budget.ts';
import type { ProviderPreset } from './presets.ts';

/**
 * The OpenAI-compatible client (contracts sections 11 and 12): the Model port
 * one live provider answers. Everything around the one `fetch` is decided
 * policy: the pure body builder and parser do the shaping, the limiter paces,
 * the ledger counts the day, the budget gates, and every wait goes through the
 * injected sleeper.
 *
 * Retry patience is bounded, because an unattended runner must not hang
 * silently: transport failures get five attempts (backoffs 500, 1000, 2000,
 * 4000 ms), a rate-limit 429 is waited out at most five times before the
 * RateLimitError escapes. Both counters are per Model call.
 *
 * The taxonomy's Void row is `VoidResponseError`, thrown from `complete`: the
 * runner catches it, voids the Sample and replaces it. It is deliberately not
 * one of the six `FlakeDxError` classes — those map to aborts, and a Void is
 * not an abort. The key never appears in any message, ledger, listener or
 * error this file produces.
 */

/**
 * The response the port cannot turn into a decision (contracts section 12,
 * Void row): an unparseable or empty success, or one cut off by the output
 * length limit. The Sample that earned it is Void and is replaced.
 */
export class VoidResponseError extends Error {
  /** `empty-body`, `unparseable-body` or `length`. */
  readonly voidReason: string;

  constructor(voidReason: string) {
    super(`the provider's response voids the Sample (${voidReason})`);
    this.name = 'VoidResponseError';
    this.voidReason = voidReason;
  }
}

/** The profile's Groq sampling (contracts section 10), the default until the caller says otherwise. */
export const DEFAULT_SAMPLING: Sampling = {
  temperature: null,
  maxOutputTokens: 1024,
  reasoningEffort: 'low',
};

/** What the runner wires to the Tape: the waits and retries a call earned. */
export interface ProviderListeners {
  /** A 429 was waited out; the runner records a `rate_limit_wait` event. */
  onRateLimitWait?(info: { waitMs: number }): void;
  /** A transport failure was retried; the runner records a `transport_retry` event. */
  onTransportRetry?(info: { attempt: number; backoffMs: number; reason: string }): void;
  /**
   * Every response that arrived, with the provider's own headers — the day-one
   * experiment's window on what a real response carries.
   */
  onResponse?(info: { status: number; headers: Record<string, string> }): void;
}

/** Options for one provider Model. */
export interface ProviderModelOptions {
  readonly preset: ProviderPreset;
  /** Time, randomness and waiting; every wait goes through the sleeper. */
  readonly services: Services;
  /** The model id; the preset's default when omitted. */
  readonly model?: string;
  /** Sampling; the profile's when omitted. */
  readonly sampling?: Sampling;
  /** The API key; read from `process.env[preset.envVar]` when omitted. Never printed. */
  readonly apiKey?: string;
  /** The base URL; the preset's when omitted. Tests point this at a local server. */
  readonly baseUrl?: string;
  /** Where the daily ledger lives; `~/.flakedx/ledger.json` when omitted. */
  readonly ledgerPath?: string;
  /** A ledger shared across Models; opened at `ledgerPath` when omitted. */
  readonly ledger?: DailyLedger;
  /** A limiter shared across Models; a fresh one on the services when omitted. */
  readonly limiter?: RateLimiter;
  /** The Diagnosis's budget; charged one request per Model call. */
  readonly budget?: Budget;
  /** The waits and retries a call earns, for the Tape. */
  readonly listeners?: ProviderListeners;
  /** How long one HTTP attempt may take, measured on the injected clock. */
  readonly timeoutMs?: number;
  /**
   * The four waits between the five transport attempts; the default schedule
   * unless given. Injectable because a test that really waits between real
   * socket attempts would take seconds: the policy is asserted, not endured.
   */
  readonly retryBackoffMs?: readonly number[];
  /**
   * Make at most one wire attempt: a 429 or a transport failure escapes at
   * once instead of being waited out or retried. The smoke script's guarantee
   * — its one request is its whole budget — not for a Diagnosis, whose
   * bounded patience is the taxonomy's own policy.
   */
  readonly singleAttempt?: boolean;
  /**
   * Resend the provider's reasoning fields: profile a1's request shape. Off
   * by default, which is profile a2. Only `scripts/turn2-rejection.ts` sets
   * it, to keep reproducing what a1 sent; a Diagnosis never does.
   */
  readonly resendReasoning?: boolean;
}

/** How often the timeout watch looks at the injected clock. */
const POLL_MS = 20;

/** The default attempt timeout: a 20 B-class answer can legitimately take a minute. */
const DEFAULT_TIMEOUT_MS = 120_000;

/** Backoffs between the five transport attempts (contracts section 12: exponential). */
export const DEFAULT_TRANSPORT_BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000];

/** Transport attempts before a TransportError escapes. */
const MAX_TRANSPORT_ATTEMPTS = 5;

/** Rate-limit waits before a RateLimitError escapes: an unattended runner must not hang silently. */
const MAX_RATE_WAITS = 5;

/** Creates the Model port for one provider, opening the daily ledger first. */
export async function createProviderModel(options: ProviderModelOptions): Promise<ModelPort> {
  const preset = options.preset;
  const model = options.model ?? preset.defaultModel;
  const apiKey = options.apiKey ?? process.env[preset.envVar];
  if (typeof apiKey !== 'string' || apiKey === '') {
    throw new ConfigurationError(
      `no API key for ${preset.name}: pass apiKey or set ${preset.envVar}`,
    );
  }
  // A preset that cannot carry reasoning_effort must not be sent it.
  const requested: Sampling = options.sampling ?? DEFAULT_SAMPLING;
  const effectiveSampling: Sampling = preset.supportsReasoningEffort
    ? requested
    : { ...requested, reasoningEffort: null };
  const ledger =
    options.ledger ??
    (await DailyLedger.open(options.services, { path: options.ledgerPath ?? defaultLedgerPath() }));
  const limiter = options.limiter ?? createLimiter(options.services);
  const url = `${options.baseUrl ?? preset.baseUrl}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const backoffSchedule = options.retryBackoffMs ?? DEFAULT_TRANSPORT_BACKOFF_MS;
  if (backoffSchedule.length !== MAX_TRANSPORT_ATTEMPTS - 1) {
    throw new RangeError(
      `retryBackoffMs needs one wait per retry (${MAX_TRANSPORT_ATTEMPTS - 1}), ` +
        `got ${backoffSchedule.length}`,
    );
  }
  const key: LimiterKey = { provider: preset.name, model };

  return {
    meta: { provider: preset.name, model, sampling: effectiveSampling },
    async complete(request: ModelRequest): Promise<ModelResponse> {
      const budget = options.budget;
      if (budget !== undefined && budget.shouldStop()) {
        throw new BudgetError('the request budget is exhausted; no Model call was made');
      }
      // The daily wall first: a call the allowance cannot pay for is not made.
      const spentToday = await ledger.count(preset.name, model);
      if (spentToday >= preset.limits.rpd) {
        throw new DailyLimitError(
          `the daily allowance of ${preset.limits.rpd} requests for ` +
            `${preset.name}/${model} is used up (${spentToday} charged today)`,
          { waitMs: msUntilUtcMidnight(options.services.clock.now()) },
        );
      }

      const body = buildRequestBody(
        request.messages,
        request.tools,
        effectiveSampling,
        model,
        options.resendReasoning === true ? [] : NOT_RESENT,
      );
      const bodyText = JSON.stringify(body);
      const estimate = estimateRequestTokens(bodyText, effectiveSampling.maxOutputTokens);

      let transportAttempts = 0;
      let rateWaits = 0;
      for (;;) {
        await limiter.acquire(key, preset.limits, estimate);
        // The attempt is spent the moment it leaves, whatever it comes back
        // as: the ledger's count is the honest one, never the optimistic one.
        await ledger.charge(preset.name, model);
        // A wire-level failure (network, timeout) is a transport error exactly
        // like a 5xx: it enters the same retry policy, never escapes at once.
        let parsed: ParsedResponse;
        try {
          const { status, headers, bodyText: responseText } = await fetchOnce(
            options.services,
            url,
            apiKey,
            bodyText,
            timeoutMs,
          );
          options.listeners?.onResponse?.({ status, headers });
          parsed = parseResponse(status, headers, responseText);
        } catch (error) {
          if (!(error instanceof TransportError)) throw error;
          parsed = { kind: 'error', error };
        }

        if (parsed.kind === 'ok') {
          const tokens =
            parsed.response.usage.inputTokens + parsed.response.usage.outputTokens;
          limiter.reconcile(key, tokens);
          budget?.charge(1, tokens);
          return parsed.response;
        }
        // Every other outcome ends this call, and the request is still spent:
        // tokens are charged only when the provider reported usage.
        const charged = (error: Error): Error => {
          budget?.charge(1, 0);
          return error;
        };
        if (parsed.kind === 'void') {
          throw charged(new VoidResponseError(parsed.reason));
        }

        const error = parsed.error;
        if (error instanceof DailyLimitError) {
          throw charged(error);
        }
        if (error instanceof ConfigurationError || error instanceof ApparatusError) {
          throw charged(error);
        }
        if (error instanceof RateLimitError) {
          rateWaits += 1;
          if (options.singleAttempt === true || rateWaits > MAX_RATE_WAITS) {
            throw charged(error);
          }
          options.listeners?.onRateLimitWait?.({ waitMs: error.waitMs });
          await options.services.sleeper.sleep(error.waitMs);
          continue;
        }
        // TransportError: network, timeout, 408 or 5xx.
        transportAttempts += 1;
        if (options.singleAttempt === true || transportAttempts >= MAX_TRANSPORT_ATTEMPTS) {
          throw charged(error);
        }
        const backoffMs = backoffSchedule[transportAttempts - 1];
        options.listeners?.onTransportRetry?.({
          attempt: transportAttempts,
          backoffMs,
          reason: error.message,
        });
        await options.services.sleeper.sleep(backoffMs);
      }
    },
  };
}

/**
 * One attempt on the wire, timed out on the injected clock: a poll loop
 * watches the clock through the sleeper and aborts the fetch at `timeoutMs`.
 * The polls are the only real cost of an injected clock — 20 ms at a time.
 */
async function fetchOnce(
  services: Services,
  url: string,
  apiKey: string,
  bodyText: string,
  timeoutMs: number,
): Promise<{ status: number; headers: Record<string, string>; bodyText: string }> {
  const controller = new AbortController();
  const pending = fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: bodyText,
    signal: controller.signal,
  }).then(
    (value) => ({ ok: true as const, value }),
    (cause: unknown) => ({ ok: false as const, cause }),
  );
  const startedAt = services.clock.now();
  for (;;) {
    const winner = await Promise.race([pending, services.sleeper.sleep(POLL_MS).then(() => null)]);
    if (winner !== null) {
      if (winner.ok) {
        try {
          const headers = Object.fromEntries(winner.value.headers.entries());
          return {
            status: winner.value.status,
            headers,
            bodyText: await winner.value.text(),
          };
        } catch (cause) {
          throw new TransportError(`the provider hung up mid-response`, { cause });
        }
      }
      throw new TransportError('the provider could not be reached', { cause: winner.cause });
    }
    if (services.clock.now() - startedAt >= timeoutMs) {
      controller.abort();
      await pending; // resolves, not rejects: the failure is captured inside
      throw new TransportError(`the provider did not answer within ${timeoutMs} ms`);
    }
  }
}

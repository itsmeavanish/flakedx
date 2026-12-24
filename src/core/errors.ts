/**
 * The six classes of the error taxonomy (contracts section 12). Every failure
 * lands in exactly one of them.
 */
export type ErrorClass =
  | 'rate-limit'
  | 'daily-limit'
  | 'transport'
  | 'configuration'
  | 'apparatus'
  | 'budget';

/** Base of every error the taxonomy names. `class` says which row it belongs to. */
export abstract class FlakeDxError extends Error {
  abstract readonly class: ErrorClass;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** A 429 with a wait of at most 120 seconds, or the per-minute tokens used up. */
export class RateLimitError extends FlakeDxError {
  override readonly class = 'rate-limit' as const;
  /** How long the provider asked to wait, in milliseconds. */
  readonly waitMs: number;

  constructor(message: string, options: ErrorOptions & { waitMs: number }) {
    super(message, options);
    this.waitMs = options.waitMs;
  }
}

/** A 429 with no requests left today, or a wait longer than 120 seconds. */
export class DailyLimitError extends FlakeDxError {
  override readonly class = 'daily-limit' as const;
  /** How long until the allowance returns, in milliseconds, or `null` if unknown. */
  readonly waitMs: number | null;

  constructor(message: string, options: ErrorOptions & { waitMs: number | null }) {
    super(message, options);
    this.waitMs = options.waitMs;
  }
}

/** A network error, a timeout, HTTP 408 or a 5xx: worth retrying. */
export class TransportError extends FlakeDxError {
  override readonly class = 'transport' as const;
}

/** The setup cannot work: a missing key, a refused request, a Verifier that cannot start. */
export class ConfigurationError extends FlakeDxError {
  override readonly class = 'configuration' as const;
}

/** The measuring apparatus failed, not the thing being measured. */
export class ApparatusError extends FlakeDxError {
  override readonly class = 'apparatus' as const;
}

/** The request budget ran out before a Model call. */
export class BudgetError extends FlakeDxError {
  override readonly class = 'budget' as const;
}

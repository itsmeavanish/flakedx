/**
 * The per-Diagnosis request budget (contracts sections 12 and 17): one object
 * that caps requests — and optionally tokens — for the Diagnosis's whole
 * lifetime. Ticket 05's loop already checks a `shouldStop` hook before every
 * Model call; the runner wires this budget into it, and the provider client
 * charges each call it spends. A Sample stopped mid-flight is discarded, and
 * its requests stay charged: nothing here resets.
 */

/** What a budget caps. Tokens are optional; requests are not. */
export interface BudgetCap {
  readonly maxRequests: number;
  /** Capped too when set; `null` (the default) leaves tokens unbounded. */
  readonly maxTokens?: number | null;
}

/** The budget's public surface. */
export interface Budget {
  /**
   * True when the next Model call would exceed the cap — the hook the loop
   * consults before every call, so exhaustion stops *before* the call, never
   * after it.
   */
  shouldStop(): boolean;
  /**
   * Records what was spent: `requests` calls and `tokens` tokens. Charging is
   * the caller's honesty — a call that reached the wire is charged whatever
   * it came to.
   */
  charge(requests: number, tokens: number): void;
  /** What has been charged so far. */
  readonly spent: { readonly requests: number; readonly tokens: number };
  /** The caps as set; `maxTokens` is `null` when tokens are unbounded. */
  readonly cap: { readonly maxRequests: number; readonly maxTokens: number | null };
}

/** Creates a budget for one Diagnosis's lifetime. */
export function createBudget(cap: BudgetCap): Budget {
  if (!Number.isInteger(cap.maxRequests) || cap.maxRequests < 1) {
    throw new RangeError(`maxRequests must be an integer of at least 1, got ${cap.maxRequests}`);
  }
  const maxTokens = cap.maxTokens ?? null;
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    throw new RangeError(`maxTokens must be a positive integer or null, got ${cap.maxTokens}`);
  }
  let requests = 0;
  let tokens = 0;
  return {
    shouldStop: () => requests >= cap.maxRequests || (maxTokens !== null && tokens >= maxTokens),
    charge(spentRequests, spentTokens) {
      if (!Number.isInteger(spentRequests) || spentRequests < 0) {
        throw new RangeError(`requests charged must be a non-negative integer, got ${spentRequests}`);
      }
      if (!Number.isInteger(spentTokens) || spentTokens < 0) {
        throw new RangeError(`tokens charged must be a non-negative integer, got ${spentTokens}`);
      }
      requests += spentRequests;
      tokens += spentTokens;
    },
    get spent() {
      return { requests, tokens };
    },
    get cap() {
      return { maxRequests: cap.maxRequests, maxTokens };
    },
  };
}

/**
 * Provider presets (contracts section 11): the one place real provider
 * knowledge lives. The free-tier limits are what the limiter, the ledger and
 * the budget trust; the day-one experiment checks them against reality.
 */

/** Free-tier limits: requests per minute and per day, tokens per minute. */
export interface ProviderLimits {
  readonly rpm: number;
  readonly rpd: number;
  readonly tpm: number;
}

/** What one provider's preset pins (contracts section 11). */
export interface ProviderPreset {
  readonly name: string;
  readonly baseUrl: string;
  /** The environment variable the API key is read from; never printed. */
  readonly envVar: string;
  readonly defaultModel: string;
  readonly limits: ProviderLimits;
  /** Whether the provider's chat completions accept `reasoning_effort`. */
  readonly supportsReasoningEffort: boolean;
}

/** Groq's free tier, checked 2026-12-22 (spec section G) and re-verified by the day-one experiment. */
export const GROQ_PRESET: ProviderPreset = {
  name: 'groq',
  baseUrl: 'https://api.groq.com/openai/v1',
  envVar: 'GROQ_API_KEY',
  defaultModel: 'openai/gpt-oss-20b',
  limits: { rpm: 10, rpd: 100, tpm: 8000 },
  supportsReasoningEffort: true,
};

/** Every preset, under the name the command line's `--provider` takes. */
export const PRESETS: Readonly<Record<string, ProviderPreset>> = {
  groq: GROQ_PRESET,
};

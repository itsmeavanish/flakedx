import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApparatusError, createRng, createVirtualTime } from '../core/index.ts';
import { createLimiter } from './index.ts';

// The limiter keeps the request rate under the preset's per-minute limits on
// the injected clock and sleeper: a token bucket per (provider, model) key,
// estimates charged before a call and reconciled after (contracts section 11).

const limits = { rpm: 10, tpm: 8000 } as const;
const groq20b = { provider: 'groq', model: 'openai/gpt-oss-20b' } as const;
const groqOther = { provider: 'groq', model: 'other-model' } as const;

function makeLimiter() {
  const time = createVirtualTime();
  const limiter = createLimiter({ ...time, rng: createRng(1) });
  return { time, limiter };
}

test('the first call passes at once', async () => {
  const { time, limiter } = makeLimiter();
  await limiter.acquire(groq20b, limits, 1000);
  assert.deepEqual(time.sleeps, []);
});

test('the second call inside the minute waits the request spacing', async () => {
  const { time, limiter } = makeLimiter();
  await limiter.acquire(groq20b, limits, 1000);
  await limiter.acquire(groq20b, limits, 1000);
  // 60 000 ms / 10 requests per minute.
  assert.deepEqual(time.sleeps, [6000]);
  // The wait itself moved the virtual clock, so the next call is paced too.
  await limiter.acquire(groq20b, limits, 1000);
  assert.deepEqual(time.sleeps, [6000, 6000]);
});

test('idle time refills the bucket, so a call after a pause is immediate', async () => {
  const { time, limiter } = makeLimiter();
  await limiter.acquire(groq20b, limits, 1000);
  time.clock.advance(60_000);
  await limiter.acquire(groq20b, limits, 1000);
  assert.deepEqual(time.sleeps, []);
});

test('the token bucket waits for its own deficit, and the longer wait wins', async () => {
  const { time, limiter } = makeLimiter();
  await limiter.acquire(groq20b, limits, 6000);
  // 2 000 tokens left; a request wanting 6 000 must wait for 4 000 tokens,
  // which at 8 000 per minute is 30 000 ms — longer than the request spacing.
  await limiter.acquire(groq20b, limits, 6000);
  assert.deepEqual(time.sleeps, [30_000]);
});

test('reconciling replaces the estimate with the actual usage', async () => {
  const { time, limiter } = makeLimiter();
  await limiter.acquire(groq20b, limits, 6000);
  limiter.reconcile(groq20b, 2000);
  time.clock.advance(60_000); // refill both buckets; what matters is the balance
  await limiter.acquire(groq20b, limits, 8000);
  // Without the refund the balance would be 2 000 and this would have waited.
  assert.deepEqual(time.sleeps, []);
});

test('a request that could never fit the per-minute tokens aborts with guidance', async () => {
  const { limiter } = makeLimiter();
  await assert.rejects(
    limiter.acquire(groq20b, limits, 8001),
    (error: unknown) => {
      assert.ok(error instanceof ApparatusError);
      assert.equal(error.class, 'apparatus');
      assert.match(error.message, /never fit/i);
      assert.match(error.message, /8 ?000/i);
      // Guidance, not just a refusal.
      assert.match(error.message, /max_tokens|observation|smaller/i);
      return true;
    },
  );
});

test('keys are independent: another model paces separately', async () => {
  const { time, limiter } = makeLimiter();
  await limiter.acquire(groq20b, limits, 1000);
  await limiter.acquire(groqOther, limits, 1000);
  assert.deepEqual(time.sleeps, []);
});

test('a spent request bucket is refilled by the clock alone', async () => {
  const { time, limiter } = makeLimiter();
  await limiter.acquire(groq20b, limits, 1000);
  time.clock.advance(5_999);
  await limiter.acquire(groq20b, limits, 1000);
  assert.deepEqual(time.sleeps, [1]);
});

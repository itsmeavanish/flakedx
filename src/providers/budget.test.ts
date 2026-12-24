import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBudget } from './index.ts';

// The budget caps requests (and optionally tokens) per Diagnosis for its
// lifetime. Ticket 05's loop already consults `shouldStop` before every Model
// call; this object is what the runner wires into that hook, and what the
// provider client charges after each call it spent.

test('a request cap stops before the next Model call, at the boundary', async () => {
  const budget = createBudget({ maxRequests: 3 });
  assert.equal(budget.shouldStop(), false);
  budget.charge(1, 100);
  budget.charge(1, 100);
  assert.equal(budget.shouldStop(), false);
  budget.charge(1, 100);
  assert.equal(budget.shouldStop(), true);
  assert.deepEqual(budget.spent, { requests: 3, tokens: 300 });
});

test('an optional token cap stops on tokens alone', async () => {
  const budget = createBudget({ maxRequests: 100, maxTokens: 1000 });
  budget.charge(1, 400);
  budget.charge(1, 400);
  assert.equal(budget.shouldStop(), false);
  budget.charge(1, 400);
  assert.equal(budget.shouldStop(), true);
  assert.deepEqual(budget.spent, { requests: 3, tokens: 1200 });
});

test('without a token cap, tokens never stop the Diagnosis', async () => {
  const budget = createBudget({ maxRequests: 2 });
  budget.charge(1, 1_000_000);
  assert.equal(budget.shouldStop(), false);
});

test('charges after exhaustion still count: a discarded Sample stays charged', async () => {
  const budget = createBudget({ maxRequests: 1 });
  budget.charge(1, 10);
  assert.equal(budget.shouldStop(), true);
  budget.charge(1, 10);
  assert.deepEqual(budget.spent, { requests: 2, tokens: 20 });
  assert.equal(budget.shouldStop(), true);
});

test('the cap is visible to the progress printer', async () => {
  const budget = createBudget({ maxRequests: 5, maxTokens: 50 });
  assert.deepEqual(budget.cap, { maxRequests: 5, maxTokens: 50 });
  const requestsOnly = createBudget({ maxRequests: 5 });
  assert.deepEqual(requestsOnly.cap, { maxRequests: 5, maxTokens: null });
});

test('a cap that cannot bound anything is refused', async () => {
  assert.throws(() => createBudget({ maxRequests: 0 }), RangeError);
  assert.throws(() => createBudget({ maxRequests: -1 }), RangeError);
  assert.throws(() => createBudget({ maxRequests: 5, maxTokens: -1 }), RangeError);
  assert.throws(() => createBudget({ maxRequests: 5 }).charge(-1, 0), RangeError);
  assert.throws(() => createBudget({ maxRequests: 5 }).charge(1, -1), RangeError);
});

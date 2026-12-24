import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApparatusError,
  BudgetError,
  ConfigurationError,
  DailyLimitError,
  FlakeDxError,
  RateLimitError,
  TransportError,
  type ErrorClass,
} from './index.ts';

test('every error of the taxonomy carries its class', () => {
  const cases: [FlakeDxError, ErrorClass][] = [
    [new RateLimitError('slow down', { waitMs: 2000 }), 'rate-limit'],
    [new DailyLimitError('come back tomorrow', { waitMs: null }), 'daily-limit'],
    [new TransportError('socket hang up'), 'transport'],
    [new ConfigurationError('GROQ_API_KEY is not set'), 'configuration'],
    [new ApparatusError('three Voids in a row'), 'apparatus'],
    [new BudgetError('the request budget is spent'), 'budget'],
  ];
  for (const [error, expected] of cases) {
    assert.equal(error.class, expected);
    assert.ok(error instanceof FlakeDxError, `${expected} is a FlakeDxError`);
    assert.ok(error instanceof Error, `${expected} is an Error`);
  }
});

test('an error is reported under its own name with its message', () => {
  const error = new TransportError('socket hang up');
  assert.equal(error.name, 'TransportError');
  assert.equal(error.message, 'socket hang up');
  assert.equal(String(error), 'TransportError: socket hang up');
});

test('an error keeps the cause it was given', () => {
  const cause = new Error('ECONNRESET');
  assert.equal(new TransportError('socket hang up', { cause }).cause, cause);
});

test('the two limit errors carry the wait the provider asked for', () => {
  assert.equal(new RateLimitError('slow down', { waitMs: 2000 }).waitMs, 2000);
  assert.equal(new DailyLimitError('come back tomorrow', { waitMs: null }).waitMs, null);
  assert.equal(
    new DailyLimitError('come back tomorrow', { waitMs: 86_400_000 }).waitMs,
    86_400_000,
  );
});

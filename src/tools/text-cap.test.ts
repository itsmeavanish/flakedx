import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capChildOutput, capForModel } from './index.ts';

test('text within the Model cap passes through unchanged', () => {
  const short = 'hello workspace';
  assert.equal(capForModel(short), short);

  const atBoundary = 'x'.repeat(4000);
  assert.equal(capForModel(atBoundary), atBoundary);
});

test('text past the Model cap keeps the first 3000 and the last 1000 characters', () => {
  const text = `${'a'.repeat(3000)}MIDDLE${'b'.repeat(1000)}`;
  const capped = capForModel(text);

  assert.ok(capped.startsWith('a'.repeat(3000)));
  assert.ok(capped.endsWith('b'.repeat(1000)));
  assert.ok(capped.includes('[truncated 6 characters]'));
  // 3000 head + the truncation line + 1000 tail, and nothing else.
  assert.equal(capped, `${'a'.repeat(3000)}\n[truncated 6 characters]\n${'b'.repeat(1000)}`);
});

test('the Model cap drops exactly the characters beyond 4000', () => {
  for (const extra of [1, 2, 57, 5000]) {
    // The head is the first 3000 characters, the tail the last 1000, so every
    // `y` and nothing else is dropped, whatever `extra` is.
    const text = `H${'x'.repeat(2999)}${'y'.repeat(extra)}T${'z'.repeat(999)}`;
    const capped = capForModel(text);
    const expected = `H${'x'.repeat(2999)}\n[truncated ${extra} characters]\nT${'z'.repeat(999)}`;
    assert.equal(capped, expected, `extra ${extra}`);
  }
});

test('child output within its cap passes through unchanged', () => {
  const atBoundary = `${'a'.repeat(12000)}${'b'.repeat(4000)}`;
  assert.equal(capChildOutput(atBoundary), atBoundary);
});

test('child output past its cap keeps the first 12000 and the last 4000 characters', () => {
  const text = `${'a'.repeat(12000)}DROP${'b'.repeat(4000)}`;
  const capped = capChildOutput(text);

  assert.equal(capped, `${'a'.repeat(12000)}\n[truncated 4 characters]\n${'b'.repeat(4000)}`);
});

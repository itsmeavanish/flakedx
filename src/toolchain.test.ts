import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';

// Proves that fast-check loads under Node's test runner; later tickets lean on it.
test('fast-check is installed: integer addition commutes', () => {
  assert.ok(
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (a, b) => a + b === b + a),
    ),
  );
});

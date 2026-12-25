import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { questionKey, requestKey } from './index.ts';

// The Probe's identities (CONTEXT.md): a Question key is which Tool was
// asked, with what arguments; a Request key is the Question key together with
// the workspace state it was asked in. Both are pinned by property, in both
// directions the ticket demands.

/** Arbitrary tool-argument objects: any JSON object, keys in any order. */
const argsArbitrary = fc.dictionary(fc.string({ minLength: 1 }), fc.jsonValue());

/** An arbitrary pre-state digest. */
const digestArbitrary = fc.stringMatching(/^[0-9a-f]{1,64}$/);

test('the same question in the same state is the same Request key', () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1 }), argsArbitrary, digestArbitrary, (tool, args, digest) => {
      // The same arguments with their keys inserted in the opposite order are
      // the same question: the Question key is over the canonical arguments.
      const reordered = Object.fromEntries(Object.entries(args).reverse());
      assert.equal(questionKey(tool, reordered), questionKey(tool, args));
      assert.equal(requestKey(tool, reordered, digest), requestKey(tool, args, digest));
    }),
    { numRuns: 300 },
  );
});

test('the same question asked in a different state is a different Request key', () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1 }), argsArbitrary, digestArbitrary, (tool, args, digest) => {
      // '0' + digest is never equal to digest (it is one character longer),
      // and the Question key alone cannot tell the two states apart — that is
      // why the Request key carries the state.
      const other = `0${digest}`;
      assert.notEqual(requestKey(tool, args, other), requestKey(tool, args, digest));
    }),
    { numRuns: 300 },
  );
});

test('a different question is a different key, whatever the state', () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1 }), argsArbitrary, digestArbitrary, (tool, args, digest) => {
      assert.notEqual(questionKey(`${tool}x`, args), questionKey(tool, args));
      assert.notEqual(requestKey(`${tool}x`, args, digest), requestKey(tool, args, digest));
    }),
    { numRuns: 300 },
  );
});

test('keys are lowercase sha256 hex', () => {
  for (const key of [questionKey('build_report', {}), requestKey('build_report', {}, 'a'.repeat(64))]) {
    assert.match(key, /^[0-9a-f]{64}$/);
  }
});

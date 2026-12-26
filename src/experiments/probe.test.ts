import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { classifyKey, questionKey, requestKey, type PooledAnswer } from './index.ts';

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

// ---- classification (a pure function over the pooled answers) --------------

/** One pooled answer, built small for the test. */
function answer(text: string, stateDigest: string, isError: boolean): PooledAnswer {
  return { text, stateDigest, isError };
}

test('a key probed once with the same answer everywhere is stable', () => {
  const recorded = [answer('exit code 0', 'digest-a', false)];
  const live = [answer('exit code 0', 'digest-a', false), answer('exit code 0', 'digest-a', false)];
  assert.equal(classifyKey(recorded, live, []), 'stable');
});

test('an all-error key whose answers agree is stable too', () => {
  const recorded = [answer('exit code 1', 'digest-a', true)];
  const live = [answer('exit code 1', 'digest-a', true)];
  assert.equal(classifyKey(recorded, live, []), 'stable');
});

test('a pooled mix of errors and successes is intermittent, whatever the texts', () => {
  const recorded = [answer('exit code 1', 'digest-a', true)];
  const live = [
    answer('exit code 0', 'digest-a', false),
    answer('exit code 0', 'digest-a', false),
  ];
  // The texts also differ materially here; the error/success mix decides.
  assert.equal(classifyKey(recorded, live, []), 'intermittent');
});

test('an error recorded on any Tape makes the key intermittent even when every live answer succeeds', () => {
  const recorded = [
    answer('exit code 0', 'digest-a', false),
    answer('build failed: timeout', 'digest-a', true),
  ];
  const live = Array.from({ length: 20 }, () => answer('exit code 0', 'digest-a', false));
  assert.equal(classifyKey(recorded, live, []), 'intermittent');
});

test('canonical differences are semantic', () => {
  const recorded = [answer('report ready', 'digest-a', false)];
  const live = [answer('report missing', 'digest-a', false)];
  assert.equal(classifyKey(recorded, live, []), 'semantic');
});

test('answers that differ only by a numeric id, a bare date or a case are material too: the canonical form\u2019s known gaps', () => {
  // What a tool prints can carry a number, a date or a case the masks do not
  // fold, and a Task author cannot mask them in free text (`volatileFields`
  // mask JSON only). The class is right by contracts section 15; the report
  // says what "material" rests on (independent review, finding 11).
  const gaps: readonly (readonly [string, string])[] = [
    ['request 48213376 accepted: 3 rows written', 'request 91750421 accepted: 3 rows written'],
    ['snapshot of 2026-12-25 is ready', 'snapshot of 2026-12-26 is ready'],
    ['Build OK', 'build ok'],
  ];
  for (const [one, other] of gaps) {
    assert.equal(classifyKey([answer(one, 'digest-a', false)], [answer(other, 'digest-a', false)], []), 'semantic', `${one} against ${other}`);
  }
});

test('differing post-state digests are material even when the canonical text is equal', () => {
  // The tool did something different to the workspace: that is a semantic
  // difference, not a cosmetic one (the ticket's CAREFUL rule).
  const recorded = [answer('exit code 0', 'digest-a', false)];
  const live = [answer('exit code 0', 'digest-b', false)];
  assert.equal(classifyKey(recorded, live, []), 'semantic');
});

test('a difference that vanishes in canonical form is cosmetic', () => {
  const recorded = [answer('built at 2026-12-25T10:00:00Z', 'digest-a', false)];
  const live = [answer('built at 2026-12-25T10:00:01Z', 'digest-a', false)];
  assert.equal(classifyKey(recorded, live, []), 'cosmetic');
});

test('a declared volatile field makes differing answers cosmetic', () => {
  const recorded = [answer('{"elapsedMs":342}', 'digest-a', false)];
  const live = [answer('{"elapsedMs":351}', 'digest-a', false)];
  assert.equal(classifyKey(recorded, live, ['elapsedMs']), 'cosmetic');
  // Without the declaration the numbers differ materially.
  assert.equal(classifyKey(recorded, live, []), 'semantic');
});

test('a key with no live answers is unprobed, whatever the Tapes said', () => {
  const recorded = [
    answer('report ready', 'digest-a', false),
    answer('report missing', 'digest-b', true),
  ];
  assert.equal(classifyKey(recorded, [], []), 'unprobed');
});

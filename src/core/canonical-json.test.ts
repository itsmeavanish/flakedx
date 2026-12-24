import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApparatusError, canonicalJson } from './index.ts';

test('canonicalJson sorts keys', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});

test('canonicalJson sorts keys at every depth and keeps array order', () => {
  assert.equal(
    canonicalJson({ z: [3, { y: 1, x: 2 }], a: null }),
    '{"a":null,"z":[3,{"x":2,"y":1}]}',
  );
});

test('canonicalJson orders keys by UTF-8 bytes, not by UTF-16 code units', () => {
  // UTF-8: U+E000 is EE 80 80, U+FFFD is EF BF BD, U+1F600 is F0 9F 98 80.
  // In UTF-16 the emoji starts with a surrogate, D83D, which sorts before both.
  assert.equal(
    canonicalJson({ '\u{1F600}': 1, '\uFFFD': 2, '\uE000': 3 }),
    '{"\uE000":3,"\uFFFD":2,"\u{1F600}":1}',
  );
});

test("canonicalJson's key order is the order of the keys' UTF-8 bytes", () => {
  const keys = ['', 'z', 'Z', '0', '~', '\u007f', 'é', '€', '\uE000', '\uFFFD', '\u{10000}', '\u{1F600}', '\u{10FFFF}'];
  // The oracle is the standard library's own UTF-8 encoder.
  const byBytes = [...keys].sort((x, y) => Buffer.compare(Buffer.from(x, 'utf8'), Buffer.from(y, 'utf8')));
  const shuffled = Object.fromEntries([...keys].reverse().map((key) => [key, 0]));
  // Read the order from the text itself: a JavaScript object moves integer-like
  // keys such as "0" to the front, which would hide the order being tested.
  const order = [...canonicalJson(shuffled).matchAll(/"((?:[^"\\]|\\.)*)":/g)].map(
    (match) => JSON.parse(`"${match[1]}"`),
  );
  assert.deepEqual(order, byBytes);
});

test('canonicalJson emits no whitespace and keeps the whitespace inside strings', () => {
  assert.equal(
    canonicalJson({ text: 'a  b\n"c"\t\u0001', flag: true, none: null }),
    '{"flag":true,"none":null,"text":"a  b\\n\\"c\\"\\t\\u0001"}',
  );
});

test('canonicalJson gives the same text whatever order the keys were written in', () => {
  const first = canonicalJson({ outer: { b: [1, { d: 4, c: 3 }], a: 2 } });
  const second = canonicalJson({ outer: { a: 2, b: [1, { c: 3, d: 4 }] } });
  assert.equal(first, '{"outer":{"a":2,"b":[1,{"c":3,"d":4}]}}');
  assert.equal(first, second);
});

test('canonicalJson keeps lone surrogates in a fixed order', () => {
  assert.equal(
    canonicalJson({ '\uD81F': 2, '\uD800': 1, '\uDC00': 3 }),
    '{"\\ud800":1,"\\ud81f":2,"\\udc00":3}',
  );
});

test('canonicalJson writes primitives as JSON does', () => {
  assert.equal(canonicalJson(null), 'null');
  assert.equal(canonicalJson(true), 'true');
  assert.equal(canonicalJson('x'), '"x"');
  assert.equal(canonicalJson(-0.5), '-0.5');
  assert.equal(canonicalJson(1e21), '1e+21');
  assert.equal(canonicalJson([]), '[]');
  assert.equal(canonicalJson({}), '{}');
});

test('canonicalJson rejects a non-finite number and names its path', () => {
  assert.throws(
    () => canonicalJson({ stage0: { rate: Number.NaN } }),
    (error: unknown) =>
      error instanceof ApparatusError &&
      error.class === 'apparatus' &&
      error.message.includes('$.stage0.rate'),
  );
  assert.throws(
    () => canonicalJson({ a: [1, Number.POSITIVE_INFINITY] }),
    (error: unknown) =>
      error instanceof ApparatusError && error.message.includes('$.a[1]'),
  );
  assert.throws(
    () => canonicalJson(-Number.POSITIVE_INFINITY),
    (error: unknown) => error instanceof ApparatusError && error.message.includes('$'),
  );
});

test('canonicalJson rejects a value that is not JSON at all', () => {
  assert.throws(
    () => canonicalJson({ count: undefined as unknown as number }),
    (error: unknown) =>
      error instanceof ApparatusError && error.message.includes('$.count'),
  );
  assert.throws(
    () => canonicalJson({ big: 1n as unknown as number }),
    ApparatusError,
  );
  assert.throws(() => canonicalJson([undefined as unknown as null]), ApparatusError);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, sha256Hex } from './index.ts';

// Expected values come from coreutils' sha256sum, not from Node.
test('sha256Hex hashes text as UTF-8', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    sha256Hex('The quick brown fox jumps over the lazy dog'),
    'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592',
  );
  assert.equal(sha256Hex('ä'), '33e6d73fee82904c8d7afb78de1154d1e8dc2a0edb08120e63df5b9385c2d9cc');
  assert.equal(sha256Hex('Grüße 😀'), '3436cf1c2f912923eb6c58432bc973f1e3bf57852f000822b53954e45e6c5be4');
});

test('sha256Hex hashes bytes exactly as they are', () => {
  assert.equal(sha256Hex(new Uint8Array([0x00, 0xff])), '06eb7d6a69ee19e5fbdf749018d3d2abfa04bcbd1365db312eb86dc7169389b8');
  assert.equal(sha256Hex(new Uint8Array(3)), '709e80c88487a2411e1ee4dfb9f22a861492d20c4765150c0c794abd70f8147c');
  assert.equal(
    sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('the hash of canonical JSON does not depend on the order keys were written in', () => {
  assert.equal(
    sha256Hex(canonicalJson({ b: [1, 2], a: 'x' })),
    sha256Hex(canonicalJson({ a: 'x', b: [1, 2] })),
  );
});

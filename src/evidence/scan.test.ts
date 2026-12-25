import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanText } from './scan.ts';

// The scanner is pure: (text, known secrets by name) → findings. It never
// prints a secret: a finding says what matched and where, never the value.

const KNOWN = new Map([['GROQ_API_KEY', 'gsk_knownValue0123456789abcdef']]);

test('a known secret is found wherever its value appears, named by its variable, never printed', () => {
  const text = ['first line', 'authorization: gsk_knownValue0123456789abcdef', 'clean', 'again gsk_knownValue0123456789abcdef'];
  const findings = scanText(text.join('\n'), KNOWN);
  assert.deepEqual(
    findings.map((one) => [one.kind, one.line, one.what]),
    [
      ['secret', 2, 'the value of GROQ_API_KEY'],
      ['secret', 4, 'the value of GROQ_API_KEY'],
    ],
  );
  for (const one of findings) assert.equal(JSON.stringify(one).includes('knownValue'), false);
});

test('provider key shapes are found without knowing the value', () => {
  const text = [
    'groq gsk_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234 end',
    'openai sk-proj_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 end',
    'google AIzaABCDEFGHIJKLMNOPQRSTUVWXYZ0123456 end',
    'github ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345 end',
    'slack xoxb-123456789012-ABCDEFGH end',
    'header Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 end',
    'pem -----BEGIN RSA PRIVATE KEY-----',
  ].join('\n');
  const kinds = scanText(text, new Map()).map((one) => [one.line, one.what]);
  assert.deepEqual(kinds, [
    [1, 'a Groq key (gsk_…)'],
    [2, 'an OpenAI-style key (sk-…)'],
    [3, 'a Google API key (AIza…)'],
    [4, 'a GitHub token'],
    [5, 'a Slack token'],
    [6, 'a bearer token'],
    [7, 'a private key block'],
  ]);
});

test('an organisation identifier is flagged as an identifier, not a secret', () => {
  const text = 'in organization `org_01k4aa676gfxbr7jv7s527zgj5` service tier';
  const findings = scanText(text, new Map());
  assert.equal(findings.length, 1);
  assert.equal(findings[0]!.kind, 'identifier');
  assert.equal(findings[0]!.what, 'an organisation identifier (org_…)');
});

test('ordinary text, redactions, short look-alikes and tool output are not findings', () => {
  const clean = [
    'The Verifier is stable: every Run\'s verdict reproduced.',
    'content: "[redacted]"',
    'sk-short gsk_ AIzaX org_ Bearer ',
    'usage: {"prompt_tokens": 120}',
    'path: tasks/flaky-verifier-a/workspace/verify.mjs',
  ].join('\n');
  assert.deepEqual(scanText(clean, KNOWN), []);
});

test('a known secret shorter than eight characters is not searched for', () => {
  // A two-character value would match half the repository.
  assert.deepEqual(scanText('ab cd ab', new Map([['TINY', 'ab']])), []);
});

test('several findings on one line are each reported', () => {
  const findings = scanText('gsk_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234 and gsk_ZZZZZZZZZZZZZZZZZZZZZZZZ', new Map());
  assert.deepEqual(
    findings.map((one) => one.line),
    [1, 1],
  );
});

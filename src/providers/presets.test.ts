import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GROQ_PRESET, PRESETS } from './index.ts';

// The preset is the one piece of provider knowledge the whole module trusts;
// contracts section 11 pins it, and the day-one experiment checks it.

test('the Groq preset matches contracts section 11', () => {
  assert.deepEqual(GROQ_PRESET, {
    name: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    envVar: 'GROQ_API_KEY',
    defaultModel: 'openai/gpt-oss-20b',
    limits: { rpm: 10, rpd: 100, tpm: 8000 },
    supportsReasoningEffort: true,
  });
});

test('presets are registered under their name', () => {
  assert.equal(PRESETS['groq'], GROQ_PRESET);
  assert.equal(PRESETS['gemini'], undefined);
});

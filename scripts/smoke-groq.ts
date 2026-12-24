/**
 * The opt-in Groq smoke script: exactly ONE real request, made only when a
 * human runs `npm run smoke:groq`. The test suite never gets here. It loads
 * the API key from the repository's `.env` itself, prints the reply's text,
 * usage and stop reason, and what rate-limit headers the real response
 * carried — never the key. Exit codes: 0 a usable decision, 1 the response
 * voided the request, 2 the provider refused us.
 *
 * The process ends by draining the loop, not by `process.exit()`: on Windows
 * an explicit exit races libuv's closing of the keep-alive socket and can
 * trip a uv assertion after everything already succeeded.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { systemServices } from '../src/core/index.ts';
import { createProviderModel, GROQ_PRESET, VoidResponseError } from '../src/providers/index.ts';

/** Parses a .env file's KEY=VALUE lines; quoted values lose their quotes. */
async function loadDotEnv(filePath: string): Promise<Map<string, string>> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    return new Map(); // no .env: the caller reports the missing key
  }
  const values = new Map<string, string>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const equals = trimmed.indexOf('=');
    if (equals === -1) continue;
    const key = trimmed.slice(0, equals).trim();
    let value = trimmed.slice(equals + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

const envPath = fileURLToPath(new URL('../.env', import.meta.url));
const env = await loadDotEnv(envPath);
const apiKey = env.get(GROQ_PRESET.envVar) ?? '';
if (apiKey === '') {
  console.error(`no ${GROQ_PRESET.envVar} found in ${envPath}; the smoke script cannot run`);
  // No socket exists yet, so an explicit exit is safe here.
  process.exit(2);
}

const rateHeaders: string[] = [];
const model = await createProviderModel({
  preset: GROQ_PRESET,
  // The one place the system clock, a real timer and a crypto source are read.
  services: systemServices(),
  apiKey,
  // One real request is this script's whole budget: no 429 wait, no retry.
  singleAttempt: true,
  listeners: {
    onResponse: ({ status, headers }) => {
      for (const [name, value] of Object.entries(headers)) {
        if (/x-ratelimit|retry-after/i.test(name)) rateHeaders.push(`${name}: ${value}`);
      }
      void status;
    },
  },
});

try {
  const response = await model.complete({
    messages: [
      { role: 'system', content: 'You are being smoke-tested.' },
      { role: 'user', content: 'Reply with the single word: ok' },
    ],
    tools: [
      {
        name: 'check_clock',
        description: 'Report the current time. Do not call this.',
        parameters: { type: 'object', properties: {} },
      },
    ],
  });
  console.log(`provider: ${model.meta.provider}  model: ${model.meta.model}`);
  console.log(`text: ${JSON.stringify(response.decision.text)}`);
  console.log(`usage: ${JSON.stringify(response.usage)}`);
  console.log(`stopReason: ${response.stopReason}`);
  console.log('rate-limit headers on the response:');
  console.log(rateHeaders.length === 0 ? '  (none visible)' : rateHeaders.map((h) => `  ${h}`).join('\n'));
  process.exitCode = 0;
} catch (error) {
  if (error instanceof VoidResponseError) {
    console.error(`the response voided the request: ${error.voidReason}`);
    process.exitCode = 1;
  } else {
    const message = error instanceof Error ? `${error.constructor.name}: ${error.message}` : String(error);
    console.error(message);
    process.exitCode = 2;
  }
}

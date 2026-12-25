import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApparatusError,
  ConfigurationError,
  DailyLimitError,
  RateLimitError,
  TransportError,
} from '../core/index.ts';
import type { ModelResponse } from '../agent/index.ts';
import { parseResponse } from './index.ts';

// The parser is pure: (HTTP status, headers, body) → a ModelResponse, a Void
// reason, or one typed error per row of contracts section 12. Every row of the
// taxonomy is a literal here; the local-server tests in client.test.ts prove
// the client wires them the way the handling column says.

const message = {
  role: 'assistant',
  content: 'checking',
  reasoning: 'internal thoughts',
  tool_calls: [
    { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } },
  ],
};

const groqBody = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    id: 'chatcmpl-x',
    object: 'chat.completion',
    choices: [{ index: 0, message, finish_reason: 'tool_calls' }],
    usage: { queue_time: 0.1, prompt_tokens: 120, prompt_time: 0.01, completion_tokens: 30, total_tokens: 150 },
    ...over,
  });

test('a 200 with tool calls is a usable decision carrying the provider message verbatim', () => {
  const parsed = parseResponse(200, {}, groqBody());
  assert.equal(parsed.kind, 'ok');
  if (parsed.kind !== 'ok') return;
  const response: ModelResponse = parsed.response;
  assert.deepEqual(response.decision, {
    text: 'checking',
    actions: [{ id: 'c1', name: 'read_file', args: { path: 'a.txt' } }],
    malformed: null,
  });
  assert.deepEqual(response.raw, message);
  assert.deepEqual(response.usage, { inputTokens: 120, outputTokens: 30 });
  assert.equal(response.stopReason, 'tool_calls');
});

test('a 200 whose message omits content entirely (Groq gpt-oss tool calls) is a usable decision', () => {
  // Real body observed live on 2026-12-25: gpt-oss-20b answers a tool call
  // with no `content` key at all (OpenAI always sends null) and a `reasoning`
  // field. A missing content is null; the missing key must not void the Sample.
  const body = JSON.stringify({
    id: 'chatcmpl-94692296',
    object: 'chat.completion',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          reasoning: 'User wants to create note.txt.',
          tool_calls: [
            {
              id: 'fc_94f98019',
              type: 'function',
              function: { name: 'write_file', arguments: '{"content":"hello","path":"note.txt"}' },
            },
          ],
        },
        logprobs: null,
        finish_reason: 'tool_calls',
      },
    ],
    usage: {
      queue_time: 0.047,
      prompt_tokens: 149,
      prompt_time: 0.007,
      completion_tokens: 49,
      total_tokens: 198,
      completion_tokens_details: { reasoning_tokens: 21 },
    },
    system_fingerprint: 'fp_c5a89987dc',
    x_groq: { id: 'req_01mamsap5yeafbzfb55yerzhpy', seed: 517367372 },
    service_tier: 'on_demand',
  });
  const parsed = parseResponse(200, {}, body);
  assert.equal(parsed.kind, 'ok');
  if (parsed.kind !== 'ok') return;
  assert.deepEqual(parsed.response.decision, {
    text: null,
    actions: [{ id: 'fc_94f98019', name: 'write_file', args: { content: 'hello', path: 'note.txt' } }],
    malformed: null,
  });
  assert.deepEqual(parsed.response.usage, { inputTokens: 149, outputTokens: 49 });
  assert.equal(parsed.response.stopReason, 'tool_calls');
});

test('a 200 with plain text and finish_reason stop maps to a final answer', () => {
  const body = JSON.stringify({
    choices: [
      { index: 0, message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  const parsed = parseResponse(200, {}, body);
  assert.equal(parsed.kind, 'ok');
  if (parsed.kind !== 'ok') return;
  assert.deepEqual(parsed.response.decision, { text: 'done', actions: [], malformed: null });
  assert.equal(parsed.response.stopReason, 'end');
});

test('a 200 cut off by the output length limit is the Void class', () => {
  const body = JSON.stringify({
    choices: [
      { index: 0, message: { role: 'assistant', content: 'half an ans' }, finish_reason: 'length' },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  assert.deepEqual(parseResponse(200, {}, body), { kind: 'void', reason: 'length' });
});

test('an empty or unparseable success body is the Void class', () => {
  assert.deepEqual(parseResponse(200, {}, ''), { kind: 'void', reason: 'empty-body' });
  assert.deepEqual(parseResponse(200, {}, 'not json at all'), {
    kind: 'void',
    reason: 'unparseable-body',
  });
  assert.deepEqual(parseResponse(200, {}, JSON.stringify({ choices: [] })), {
    kind: 'void',
    reason: 'unparseable-body',
  });
  // A message without usage cannot be charged to the budget; the Sample is
  // Void rather than silently free.
  const noUsage = JSON.stringify({
    choices: [{ index: 0, message: { role: 'assistant', content: 'x' }, finish_reason: 'stop' }],
  });
  assert.deepEqual(parseResponse(200, {}, noUsage), {
    kind: 'void',
    reason: 'unparseable-body',
  });
});

test('tool call arguments that do not parse arrive as an empty object for the loop to refuse', () => {
  const body = JSON.stringify({
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'read_file', arguments: 'garbage{' } },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  const parsed = parseResponse(200, {}, body);
  assert.equal(parsed.kind, 'ok');
  if (parsed.kind !== 'ok') return;
  assert.deepEqual(parsed.response.decision.actions, [
    { id: 'c1', name: 'read_file', args: {} },
  ]);
});

test('an unknown finish reason is recorded as unknown, not refused', () => {
  const body = JSON.stringify({
    choices: [
      { index: 0, message: { role: 'assistant', content: 'x' }, finish_reason: 'whatever' },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  });
  const parsed = parseResponse(200, {}, body);
  assert.equal(parsed.kind, 'ok');
  if (parsed.kind !== 'ok') return;
  assert.equal(parsed.response.stopReason, 'unknown');
});

test('a 429 with a short retry-after is a rate-limit error carrying the wait', () => {
  const parsed = parseResponse(429, { 'retry-after': '2' }, groqBody());
  assert.equal(parsed.kind, 'error');
  if (parsed.kind !== 'error') return;
  assert.ok(parsed.error instanceof RateLimitError);
  assert.equal(parsed.error.class, 'rate-limit');
  assert.equal(parsed.error.waitMs, 2000);
  // The header name's case is the provider's choice, not ours.
  const mixed = parseResponse(429, { 'Retry-After': '2.5' }, groqBody());
  assert.equal(mixed.kind, 'error');
  if (mixed.kind === 'error') assert.equal((mixed.error as RateLimitError).waitMs, 2500);
});

test('a 429 whose body names the wait is read from the message', () => {
  const body = JSON.stringify({
    error: {
      message:
        'Rate limit reached for model openai/gpt-oss-20b on tokens per minute (TPM): Limit 8000. Please try again in 12s.',
      type: 'rate_limit_exceeded',
    },
  });
  const parsed = parseResponse(429, {}, body);
  assert.equal(parsed.kind, 'error');
  if (parsed.kind !== 'error') return;
  assert.ok(parsed.error instanceof RateLimitError);
  assert.equal(parsed.error.waitMs, 12000);
});

test('a 429 with no wait hint at all waits the recorded default of one minute', () => {
  const parsed = parseResponse(429, {}, JSON.stringify({ error: { message: 'slow down' } }));
  assert.equal(parsed.kind, 'error');
  if (parsed.kind !== 'error') return;
  assert.ok(parsed.error instanceof RateLimitError);
  assert.equal(parsed.error.waitMs, 60000);
});

test('a 429 naming a per-day limit is a daily-limit error', () => {
  const body = JSON.stringify({
    error: {
      message:
        'Rate limit reached for model openai/gpt-oss-20b on requests per day (RPD): Limit 100, Used 100.',
      type: 'rate_limit_exceeded',
    },
  });
  const parsed = parseResponse(429, {}, body);
  assert.equal(parsed.kind, 'error');
  if (parsed.kind !== 'error') return;
  assert.ok(parsed.error instanceof DailyLimitError);
  assert.equal(parsed.error.class, 'daily-limit');
  assert.equal(parsed.error.waitMs, null);
});

test('a 429 asking to wait over 120 seconds is a daily-limit error', () => {
  const parsed = parseResponse(429, { 'retry-after': '121' }, groqBody());
  assert.equal(parsed.kind, 'error');
  if (parsed.kind !== 'error') return;
  assert.ok(parsed.error instanceof DailyLimitError);
  assert.equal(parsed.error.waitMs, 121000);
  // Exactly 120 seconds is still the rate-limit row: "at most 120 seconds".
  const boundary = parseResponse(429, { 'retry-after': '120' }, groqBody());
  assert.equal(boundary.kind, 'error');
  if (boundary.kind === 'error') {
    assert.ok(boundary.error instanceof RateLimitError);
    assert.equal(boundary.error.waitMs, 120000);
  }
});

test('401 and 403 are configuration errors: the key was refused', () => {
  for (const status of [401, 403]) {
    const parsed = parseResponse(status, {}, JSON.stringify({ error: { message: 'Invalid API Key' } }));
    assert.equal(parsed.kind, 'error');
    if (parsed.kind !== 'error') continue;
    assert.ok(parsed.error instanceof ConfigurationError);
    assert.equal(parsed.error.class, 'configuration');
    assert.match(parsed.error.message, /40[13]/);
  }
});

test('404 is a configuration error with the body printed; 400, 413 and 422 are apparatus errors with the body printed', () => {
  const notFound = parseResponse(404, {}, JSON.stringify({ error: { message: 'no such model' } }));
  assert.equal(notFound.kind, 'error');
  if (notFound.kind === 'error') {
    assert.ok(notFound.error instanceof ConfigurationError);
    assert.match(notFound.error.message, /no such model/);
  }
  for (const status of [400, 413, 422]) {
    const parsed = parseResponse(status, {}, JSON.stringify({ error: { message: `body for ${status}` } }));
    assert.equal(parsed.kind, 'error');
    if (parsed.kind !== 'error') continue;
    assert.ok(parsed.error instanceof ApparatusError);
    assert.equal(parsed.error.class, 'apparatus');
    assert.match(parsed.error.message, new RegExp(`body for ${status}`));
  }
});

/**
 * The body Groq returned live on 2026-12-25 to a well-formed request whose
 * history held one tool call: gpt-oss-20b generated a tool name carrying a
 * harmony channel marker, and the provider refused the generation instead of
 * returning it. Kept as the exact wire text, escapes included.
 */
const GROQ_TOOL_USE_FAILED = String.raw`{"error":{"message":"Tool call validation failed: tool call validation failed: attempted to call tool 'read_file\u003c|channel|\u003ecommentary' which was not in request.tools","type":"invalid_request_error","code":"tool_use_failed","failed_generation":"{\"name\": \"read_file\u003c|channel|\u003ecommentary\", \"arguments\": {\"path\":\"cart.txt\"}}"}}`;

test("a 400 that refuses the Model's own generation is a malformed decision, not an apparatus error", () => {
  // The request was well formed and the provider processed it; what failed
  // validation is what the Model generated. That is the taxonomy's
  // malformed-decision row, so the Step counts instead of the Diagnosis
  // stopping — an agent on this stack really does fail this way.
  const parsed = parseResponse(400, {}, GROQ_TOOL_USE_FAILED);
  assert.equal(parsed.kind, 'ok');
  if (parsed.kind !== 'ok') return;
  const { decision, usage, stopReason } = parsed.response;
  assert.deepEqual(decision.actions, []);
  assert.equal(decision.text, null);
  assert.ok(decision.malformed !== null);
  assert.equal(decision.malformed.reason, 'provider-rejected');
  // The Model is told what it attempted, so it can do it properly.
  assert.match(decision.malformed.detail, /attempted to call tool 'read_file<\|channel\|>commentary'/);
  assert.match(decision.malformed.detail, /"path":"cart.txt"/);
  // A refused generation reports no usage; the request itself is still spent.
  assert.deepEqual(usage, { inputTokens: 0, outputTokens: 0 });
  assert.equal(stopReason, 'unknown');
  // The provider's body is the evidence, kept as text: it is not an assistant
  // message, so it can never be resent as one.
  assert.equal(parsed.response.raw, GROQ_TOOL_USE_FAILED);
});

test('a 400 tool_use_failed whose rejected generation cannot be read is still an apparatus error', () => {
  for (const body of [
    JSON.stringify({ error: { message: 'tool call validation failed', code: 'tool_use_failed' } }),
    JSON.stringify({
      error: { message: 'tool call validation failed', code: 'tool_use_failed', failed_generation: 'not json' },
    }),
    JSON.stringify({
      error: { message: 'tool call validation failed', code: 'tool_use_failed', failed_generation: '[1, 2]' },
    }),
  ]) {
    const parsed = parseResponse(400, {}, body);
    assert.equal(parsed.kind, 'error');
    if (parsed.kind !== 'error') continue;
    assert.ok(parsed.error instanceof ApparatusError);
    assert.match(parsed.error.message, /tool call validation failed/);
  }
});

test('408 and 5xx are transport errors, worth retrying', () => {
  for (const status of [408, 500, 503]) {
    const parsed = parseResponse(status, {}, 'oops');
    assert.equal(parsed.kind, 'error');
    if (parsed.kind !== 'error') continue;
    assert.ok(parsed.error instanceof TransportError);
    assert.equal(parsed.error.class, 'transport');
  }
});

test('a status the taxonomy does not name is an apparatus error, never a guess', () => {
  const parsed = parseResponse(418, {}, "I'm a teapot");
  assert.equal(parsed.kind, 'error');
  if (parsed.kind !== 'error') return;
  assert.ok(parsed.error instanceof ApparatusError);
  assert.match(parsed.error.message, /418/);
});

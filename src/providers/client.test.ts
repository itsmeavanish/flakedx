import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ApparatusError,
  BudgetError,
  ConfigurationError,
  createRng,
  createVirtualTime,
  DailyLimitError,
  RateLimitError,
  TransportError,
  type Services,
} from '../core/index.ts';
import type { Message, ModelRequest } from '../agent/index.ts';
import {
  createBudget,
  createProviderModel,
  DailyLedger,
  DEFAULT_TRANSPORT_BACKOFF_MS,
  GROQ_PRESET,
  VoidResponseError,
  type ProviderListeners,
  type ProviderPreset,
} from './index.ts';

// The client wires preset, body builder, parser, limiter, ledger and budget
// into the Model port, against a local HTTP server built on node:http — every
// row of the error taxonomy is exercised here over a real socket. No test
// touches a real provider.
//
// The socket is real but the clock is not, so these tests use ticket 03's
// hybrid sleeper: a wait really waits its milliseconds *and* advances the
// virtual clock by the same amount, so a real fetch races a clock that tracks
// it. Waits are still asserted from the recorded `sleeps`, never endured at
// the production schedule: the transport tests inject a tiny backoff schedule
// and a dedicated test pins the default one.

// 2026-12-24 10:00 UTC: a fixed date for the ledger, and a knowable distance
// to UTC midnight for the daily-limit wait.
const NOW = Date.UTC(2026, 11, 24, 10);

const GOOD_BODY = JSON.stringify({
  id: 'chatcmpl-x',
  object: 'chat.completion',
  choices: [
    {
      index: 0,
      message: {
        role: 'assistant',
        content: 'checking',
        reasoning: 'internal thoughts',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
  usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
});

const RAW_MESSAGE = JSON.parse(GOOD_BODY).choices[0].message as Record<string, unknown>;

const REQUEST: ModelRequest = {
  messages: [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'do it' },
  ],
  tools: [
    {
      name: 'read_file',
      description: 'Read a file',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  ],
};

/** A preset that cannot throttle: 600 rpm paces nothing, so retry waits are bare. */
const FAST_PRESET: ProviderPreset = {
  ...GROQ_PRESET,
  limits: { rpm: 600, rpd: 100, tpm: 1_000_000 },
};

interface Recorded {
  method: string | undefined;
  url: string | undefined;
  headers: IncomingMessage['headers'];
  body: string;
}

interface LocalServer {
  server: Server;
  url: string;
  requests: Recorded[];
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<LocalServer> {
  const requests: Recorded[] = [];
  const server = createServer((req, res) => {
    // An aborted client must never crash the test process.
    req.on('error', () => undefined);
    res.on('error', () => undefined);
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res);
    });
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return { server, url: `http://127.0.0.1:${address.port}`, requests };
}

function respond(
  res: ServerResponse,
  status: number,
  body: string,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...extra });
  res.end(body);
}

async function freshLedgerPath(): Promise<string> {
  const dir = path.join(
    tmpdir(),
    'fdx-client-test',
    `c-${Date.now()}-${Math.floor(Math.random() * 2 ** 30).toString(16)}`,
  );
  await mkdir(dir, { recursive: true });
  return path.join(dir, 'ledger.json');
}

interface Overrides {
  preset?: ProviderPreset;
  budget?: ReturnType<typeof createBudget>;
  listeners?: ProviderListeners;
  timeoutMs?: number;
  retryBackoffMs?: readonly number[];
  singleAttempt?: boolean;
  resendReasoning?: boolean;
}

/**
 * Ticket 03's hybrid sleeper: a real wait that also advances the virtual
 * clock, so a real socket can race a clock that follows it. Every wait is
 * still recorded, in order.
 */
function hybridTime(startMs: number): Services & { sleeps: number[] } {
  const sleeps: number[] = [];
  let now = startMs;
  const clock = { now: () => now, advance: (ms: number) => (now += ms) };
  const sleeper = {
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          sleeps.push(ms);
          now += ms;
          resolve();
        }, ms);
      }),
  };
  return { clock, sleeper, rng: createRng(11), sleeps };
}

interface Harness {
  model: Awaited<ReturnType<typeof createProviderModel>>;
  sleeps: number[];
  services: Services;
  requests: Recorded[];
  ledgerPath: string;
}

async function makeHarness(
  t: TestContext,
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  overrides: Overrides = {},
): Promise<Harness> {
  const local = await startServer(handler);
  t.after(async () => {
    local.server.closeAllConnections();
    await new Promise<void>((resolve) => local.server.close(() => resolve()));
  });
  const services = hybridTime(NOW);
  const ledgerPath = await freshLedgerPath();
  const model = await createProviderModel({
    preset: overrides.preset ?? GROQ_PRESET,
    baseUrl: local.url,
    apiKey: 'test-key',
    ledgerPath,
    services,
    budget: overrides.budget,
    listeners: overrides.listeners,
    timeoutMs: overrides.timeoutMs,
    retryBackoffMs: overrides.retryBackoffMs,
    ...(overrides.singleAttempt !== undefined ? { singleAttempt: overrides.singleAttempt } : {}),
    ...(overrides.resendReasoning !== undefined ? { resendReasoning: overrides.resendReasoning } : {}),
  });
  return { model, sleeps: services.sleeps, services, requests: local.requests, ledgerPath };
}

/** The day's charge for the default key, read fresh from the file. */
async function chargedToday(harness: Harness): Promise<number> {
  const ledger = await DailyLedger.open(harness.services, { path: harness.ledgerPath });
  return ledger.count('groq', 'openai/gpt-oss-20b');
}

test('a non-streaming request with tools returns a usable decision', async (t) => {
  const seen: { status: number; headers: Record<string, string> }[] = [];
  const harness = await makeHarness(
    t,
    (_req, res) => respond(res, 200, GOOD_BODY, { 'x-ratelimit-remaining-requests': '99' }),
    { listeners: { onResponse: (info) => seen.push(info) } },
  );
  const response = await harness.model.complete(REQUEST);

  assert.deepEqual(harness.model.meta, {
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    sampling: { temperature: null, maxOutputTokens: 1024, reasoningEffort: 'low' },
  });
  assert.deepEqual(response.decision, {
    text: 'checking',
    actions: [{ id: 'c1', name: 'read_file', args: { path: 'a.txt' } }],
    malformed: null,
  });
  assert.deepEqual(response.raw, RAW_MESSAGE);
  assert.deepEqual(response.usage, { inputTokens: 120, outputTokens: 30 });
  assert.equal(response.stopReason, 'tool_calls');

  // What left the process: one POST, the key only in the Authorization header.
  assert.equal(harness.requests.length, 1);
  const sent = JSON.parse(harness.requests[0].body) as Record<string, unknown>;
  assert.equal(harness.requests[0].method, 'POST');
  assert.equal(harness.requests[0].url, '/chat/completions');
  assert.equal(harness.requests[0].headers['authorization'], 'Bearer test-key');
  assert.equal(harness.requests[0].headers['content-type'], 'application/json');
  assert.equal(sent['model'], 'openai/gpt-oss-20b');
  assert.equal(sent['tool_choice'], 'auto');
  assert.equal(sent['max_tokens'], 1024);
  assert.equal(sent['reasoning_effort'], 'low');
  assert.equal('temperature' in sent, false);
  assert.equal('stream' in sent, false);

  // The response listener is the smoke script's window on the real headers.
  // (node:http adds connection-management headers of its own, so only the
  // meaningful ones are asserted.)
  assert.equal(seen.length, 1);
  assert.equal(seen[0].status, 200);
  assert.equal(seen[0].headers['content-type'], 'application/json');
  assert.equal(seen[0].headers['x-ratelimit-remaining-requests'], '99');
});

test('a short 429 is waited out, retried, and reported as a rate-limit wait', async (t) => {
  let calls = 0;
  const waits: number[] = [];
  const budget = createBudget({ maxRequests: 10 });
  const harness = await makeHarness(
    t,
    (_req, res) => {
      calls += 1;
      respond(res, calls === 1 ? 429 : 200, calls === 1 ? '{"error":{"message":"slow down"}}' : GOOD_BODY, {
        ...(calls === 1 ? { 'retry-after': '0.1' } : {}),
      });
    },
    { preset: FAST_PRESET, budget, listeners: { onRateLimitWait: (info) => waits.push(info.waitMs) } },
  );
  const response = await harness.model.complete(REQUEST);
  assert.equal(response.decision.text, 'checking');
  assert.deepEqual(waits, [100]);
  assert.ok(harness.sleeps.includes(100), harness.sleeps.join(','));
  // Both wire attempts were charged to the ledger; the budget charged one call.
  assert.equal(await chargedToday(harness), 2);
  assert.deepEqual(budget.spent, { requests: 1, tokens: 150 });
});

test('a 429 naming the daily limit pauses the Diagnosis without retrying', async (t) => {
  const harness = await makeHarness(
    t,
    (_req, res) => respond(res, 429, '{"error":{"message":"Rate limit reached on requests per day (RPD)"}}'),
  );
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof DailyLimitError);
      assert.equal(error.class, 'daily-limit');
      assert.equal(error.waitMs, null);
      return true;
    },
  );
  assert.equal(harness.requests.length, 1);
});

test('a network failure retries with backoff up to five attempts, then escapes', async (t) => {
  const budget = createBudget({ maxRequests: 10 });
  const harness = await makeHarness(
    t,
    (_req, res) => {
      res.socket?.destroy(); // the connection dies before any answer
    },
    { preset: FAST_PRESET, budget, retryBackoffMs: [1, 1, 1, 1] },
  );
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof TransportError);
      assert.equal(error.class, 'transport');
      return true;
    },
  );
  assert.equal(harness.requests.length, 5);
  assert.deepEqual(
    harness.sleeps.filter((ms) => ms === 1),
    [1, 1, 1, 1],
  );
  assert.equal(await chargedToday(harness), 5);
  assert.deepEqual(budget.spent, { requests: 1, tokens: 0 });
});

test('a 5xx is a transport error with the same backoff', async (t) => {
  const harness = await makeHarness(t, (_req, res) => respond(res, 500, 'boom'), {
    preset: FAST_PRESET,
    retryBackoffMs: [1, 1, 1, 1],
  });
  await assert.rejects(harness.model.complete(REQUEST), TransportError);
  assert.equal(harness.requests.length, 5);
  assert.deepEqual(
    harness.sleeps.filter((ms) => ms === 1),
    [1, 1, 1, 1],
  );
});

test('a timeout aborts the request and retries as a transport error', async (t) => {
  const harness = await makeHarness(
    t,
    () => undefined, // accepts the request and never answers
    { preset: FAST_PRESET, timeoutMs: 40, retryBackoffMs: [1, 1, 1, 1] },
  );
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof TransportError);
      assert.match(error.message, /40 ms/);
      return true;
    },
  );
  assert.equal(harness.requests.length, 5);
});

test('a refused key is a configuration error with no retry', async (t) => {
  const harness = await makeHarness(t, (_req, res) => respond(res, 401, '{"error":{"message":"Invalid API Key"}}'));
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.equal(error.class, 'configuration');
      return true;
    },
  );
  assert.equal(harness.requests.length, 1);
});

test('a 400 is an apparatus error that prints the body', async (t) => {
  const harness = await makeHarness(t, (_req, res) =>
    respond(res, 400, '{"error":{"message":"unsupported parameter"}}'),
  );
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof ApparatusError);
      assert.match(error.message, /unsupported parameter/);
      return true;
    },
  );
  assert.equal(harness.requests.length, 1);
});

test("a generation the provider refuses reaches the loop as the Model's own malformed decision", async (t) => {
  // Live on 2026-12-25 Groq refused gpt-oss's second turn of a Run because the
  // tool name carried a harmony channel marker. The request was ours and well
  // formed; the generation was the Model's and was not. One attempt, no wait,
  // no retry, and the attempt is still charged to the day.
  const body = JSON.stringify({
    error: {
      message:
        "Tool call validation failed: tool call validation failed: attempted to call tool " +
        "'read_file<|channel|>commentary' which was not in request.tools",
      type: 'invalid_request_error',
      code: 'tool_use_failed',
      failed_generation: JSON.stringify({
        name: 'read_file<|channel|>commentary',
        arguments: { path: 'cart.txt' },
      }),
    },
  });
  const harness = await makeHarness(t, (_req, res) => respond(res, 400, body));

  const response = await harness.model.complete(REQUEST);

  assert.equal(response.decision.malformed?.reason, 'provider-rejected');
  assert.deepEqual(response.decision.actions, []);
  assert.deepEqual(response.usage, { inputTokens: 0, outputTokens: 0 });
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.sleeps.length, 0);
  assert.equal(await chargedToday(harness), 1);
});

test('the remaining abort rows land over the wire as specified', async (t) => {
  // 404 is the configuration abort; 413 and 422 the apparatus aborts; 408 and
  // 503 the transport rows that retry.
  const rows: [number, typeof ConfigurationError | typeof ApparatusError | typeof TransportError, string][] = [
    [404, ConfigurationError, 'no such model'],
    [413, ApparatusError, 'payload too large'],
    [422, ApparatusError, 'not processable'],
    [408, TransportError, 'timed out at the provider'],
    [503, TransportError, 'unavailable'],
  ];
  for (const [status, expected, bodyText] of rows) {
    const harness = await makeHarness(
      t,
      (_req, res) => respond(res, status, JSON.stringify({ error: { message: bodyText } })),
      { preset: FAST_PRESET, retryBackoffMs: [1, 1, 1, 1] },
    );
    await assert.rejects(
      harness.model.complete(REQUEST),
      (error: unknown) => {
        assert.ok(error instanceof expected, `HTTP ${status} produced ${String(error)}`);
        if (expected !== TransportError) {
          assert.match((error as Error).message, new RegExp(bodyText));
          assert.equal(harness.requests.length, 1);
        } else {
          assert.equal(harness.requests.length, 5);
        }
        return true;
      },
    );
  }
});

test("tool call arguments that do not parse reach the loop as the Model's mistake", async (t) => {
  // The taxonomy's malformed-decision row: the decision is usable, its
  // arguments are not, and ticket 05's argument check refuses them.
  const body = JSON.stringify({
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'read_file', arguments: 'not json' } },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, body));
  const response = await harness.model.complete(REQUEST);
  assert.deepEqual(response.decision.actions, [{ id: 'c1', name: 'read_file', args: {} }]);
  assert.equal(response.decision.malformed, null);
});

test('an unparseable success voids the Sample', async (t) => {
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, 'not json'));
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof VoidResponseError);
      assert.equal(error.voidReason, 'unparseable-body');
      return true;
    },
  );
});

test('a response cut off by the length limit voids the Sample', async (t) => {
  const body = JSON.stringify({
    choices: [
      { index: 0, message: { role: 'assistant', content: 'half an answ' }, finish_reason: 'length' },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  });
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, body));
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof VoidResponseError);
      assert.equal(error.voidReason, 'length');
      return true;
    },
  );
});

test('a request that could never fit the per-minute tokens aborts before the wire', async (t) => {
  const tiny: ProviderPreset = { ...GROQ_PRESET, limits: { rpm: 10, rpd: 100, tpm: 10 } };
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, GOOD_BODY), { preset: tiny });
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof ApparatusError);
      assert.match(error.message, /never fit/i);
      return true;
    },
  );
  assert.equal(harness.requests.length, 0);
  assert.equal(await chargedToday(harness), 0);
});

test('the daily ledger wall stops a call before it is made', async (t) => {
  const oneADay: ProviderPreset = { ...FAST_PRESET, limits: { rpm: 600, rpd: 1, tpm: 1_000_000 } };
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, GOOD_BODY), { preset: oneADay });
  await harness.model.complete(REQUEST);
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof DailyLimitError);
      assert.equal(error.class, 'daily-limit');
      // The wait until the allowance returns: until UTC midnight, give or take
      // the virtual time the first call advanced.
      assert.ok(error.waitMs !== null && error.waitMs > 50_000_000 && error.waitMs <= 50_400_000);
      return true;
    },
  );
  assert.equal(harness.requests.length, 1);
});

test('budget exhaustion stops before the Model call', async (t) => {
  const budget = createBudget({ maxRequests: 1 });
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, GOOD_BODY), { budget });
  await harness.model.complete(REQUEST);
  await assert.rejects(
    harness.model.complete(REQUEST),
    (error: unknown) => {
      assert.ok(error instanceof BudgetError);
      assert.equal(error.class, 'budget');
      return true;
    },
  );
  assert.equal(harness.requests.length, 1);
  assert.deepEqual(budget.spent, { requests: 1, tokens: 150 });
});

test('the per-minute pacing holds under the injected clock', async (t) => {
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, GOOD_BODY), {
    preset: FAST_PRESET,
  });
  await harness.model.complete(REQUEST);
  await harness.model.complete(REQUEST);
  // One pacing wait: the second call was held to its slot in the minute, less
  // whatever the poll sleeps already advanced. The default preset's 6 000 ms
  // spacing is the limiter's own unit test; this proves the client wires it.
  const big = harness.sleeps.filter((ms) => ms >= 50);
  assert.equal(big.length, 1);
  assert.ok(big[0] >= 50 && big[0] <= 100, `pacing wait was ${big[0]}`);
});

test('the default transport backoff schedule is what the contracts ask for', () => {
  assert.deepEqual(DEFAULT_TRANSPORT_BACKOFF_MS, [500, 1000, 2000, 4000]);
});

test("the provider's own assistant message round-trips through the wire without its reasoning", async (t) => {
  // Every extra field comes back on the follow-up, or real providers refuse
  // it (contracts section 9) — except `reasoning`, which profile a2 never
  // resends: resent, it made Groq refuse 5 of 9 of the Model's next tool calls.
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, GOOD_BODY), {
    preset: FAST_PRESET,
  });
  const first = await harness.model.complete(REQUEST);
  const followUp: Message[] = [
    ...REQUEST.messages,
    {
      role: 'assistant',
      content: first.decision.text,
      actions: [...first.decision.actions],
      raw: first.raw,
    },
    { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'the file', isError: false },
  ];
  await harness.model.complete({ messages: followUp, tools: REQUEST.tools });
  const second = JSON.parse(harness.requests[1].body) as { messages: Record<string, unknown>[] };
  const expected = { ...RAW_MESSAGE };
  delete expected['reasoning'];
  assert.deepEqual(second.messages[2], expected);
  assert.equal('reasoning' in second.messages[2]!, false);
});

test("resendReasoning asks for profile a1's request shape, which the turn-2 experiment needs to reproduce", async (t) => {
  // Only `scripts/turn2-rejection.ts` sets it. Without it arm A of that
  // experiment would silently become arm B the moment profile a2 landed.
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, GOOD_BODY), {
    preset: FAST_PRESET,
    resendReasoning: true,
  });
  const first = await harness.model.complete(REQUEST);
  await harness.model.complete({
    messages: [
      ...REQUEST.messages,
      { role: 'assistant', content: null, actions: [...first.decision.actions], raw: first.raw },
      { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'the file', isError: false },
    ],
    tools: REQUEST.tools,
  });
  const second = JSON.parse(harness.requests[1].body) as { messages: Record<string, unknown>[] };
  assert.equal(second.messages[2]!['reasoning'], 'internal thoughts');
});

test('a preset without reasoning support does not send reasoning_effort', async (t) => {
  const plain: ProviderPreset = { ...GROQ_PRESET, supportsReasoningEffort: false };
  const harness = await makeHarness(t, (_req, res) => respond(res, 200, GOOD_BODY), { preset: plain });
  await harness.model.complete(REQUEST);
  const sent = JSON.parse(harness.requests[0].body) as Record<string, unknown>;
  assert.equal('reasoning_effort' in sent, false);
  assert.equal(sent['max_tokens'], 1024);
  assert.deepEqual(harness.model.meta.sampling, {
    temperature: null,
    maxOutputTokens: 1024,
    reasoningEffort: null,
  });
});

test('a missing API key is a configuration error before any request', async () => {
  const time = createVirtualTime(NOW);
  await assert.rejects(
    createProviderModel({
      preset: { ...GROQ_PRESET, envVar: 'FLAKEDX_TEST_KEY_SENTINEL' },
      services: { ...time, rng: createRng(2) },
      ledgerPath: await freshLedgerPath(),
    }),
    ConfigurationError,
  );
});

test('singleAttempt makes at most one wire request, whatever comes back', async (t) => {
  // The smoke script's guarantee: one real request is its whole budget, so
  // neither a 429 nor a 5xx may be retried.
  const throttled = await makeHarness(
    t,
    (_req, res) => respond(res, 429, '{"error":{"message":"slow down"}}', { 'retry-after': '1' }),
    { preset: FAST_PRESET, singleAttempt: true },
  );
  await assert.rejects(throttled.model.complete(REQUEST), RateLimitError);
  assert.equal(throttled.requests.length, 1);

  const broken = await makeHarness(t, (_req, res) => respond(res, 500, 'boom'), {
    preset: FAST_PRESET,
    singleAttempt: true,
  });
  await assert.rejects(broken.model.complete(REQUEST), TransportError);
  assert.equal(broken.requests.length, 1);
});

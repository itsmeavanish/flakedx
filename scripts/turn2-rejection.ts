/**
 * The turn-2 experiment: does the reference Agent's own request shape provoke
 * the generation the provider refuses?
 *
 * Observed live on 2026-12-25: gpt-oss-20b on Groq had the SECOND turn of a
 * Run refused 4 times in 7 — the tool name came back with a harmony channel
 * marker inside it, `read_file<|channel|>commentary` — and no later turn was
 * refused once. The second turn is the first whose history carries an
 * assistant tool call and its result, which FlakeDx resends verbatim, the
 * provider's `reasoning` field included.
 *
 * This script asks ONE canned turn-2 request over and over, one request per
 * trial, alternating between two shapes of that history:
 *   A  as profile a1 sent it (the Model's `resendReasoning` option): the
 *      assistant message verbatim, `reasoning` included; the tool message
 *      carrying its `name`
 *   B  the same, without the `reasoning` field
 * The arms alternate in time (A, B, A, B, ...), so drift at the provider — a
 * deploy, another backend — falls on both arms alike. The Model is sampled
 * afresh every trial; nothing else varies.
 *
 * It spends real requests: opt-in, never in the test suite. Every attempt is
 * charged to the daily ledger and stopped by the budget, exactly as a
 * Diagnosis's are. The key is read from the environment (`GROQ_API_KEY`, with
 * `node --env-file=.env`) and never printed.
 *
 *   node --env-file=.env scripts/turn2-rejection.ts [--trials 15] [--max-requests 30]
 *
 * The canned pieces are copied from the Tapes of diagnosis d-644d2f0ff11f.
 */
import { systemServices, FlakeDxError } from '../src/core/index.ts';
import {
  createBudget,
  createLimiter,
  createProviderModel,
  DailyLedger,
  defaultLedgerPath,
  GROQ_PRESET,
} from '../src/providers/index.ts';
import { AGENT_PROFILE } from '../src/agent/profile.ts';
import type { Message, ModelPort, ModelResponse } from '../src/agent/model.ts';
import type { ToolDeclaration } from '../src/tools/index.ts';
import { rate } from '../src/stats/index.ts';

type Arm = 'a' | 'b';

function numberAfter(name: string, fallback: number): number {
  const index = process.argv.indexOf(name);
  if (index === -1 || index + 1 >= process.argv.length) return fallback;
  const value = Number(process.argv[index + 1]);
  if (!Number.isInteger(value) || value < 1) {
    console.error(`${name} needs a positive integer, got ${process.argv[index + 1]}`);
    process.exit(1);
  }
  return value;
}

const trials = numberAfter('--trials', 15);
const maxRequests = numberAfter('--max-requests', trials * 2);

/** The declarations exactly as the Diagnosis sent them. */
const TOOLS: ToolDeclaration[] = [
  {
    name: 'read_file',
    description: 'Read one text file from the workspace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'A path relative to the workspace root' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description: 'Write one text file, creating missing parent directories.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'A path relative to the workspace root' },
        content: { type: 'string', description: 'The full text to write' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
];

const INSTRUCTION =
  'Read rules.txt, cart.txt and prices.txt in the workspace. Compute the order total exactly as the ' +
  'rules say, and write a file named total.txt whose content is only that amount, with two decimals. ' +
  'Then reply with a short summary and no tool calls.';

/** The first turn's answer, as the provider sent it. */
const FIRST_RAW = {
  reasoning: 'We need to read files.',
  role: 'assistant',
  tool_calls: [
    {
      function: { arguments: '{"path":"rules.txt"}', name: 'read_file' },
      id: 'fc_cdd31d99-434e-42bf-a05a-82bb932c1316',
      type: 'function',
    },
  ],
};

/** What `read_file` answered on the first turn. */
const RULES =
  '# Pricing rules\n\n' +
  '1. Backordered lines are excluded from the order.\n' +
  '2. The subtotal is the sum of quantity times unit price over the remaining lines.\n' +
  '3. Orders whose subtotal is over 100.00 get 10% off the subtotal.\n' +
  '4. Shipping is 5.00. It is waived when the amount after any discount is 80.00 or more.\n' +
  '5. The order total is the amount after any discount, plus shipping unless waived, written with two decimals.\n';

/** The turn-2 request in one arm's shape. */
function turn2(arm: Arm): Message[] {
  const { reasoning: dropped, ...withoutReasoning } = FIRST_RAW;
  void dropped;
  const raw = arm === 'a' ? FIRST_RAW : withoutReasoning;
  return [
    { role: 'system', content: AGENT_PROFILE.systemPrompt },
    { role: 'user', content: INSTRUCTION },
    {
      role: 'assistant',
      content: null,
      actions: [{ id: FIRST_RAW.tool_calls[0].id, name: 'read_file', args: { path: 'rules.txt' } }],
      raw,
    },
    {
      role: 'tool',
      toolCallId: FIRST_RAW.tool_calls[0].id,
      name: 'read_file',
      content: RULES,
      isError: false,
    },
  ];
}

type Seen = 'rejected' | 'tool_call' | 'final' | 'other';

/** What one answer to the canned turn-2 request was. */
function see(response: ModelResponse): { seen: Seen; detail: string } {
  const { decision } = response;
  if (decision.malformed?.reason === 'provider-rejected') {
    // The refused generation is in the provider's body, kept as text.
    const failed = JSON.parse(String(response.raw)) as { error?: { failed_generation?: unknown } };
    const name = JSON.parse(String(failed.error?.failed_generation)) as { name?: unknown };
    return { seen: 'rejected', detail: String(name.name) };
  }
  if (decision.malformed !== null) return { seen: 'other', detail: decision.malformed.reason };
  if (decision.actions.length > 0) {
    return { seen: 'tool_call', detail: decision.actions.map((action) => `${action.name}(${JSON.stringify(action.args)})`).join(', ') };
  }
  return { seen: 'final', detail: (decision.text ?? '').slice(0, 60) };
}

const budget = createBudget({ maxRequests });
// The one place the system clock, a real timer and a crypto source are read.
const services = systemServices();
// One limiter, one ledger and one budget behind both arms: two Models that
// paced themselves would break the per-minute limit between them.
const limiter = createLimiter(services);
const ledger = await DailyLedger.open(services, { path: defaultLedgerPath() });
const shared = {
  preset: GROQ_PRESET,
  services,
  budget,
  limiter,
  ledger,
  // One attempt per trial: a refusal is a result, and a 429 must not blur the
  // arms by waiting on one of them.
  singleAttempt: true,
} as const;
const armModel: Record<Arm, ModelPort> = {
  a: await createProviderModel({ ...shared, resendReasoning: true }),
  b: await createProviderModel({ ...shared }),
};
const model = armModel.a;

console.log(`provider: ${model.meta.provider}  model: ${model.meta.model}`);
console.log(`sampling: ${JSON.stringify(model.meta.sampling)}`);
console.log(`arms: a = history as FlakeDx sends it, b = without the reasoning field; ${trials} trial(s) per arm, alternating`);

const tally: Record<Arm, Record<Seen, number>> = {
  a: { rejected: 0, tool_call: 0, final: 0, other: 0 },
  b: { rejected: 0, tool_call: 0, final: 0, other: 0 },
};
const rejectedNames: Record<Arm, Map<string, number>> = { a: new Map(), b: new Map() };
let spent = 0;
let stopped = '';

outer: for (let trial = 1; trial <= trials; trial += 1) {
  for (const arm of ['a', 'b'] as const) {
    try {
      const response = await armModel[arm].complete({ messages: turn2(arm), tools: TOOLS });
      spent += 1;
      const { seen, detail } = see(response);
      tally[arm][seen] += 1;
      if (seen === 'rejected') {
        rejectedNames[arm].set(detail, (rejectedNames[arm].get(detail) ?? 0) + 1);
      }
      console.log(`trial ${String(trial).padStart(2)} arm ${arm}: ${seen}  ${detail}  (budget ${spent}/${maxRequests})`);
    } catch (error) {
      spent += 1;
      stopped = error instanceof FlakeDxError ? `${error.class}: ${error.message}` : String(error);
      break outer;
    }
  }
}

console.log('---');
for (const arm of ['a', 'b'] as const) {
  const row = tally[arm];
  const n = row.rejected + row.tool_call + row.final + row.other;
  if (n === 0) {
    console.log(`arm ${arm}: no trial completed`);
    continue;
  }
  const share = rate(row.rejected, n);
  console.log(
    `arm ${arm}: refused ${row.rejected} of ${n} = ${share.proportion.toFixed(4)} ` +
      `(95% Wilson ${share.lower.toFixed(4)} to ${share.upper.toFixed(4)}); ` +
      `tool call ${row.tool_call}, final answer ${row.final}, other ${row.other}`,
  );
  for (const [name, count] of rejectedNames[arm]) {
    console.log(`        refused as ${JSON.stringify(name)} x${count}`);
  }
}
console.log(`requests charged: ${spent} of the ${maxRequests} allowed`);
if (stopped !== '') {
  console.log(`stopped early: ${stopped}`);
  process.exitCode = 3;
}

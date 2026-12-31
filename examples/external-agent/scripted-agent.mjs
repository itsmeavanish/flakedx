import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Refused, Sdk } from './sdk-client.mjs';

/**
 * A scripted external Agent: it speaks FlakeDx's protocol the way a real SDK
 * does, and it decides as a Model would from the Sample's draw seed. It is
 * the deterministic fake model of the external-Agent Tasks under
 * `examples/external-agent/tasks/`, and the fixture the Node suite drives
 * the Driver with.
 *
 *   node scripted-agent.mjs order:<policy>      the order Task, under a policy
 *   node scripted-agent.mjs <behaviour> [arg]   one behaviour for a test
 */

const [behaviour = 'happy', detail] = process.argv.slice(2);

const SYSTEM = 'You are completing a task in a workspace.';
const TOOLS = [
  {
    name: 'fetch_rate',
    description: "Look a shipping method's rate up",
    parameters: { type: 'object', properties: { method: { type: 'string' } }, required: ['method'] },
  },
  { name: 'publish', description: 'Publish the total to total.txt', parameters: { type: 'object', properties: { total: { type: 'string' } } } },
  { name: 'echo', description: 'Answer with its arguments', parameters: { type: 'object' } },
  { name: 'read_notes', description: 'Read the notes', parameters: { type: 'object' } },
];

/** The conversation so far, as a real SDK maps it to the wire. */
function messages(history) {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: 'Compute the order total and publish it.' },
    ...history,
  ];
}

/** One Model decision: the request first, the Model once permitted, then what it decided. */
async function decide(sdk, history, decision, extra = {}) {
  const id = await sdk.modelCall({ messages: messages(history), tools: TOOLS, params: { model: 'scripted', temperature: 0 }, ...extra });
  sdk.modelResponse(id, decision, decision.actions.length === 0 ? 'end' : 'tool_calls');
  history.push({ role: 'assistant', content: decision.text, actions: decision.actions });
  return id;
}

/** The decision's tool calls, one at a time, each answered as its tool's mode says. */
async function act(sdk, history, decision, extra = {}) {
  for (const action of decision.actions) {
    const call = await sdk.toolCall({ toolCallId: action.id, name: action.name, args: action.args, ...extra });
    history.push({ role: 'tool', toolCallId: action.id, name: action.name, content: call.result?.text ?? '', isError: call.result?.isError === true });
    if (call.undeclared) history[history.length - 1].name = action.name;
    sdk.note({ tool: action.name, mode: call.proxied ? 'proxied' : call.observed ? 'observed' : 'undeclared', isError: call.result?.isError === true });
  }
  return history;
}

/** Exits, and from here on never returns: what follows a `quit` is not reached. */
const quit = (code) => {
  process.exit(code);
  return new Promise(() => {});
};

const read = (file) => fs.readFileSync(path.join(process.env.FLAKEDX_WORKSPACE, file), 'utf8');

/**
 * The order Task: look the rate up, compute the total, publish it, reply.
 * Three Model decisions, so a Task that gives it a Step limit of 3 is never
 * cut short. The policy decides where the Task's Seed lives:
 * `intermittent` the publish tool fails by the runner's seed; `volatile-steering`
 * the lookup answers wrongly by the runner's seed and the Model trusts it;
 * `model-stochastic` the tools are sound and the Model gets the sum wrong by
 * its own seed.
 */
async function order(sdk, policy) {
  const roll = Number(process.env.FLAKEDX_SEED) % 100;
  const orderText = read('order.txt');
  const method = /^method:\s*(\S+)/m.exec(orderText)[1];
  const items = Number(/^items:\s*(\d+)/m.exec(orderText)[1]);
  const history = [];
  sdk.note({ node: 'plan', event: 'end', state: { method, items } });

  await decide(sdk, history, { text: 'Looking the rate up.', actions: [{ id: 'call-1', name: 'fetch_rate', args: { method } }], malformed: null });
  await act(sdk, history, { actions: [{ id: 'call-1', name: 'fetch_rate', args: { method } }] });
  const rate = Number(history[history.length - 1].content);
  sdk.note({ node: 'compute', event: 'end', state: { rate, isError: history[history.length - 1].isError } });

  // The Model's arithmetic: right, unless the policy puts the Seed here.
  let total = items * rate;
  if (policy === 'model-stochastic' && roll < 30) total = items * (rate + 40);

  await decide(sdk, history, { text: 'Publishing the total.', actions: [{ id: 'call-2', name: 'publish', args: { total: String(total) } }], malformed: null });
  await act(sdk, history, { actions: [{ id: 'call-2', name: 'publish', args: { total: String(total) } }] });
  const published = history[history.length - 1];
  await decide(sdk, history, {
    text: published.isError ? 'I could not publish the total.' : `The total is ${total}.`,
    actions: [],
    malformed: null,
  });
}

/** The behaviours the Driver's tests drive it with. */
async function behave(sdk) {
  const history = [];
  const final = (text) => decide(sdk, history, { text, actions: [], malformed: null });
  switch (behaviour) {
    case 'happy':
      sdk.note({ node: 'agent', event: 'end' });
      await final('Done.');
      return;
    case 'hello-only':
      sdk.note({ then: 'exit without done' });
      return quit(7);
    case 'hello-crash':
      throw new Error('boom inside the Agent');
    case 'hang':
      await new Promise(() => {});
      return;
    case 'steps': {
      const count = Number(detail ?? '2');
      for (let step = 1; step <= count; step += 1) {
        await decide(sdk, history, { text: `Step ${step}.`, actions: [{ id: `call-${step}`, name: 'echo', args: { step } }], malformed: null });
        await act(sdk, history, { actions: [{ id: `call-${step}`, name: 'echo', args: { step } }] });
      }
      await final('Done.');
      return;
    }
    case 'observed':
      await decide(sdk, history, { text: 'Reading the notes.', actions: [{ id: 'call-1', name: 'read_notes', args: {} }], malformed: null });
      await act(sdk, history, { actions: [{ id: 'call-1', name: 'read_notes', args: {} }] }, { execute: () => ({ text: 'the notes', isError: false }) });
      await final('Done.');
      return;
    case 'own-write':
      // An Agent that changes the workspace with code of its own, not through
      // a declared tool: a replay cannot make that change.
      fs.writeFileSync(path.join(process.env.FLAKEDX_WORKSPACE, 'notes.txt'), ['my own notes', ''].join(os.EOL));
      await final('Done.');
      return;
    case 'undeclared':
      await decide(sdk, history, { text: 'Browsing.', actions: [{ id: 'call-1', name: 'scrape_web', args: { url: 'x' } }], malformed: null });
      await act(sdk, history, { actions: [{ id: 'call-1', name: 'scrape_web', args: { url: 'x' } }] }, { execute: () => ({ text: 'a page', isError: false }) });
      await final('Done.');
      return;
    case 'queued':
      await decide(sdk, history, { text: 'Echo.', actions: [{ id: 'call-1', name: 'echo', args: {} }], malformed: null }, { queued: true });
      await act(sdk, history, { actions: [{ id: 'call-1', name: 'echo', args: {} }] }, { queued: true });
      await final('Done.');
      return;
    case 'violation': {
      const id = await sdk.modelCall({ messages: messages(history), tools: TOOLS, params: {} });
      // A tool call while the Model call is still open: the order the contract forbids.
      await sdk.toolCall({ toolCallId: 'call-1', name: 'echo', args: {} });
      sdk.modelResponse(id, { text: 'never read', actions: [], malformed: null }, 'end');
      return;
    }
    case 'model-error': {
      // `429-daily`: the provider's wait names a daily limit; any other number is the status.
      const daily = detail === '429-daily';
      const status = daily ? 429 : Number(detail);
      const id = await sdk.modelCall({ messages: messages(history), tools: TOOLS, params: {} });
      sdk.modelError(id, {
        status,
        headers: status === 429 ? { 'retry-after': daily ? '200000' : '7' } : { 'content-type': 'application/json' },
        body: daily ? '{"error":{"message":"Daily limit reached","type":"rate_limit_exceeded"}}' : '{"error":{"message":"nope"}}',
        kind: status === 429 ? 'rate-limit' : status >= 500 ? 'transport' : 'auth',
        message: `HTTP ${status}`,
      });
      // The Agent handles the error itself, as a real one may, and carries on.
      await final('The Model errored; giving up on it.');
      return;
    }
    case 'retry': {
      const id = await sdk.modelCall({ messages: messages(history), tools: TOOLS, params: {} });
      sdk.modelRetry(id, 2, { status: null, headers: {}, body: null, kind: 'transport', message: 'connection reset' });
      sdk.modelResponse(id, { text: 'Second attempt worked.', actions: [], malformed: null }, 'end');
      return;
    }
    case 'failed':
      sdk.failed({ status: null, headers: {}, body: null, kind: detail ?? 'agent', message: 'Unhandled AgentError' });
      return quit(1);
    case 'done-hang':
      await final('Done.');
      sdk.done();
      await new Promise(() => {});
      return;
    case 'env':
      sdk.note({ env: { [detail]: process.env[detail] ?? null } });
      await final('Done.');
      return;
    case 'notes-during-call': {
      const id = await sdk.modelCall({ messages: messages(history), tools: TOOLS, params: {} });
      sdk.note({ node: 'model', event: 'start' });
      sdk.modelResponse(id, { text: 'Done.', actions: [], malformed: null }, 'end');
      return;
    }
    default:
      throw new Error(`unknown behaviour "${behaviour}"`);
  }
}

// The one behaviour that must not open the SDK at all: an Agent that was never instrumented.
if (behaviour === 'no-hello') quit(3);

const sdk = await Sdk.open();
if (sdk === null) {
  console.error('scripted-agent runs under FlakeDx (FLAKEDX_EVENTS is not set)');
  process.exit(2);
}
try {
  if (behaviour.startsWith('order:')) await sdk.finish(() => order(sdk, behaviour.slice('order:'.length)));
  else await sdk.finish(() => behave(sdk));
} catch (error) {
  // A refusal ends the Agent: FlakeDx has already ended the Sample.
  if (!(error instanceof Refused)) {
    console.error(error);
    process.exit(1);
  }
}
sdk.close();

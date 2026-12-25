import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ConfigurationError,
  createRng,
  createVirtualTime,
  newSampleId,
  type Services,
} from '../core/index.ts';
import { loadTask } from '../task/index.ts';
import { readTape } from '../tape/index.ts';
import type { LoadedTask } from '../task/index.ts';
import type { TapeEvent } from '../tape/index.ts';
import { runSample } from './index.ts';
import type { Action, ModelPort, ModelRequest, ModelResponse } from './index.ts';

type T = import('node:test').TestContext;

/** Virtual time only: for reading Tapes back, nothing runs here. */
function virtualServices(seed = 1): Services {
  const time = createVirtualTime();
  return { clock: time.clock, sleeper: time.sleeper, rng: createRng(seed) };
}

/**
 * Real time that flows through the injected services: `sleep` really waits —
 * children are real — and each wait advances the injected clock by the same
 * amount, so durations are measured on the injected clock and the test never
 * sleeps directly.
 */
function realTimeServices(seed: number): Services {
  const time = createVirtualTime();
  return {
    clock: time.clock,
    rng: createRng(seed),
    sleeper: {
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            time.clock.advance(ms);
            resolve();
          }, ms);
        }),
    },
  };
}

/** A fresh Sample directory, removed after the test. */
function makeSampleDir(t: T): string {
  const sampleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-agent-run-'));
  t.after(() => fs.rmSync(sampleDir, { recursive: true, force: true }));
  return sampleDir;
}

/** Writes a task directory: the manifest plus every file, then loads it. */
async function makeTask(
  t: T,
  manifest: Record<string, unknown>,
  files: Record<string, string>,
): Promise<LoadedTask> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-agent-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The loader insists the workspace template exists, even when it is empty.
  fs.mkdirSync(path.join(dir, ...String(manifest['workspace']).replace(/^\.\//, '').split('/')), {
    recursive: true,
  });
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  fs.writeFileSync(path.join(dir, 'flakedx.task.json'), JSON.stringify(manifest, null, 2));
  return loadTask(dir, virtualServices());
}

/** The manifest of a small task, with anything a test needs to override. */
function taskManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'agent-test',
    title: 'Agent test task',
    instruction: 'Read note.txt, run the report command to learn the secret word, then write the word to secret.txt.',
    workspace: './workspace',
    ignore: [],
    maxSteps: 6,
    workspaceTools: ['read_file', 'write_file'],
    commands: [
      {
        name: 'run_report',
        description: 'Run the report to learn the secret word.',
        argv: [process.execPath, 'report.mjs'],
        timeoutMs: 20_000,
        retryable: false,
      },
    ],
    verifier: { argv: [process.execPath, 'verify.mjs'], timeoutMs: 20_000 },
    drawSeed: 20261222,
    ...overrides,
  };
}

/** The word task of the tracer bullet: note, report, verifier, policy. */
async function makeWordTask(t: T): Promise<{ task: LoadedTask; policyPath: string }> {
  const task = await makeTask(t, taskManifest({ id: 'word-task', policy: './policy.mts' }), {
    'workspace/note.txt': 'The report command knows the secret word.\n',
    'workspace/report.mjs': "console.log('the word is flax');\n",
    'workspace/verify.mjs': [
      "import { readFileSync } from 'node:fs';",
      'try {',
      "  const text = readFileSync('secret.txt', 'utf8').trim();",
      "  if (text === 'flax') {",
      "    console.log('secret.txt holds the word');",
      '    process.exit(0);',
      '  }',
      "  console.log('secret.txt holds the wrong word');",
      '  process.exit(1);',
      '} catch {',
      "  console.log('no secret.txt to check');",
      '  process.exit(1);',
      '}',
    ].join('\n'),
    'policy.mts': [
      'export const creations = [];',
      'export default (ctx) => {',
      '  creations.push(ctx.drawSeed);',
      '  let step = 0;',
      '  let n = 0;',
      '  const respond = (decision, stopReason) => ({',
      '    decision,',
      "    raw: { provider: 'policy', step, drawSeed: ctx.drawSeed },",
      '    usage: { inputTokens: 100 + step, outputTokens: 10 },',
      '    stopReason,',
      '  });',
      '  return {',
      '    meta: {',
      "      provider: 'policy',",
      "      model: 'word-task-policy',",
      '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null },',
      '    },',
      '    complete: async (request) => {',
      '      step += 1;',
      '      n += 1;',
      "      const id = 'c-' + String(n).padStart(8, '0');",
      '      if (step === 1) {',
      '        return respond({',
      "          text: 'Reading the note first.',",
      "          actions: [{ id, name: 'read_file', args: { path: 'note.txt' } }],",
      '          malformed: null,',
      "        }, 'tool_calls');",
      '      }',
      '      if (step === 2) {',
      '        return respond({',
      "          text: 'Running the report.',",
      "          actions: [{ id, name: 'run_report', args: {} }],",
      '          malformed: null,',
      "        }, 'tool_calls');",
      '      }',
      '      if (step === 3) {',
      '        const last = request.messages[request.messages.length - 1];',
      '        const match = /the word is (\\w+)/.exec(last.content);',
      "        const word = match === null ? 'unknown' : match[1];",
      '        return respond({',
      "          text: 'Writing the word down.',",
      "          actions: [{ id, name: 'write_file', args: { path: 'secret.txt', content: word } }],",
      '          malformed: null,',
      "        }, 'tool_calls');",
      '      }',
      '      return respond({',
      "        text: 'The word is written to secret.txt.',",
      '        actions: [],',
      '        malformed: null,',
      "      }, 'end');",
      '    },',
      '  };',
      '};',
    ].join('\n'),
  });
  return { task, policyPath: path.join(task.dir, 'policy.mts') };
}

/** Reads a Sample's Tape back and insists it verified whole. */
async function readWhole(sampleDir: string) {
  const read = await readTape(sampleDir, virtualServices());
  assert.equal(read.ok, true, 'the Tape must verify');
  assert.equal(read.tornTail, null);
  return read;
}

/** The data of an event, as a record, for asserting on fields. */
function dataOf(event: TapeEvent): Record<string, unknown> {
  return event.data as Record<string, unknown>;
}

test('a test Task driven by its Policy Model completes with a Verifier Outcome and a readable Tape', async (t) => {
  const { task, policyPath } = await makeWordTask(t);
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(11), drawSeed: 424242 });

  // The Sample itself.
  assert.equal(result.outcome, 'pass');
  assert.equal(result.void, null);
  assert.equal(result.incomplete, false);
  assert.equal(result.stopped, 'final');
  assert.equal(result.finalText, 'The word is written to secret.txt.');
  assert.equal(result.requests, 4);
  assert.equal(result.tokens, 450);
  assert.equal(fs.readFileSync(path.join(result.sandbox, 'secret.txt'), 'utf8'), 'flax');
  // The sandbox is kept, inside the Sample directory.
  assert.equal(path.dirname(result.sandbox), path.join(sampleDir, 'fdx'));
  assert.ok(fs.existsSync(result.sandbox));

  // The policy's factory ran exactly once, with this Sample's draw seed.
  const { creations } = (await import(pathToFileURL(policyPath).href)) as { creations: number[] };
  assert.deepEqual(creations, [424242]);

  // The Tape reads back whole.
  const read = await readWhole(sampleDir);
  const started = dataOf(read.events[0]);
  assert.equal(read.events[0].kind, 'sample_started');
  assert.equal(started['sampleId'], result.sampleId);
  assert.equal(started['kind'], 'run');
  assert.equal(started['parent'], null);
  assert.equal(started['drawSeed'], 424242);
  assert.equal(started['agentProfileVersion'], 'a2');
  assert.equal(started['modelIdentity'], 'policy/word-task-policy');
  assert.equal(started['clockOffsetMs'], 0);

  // Four Steps: read the note, run the report, write the word, final answer.
  assert.equal(read.steps.length, 4);
  assert.equal(dataOf(read.steps[0].actions[0])['name'], 'read_file');
  assert.deepEqual(dataOf(read.steps[0].actions[0])['args'], { path: 'note.txt' });
  assert.match(String(dataOf(read.steps[0].observations[0])['content']), /knows the secret word/);
  assert.equal(dataOf(read.steps[1].actions[0])['name'], 'run_report');
  assert.match(String(dataOf(read.steps[1].observations[0])['content']), /the word is flax/);
  assert.equal(dataOf(read.steps[2].actions[0])['name'], 'write_file');
  assert.equal(dataOf(read.steps[2].observations[0])['content'], 'wrote 4 bytes to secret.txt');
  assert.equal(read.steps[3].actions.length, 0);
  assert.equal(read.steps[3].observations.length, 0);

  // Snapshots at start and end, and around the one opaque call only.
  const snapshots = read.events.filter((event) => event.kind === 'snapshot');
  assert.equal(snapshots.length, 4);
  for (const snapshot of snapshots) {
    const data = dataOf(snapshot);
    assert.equal(typeof data['digest'], 'string');
    assert.ok(Array.isArray(data['files']), 'a snapshot event carries the listing');
  }
  // The opaque call is bracketed by its snapshots; the transparent steps are
  // not. A Step ends with the request that produced the next decision.
  const step1 = read.steps[1].events.map((event) => event.kind);
  assert.deepEqual(step1, ['model_response', 'action', 'snapshot', 'snapshot', 'observation', 'model_request']);
  const step2 = read.steps[2].events.map((event) => event.kind);
  assert.deepEqual(step2, ['model_response', 'action', 'observation', 'model_request']);

  // The Model's provider raw round-trips through the Tape untouched.
  const responses = read.events.filter((event) => event.kind === 'model_response');
  assert.deepEqual(dataOf(responses[0])['raw'], { provider: 'policy', step: 1, drawSeed: 424242 });

  // And it finishes with exactly one of an Outcome or a Void.
  const last = read.events[read.events.length - 1];
  assert.equal(last.kind, 'sample_finished');
  const finished = dataOf(last);
  assert.equal(finished['outcome'], 'pass');
  assert.equal(finished['void'], null);
  assert.equal(finished['incomplete'], false);
  assert.equal(finished['requests'], 4);
  assert.equal(typeof finished['durationMs'], 'number');
});

test('Actions execute one at a time in the order given, proven causally', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: ['write_file'],
      commands: [{ name: 'run_probe', description: 'Probe the workspace.', argv: [process.execPath, 'probe.mjs'], timeoutMs: 20_000, retryable: false }],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    { 'workspace/probe.mjs': "import { existsSync } from 'node:fs';\nconsole.log('a.txt exists: ' + existsSync('a.txt'));\n" },
  );
  const requests: ModelRequest[] = [];
  const model = scriptedModel(
    [
      actionsResponse([
        { id: 'c-1', name: 'write_file', args: { path: 'a.txt', content: 'first' } },
        { id: 'c-2', name: 'run_probe', args: {} },
        { id: 'c-3', name: 'write_file', args: { path: 'b.txt', content: 'second' } },
      ]),
      finalResponse('Both files written, probe run.'),
    ],
    requests,
  );
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(3), model });

  assert.equal(result.outcome, 'pass');
  assert.equal(fs.readFileSync(path.join(result.sandbox, 'a.txt'), 'utf8'), 'first');
  assert.equal(fs.readFileSync(path.join(result.sandbox, 'b.txt'), 'utf8'), 'second');

  const read = await readWhole(sampleDir);
  assert.equal(read.steps.length, 2);
  const names = read.steps[0].actions.map((event) => dataOf(event)['name']);
  assert.deepEqual(names, ['write_file', 'run_probe', 'write_file']);
  const ids = read.steps[0].actions.map((event) => dataOf(event)['toolCallId']);
  assert.deepEqual(ids, ['c-1', 'c-2', 'c-3']);
  // The probe saw the first write: the actions really ran in order.
  assert.match(String(dataOf(read.steps[0].observations[1])['content']), /a\.txt exists: true/);
  // The transparent writes earned no snapshots; the opaque probe earned two.
  assert.equal(read.events.filter((event) => event.kind === 'snapshot').length, 4);
  // The next request carries the answers in the order they happened.
  const secondMessages = requests[1].messages;
  assert.deepEqual(
    secondMessages.slice(3).map((message) => (message as { toolCallId?: string }).toolCallId),
    ['c-1', 'c-2', 'c-3'],
  );
});

test('a malformed decision becomes error Observations, counts as a Step, and executes nothing', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    {},
  );
  const requests: ModelRequest[] = [];
  const model = scriptedModel(
    [
      actionsResponse([
        { id: 'c-1', name: 'write_file', args: { path: 'innocent.txt', content: 'never' } },
        { id: 'c-2', name: 'frobnicate', args: {} },
      ]),
      finalResponse('Recovered and finished.'),
    ],
    requests,
  );
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(5), model });

  assert.equal(result.outcome, 'pass');
  assert.equal(result.stopped, 'final');
  assert.equal(result.requests, 2);
  // The well-formed Action of a malformed decision never ran.
  assert.equal(fs.existsSync(path.join(result.sandbox, 'innocent.txt')), false);

  const read = await readWhole(sampleDir);
  assert.equal(read.steps.length, 2);
  // The Step happened — it has Observations — but no Action was executed.
  assert.equal(read.steps[0].actions.length, 0);
  assert.equal(read.steps[0].observations.length, 2);
  for (const observation of read.steps[0].observations) {
    assert.equal(dataOf(observation)['isError'], true);
    assert.match(String(dataOf(observation)['content']), /not executed: malformed decision/);
  }
  assert.match(String(dataOf(read.steps[0].observations[1])['content']), /unknown tool "frobnicate"/);
  assert.deepEqual(
    read.steps[0].observations.map((event) => dataOf(event)['toolCallId']),
    ['c-1', 'c-2'],
  );
  // The Model heard its mistake, one tool message per requested Action.
  const secondMessages = requests[1].messages;
  assert.deepEqual(
    secondMessages.slice(3).map((message) => (message as { toolCallId?: string }).toolCallId),
    ['c-1', 'c-2'],
  );
  // And the assistant message still records what the Model actually asked for.
  const assistant = secondMessages[2] as unknown as { actions: { name: string }[] };
  assert.deepEqual(assistant.actions.map((action) => action.name), ['write_file', 'frobnicate']);
});

test("a generation the provider refused is the Model's mistake: heard as a user message, the Step counts, the loop goes on", async (t) => {
  // What the provider port hands back for Groq's tool_use_failed (parse.ts):
  // no text, no Action, and the attempt itself in `malformed`. Nothing was
  // executed, so there is no tool call to answer and the Model hears the
  // reason as a user message.
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    {},
  );
  const requests: ModelRequest[] = [];
  const refused: ModelResponse = {
    decision: {
      text: null,
      actions: [],
      malformed: {
        reason: 'provider-rejected',
        detail: "attempted to call tool 'read_file<|channel|>commentary' which was not in request.tools",
      },
    },
    raw: '{"error":{"code":"tool_use_failed"}}',
    usage: { inputTokens: 0, outputTokens: 0 },
    stopReason: 'unknown',
  };
  const model = scriptedModel([refused, finalResponse('Done.')], requests);
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(5), model });

  assert.equal(result.outcome, 'pass');
  assert.equal(result.stopped, 'final');
  assert.equal(result.requests, 2);
  // A refused generation reports no usage, so the Run's tokens are the final
  // turn's 30 alone; the request is still a Step.
  assert.equal(result.tokens, 30);

  const read = await readWhole(sampleDir);
  assert.equal(read.steps.length, 2);
  assert.equal(read.steps[0].actions.length, 0);
  assert.equal(read.steps[0].observations.length, 1);
  const heard = read.steps[0].observations[0];
  assert.equal(dataOf(heard)['toolCallId'], null);
  assert.equal(dataOf(heard)['isError'], true);
  assert.match(
    String(dataOf(heard)['content']),
    /malformed decision: provider-rejected: .*read_file<\|channel\|>commentary/,
  );
  // The second request: the empty assistant turn, then the reason as a user
  // message — no tool call was invented to carry it.
  const second = requests[1].messages;
  assert.deepEqual(second.map((message) => message.role), ['system', 'user', 'assistant', 'user']);
  assert.equal((second[2] as unknown as { actions: unknown[] }).actions.length, 0);
  assert.match((second[3] as { content: string }).content, /provider-rejected/);
});

test('the Step limit stops the loop, the Verifier still runs, and the Sample is incomplete', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      maxSteps: 2,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    {},
  );
  const responses = [1, 2, 3].map((n) =>
    actionsResponse([{ id: `c-${n}`, name: 'write_file', args: { path: `mark-${n}.txt`, content: 'x' } }]),
  );
  const model = scriptedModel(responses);
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(6), model });

  assert.equal(result.stopped, 'step-limit');
  assert.equal(result.requests, 2);
  assert.equal(result.incomplete, true);
  // The Verifier still judged the workspace the two Steps left behind.
  assert.equal(result.outcome, 'pass');
  assert.ok(fs.existsSync(path.join(result.sandbox, 'mark-1.txt')));
  assert.ok(fs.existsSync(path.join(result.sandbox, 'mark-2.txt')));
  assert.equal(fs.existsSync(path.join(result.sandbox, 'mark-3.txt')), false);

  const read = await readWhole(sampleDir);
  assert.equal(read.steps.length, 2);
  const finished = dataOf(read.events[read.events.length - 1]);
  assert.equal(finished['outcome'], 'pass');
  assert.equal(finished['incomplete'], true);
  assert.equal(finished['requests'], 2);
});

test('a Verifier timeout is a fail with reason verifier_timeout', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: [],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'setTimeout(() => {}, 30000)'], timeoutMs: 150 },
    }),
    {},
  );
  const model = scriptedModel([finalResponse('Done without touching anything.')]);
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(7), model });

  assert.equal(result.outcome, 'fail');
  assert.equal(result.incomplete, false);
  const read = await readWhole(sampleDir);
  const verifier = read.events.find((event) => event.kind === 'verifier');
  assert.ok(verifier);
  assert.equal(dataOf(verifier)['timedOut'], true);
  assert.equal(dataOf(verifier)['outcome'], 'fail');
  assert.equal(dataOf(verifier)['reason'], 'verifier_timeout');
  const finished = dataOf(read.events[read.events.length - 1]);
  assert.equal(finished['outcome'], 'fail');
});

test('a Verifier that cannot start aborts with a configuration error before any request', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: [],
      commands: [],
      verifier: { argv: ['no-such-program-anywhere'], timeoutMs: 20_000 },
    }),
    {},
  );
  const model = scriptedModel([finalResponse('never reached')]);
  const sampleDir = makeSampleDir(t);

  await assert.rejects(runSample({ task, sampleDir, services: realTimeServices(8), model }), (error: unknown) => {
    assert.ok(error instanceof ConfigurationError, 'exit-2 class');
    assert.equal((error as { class: string }).class, 'configuration');
    assert.match((error as Error).message, /verifier/);
    return true;
  });
  // The Tape is left honestly unfinished: no request was spent, no verdict.
  const read = await readWhole(sampleDir);
  assert.deepEqual(
    read.events.map((event) => event.kind),
    ['sample_started'],
  );
});

test('a provider raw field is stored untouched and present in the next request', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: ['read_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    { 'workspace/note.txt': 'just a note\n' },
  );
  const raw = { groq: { index: 0, logprobs: null, deep: [1, { k: 'v' }] }, report_id: 'rpt_001' };
  const requests: ModelRequest[] = [];
  const model = scriptedModel(
    [
      {
        decision: { text: 'Reading the note.', actions: [{ id: 'c-1', name: 'read_file', args: { path: 'note.txt' } }], malformed: null },
        raw,
        usage: { inputTokens: 5, outputTokens: 5 },
        stopReason: 'tool_calls',
      },
      finalResponse('Done.'),
    ],
    requests,
  );
  const sampleDir = makeSampleDir(t);
  await runSample({ task, sampleDir, services: realTimeServices(9), model });

  // The Model saw its own raw back, byte for byte, in the next request.
  const assistant = requests[1].messages[2] as { raw: unknown };
  assert.deepEqual(assistant.raw, raw);
  // And the Tape stored it untouched, on the response and in the request.
  const read = await readWhole(sampleDir);
  const responses = read.events.filter((event) => event.kind === 'model_response');
  assert.deepEqual(dataOf(responses[0])['raw'], raw);
  const requestsOnTape = read.events.filter((event) => event.kind === 'model_request');
  const second = dataOf(requestsOnTape[1])['messages'] as { raw: unknown }[];
  assert.deepEqual(second[2].raw, raw);
});

test('the budget hook stops the loop; the Sample is a discarded Void', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    {},
  );
  const requests: ModelRequest[] = [];
  const model = scriptedModel(
    [actionsResponse([{ id: 'c-1', name: 'write_file', args: { path: 'x.txt', content: 'x' } }])],
    requests,
  );
  const sampleDir = makeSampleDir(t);
  const result = await runSample({
    task,
    sampleDir,
    services: realTimeServices(10),
    model,
    shouldStop: () => requests.length >= 1,
  });

  assert.equal(result.stopped, 'budget');
  assert.equal(result.outcome, null);
  assert.equal(result.void, 'budget');
  assert.equal(result.incomplete, true);
  assert.equal(result.requests, 1);
  assert.ok(result.tokens > 0);
  const read = await readWhole(sampleDir);
  // No Verifier ran: the Sample in flight is discarded, not judged.
  assert.equal(read.events.some((event) => event.kind === 'verifier'), false);
  const finished = dataOf(read.events[read.events.length - 1]);
  assert.equal(finished['void'], 'budget');
  assert.equal(finished['outcome'], null);
  assert.equal(finished['incomplete'], true);
});

test('a response the port voids finishes the Tape as a Void and is returned, not thrown', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: [],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    {},
  );
  // The Void row's carrier (ticket 06): an Error carrying a string voidReason.
  // The loop never sees the providers module; the runner recognises the shape.
  const voidError = new Error('the provider cut the answer off');
  (voidError as { voidReason?: unknown }).voidReason = 'length';
  const model: ModelPort = {
    meta: { provider: 'scripted', model: 'scripted-test-model', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async () => {
      throw voidError;
    },
  };
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(13), model });

  assert.equal(result.outcome, null);
  assert.equal(result.void, 'length');
  assert.equal(result.incomplete, true);
  assert.equal(result.stopped, 'void');
  assert.equal(result.requests, 1);
  // The Tape finished honestly: a Void with no Outcome, no Verifier.
  const read = await readWhole(sampleDir);
  assert.equal(read.events.some((event) => event.kind === 'verifier'), false);
  const finished = dataOf(read.events[read.events.length - 1]);
  assert.equal(finished['void'], 'length');
  assert.equal(finished['outcome'], null);
  assert.equal(finished['incomplete'], true);
  assert.equal(finished['requests'], 1);
});

test('an error without a voidReason still escapes the runner unfinished', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: [],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    {},
  );
  const model: ModelPort = {
    meta: { provider: 'scripted', model: 'scripted-test-model', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async () => {
      throw new ConfigurationError('no key for this provider');
    },
  };
  const sampleDir = makeSampleDir(t);
  await assert.rejects(runSample({ task, sampleDir, services: realTimeServices(14), model }), ConfigurationError);
  const read = await readWhole(sampleDir);
  // Honestly unfinished: resume discards it, and its requests stay charged.
  assert.equal(read.events.some((event) => event.kind === 'sample_finished'), false);
});

test('a draw seed is drawn from the caller rng when none is given, and recorded on the Tape', async (t) => {
  const task = await makeTask(
    t,
    taskManifest({
      workspaceTools: [],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
    }),
    {},
  );
  const model = scriptedModel([finalResponse('Done.')]);
  const sampleDir = makeSampleDir(t);
  const result = await runSample({ task, sampleDir, services: realTimeServices(11), model });

  // The independent replay of the caller's stream: id first, then the seed.
  const expected = createRng(11);
  const expectedId = newSampleId(expected);
  const expectedSeed = expected.int(2 ** 32);
  assert.equal(result.sampleId, expectedId);
  assert.equal(result.drawSeed, expectedSeed);
  const read = await readWhole(sampleDir);
  assert.equal(dataOf(read.events[0])['drawSeed'], expectedSeed);
});

test('two Samples on one draw seed produce identical Tapes, identities and clocks aside', async (t) => {
  const { task } = await makeWordTask(t);
  const dirA = makeSampleDir(t);
  const dirB = makeSampleDir(t);
  await runSample({ task, sampleDir: dirA, services: realTimeServices(21), drawSeed: 999 });
  await runSample({ task, sampleDir: dirB, services: realTimeServices(22), drawSeed: 999 });

  const a = await readWhole(dirA);
  const b = await readWhole(dirB);
  assert.deepEqual(
    a.events.map((event) => event.kind),
    b.events.map((event) => event.kind),
  );
  for (let index = 0; index < a.events.length; index++) {
    assert.equal(a.events[index].step, b.events[index].step);
    const kind = a.events[index].kind;
    // Ids, durations and timestamps are per-Sample; everything the
    // Environment and the Model produced is reproducible.
    if (kind === 'sample_started' || kind === 'sample_finished' || kind === 'verifier') continue;
    assert.deepEqual(a.events[index].data, b.events[index].data, `event ${index} (${kind})`);
  }
});

test('a configured secret never reaches the Tape, and the work still passes', async (t) => {
  const { task } = await makeWordTask(t);
  const sampleDir = makeSampleDir(t);
  const result = await runSample({
    task,
    sampleDir,
    services: realTimeServices(12),
    drawSeed: 424242,
    secrets: ['flax'],
  });

  assert.equal(result.outcome, 'pass');
  const log = fs.readFileSync(path.join(sampleDir, 'events.jsonl'), 'utf8');
  assert.equal(log.includes('flax'), false);
  assert.equal(log.includes('[redacted]'), true);
});

/** A ModelResponse that requests Actions. */
function actionsResponse(actions: Action[], raw: unknown = null): ModelResponse {
  return { decision: { text: null, actions, malformed: null }, raw, usage: { inputTokens: 20, outputTokens: 10 }, stopReason: 'tool_calls' };
}

/** A ModelResponse that answers with text and no Actions. */
function finalResponse(text: string): ModelResponse {
  return { decision: { text, actions: [], malformed: null }, raw: null, usage: { inputTokens: 20, outputTokens: 10 }, stopReason: 'end' };
}

/** A Model that answers with the given responses in order, capturing requests. */
function scriptedModel(responses: ModelResponse[], capture?: ModelRequest[]): ModelPort {
  let next = 0;
  return {
    meta: { provider: 'scripted', model: 'scripted-test-model', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async (request) => {
      capture?.push(structuredClone(request));
      const response = responses[next];
      next += 1;
      if (response === undefined) {
        throw new Error(`the scripted model has no response for call ${next}`);
      }
      return structuredClone(response);
    },
  };
}

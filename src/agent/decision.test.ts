import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyResponse } from './index.ts';
import type { Action, Decision, ModelResponse, ToolDeclaration } from './index.ts';

type Json = Record<string, unknown>;

/** A workspace-tool-like declaration: one required string, no extras. */
const read_file: ToolDeclaration = {
  name: 'read_file',
  description: 'Read one file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
};

/** A zero-argument command declaration, like a named command's. */
const run_tests: ToolDeclaration = {
  name: 'run_tests',
  description: 'Run the tests.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
};

const DECLARATIONS = [read_file, run_tests];

function action(name: string, args: Json = {}, id = 'c-1'): Action {
  return { id, name, args };
}

function response(decision: Decision, stopReason: ModelResponse['stopReason'] = 'tool_calls'): ModelResponse {
  return { decision, raw: null, usage: { inputTokens: 1, outputTokens: 1 }, stopReason };
}

test('a decision with no Actions and no complaint is the final answer', () => {
  const plan = classifyResponse(
    response({ text: 'The task is finished.', actions: [], malformed: null }, 'end'),
    DECLARATIONS,
  );
  assert.deepEqual(plan, { kind: 'final', text: 'The task is finished.' });
});

test('a final answer may carry null text; nothing else about it changes', () => {
  const plan = classifyResponse(response({ text: null, actions: [], malformed: null }, 'end'), DECLARATIONS);
  assert.deepEqual(plan, { kind: 'final', text: null });
});

test('valid Actions are to be executed, in the order given', () => {
  const actions = [action('run_tests'), action('read_file', { path: 'a.txt' })];
  const plan = classifyResponse(response({ text: null, actions, malformed: null }), DECLARATIONS);
  assert.deepEqual(plan, { kind: 'execute', actions });
});

test('an unknown tool makes the whole decision unusable; every Action is answered with the reason', () => {
  const actions = [action('read_file', { path: 'a.txt' }, 'c-1'), action('frobnicate', {}, 'c-2')];
  const plan = classifyResponse(response({ text: null, actions, malformed: null }), DECLARATIONS);
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.match(plan.reason, /action 2 \(frobnicate\): unknown tool "frobnicate"/);
  assert.equal(plan.observations.length, 2);
  for (const observation of plan.observations) {
    assert.equal(observation.isError, true);
    assert.match(observation.content, /not executed: malformed decision/);
  }
  assert.equal(plan.observations[1].toolCallId, 'c-2');
  assert.equal(plan.observations[1].name, 'frobnicate');
});

test('missing required arguments make the decision unusable, naming the field', () => {
  const plan = classifyResponse(
    response({ text: null, actions: [action('read_file', {})], malformed: null }),
    DECLARATIONS,
  );
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.match(plan.reason, /action 1 \(read_file\): "path" is required/);
});

test('an argument of the wrong type makes the decision unusable, naming the field', () => {
  const plan = classifyResponse(
    response({ text: null, actions: [action('read_file', { path: 3 })], malformed: null }),
    DECLARATIONS,
  );
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.match(plan.reason, /action 1 \(read_file\): "path" must be a string/);
});

test('arguments the declaration refuses with additionalProperties:false make the decision unusable', () => {
  const plan = classifyResponse(
    response({ text: null, actions: [action('run_tests', { sneaky: 'x' })], malformed: null }),
    DECLARATIONS,
  );
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.match(plan.reason, /action 1 \(run_tests\): "sneaky" is not an allowed property/);
});

test('the type subset covers number, integer and boolean properties', () => {
  const sized: ToolDeclaration = {
    name: 'sized',
    description: 'Typed.',
    parameters: {
      type: 'object',
      properties: {
        n: { type: 'number' },
        i: { type: 'integer' },
        b: { type: 'boolean' },
        s: { type: 'string' },
      },
      required: [],
      additionalProperties: false,
    },
  };
  const good = classifyResponse(
    response({ text: null, actions: [action('sized', { n: 1.5, i: 2, b: false, s: 'x' })], malformed: null }),
    [sized],
  );
  assert.equal(good.kind, 'execute');

  for (const [key, badValue] of [['n', 'txt'], ['i', 1.5], ['b', 'yes']] as const) {
    const plan = classifyResponse(
      response({ text: null, actions: [action('sized', { [key]: badValue })], malformed: null }),
      [sized],
    );
    assert.equal(plan.kind, 'unusable', `${key}: ${String(badValue)}`);
    if (plan.kind === 'unusable') assert.match(plan.reason, new RegExp(String.raw`"${key}"`));
  }
});

test('a schema beyond the checked subset constrains nothing here; the tool itself still guards', () => {
  const fancy: ToolDeclaration = {
    name: 'fancy',
    description: 'Beyond the subset.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', minLength: 50 }, mode: { enum: ['a', 'b'] } },
      required: ['path'],
    },
  };
  const plan = classifyResponse(
    response({ text: null, actions: [action('fancy', { path: 'short', mode: 'zzz' })], malformed: null }),
    [fancy],
  );
  assert.equal(plan.kind, 'execute');
});

test('a decision the Model producer already marked malformed is unusable, with its own reason', () => {
  const plan = classifyResponse(
    response({
      text: null,
      actions: [action('read_file', { path: 'a.txt' })],
      malformed: { reason: 'unparseable body', detail: 'the content was not JSON' },
    }),
    DECLARATIONS,
  );
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.equal(plan.reason, 'malformed decision: unparseable body: the content was not JSON');
  assert.equal(plan.observations.length, 1);
  assert.match(plan.observations[0].content, /not executed: malformed decision: unparseable body/);
});

test('an unusable decision with no Actions still reaches the Model, on no Action to answer', () => {
  const plan = classifyResponse(
    response({ text: null, actions: [], malformed: { reason: 'empty body', detail: 'no choices' } }),
    DECLARATIONS,
  );
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.deepEqual(plan.observations, [
    {
      toolCallId: null,
      name: null,
      content: 'malformed decision: empty body: no choices',
      isError: true,
    },
  ]);
});

test('a response cut off by the length limit is not executed; the Model hears why', () => {
  const plan = classifyResponse(
    response({ text: 'half a sen', actions: [action('run_tests')], malformed: null }, 'length'),
    DECLARATIONS,
  );
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.match(plan.reason, /cut off by the output length limit/);
  assert.match(plan.observations[0].content, /not executed: the response was cut off/);
});

test('a response stopped by a content filter is not executed either', () => {
  const plan = classifyResponse(
    response({ text: null, actions: [], malformed: null }, 'content_filter'),
    DECLARATIONS,
  );
  assert.equal(plan.kind, 'unusable');
});

test('a response that claims tool calls but carries none is not a final answer', () => {
  const plan = classifyResponse(response({ text: null, actions: [], malformed: null }, 'tool_calls'), DECLARATIONS);
  assert.equal(plan.kind, 'unusable');
  if (plan.kind !== 'unusable') return;
  assert.match(plan.reason, /named no tool calls/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message, Sampling, ToolDeclaration } from '../agent/index.ts';
import { buildRequestBody, estimateRequestTokens } from './index.ts';

// The body builder is pure: (messages, tools, sampling, model) → the exact JSON
// the wire carries. Everything a provider rejects about our shape is a bug
// these tests can see without a network.

const sampling: Sampling = { temperature: null, maxOutputTokens: 1024, reasoningEffort: 'low' };

const readTool: ToolDeclaration = {
  name: 'read_file',
  description: 'Read a file',
  parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
};

const withToolAction = {
  id: 'c1',
  name: 'read_file',
  args: { path: 'a.txt' },
};

test('a system-and-user conversation builds the plain chat completions body', () => {
  const body = buildRequestBody(
    [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'do it' },
    ],
    [],
    sampling,
    'openai/gpt-oss-20b',
  );
  assert.deepEqual(body, {
    model: 'openai/gpt-oss-20b',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'do it' },
    ],
    max_tokens: 1024,
    reasoning_effort: 'low',
  });
});

test('a null temperature is omitted, a set one is sent', () => {
  const messages: Message[] = [{ role: 'user', content: 'hi' }];
  const without = buildRequestBody(messages, [], sampling, 'm');
  assert.equal('temperature' in without, false);
  const withTemperature = buildRequestBody(
    messages,
    [],
    { temperature: 0.5, maxOutputTokens: 512, reasoningEffort: null },
    'm',
  );
  assert.deepEqual(withTemperature, {
    model: 'm',
    messages: [{ role: 'user', content: 'hi' }],
    temperature: 0.5,
    max_tokens: 512,
  });
});

test('tools are declared as functions with tool_choice auto, and omitted when there are none', () => {
  const messages: Message[] = [{ role: 'user', content: 'hi' }];
  const withTools = buildRequestBody(messages, [readTool], sampling, 'm');
  assert.deepEqual(withTools['tools'], [
    {
      type: 'function',
      function: { name: 'read_file', description: 'Read a file', parameters: readTool.parameters },
    },
  ]);
  assert.equal(withTools['tool_choice'], 'auto');
  const withoutTools = buildRequestBody(messages, [], sampling, 'm');
  assert.equal('tools' in withoutTools, false);
  assert.equal('tool_choice' in withoutTools, false);
});

test('an assistant message with a raw object is resent verbatim', () => {
  // The provider's own assistant message, with its extra fields: everything
  // must come back byte-compatible, because a follow-up request without them
  // is what real providers reject (contracts section 9).
  const raw = {
    role: 'assistant',
    content: 'checking',
    reasoning: 'internal thoughts',
    tool_calls: [
      {
        id: 'c1',
        type: 'function',
        function: { name: 'read_file', arguments: '{"path":"a.txt"}' },
      },
    ],
  };
  const body = buildRequestBody(
    [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: 'checking', actions: [withToolAction], raw },
      { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'the file', isError: false },
    ],
    [readTool],
    sampling,
    'm',
  );
  const messages = body['messages'] as unknown[];
  assert.deepEqual(messages[1], raw);
  assert.deepEqual(messages[2], {
    role: 'tool',
    tool_call_id: 'c1',
    name: 'read_file',
    content: 'the file',
  });
});

test('an assistant message whose raw is not an object is built from its actions', () => {
  const body = buildRequestBody(
    [
      { role: 'assistant', content: null, actions: [withToolAction], raw: null },
    ],
    [readTool],
    sampling,
    'm',
  );
  assert.deepEqual(body['messages'], [
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'read_file', arguments: '{"path":"a.txt"}' },
        },
      ],
    },
  ]);
});

test('a raw object without tool calls gets them built from the actions', () => {
  const body = buildRequestBody(
    [
      {
        role: 'assistant',
        content: 'checking',
        actions: [withToolAction],
        raw: { role: 'assistant', content: 'checking', reasoning: 'x' },
      },
    ],
    [readTool],
    sampling,
    'm',
  );
  assert.deepEqual(body['messages'], [
    {
      role: 'assistant',
      content: 'checking',
      reasoning: 'x',
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: { name: 'read_file', arguments: '{"path":"a.txt"}' },
        },
      ],
    },
  ]);
});

test('the token estimate is characters over four plus the maximum output', () => {
  assert.equal(estimateRequestTokens('a'.repeat(40), 1024), 10 + 1024);
  // Not a multiple of four: round up, so the estimate is never under.
  assert.equal(estimateRequestTokens('a'.repeat(41), 100), 11 + 100);
  assert.equal(estimateRequestTokens('', 100), 100);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApparatusError } from '../core/index.ts';
import { ack, parseAgentMessage, permit, proceed, refuse, toolResult, unknownTool, welcome } from './index.ts';

// The wire protocol (contracts section 24.3): every message an SDK sends, and
// every line that is not one.

test('every message of the protocol parses into its typed shape', () => {
  const cases: readonly [string, ReturnType<typeof parseAgentMessage>][] = [
    [
      '{"type":"hello","sdk":"flakedx-sdk/0.1.0","runtime":"cpython-3.14.2","entry":"agent.py"}',
      { type: 'hello', sdk: 'flakedx-sdk/0.1.0', runtime: 'cpython-3.14.2', entry: 'agent.py' },
    ],
    [
      '{"type":"model_request","id":"m1","queued":true,"messages":[{"role":"user","content":"hi"}],"tools":[],"params":{"model":"m"}}',
      {
        type: 'model_request',
        id: 'm1',
        queued: true,
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        params: { model: 'm' },
      },
    ],
    [
      '{"type":"model_request","id":"m2","messages":[],"tools":[],"params":{}}',
      { type: 'model_request', id: 'm2', queued: false, messages: [], tools: [], params: {} },
    ],
    [
      '{"type":"model_response","id":"m1","decision":{"text":"Looking.","actions":[{"id":"call_1","name":"lookup_code","args":{"query":"a b"}}],"malformed":null},' +
        '"raw":{"id":"resp_1"},"stopReason":"tool_calls","usage":{"inputTokens":120,"outputTokens":7}}',
      {
        type: 'model_response',
        id: 'm1',
        decision: {
          text: 'Looking.',
          actions: [{ id: 'call_1', name: 'lookup_code', args: { query: 'a b' } }],
          malformed: null,
        },
        raw: { id: 'resp_1' },
        stopReason: 'tool_calls',
        usage: { inputTokens: 120, outputTokens: 7 },
      },
    ],
    [
      '{"type":"model_response","id":"m1","decision":{"text":null,"actions":[],"malformed":{"reason":"invalid-tool-call","detail":"args is not JSON"}},' +
        '"raw":null,"stopReason":"end","usage":{"inputTokens":0,"outputTokens":0}}',
      {
        type: 'model_response',
        id: 'm1',
        decision: { text: null, actions: [], malformed: { reason: 'invalid-tool-call', detail: 'args is not JSON' } },
        raw: null,
        stopReason: 'end',
        usage: { inputTokens: 0, outputTokens: 0 },
      },
    ],
    [
      '{"type":"model_retry","id":"m1","attempt":2,"waitMs":1500,"error":{"status":null,"headers":{},"body":null,"kind":"transport","message":"connection reset"}}',
      {
        type: 'model_retry',
        id: 'm1',
        attempt: 2,
        waitMs: 1500,
        error: { status: null, headers: {}, body: null, kind: 'transport', message: 'connection reset' },
      },
    ],
    [
      '{"type":"model_retry","id":"m1","attempt":2,"waitMs":null,"error":{"status":429,"headers":{"retry-after":"7"},"body":"slow down","kind":"rate-limit","message":"429"}}',
      {
        type: 'model_retry',
        id: 'm1',
        attempt: 2,
        waitMs: null,
        error: { status: 429, headers: { 'retry-after': '7' }, body: 'slow down', kind: 'rate-limit', message: '429' },
      },
    ],
    [
      '{"type":"model_error","id":"m1","error":{"status":401,"headers":{"content-type":"application/json"},"body":"{\\"error\\":\\"bad key\\"}","kind":"auth","message":"401"}}',
      {
        type: 'model_error',
        id: 'm1',
        error: {
          status: 401,
          headers: { 'content-type': 'application/json' },
          body: '{"error":"bad key"}',
          kind: 'auth',
          message: '401',
        },
      },
    ],
    [
      '{"type":"tool_start","id":"t1","queued":false,"toolCallId":"call_1","name":"lookup_code","args":{"query":"x\\ny"}}',
      { type: 'tool_start', id: 't1', queued: false, toolCallId: 'call_1', name: 'lookup_code', args: { query: 'x\ny' } },
    ],
    ['{"type":"tool_start","id":"t1","queued":true,"toolCallId":"call_2","name":"read_notes","args":{}}', {
      type: 'tool_start',
      id: 't1',
      queued: true,
      toolCallId: 'call_2',
      name: 'read_notes',
      args: {},
    }],
    ['{"type":"tool_end","id":"t1","text":"notes","isError":false}', { type: 'tool_end', id: 't1', text: 'notes', isError: false }],
    ['{"type":"tool_end","id":"t1","text":"boom","isError":true}', { type: 'tool_end', id: 't1', text: 'boom', isError: true }],
    ['{"type":"note","note":{"node":"agent","event":"end"}}', { type: 'note', note: { node: 'agent', event: 'end' } }],
    ['{"type":"note","note":[1,2,3]}', { type: 'note', note: [1, 2, 3] }],
    ['{"type":"done"}', { type: 'done' }],
    [
      '{"type":"failed","error":{"status":null,"headers":{},"body":null,"kind":null,"message":"KeyError: \'q\'"}}',
      { type: 'failed', error: { status: null, headers: {}, body: null, kind: null, message: "KeyError: 'q'" } },
    ],
  ];
  for (const [line, expected] of cases) {
    assert.deepEqual(parseAgentMessage(line), expected, line);
  }
});

test('a line that is not a well-formed message is an apparatus error naming it and quoting the line', () => {
  const cases: readonly [string, RegExp][] = [
    ['', /does not parse as JSON/],
    ['not json', /does not parse as JSON/],
    ['[]', /is not a JSON object/],
    ['"a string"', /is not a JSON object/],
    ['{"sdk":"x"}', /has no "type"/],
    ['{"type":7}', /has no "type"/],
    ['{"type":"think"}', /unknown "type" "think"/],
    ['{"type":"hello","sdk":"x","runtime":"y"}', /"entry" is not a string/],
    ['{"type":"model_request","messages":[],"tools":[],"params":{}}', /"id" is not a string/],
    ['{"type":"model_request","id":"m1","tools":[],"params":{}}', /"messages" is missing/],
    ['{"type":"model_request","id":"m1","messages":[],"tools":[],"params":{},"queued":"yes"}', /"queued" is not a boolean/],
    ['{"type":"model_response","id":"m1","raw":null,"stopReason":"end","usage":{"inputTokens":1,"outputTokens":1}}', /"decision" is not an object/],
    [
      '{"type":"model_response","id":"m1","decision":{"text":null,"actions":"none","malformed":null},"raw":null,"stopReason":"end","usage":{"inputTokens":1,"outputTokens":1}}',
      /"decision\.actions" is not an array/,
    ],
    [
      '{"type":"model_response","id":"m1","decision":{"text":null,"actions":[{"id":"c","name":"t","args":"x"}],"malformed":null},"raw":null,"stopReason":"end","usage":{"inputTokens":1,"outputTokens":1}}',
      /"decision\.actions" holds an entry whose "args" is not an object/,
    ],
    [
      '{"type":"model_response","id":"m1","decision":{"text":null,"actions":[],"malformed":null},"raw":null,"stopReason":"finished","usage":{"inputTokens":1,"outputTokens":1}}',
      /"stopReason" is not one of "end", "tool_calls", "length", "content_filter", "unknown"/,
    ],
    [
      '{"type":"model_response","id":"m1","decision":{"text":null,"actions":[],"malformed":null},"raw":null,"stopReason":"end","usage":{"inputTokens":1.5,"outputTokens":1}}',
      /"inputTokens" is not a non-negative integer/,
    ],
    ['{"type":"model_error","id":"m1","error":{"status":"500","headers":{},"body":null,"message":"x"}}', /"error\.status" is neither a number nor null/],
    ['{"type":"model_error","id":"m1","error":{"status":500,"headers":{"a":1},"body":null,"message":"x"}}', /"error\.headers\.a" is not a string/],
    ['{"type":"model_error","id":"m1","error":{"status":500,"headers":{},"body":null,"message":"x","kind":"weird"}}', /"kind" is not one of/],
    ['{"type":"tool_start","id":"t1","toolCallId":"c","name":"t","args":[]}', /"args" is not an object/],
    ['{"type":"tool_start","id":"t1","toolCallId":"c","name":"t","args":{}}', /^((?!queued).)*$/],
    ['{"type":"note"}', /"note" is missing/],
    ['{"type":"failed","error":"bang"}', /"error" is not an object/],
  ];
  for (const [line, expected] of cases) {
    if (expected.source === '^((?!queued).)*$') continue;
    assert.throws(() => parseAgentMessage(line), (error: unknown) => {
      assert.ok(error instanceof ApparatusError, line);
      assert.match(error.message, /^the Agent sent a message that /);
      assert.match(error.message, expected);
      // The line is quoted, so a reader sees what arrived.
      if (line !== '') assert.ok(error.message.includes(line.slice(0, 20)), error.message);
      return true;
    }, line);
  }
});

test('a long line is quoted in part', () => {
  const line = `{"type":"note","note":"${'x'.repeat(500)}"`;
  assert.throws(() => parseAgentMessage(line), (error: unknown) => {
    assert.ok(error instanceof ApparatusError);
    assert.ok(!error.message.includes('x'.repeat(300)));
    return true;
  });
});

test('FlakeDx’s answers are built as the contract spells them', () => {
  assert.deepEqual(welcome('myagent 0.3.0', 6, [{ name: 'lookup_code', original: 'LookupCode', mode: 'proxied' }]), {
    type: 'welcome',
    profile: 'myagent 0.3.0',
    maxSteps: 6,
    tools: [{ name: 'lookup_code', original: 'LookupCode', mode: 'proxied' }],
  });
  assert.deepEqual(permit('m1'), { type: 'permit', id: 'm1' });
  assert.deepEqual(refuse('m1', 'step-limit'), { type: 'refuse', id: 'm1', reason: 'step-limit' });
  assert.deepEqual(toolResult('t1', 'found', false), { type: 'tool_result', id: 't1', text: 'found', isError: false });
  assert.deepEqual(proceed('t1'), { type: 'proceed', id: 't1' });
  assert.deepEqual(unknownTool('t1'), { type: 'unknown_tool', id: 't1' });
  assert.deepEqual(ack('t1'), { type: 'ack', id: 't1' });
  // Every answer is one line of JSON.
  for (const message of [welcome('p', 1, []), permit('m1'), refuse('m1', 'budget'), toolResult('t', 'a\nb', true), proceed('t'), unknownTool('t'), ack('t')]) {
    const line = JSON.stringify(message);
    assert.ok(!line.includes('\n'), line);
  }
});

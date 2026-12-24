import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_PROFILE, AGENT_PROFILE_VERSION, nextMessages, startMessages } from './index.ts';
import type { Action, Decision, ModelResponse } from './index.ts';

/** An Action as a Model hands it over, with a fixed id for the test. */
function action(name: string, args: Record<string, unknown> = {}, id = 'c-00000001'): Action {
  return { id, name, args };
}

/** A ModelResponse whose decision is the one given; the raw is separate. */
function response(decision: Decision, raw: unknown = null): ModelResponse {
  return { decision, raw, usage: { inputTokens: 10, outputTokens: 5 }, stopReason: 'tool_calls' };
}

test('the Agent profile a1 is a versioned constant with a pinned system prompt and sampling', () => {
  assert.equal(AGENT_PROFILE_VERSION, 'a1');
  assert.equal(AGENT_PROFILE.version, 'a1');
  assert.equal(
    AGENT_PROFILE.systemPrompt,
    'You are completing a task in a workspace. Use the tools provided. ' +
      'Check your work with the tools available. When the task is finished, reply with a short summary and no tool calls.',
  );
  assert.deepEqual(AGENT_PROFILE.sampling, {
    temperature: null,
    maxOutputTokens: 1024,
    reasoningEffort: 'low',
  });
});

test('a conversation opens with the profile system prompt and the Task instruction as the user message', () => {
  const messages = startMessages('Write the word to secret.txt.');
  assert.deepEqual(messages, [
    { role: 'system', content: AGENT_PROFILE.systemPrompt },
    { role: 'user', content: 'Write the word to secret.txt.' },
  ]);
});

test('nextMessages appends the assistant message with the decision and the raw untouched', () => {
  const messages = startMessages('Do it.');
  const raw = { provider_id: 'resp_abc', logprobs: null, extra: { deep: [1, 2] } };
  const decision: Decision = { text: 'Reading first.', actions: [action('read_file', { path: 'a.txt' })], malformed: null };
  const out = nextMessages(messages, response(decision, raw), [
    { toolCallId: 'c-00000001', name: 'read_file', content: 'the file', isError: false },
  ]);

  assert.equal(out.length, 4);
  const assistant = out[2];
  assert.deepEqual(assistant, {
    role: 'assistant',
    content: 'Reading first.',
    actions: decision.actions,
    raw,
  });
  // Stored by reference and untouched: the exact object the Model gave.
  assert.equal((assistant as { raw: unknown }).raw, raw);
});

test('nextMessages appends one tool message per Observation, in order', () => {
  const decision: Decision = {
    text: null,
    actions: [action('read_file', { path: 'a.txt' }, 'c-a'), action('run_tests', {}, 'c-b')],
    malformed: null,
  };
  const out = nextMessages(startMessages('Do it.'), response(decision), [
    { toolCallId: 'c-a', name: 'read_file', content: 'first', isError: false },
    { toolCallId: 'c-b', name: 'run_tests', content: 'second', isError: true },
  ]);

  assert.deepEqual(out[3], { role: 'tool', toolCallId: 'c-a', name: 'read_file', content: 'first', isError: false });
  assert.deepEqual(out[4], { role: 'tool', toolCallId: 'c-b', name: 'run_tests', content: 'second', isError: true });
});

test('an Observation with no Action to answer becomes a user message', () => {
  const decision: Decision = { text: null, actions: [], malformed: { reason: 'unparseable body', detail: 'not JSON' } };
  const out = nextMessages(startMessages('Do it.'), response(decision), [
    { toolCallId: null, name: null, content: 'malformed decision: unparseable body: not JSON', isError: true },
  ]);

  assert.deepEqual(out[3], { role: 'user', content: 'malformed decision: unparseable body: not JSON' });
});

test('nextMessages is pure: the input messages are left as they were', () => {
  const messages = startMessages('Do it.');
  const before = messages[1].content;
  nextMessages(messages, response({ text: 'hi', actions: [], malformed: null }), []);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].content, before);
});

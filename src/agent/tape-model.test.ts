import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type JsonValue, type Services } from '../core/index.ts';
import { readTape, TapeWriter, TAPE_SCHEMA_VERSION } from '../tape/index.ts';
import type { TapeEvent } from '../tape/index.ts';
import { tapeModel } from './index.ts';

type T = import('node:test').TestContext;

/**
 * A real Tape on disk holding the given `model_response` payloads, so the
 * model replays exactly what a reader would verify.
 */
async function makeTape(
  t: T,
  responses: JsonValue[],
): Promise<{ events: TapeEvent[]; readBlob: (hash: string) => Promise<string> }> {
  const time = createVirtualTime();
  const services: Services = { clock: time.clock, sleeper: time.sleeper, rng: createRng(5) };
  const sampleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-tape-model-'));
  t.after(() => fs.rmSync(sampleDir, { recursive: true, force: true }));
  const writer = await TapeWriter.open({
    sampleDir,
    services,
    started: {
      sampleId: 's-000000000001',
      kind: 'run',
      parent: null,
      drawSeed: 7,
      clockOffsetMs: 0,
      agentProfileVersion: 'a1',
      modelIdentity: 'policy/some-task',
    },
  });
  for (const data of responses) {
    await writer.append('model_response', data);
  }
  const read = await readTape(sampleDir, services);
  assert.equal(read.ok, true);
  return { events: read.events, readBlob: read.readBlob };
}

test('a Tape Model answers with the recorded responses, by Step, in order', async (t) => {
  const { events } = await makeTape(t, [
    {
      decision: { text: null, actions: [{ id: 'c-1', name: 'run_tests', args: {} }], malformed: null },
      raw: { id: 'resp_1' },
      stopReason: 'tool_calls',
      usage: { inputTokens: 10, outputTokens: 20 },
    },
    {
      decision: { text: 'All done.', actions: [], malformed: null },
      raw: { id: 'resp_2' },
      stopReason: 'end',
      usage: { inputTokens: 30, outputTokens: 5 },
    },
  ]);
  const model = tapeModel(events);

  const first = await model.complete({ messages: [], tools: [] });
  assert.deepEqual(first, {
    decision: { text: null, actions: [{ id: 'c-1', name: 'run_tests', args: {} }], malformed: null },
    raw: { id: 'resp_1' },
    usage: { inputTokens: 10, outputTokens: 20 },
    stopReason: 'tool_calls',
  });
  const second = await model.complete({ messages: [], tools: [] });
  assert.equal(second.decision.text, 'All done.');
  assert.deepEqual(second.raw, { id: 'resp_2' });
});

test('a Tape Model carries the recorded identity and a descriptive sampling', async (t) => {
  const { events } = await makeTape(t, [
    { decision: { text: null, actions: [], malformed: null }, raw: null, stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 } },
  ]);
  const model = tapeModel(events);
  assert.equal(model.meta.provider, 'tape');
  assert.equal(model.meta.model, 'policy/some-task');
});

test('a Tape Model that runs past its recording is an apparatus error naming the Step', async (t) => {
  const { events } = await makeTape(t, [
    { decision: { text: 'done', actions: [], malformed: null }, raw: null, stopReason: 'end', usage: { inputTokens: 0, outputTokens: 0 } },
  ]);
  const model = tapeModel(events);
  await model.complete({ messages: [], tools: [] });
  await assert.rejects(model.complete({ messages: [], tools: [] }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /step 2/);
    return true;
  });
});

test('an oversized recorded answer replays whole when a blob reader is given', async (t) => {
  // A final answer over the inline limit: the writer moved it to a blob, so
  // the event holds only a reference until a reader resolves it.
  const bigText = 'x'.repeat(70_000);
  const { events, readBlob } = await makeTape(t, [
    {
      decision: { text: bigText, actions: [], malformed: null },
      raw: null,
      stopReason: 'end',
      usage: { inputTokens: 0, outputTokens: 70_000 },
    },
  ]);
  const referenced = events[1].data as unknown as { decision: { text: { blob: string } } };
  assert.ok(typeof referenced.decision.text === 'object' && referenced.decision.text !== null);

  const model = tapeModel(events, readBlob);
  const answer = await model.complete({ messages: [], tools: [] });
  assert.equal(answer.decision.text, bigText);

  // Without a reader the reference is what the event holds; nothing is invented.
  const bare = tapeModel(events);
  const bareAnswer = await bare.complete({ messages: [], tools: [] });
  assert.deepEqual((bareAnswer.decision.text as unknown as { blob: string }).blob, referenced.decision.text.blob);
});

test('the schema version of the tape the model replays is the current one', async () => {
  assert.equal(TAPE_SCHEMA_VERSION, 1);
});

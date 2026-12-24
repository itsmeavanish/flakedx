import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  canonicalJson,
  createRng,
  createVirtualTime,
  sha256Hex,
  type Services,
  type VirtualTime,
} from '../core/index.ts';
import { TapeWriter, readTape, type SampleStarted } from './index.ts';

const servicesOn = (time: VirtualTime): Services => ({
  clock: time.clock,
  rng: createRng(1),
  sleeper: time.sleeper,
});

const started: SampleStarted = {
  sampleId: 's-000000000001',
  kind: 'run',
  parent: null,
  drawSeed: 20261222,
  clockOffsetMs: 0,
  agentProfileVersion: 'a1',
  modelIdentity: 'groq/openai/gpt-oss-20b',
};

/** A fresh empty directory per test, removed afterwards. */
async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'flakedx-tape-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

const readLines = async (path: string): Promise<string[]> =>
  (await readFile(path, 'utf8')).split('\n').filter((line) => line !== '');

test('open writes sample_started as the only line of events.jsonl', async (t) => {
  const root = await tempDir(t);
  const sampleDir = join(root, 'samples', started.sampleId); // absent: open creates it
  const time = createVirtualTime(1_000);
  await TapeWriter.open({ sampleDir, services: servicesOn(time), started });

  const lines = await readLines(join(sampleDir, 'events.jsonl'));
  assert.equal(lines.length, 1);
  const event = JSON.parse(lines[0]) as Record<string, unknown>;
  assert.equal(event.kind, 'sample_started');
  assert.equal(event.seq, 1);
  assert.equal(event.prev, 'genesis');
  assert.equal(event.t, 1_000);
  assert.equal(event.step, null);
  assert.deepEqual(event.data, {
    schemaVersion: 1,
    sampleId: 's-000000000001',
    kind: 'run',
    parent: null,
    drawSeed: 20261222,
    clockOffsetMs: 0,
    agentProfileVersion: 'a1',
    modelIdentity: 'groq/openai/gpt-oss-20b',
  });
});

test('open refuses a sample directory that already has an events.jsonl', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await assert.rejects(
    TapeWriter.open({ sampleDir, services: servicesOn(time), started }),
    /already holds a Tape/,
  );
});

/** A tape with one full step-plus-change of event kinds, unfinished. */
async function writtenTape(
  sampleDir: string,
  time: VirtualTime,
): Promise<void> {
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await writer.append('model_request', { messages: 1 });
  time.clock.advance(10);
  await writer.append('model_response', { decision: { text: null, actions: [] } });
  time.clock.advance(10);
  await writer.append('action', { id: 'c-00000001', name: 'read_file', args: { path: 'a.txt' } });
  time.clock.advance(10);
  await writer.append('observation', { toolCallId: 'c-00000001', text: 'hello' });
  time.clock.advance(10);
  await writer.append('note', { what: 'about to finish' });
}

test('readTape verifies the chain: seq, prev, hash, injected t and stored step', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime(5_000);
  await writtenTape(sampleDir, time);

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true);
  assert.equal(tape.tornTail, null);
  assert.equal(tape.firstBadEvent, null);
  assert.equal(tape.events.length, 6);

  // seq runs 1..6 and each prev is the previous hash, genesis first
  assert.deepEqual(
    tape.events.map((event) => event.seq),
    [1, 2, 3, 4, 5, 6],
  );
  assert.equal(tape.events[0].prev, 'genesis');
  for (let i = 1; i < tape.events.length; i++) {
    assert.equal(tape.events[i].prev, tape.events[i - 1].hash);
  }

  // the hash is the SHA-256 of the canonical JSON of the event without hash,
  // recomputed here from the contracts' definition
  for (const event of tape.events) {
    const { seq, prev, t, step, kind, data } = event;
    assert.equal(event.hash, sha256Hex(canonicalJson({ seq, prev, t, step, kind, data })));
  }

  // t comes from the injected clock: open and the first append share a reading,
  // then virtual time advances by 10 ms per event
  assert.deepEqual(
    tape.events.map((event) => event.t),
    [5_000, 5_000, 5_010, 5_020, 5_030, 5_040],
  );

  // the stored step follows the model_response boundary
  assert.deepEqual(
    tape.events.map((event) => event.step),
    [null, null, 1, 1, 1, 1],
  );
});

test('readTape throws when events.jsonl cannot be read at all', async (t) => {
  const sampleDir = await tempDir(t);
  await assert.rejects(
    readTape(sampleDir, servicesOn(createVirtualTime())),
    /cannot be read/,
  );
});

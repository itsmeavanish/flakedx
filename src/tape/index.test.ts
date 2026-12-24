import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createRng,
  createVirtualTime,
  type Services,
  type VirtualTime,
} from '../core/index.ts';
import { TapeWriter, type SampleStarted } from './index.ts';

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

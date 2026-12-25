import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  canonicalJson,
  createRng,
  createVirtualTime,
  sha256Hex,
  type JsonValue,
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
  agentProfileVersion: 'a2',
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
    agentProfileVersion: 'a2',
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

/** Rewrites line `lineNo` (1-based) of events.jsonl from the parsed event. */
async function rewriteLine(
  sampleDir: string,
  lineNo: number,
  change: (event: Record<string, unknown>) => void,
): Promise<void> {
  const path = join(sampleDir, 'events.jsonl');
  const lines = (await readFile(path, 'utf8')).split('\n');
  const event = JSON.parse(lines[lineNo - 1]) as Record<string, unknown>;
  change(event);
  lines[lineNo - 1] = JSON.stringify(event);
  await writeFile(path, lines.join('\n'));
}

test('a changed byte in a middle event fails verification and names that event', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await writtenTape(sampleDir, time);
  await rewriteLine(sampleDir, 3, (event) => {
    (event.data as Record<string, unknown>).name = 'write_file';
  });

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, false);
  assert.ok(tape.tornTail === null);
  assert.equal(tape.firstBadEvent?.line, 3);
  assert.equal(tape.firstBadEvent?.seq, 3);
  assert.equal(tape.firstBadEvent?.reason, 'hash-mismatch');
  // the verified prefix before the bad event is still returned
  assert.equal(tape.events.length, 2);
});

test('a changed byte in the first event names the first event', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await writtenTape(sampleDir, time);
  await rewriteLine(sampleDir, 1, (event) => {
    (event.data as Record<string, unknown>).drawSeed = 1;
  });

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, false);
  assert.equal(tape.firstBadEvent?.line, 1);
  assert.equal(tape.firstBadEvent?.seq, 1);
  assert.equal(tape.firstBadEvent?.reason, 'hash-mismatch');
  assert.equal(tape.events.length, 0);
});

test('a tampered prev caught even when the tamperer recomputes the hash', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await writtenTape(sampleDir, time);
  await rewriteLine(sampleDir, 3, (event) => {
    event.prev = '0'.repeat(64);
    const unsigned = {
      seq: event.seq,
      prev: event.prev,
      t: event.t,
      step: event.step,
      kind: event.kind,
      data: event.data,
    } as unknown as JsonValue; // parsed JSON, so it is a JSON value
    event.hash = sha256Hex(canonicalJson(unsigned));
  });

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, false);
  assert.equal(tape.firstBadEvent?.reason, 'prev-mismatch');
  assert.equal(tape.firstBadEvent?.seq, 3);
});

test('a final line without a newline is ignored and reported as a torn tail', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await writtenTape(sampleDir, time);
  const path = join(sampleDir, 'events.jsonl');
  await writeFile(path, '{"seq":7,"prev"', { flag: 'a' }); // a crash mid-write

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true);
  assert.equal(tape.events.length, 6);
  assert.equal(tape.tornTail?.line, 7);
  assert.equal(tape.tornTail?.reason, 'missing-newline');
});

test('a final line that does not parse is ignored and reported as a torn tail', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await writtenTape(sampleDir, time);
  const path = join(sampleDir, 'events.jsonl');
  await writeFile(path, 'not json at all\n', { flag: 'a' });

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true);
  assert.equal(tape.events.length, 6);
  assert.equal(tape.tornTail?.line, 7);
  assert.equal(tape.tornTail?.reason, 'unparseable');
});

test('an unparseable line that is not the final one breaks the chain', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await writtenTape(sampleDir, time);
  const path = join(sampleDir, 'events.jsonl');
  const lines = (await readFile(path, 'utf8')).split('\n');
  lines[2] = 'garbage';
  await writeFile(path, lines.join('\n'));

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, false);
  assert.equal(tape.firstBadEvent?.line, 3);
  assert.equal(tape.firstBadEvent?.seq, null);
  assert.equal(tape.firstBadEvent?.reason, 'unparseable');
});

test('a payload over 64 KiB becomes a content-addressed blob that round-trips', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  const big = `start ${'x'.repeat(70_000)} end`;
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await writer.append('observation', { toolCallId: 'c-00000001', text: big });

  const log = await readFile(join(sampleDir, 'events.jsonl'), 'utf8');
  assert.ok(!log.includes('xxxx'), 'the oversized payload is not inline');
  const event = JSON.parse(log.trimEnd().split('\n')[1]) as {
    data: { text: { blob: string; bytes: number } };
  };
  assert.equal(event.data.text.bytes, Buffer.byteLength(big));
  const blobHash = event.data.text.blob;
  assert.equal(blobHash, sha256Hex(big));
  assert.equal(await readFile(join(sampleDir, 'blobs', blobHash), 'utf8'), big);

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true); // the chain covers the reference, not the bytes
  assert.equal(await tape.readBlob(blobHash), big);
});

test('a payload nested deep and one of exactly 64 KiB stay inline', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  const exactly = 'y'.repeat(65_536);
  const heavy = 'z'.repeat(65_537);
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await writer.append('observation', {
    toolCallId: 'c-00000001',
    parts: [{ text: exactly }, [heavy]],
  });

  const log = await readFile(join(sampleDir, 'events.jsonl'), 'utf8');
  assert.ok(log.includes(exactly), 'a 64 KiB payload is inline');
  assert.ok(!log.includes(heavy.slice(0, 100)), 'a nested over-size payload is extracted');
  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true);
  const parts = (tape.events[1].data as { parts: [{ text: string }, [{ blob: string }]] }).parts;
  assert.equal(parts[0].text, exactly);
  const blobHash = parts[1][0].blob;
  assert.equal(await tape.readBlob(blobHash), heavy);
});

test('readBlob refuses a name that is not a hash', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await writtenTape(sampleDir, time);
  const tape = await readTape(sampleDir, servicesOn(time));
  await assert.rejects(tape.readBlob('../../events.jsonl'), /not a blob hash/);
});

const API_KEY = 'gsk_ABC123XYZ456';

test('a configured secret never reaches the log, and the chain covers the redacted form', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  const writer = await TapeWriter.open({
    sampleDir,
    services: servicesOn(time),
    started,
    secrets: [API_KEY, ''], // an empty secret is ignored
  });
  const event = await writer.append('observation', {
    toolCallId: 'c-00000001',
    text: `ran with ${API_KEY} and again ${API_KEY}`,
    nested: { deeper: [`key=${API_KEY}`] },
  });

  const log = await readFile(join(sampleDir, 'events.jsonl'), 'utf8');
  assert.ok(!log.includes(API_KEY), 'the secret is not on the disk');
  assert.ok(log.includes('[redacted]'));
  const observation = event.data as { text: string; nested: { deeper: string[] } };
  assert.equal(observation.text, 'ran with [redacted] and again [redacted]');
  assert.deepEqual(observation.nested.deeper, ['key=[redacted]']);

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true); // the hash was computed over the redacted form
});

test('a secret inside an oversized payload is redacted in the blob too', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  const writer = await TapeWriter.open({
    sampleDir,
    services: servicesOn(time),
    started,
    secrets: [API_KEY],
  });
  const big = `${API_KEY} ${'x'.repeat(70_000)}`;
  const event = await writer.append('observation', { text: big });

  const log = await readFile(join(sampleDir, 'events.jsonl'), 'utf8');
  assert.ok(!log.includes(API_KEY));
  const { blob } = (event.data as { text: { blob: string } }).text;
  const stored = await readFile(join(sampleDir, 'blobs', blob), 'utf8');
  assert.ok(!stored.includes(API_KEY), 'the blob holds the redacted form');
  assert.ok(stored.startsWith('[redacted] '));
  assert.equal(stored.length, big.length - API_KEY.length + '[redacted]'.length);

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(await tape.readBlob(blob), stored);
});

test('finish records the outcome, the cost and the injected-clock duration', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime(10_000);
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await writer.append('model_request', { messages: 1 });
  await writer.append('model_response', { decision: null });
  time.clock.advance(250);
  const finished = await writer.finish({
    outcome: 'pass',
    void: null,
    incomplete: false,
    requests: 2,
    tokens: 1_500,
  });

  assert.equal(finished.kind, 'sample_finished');
  assert.deepEqual(finished.data, {
    outcome: 'pass',
    void: null,
    incomplete: false,
    requests: 2,
    tokens: 1_500,
    durationMs: 250,
  });

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true);
  const last = tape.events[tape.events.length - 1];
  assert.equal(last.kind, 'sample_finished');
  assert.deepEqual(last.data, finished.data);
});

test('finish records a Void instead of an Outcome', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  const finished = await writer.finish({
    outcome: null,
    void: 'unreadable response body',
    incomplete: false,
    requests: 1,
    tokens: 30,
  });
  assert.deepEqual(finished.data, {
    outcome: null,
    void: 'unreadable response body',
    incomplete: false,
    requests: 1,
    tokens: 30,
    durationMs: 0,
  });
});

test('finish refuses both an outcome and a void, and refuses neither', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await assert.rejects(
    writer.finish({ outcome: 'pass', void: 'transport', incomplete: false, requests: 1, tokens: 1 }),
    /exactly one of an outcome or a void/,
  );
  await assert.rejects(
    writer.finish({ outcome: null, void: null, incomplete: false, requests: 1, tokens: 1 }),
    /exactly one of an outcome or a void/,
  );
});

test('a finished Tape accepts no further events', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await writer.finish({ outcome: 'fail', void: null, incomplete: false, requests: 1, tokens: 1 });
  await assert.rejects(writer.append('note', { what: 'late' }), /already finished/);
  await assert.rejects(
    writer.finish({ outcome: 'fail', void: null, incomplete: false, requests: 1, tokens: 1 }),
    /already finished/,
  );
  // and nothing after the failed finishes above was written
  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.events.length, 2);
});

/** A tape with three model responses and actions and observations around them. */
async function threeStepTape(sampleDir: string, time: VirtualTime): Promise<void> {
  const writer = await TapeWriter.open({ sampleDir, services: servicesOn(time), started });
  await writer.append('model_request', { messages: 1 });
  await writer.append('model_response', { decision: { text: 'first' } });
  await writer.append('action', { id: 'c-00000001', name: 'read_file' });
  await writer.append('observation', { toolCallId: 'c-00000001', text: 'one' });
  await writer.append('model_request', { messages: 3 });
  await writer.append('model_response', { decision: { text: 'second' } });
  await writer.append('action', { id: 'c-00000002', name: 'run_tests' });
  await writer.append('observation', { toolCallId: 'c-00000002', text: 'two' });
  await writer.append('action', { id: 'c-00000003', name: 'read_file' });
  await writer.append('observation', { toolCallId: 'c-00000003', text: 'three' });
  await writer.append('model_response', { decision: { text: 'third' } });
  await writer.append('action', { id: 'c-00000004', name: 'write_file' });
  await writer.append('observation', { toolCallId: 'c-00000004', text: 'four' });
  await writer.append('verifier', { exitCode: 0, outcome: 'pass' });
  await writer.finish({
    outcome: 'pass',
    void: null,
    incomplete: false,
    requests: 3,
    tokens: 900,
  });
}

test('Steps are derived from the three model responses, with the right members', async (t) => {
  const sampleDir = await tempDir(t);
  const time = createVirtualTime();
  await threeStepTape(sampleDir, time);

  const tape = await readTape(sampleDir, servicesOn(time));
  assert.equal(tape.ok, true);
  assert.equal(tape.events.length, 16); // started + 15 recorded events

  assert.deepEqual(
    tape.steps.map((step) => step.step),
    [1, 2, 3],
  );

  // Step 1: first response, its action and observation, up to the second response
  const [first, second, third] = tape.steps;
  assert.deepEqual(
    first.actions.map((event) => (event.data as { id: string }).id),
    ['c-00000001'],
  );
  assert.deepEqual(
    first.observations.map((event) => (event.data as { toolCallId: string }).toolCallId),
    ['c-00000001'],
  );
  assert.deepEqual(
    first.events.map((event) => event.seq),
    [3, 4, 5, 6],
  );

  // Step 2: two actions with their observations
  assert.deepEqual(
    second.actions.map((event) => (event.data as { id: string }).id),
    ['c-00000002', 'c-00000003'],
  );
  assert.deepEqual(
    second.observations.map((event) => (event.data as { toolCallId: string }).toolCallId),
    ['c-00000002', 'c-00000003'],
  );
  assert.deepEqual(
    second.events.map((event) => event.seq),
    [7, 8, 9, 10, 11],
  );

  // Step 3 runs to the end of the tape
  assert.deepEqual(
    third.actions.map((event) => (event.data as { id: string }).id),
    ['c-00000004'],
  );
  assert.deepEqual(
    third.observations.map((event) => (event.data as { toolCallId: string }).toolCallId),
    ['c-00000004'],
  );
  assert.deepEqual(
    third.events.map((event) => event.seq),
    [12, 13, 14, 15, 16],
  );
  assert.equal(third.events[third.events.length - 1].kind, 'sample_finished');

  // anything before the first model response belongs to no Step
  const inSteps = new Set(tape.steps.flatMap((step) => step.events.map((event) => event.seq)));
  assert.deepEqual([...inSteps].sort((a, b) => a - b), Array.from({ length: 14 }, (_, i) => i + 3));
  assert.equal(tape.events[0].kind, 'sample_started');
  assert.equal(tape.events[1].kind, 'model_request');

  // the stored step field agrees with the derived boundaries
  assert.deepEqual(
    tape.events.map((event) => event.step),
    [null, null, 1, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3],
  );
});

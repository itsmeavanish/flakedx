import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRng } from '../core/index.ts';
import { EventChannel } from './index.ts';

// The channel (contracts section 24.3), with a real child process as the
// peer: a real named pipe on Windows, a real Unix socket elsewhere.

/** Opens a channel named for a Sample, with the rng a test gives. */
async function openChannel(seed = 1): Promise<EventChannel> {
  return EventChannel.open({ sampleId: 's-0123456789ab', rng: createRng(seed).fork('test') });
}

/** Runs a peer script (CommonJS) that speaks to the channel, and answers its stdout. */
function peer(address: string, script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', PEER_PREAMBLE + script], {
      env: { ...process.env, ADDR: address },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (out += chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => (err += chunk));
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve(out) : reject(new Error(`peer exited ${code}: ${err}`))));
  });
}

/**
 * What every peer script starts with: the socket module, and a guard so a
 * stuck peer never hangs a test. A peer that is done exits at once: the guard
 * itself would keep the process alive.
 */
const PEER_PREAMBLE = `
  const net = require('node:net');
  const guard = setTimeout(() => process.exit(2), 8000);
  const finish = (code) => { clearTimeout(guard); process.exit(code); };
`;

/** A peer that sends each of `lines` in turn, then ends its connection, expecting no answer. */
const sender = (lines: readonly string[]): string => `
  const s = net.connect(process.env.ADDR, () => {
    ${lines
      .map(
        (line, index) =>
          `setTimeout(() => s.write(${JSON.stringify(line)}, ${index === lines.length - 1 ? '() => s.end(() => finish(0))' : '() => {}'}), ${index * 20});`,
      )
      .join('\n')}
  });
  s.resume();
`;

/** A peer that sends each of `lines` in turn, prints the first line it is answered, and ends. */
const talker = (lines: readonly string[]): string => `
  const s = net.connect(process.env.ADDR, () => {
    ${lines.map((line, index) => `setTimeout(() => s.write(${JSON.stringify(line)}), ${index * 20});`).join('\n')}
  });
  s.setEncoding('utf8');
  let buffer = '';
  s.on('data', (chunk) => {
    buffer += chunk;
    const end = buffer.indexOf('\\n');
    if (end >= 0) { s.end(); process.stdout.write(buffer.slice(0, end), () => finish(0)); }
  });
`;

test('a peer connects, its lines arrive whole and in order, and an answer goes back to it', async (t) => {
  const channel = await openChannel();
  t.after(() => channel.close());
  assert.match(channel.address, /flakedx-s-0123456789ab-[0-9a-f]{8}/);

  const answered = peer(
    channel.address,
    talker([
      '{"type":"hello","sdk":"flakedx-sdk/0.1.0","runtime":"cpython","entry":"agent.py"}\n',
      '{"type":"note","note":{"n":2}}\n',
    ]),
  );
  const first = await channel.next();
  const second = await channel.next();

  assert.equal(first?.text, '{"type":"hello","sdk":"flakedx-sdk/0.1.0","runtime":"cpython","entry":"agent.py"}');
  assert.equal(second?.text, '{"type":"note","note":{"n":2}}');
  channel.reply(first!, { type: 'welcome', profile: 'p' });
  assert.equal(await answered, '{"type":"welcome","profile":"p"}');
});

test('a line split across two writes arrives once, whole', async (t) => {
  const channel = await openChannel();
  t.after(() => channel.close());
  const exited = peer(channel.address, sender(['{"type":"do', 'ne"}\n']));

  assert.equal((await channel.next())?.text, '{"type":"done"}');
  await exited;
});

test('a torn tail at the end of a connection is dropped, as a Tape’s is', async (t) => {
  const channel = await openChannel();
  t.after(() => channel.close());
  const exited = peer(channel.address, sender(['{"type":"done"}\n', '{"type":"no']));

  assert.equal((await channel.next())?.text, '{"type":"done"}');
  await exited;
  // Nothing more arrives: the cut line was not a message.
  const later = await Promise.race([channel.next(), new Promise((resolve) => setTimeout(() => resolve('nothing'), 200))]);
  assert.equal(later, 'nothing');
});

test('two connections open at once: each answer goes back on the connection its message came from', async (t) => {
  const channel = await openChannel();
  t.after(() => channel.close());
  // The peers start one after the other, so the order they speak in is the test's and not the scheduler's.
  const WHO = (who: number): string => `${JSON.stringify({ type: 'note', note: { who } })}\n`;
  const one = peer(channel.address, talker([WHO(1)]));
  const first = await channel.next();
  assert.equal(first?.text, '{"type":"note","note":{"who":1}}');
  const two = peer(channel.address, talker([WHO(2)]));
  const second = await channel.next();
  assert.equal(second?.text, '{"type":"note","note":{"who":2}}');
  assert.equal(channel.connections, 2);

  // Answered out of order, each on its own connection.
  channel.reply(second!, { type: 'ack', to: 'second' });
  channel.reply(first!, { type: 'ack', to: 'first' });

  assert.equal(await one, '{"type":"ack","to":"first"}');
  assert.equal(await two, '{"type":"ack","to":"second"}');
});

test('close lets a waiting next go, and every later next answers null', async () => {
  const channel = await openChannel();
  const waiting = channel.next();
  await channel.close();
  assert.equal(await waiting, null);
  assert.equal(await channel.next(), null);
});

test('a second next while one waits is refused', async () => {
  const channel = await openChannel();
  const waiting = channel.next();
  await assert.rejects(channel.next(), /another call was still waiting/);
  await channel.close();
  assert.equal(await waiting, null);
});

test('the channel’s name is drawn from the rng given, and a fresh rng gives a fresh name', async (t) => {
  const one = await openChannel(3);
  t.after(() => one.close());
  const again = await openChannel(4);
  t.after(() => again.close());
  const names = [one.address, again.address].map((address) => address.replace(/^.*flakedx-s-0123456789ab-/, ''));
  for (const name of names) assert.match(name!, /^[0-9a-f]{8}(\.sock)?$/);
  assert.notEqual(names[0], names[1]);
});

test('a Unix socket file is removed when the channel closes', { skip: process.platform === 'win32' }, async () => {
  const channel = await openChannel();
  assert.ok(fs.existsSync(channel.address));
  await channel.close();
  assert.ok(!fs.existsSync(channel.address));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ApparatusError, createRng, createVirtualTime, type Services } from '../core/index.ts';
import { acquireLock, LOCK_NAME, STALE_LOCK_MS } from './index.ts';

type T = import('node:test').TestContext;

function services(atMs = Date.now()): Services {
  const time = createVirtualTime(atMs);
  return { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
}

function makeDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeLock(dir: string, value: unknown): void {
  fs.writeFileSync(path.join(dir, LOCK_NAME), typeof value === 'string' ? value : JSON.stringify(value));
}

test('acquiring a fresh lock creates it exclusively with this process and the time', async (t) => {
  const dir = makeDir(t);
  const now = Date.now();
  const lock = await acquireLock(services(now), dir, {});

  const held = JSON.parse(fs.readFileSync(path.join(dir, LOCK_NAME), 'utf8')) as {
    pid: number;
    startedMs: number;
  };
  assert.equal(held.pid, process.pid);
  assert.equal(held.startedMs, now);
  await lock.release();
  assert.equal(fs.existsSync(path.join(dir, LOCK_NAME)), false);
});

test('a second acquire on a live lock is refused with the holder named', async (t) => {
  const dir = makeDir(t);
  await acquireLock(services(), dir, {});
  await assert.rejects(acquireLock(services(), dir, {}), (error: unknown) => {
    assert.ok(error instanceof ApparatusError);
    assert.equal(error.class, 'apparatus');
    assert.match(error.message, new RegExp(`pid ${process.pid}`));
    return true;
  });
  // The lock itself is untouched: the holder keeps it.
  assert.ok(fs.existsSync(path.join(dir, LOCK_NAME)));
});

test('force takes over a live lock', async (t) => {
  const dir = makeDir(t);
  writeLock(dir, { pid: process.pid, startedMs: Date.now() });
  const lock = await acquireLock(services(), dir, { force: true });
  await lock.release();
});

test('a lock whose pid is not alive is stale and is taken over', async (t) => {
  const dir = makeDir(t);
  // Odd and far beyond any Windows pid: no live process can hold it.
  writeLock(dir, { pid: 999_999_999, startedMs: Date.now() });
  const lock = await acquireLock(services(), dir, {});
  const held = JSON.parse(fs.readFileSync(path.join(dir, LOCK_NAME), 'utf8')) as { pid: number };
  assert.equal(held.pid, process.pid);
  await lock.release();
});

test('a live pid held longer than the stale age is taken over anyway', async (t) => {
  const dir = makeDir(t);
  writeLock(dir, { pid: process.pid, startedMs: Date.now() - STALE_LOCK_MS - 1 });
  const lock = await acquireLock(services(), dir, {});
  await lock.release();
});

test('an unparseable lock is judged by its age alone', async (t) => {
  const dir = makeDir(t);
  writeLock(dir, 'not json at all');
  // Recent: a conflict, because nobody can say the holder is dead.
  await assert.rejects(acquireLock(services(Date.now()), dir, {}), ApparatusError);
  // Old beyond the stale age: taken over.
  const lockPath = path.join(dir, LOCK_NAME);
  fs.utimesSync(lockPath, new Date(Date.now() - STALE_LOCK_MS - 60_000), new Date(Date.now() - STALE_LOCK_MS - 60_000));
  const lock = await acquireLock(services(), dir, {});
  await lock.release();
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRng, createVirtualTime, withFsRetry, type Services } from './index.ts';

/** The error Node raises when antivirus software holds a file: an `Error` with a `code`. */
function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: resource busy or locked`), { code });
}

/** An operation that fails with `code` for its first `failures` calls, then answers `answer`. */
function failsTimes<T>(failures: number, answer: T, code = 'EBUSY'): () => T {
  let failed = 0;
  return () => {
    if (failed < failures) {
      failed += 1;
      throw fsError(code);
    }
    return answer;
  };
}

const servicesOn = (time: ReturnType<typeof createVirtualTime>): Services => ({
  clock: time.clock,
  rng: createRng(1),
  sleeper: time.sleeper,
});

test('withFsRetry succeeds when the first attempts fail with a sharing violation', async () => {
  const time = createVirtualTime();
  const result = await withFsRetry(servicesOn(time), failsTimes(2, 'written'));
  assert.equal(result, 'written');
  assert.deepEqual(time.sleeps, [100, 200]);
  assert.equal(time.clock.now(), 300);
});

test('withFsRetry gives up after five attempts', async () => {
  const time = createVirtualTime();
  const failure = fsError('EBUSY');
  let attempts = 0;
  await assert.rejects(
    withFsRetry(servicesOn(time), () => {
      attempts += 1;
      throw failure;
    }),
    (error: unknown) => error === failure,
  );
  assert.equal(attempts, 5);
  assert.deepEqual(time.sleeps, [100, 200, 400, 800]);
});

test('withFsRetry rethrows an error it does not retry at once, without sleeping', async () => {
  const time = createVirtualTime();
  const missing = fsError('ENOENT');
  let attempts = 0;
  await assert.rejects(
    withFsRetry(servicesOn(time), () => {
      attempts += 1;
      throw missing;
    }),
    (error: unknown) => error === missing,
  );
  assert.equal(attempts, 1);
  assert.deepEqual(time.sleeps, []);
});

test('EPERM and ENOTEMPTY are retried like EBUSY; EACCES is not', async () => {
  for (const code of ['EPERM', 'ENOTEMPTY']) {
    const time = createVirtualTime();
    assert.equal(await withFsRetry(servicesOn(time), failsTimes(1, 'ok', code)), 'ok');
    assert.deepEqual(time.sleeps, [100]);
  }
  const time = createVirtualTime();
  await assert.rejects(withFsRetry(servicesOn(time), failsTimes(1, 'ok', 'EACCES')), { code: 'EACCES' });
  assert.deepEqual(time.sleeps, []);
});

test('withFsRetry awaits an asynchronous operation too', async () => {
  const time = createVirtualTime();
  let attempts = 0;
  const result = await withFsRetry(servicesOn(time), async () => {
    attempts += 1;
    if (attempts < 3) throw fsError('EBUSY');
    return 'done';
  });
  assert.equal(result, 'done');
  assert.deepEqual(time.sleeps, [100, 200]);
});

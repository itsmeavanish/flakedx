import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRng,
  createVirtualTime,
  systemServices,
  type Services,
} from './index.ts';

test('createVirtualTime starts its clock at the start time and advances it by every sleep', async () => {
  const time = createVirtualTime(1_000);
  assert.equal(time.clock.now(), 1_000);
  await time.sleeper.sleep(25);
  await time.sleeper.sleep(50);
  assert.deepEqual(time.sleeps, [25, 50]);
  assert.equal(time.clock.now(), 1_075);
});

test('createVirtualTime starts at the epoch by default and its clock can be advanced by hand', () => {
  const { clock } = createVirtualTime();
  assert.equal(clock.now(), 0);
  clock.advance(5);
  clock.advance(7);
  assert.equal(clock.now(), 12);
});

test('a virtual clock and sleeper bundle into Services with a seeded Rng', async () => {
  const time = createVirtualTime();
  const services: Services = {
    clock: time.clock,
    rng: createRng(9),
    sleeper: time.sleeper,
  };
  const before = services.clock.now();
  await services.sleeper.sleep(10);
  assert.equal(services.clock.now(), before + 10);
  // Reference output of createRng(9).
  assert.deepEqual(Array.from({ length: 3 }, () => services.rng.int(2)), [0, 1, 1]);
});

test('systemServices reads the system clock and waits with a real timer', async () => {
  const services = systemServices();
  assert.ok(Math.abs(services.clock.now() - Date.now()) < 60_000);
  await services.sleeper.sleep(0);
});

test('systemServices seeds its Rng afresh from a cryptographic source', () => {
  const first = Array.from({ length: 4 }, () => systemServices().rng.next());
  const second = Array.from({ length: 4 }, () => systemServices().rng.next());
  assert.notDeepEqual(first, second);
  assert.ok(first.every((value) => value >= 0 && value < 1));
});

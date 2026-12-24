import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApparatusError, createRng, createVirtualTime } from '../core/index.ts';
import { DailyLedger, defaultLedgerPath, msUntilUtcMidnight } from './index.ts';

// The daily ledger survives a restart: written atomically after every call,
// keyed by provider, model and UTC date, and read back by a fresh open — the
// "new process" the ticket asks for is a fresh function call reading the file.

// Fixed to 2026-12-24 10:00 UTC, so the UTC date is stable through a test.
const NOW = Date.UTC(2026, 11, 24, 10);
const services = () => ({ ...createVirtualTime(NOW), rng: createRng(7) });

async function freshDir(): Promise<string> {
  const dir = path.join(tmpdir(), 'fdx-ledger-test', `l-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

test('a missing ledger counts zero and charges start one', async () => {
  const dir = await freshDir();
  const ledgerPath = path.join(dir, 'ledger.json');
  const ledger = await DailyLedger.open(services(), { path: ledgerPath });
  assert.equal(await ledger.count('groq', 'openai/gpt-oss-20b'), 0);
  await ledger.charge('groq', 'openai/gpt-oss-20b');
  assert.equal(await ledger.count('groq', 'openai/gpt-oss-20b'), 1);
});

test('a fresh open reads what a previous process wrote', async () => {
  const dir = await freshDir();
  const ledgerPath = path.join(dir, 'ledger.json');
  const first = await DailyLedger.open(services(), { path: ledgerPath });
  await first.charge('groq', 'openai/gpt-oss-20b');
  await first.charge('groq', 'openai/gpt-oss-20b');
  await first.charge('groq', 'other-model');
  // A new process: a fresh open, reading only the file.
  const second = await DailyLedger.open(services(), { path: ledgerPath });
  assert.equal(await second.count('groq', 'openai/gpt-oss-20b'), 2);
  assert.equal(await second.count('groq', 'other-model'), 1);
  assert.equal(await second.count('groq', 'never-called'), 0);
});

test("the file holds today's UTC date and the counts, and no temp files remain", async () => {
  const dir = await freshDir();
  const ledgerPath = path.join(dir, 'ledger.json');
  const ledger = await DailyLedger.open(services(), { path: ledgerPath });
  await ledger.charge('groq', 'openai/gpt-oss-20b');
  assert.deepEqual(JSON.parse(await readFile(ledgerPath, 'utf8')), {
    schemaVersion: 1,
    date: '2026-12-24',
    counts: { groq: { 'openai/gpt-oss-20b': 1 } },
  });
  assert.deepEqual(await readdir(dir), ['ledger.json']);
});

test("yesterday's ledger is stale: not counted, and a charge prunes it", async () => {
  const dir = await freshDir();
  const ledgerPath = path.join(dir, 'ledger.json');
  await writeFile(
    ledgerPath,
    JSON.stringify({
      schemaVersion: 1,
      date: '2026-12-23',
      counts: { groq: { 'openai/gpt-oss-20b': 99 } },
    }),
    'utf8',
  );
  const ledger = await DailyLedger.open(services(), { path: ledgerPath });
  assert.equal(await ledger.count('groq', 'openai/gpt-oss-20b'), 0);
  await ledger.charge('groq', 'openai/gpt-oss-20b');
  assert.deepEqual(JSON.parse(await readFile(ledgerPath, 'utf8')), {
    schemaVersion: 1,
    date: '2026-12-24',
    counts: { groq: { 'openai/gpt-oss-20b': 1 } },
  });
});

test('a corrupt ledger is an apparatus error, not a silent reset', async () => {
  const dir = await freshDir();
  const ledgerPath = path.join(dir, 'ledger.json');
  await writeFile(ledgerPath, 'not json', 'utf8');
  await assert.rejects(
    DailyLedger.open(services(), { path: ledgerPath }),
    (error: unknown) => {
      assert.ok(error instanceof ApparatusError);
      assert.equal(error.class, 'apparatus');
      return true;
    },
  );
});

test('the default path is the flakedx ledger under the home directory', () => {
  const expected = path.join('.flakedx', 'ledger.json');
  assert.ok(defaultLedgerPath().endsWith(expected), defaultLedgerPath());
});

test('the wait until the allowance returns is until UTC midnight', () => {
  const midnight = Date.UTC(2026, 11, 25);
  assert.equal(msUntilUtcMidnight(Date.UTC(2026, 11, 24, 23, 59, 30)), 30_000);
  assert.equal(msUntilUtcMidnight(midnight - 1), 1);
  assert.equal(msUntilUtcMidnight(midnight), 86_400_000);
});

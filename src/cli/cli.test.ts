import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli } from './index.ts';

// runCli with a fake console: everything here that would touch a Task is a
// refusal, so no run takes more than a blink. The spawned-CLI tests live in
// spawn.test.ts.

function fakeIo(): { out: string[]; err: string[]; io: import('./index.ts').CliIo } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line) } };
}

test('a usage error prints the message and the grammar, and exits 1', async () => {
  const { out, err, io } = fakeIo();
  assert.equal(await runCli(['diagnose'], io), 1);
  assert.match(err[0], /diagnose needs a task directory/);
  assert.equal(err[1]?.startsWith('usage: flakedx diagnose'), true);
  assert.deepEqual(out, []);
});

test('an unknown command exits 1', async () => {
  const { err, io } = fakeIo();
  assert.equal(await runCli(['wat'], io), 1);
  assert.match(err[0], /unknown command "wat"/);
});

test('a stage outside the grammar exits 1 as a usage error and creates nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-cli-stage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { err, io } = fakeIo();
  assert.equal(await runCli(['diagnose', 'somewhere', '--max-stage', '3', '--out', dir], io), 1);
  assert.match(err[0], /--max-stage must be one of 0, 1a, 1b, 2/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a missing task directory exits 2 as a configuration failure', async () => {
  const { err, io } = fakeIo();
  const code = await runCli(['diagnose', path.join(os.tmpdir(), 'fdx-no-such-task')], io);
  assert.equal(code, 2);
  assert.match(err[0], /configuration:/);
});

test('show prints the artifact paths and exits 0; a missing directory exits 2', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-cli-show-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'diagnosis.json'), '{}');
  fs.mkdirSync(path.join(dir, 'samples'));

  const shown = fakeIo();
  assert.equal(await runCli(['show', dir], shown.io), 0);
  const listed = shown.out.map((line) => line.replace(/ \(absent\)$/, ''));
  for (const name of ['request.json', 'diagnosis.json', 'state.json', 'report.md', 'samples', 'experiments']) {
    assert.equal(listed.includes(path.join(dir, name)), true, name);
  }

  const missing = fakeIo();
  assert.equal(await runCli(['show', path.join(dir, 'no-such-diagnosis')], missing.io), 2);
  assert.match(missing.err[0], /holds no Diagnosis/);
});

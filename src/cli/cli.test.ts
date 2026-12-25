import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli, type LaunchResult } from './index.ts';

// runCli with a fake console: everything here that would touch a Task is a
// refusal, so no run takes more than a blink. The spawned-CLI tests live in
// spawn.test.ts.

function fakeIo(): { out: string[]; err: string[]; io: import('./index.ts').CliIo } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line) } };
}

/** A Diagnosis directory holding the given files. */
function diagnosisDir(t: import('node:test').TestContext, files: readonly string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-cli-show-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const name of files) fs.writeFileSync(path.join(dir, name), name === 'diagnosis.json' ? '{}' : name);
  return dir;
}

test('show prints the paths of the three reports, then opens the page with the platform\u2019s default opener', async (t) => {
  const dir = diagnosisDir(t, ['diagnosis.json', 'report.md', 'report.html']);
  const opened: string[] = [];
  const open = async (file: string): Promise<LaunchResult> => {
    opened.push(file);
    return { ok: true };
  };

  const shown = fakeIo();
  assert.equal(await runCli(['show', dir], shown.io, { open }), 0);
  // The three artifacts, in a fixed order: JSON, Markdown, HTML.
  assert.deepEqual(shown.out, [path.join(dir, 'diagnosis.json'), path.join(dir, 'report.md'), path.join(dir, 'report.html')]);
  assert.deepEqual(opened, [path.join(dir, 'report.html')], 'the page is opened once, by its path');
  assert.match(shown.err.join('\n'), /Opening .*report\.html/);

  // --no-open: the same paths, and nothing opened.
  const quiet = fakeIo();
  assert.equal(await runCli(['show', dir, '--no-open'], quiet.io, { open }), 0);
  assert.deepEqual(quiet.out, shown.out);
  assert.deepEqual(quiet.err, []);
  assert.deepEqual(opened, [path.join(dir, 'report.html')]);
});

test('show with no page to open says so and opens nothing; a page that will not open is reported, never thrown', async (t) => {
  // A Diagnosis written before HTML reports existed: no report.html.
  const old = diagnosisDir(t, ['diagnosis.json', 'report.md']);
  const opened: string[] = [];
  const open = async (file: string): Promise<LaunchResult> => {
    opened.push(file);
    return { ok: true };
  };
  const shown = fakeIo();
  assert.equal(await runCli(['show', old], shown.io, { open }), 0);
  assert.deepEqual(shown.out, [path.join(old, 'diagnosis.json'), path.join(old, 'report.md'), `${path.join(old, 'report.html')} (absent)`]);
  assert.deepEqual(opened, []);
  assert.match(shown.err.join('\n'), /report\.html is absent/);

  // The opener fails: the reason is said, the exit code is still 0.
  const dir = diagnosisDir(t, ['diagnosis.json', 'report.md', 'report.html']);
  const failing = fakeIo();
  const code = await runCli(['show', dir], failing.io, {
    open: async () => ({ ok: false, reason: 'spawn xdg-open ENOENT' }),
  });
  assert.equal(code, 0);
  assert.match(failing.err.join('\n'), /could not open .*report\.html: spawn xdg-open ENOENT/);
});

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

test('a directory that holds no Diagnosis exits 2, and one that holds nothing else lists the rest as absent', async (t) => {
  const dir = diagnosisDir(t, ['diagnosis.json']);

  // Nothing to open, so the platform's opener is never asked.
  const shown = fakeIo();
  assert.equal(await runCli(['show', dir], shown.io), 0);
  assert.deepEqual(shown.out, [
    path.join(dir, 'diagnosis.json'),
    `${path.join(dir, 'report.md')} (absent)`,
    `${path.join(dir, 'report.html')} (absent)`,
  ]);

  const missing = fakeIo();
  assert.equal(await runCli(['show', path.join(dir, 'no-such-diagnosis')], missing.io), 2);
  assert.match(missing.err[0], /holds no Diagnosis/);
});

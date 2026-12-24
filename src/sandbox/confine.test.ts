import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { confine } from './index.ts';

/** A sandbox directory in the OS temp directory, removed after the test. */
function makeSandbox(t: import('node:test').TestContext): string {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'FdX-Sandbox-'));
  fs.mkdirSync(path.join(sandbox, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(sandbox, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(sandbox, 'sub', 'b.txt'), 'b\n');
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  return sandbox;
}

/** A directory outside the sandbox that a `..` path would land in. */
function makeOutside(t: import('node:test').TestContext): string {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  return outside;
}

test('confine resolves relative paths inside the sandbox', (t) => {
  const sandbox = makeSandbox(t);

  const plain = confine(sandbox, 'a.txt');
  assert.deepEqual(plain, { ok: true, path: path.join(sandbox, 'a.txt') });

  const nested = confine(sandbox, 'sub/b.txt');
  assert.deepEqual(nested, { ok: true, path: path.join(sandbox, 'sub', 'b.txt') });

  const folded = confine(sandbox, 'sub/../a.txt');
  assert.deepEqual(folded, { ok: true, path: path.join(sandbox, 'a.txt') });

  const dotted = confine(sandbox, './sub/./b.txt');
  assert.deepEqual(dotted, { ok: true, path: path.join(sandbox, 'sub', 'b.txt') });

  const root = confine(sandbox, '.');
  assert.deepEqual(root, { ok: true, path: sandbox });
});

test('confine refuses paths that escape the sandbox', (t) => {
  const sandbox = makeSandbox(t);
  const outside = makeOutside(t);

  for (const bad of ['..', '../', '../a.txt', 'sub/../..', 'a/../../b', `sub/../../../${path.basename(outside)}`]) {
    const result = confine(sandbox, bad);
    assert.equal(result.ok, false, bad);
    if (!result.ok) assert.match(result.reason, /escape|outside the sandbox/, bad);
  }
});

test('confine refuses absolute paths in every Windows spelling', (t) => {
  const sandbox = makeSandbox(t);

  for (const bad of [
    '/etc/passwd',
    '\\windows\\system32',
    'C:/Users/x',
    'C:\\Users\\x',
    '\\\\server\\share\\f',
    '/a.txt',
  ]) {
    const result = confine(sandbox, bad);
    assert.equal(result.ok, false, bad);
    if (!result.ok) assert.match(result.reason, /absolute|:/, bad);
  }
});

test('confine refuses any colon, so alternate data streams never reach the filesystem', (t) => {
  const sandbox = makeSandbox(t);

  for (const bad of ['file.txt:hidden', 'a:b', 'sub/x:y', ':x', 'C:onlydrive']) {
    const result = confine(sandbox, bad);
    assert.equal(result.ok, false, bad);
    if (!result.ok) assert.match(result.reason, /:/, bad);
  }
});

test('confine refuses Windows reserved names, with and without an extension, any case', (t) => {
  const sandbox = makeSandbox(t);

  for (const bad of [
    'CON',
    'con',
    'Con.txt',
    'PRN.out',
    'aux',
    'NUL.log',
    'nul.txt.cfg',
    'COM1',
    'com9.bin',
    'LPT1',
    'lpt9',
    'sub/com3',
  ]) {
    const result = confine(sandbox, bad);
    assert.equal(result.ok, false, bad);
    if (!result.ok) assert.match(result.reason, /reserved/i, bad);
  }

  // Neighbours that must stay legal.
  for (const good of ['CONSOLE.txt', 'COM10.txt', 'console', 'note.CON.txt', 'device0']) {
    assert.equal(confine(sandbox, good).ok, true, good);
  }
});

test('confine refuses names ending in a dot or a space', (t) => {
  const sandbox = makeSandbox(t);

  for (const bad of ['file.', 'file ', 'sub/dir.', 'sub/dir ', 'a.b.', 'trailing space ']) {
    const result = confine(sandbox, bad);
    assert.equal(result.ok, false, bad);
    if (!result.ok) assert.match(result.reason, /dot or a space/i, bad);
  }
});

test('confine refuses a path that passes through a junction or symlink', (t) => {
  const isWindows = process.platform === 'win32';
  const sandbox = makeSandbox(t);
  const outside = makeOutside(t);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside\n');

  // A directory link out of the sandbox, created as a junction on Windows and
  // a symlink elsewhere; making a file symlink needs privileges Windows tests
  // do not have.
  fs.symlinkSync(outside, path.join(sandbox, 'junction'), isWindows ? 'junction' : 'dir');

  const through = confine(sandbox, 'junction/secret.txt');
  assert.equal(through.ok, false);
  if (!through.ok) assert.match(through.reason, /junction|symlink/i);

  const at = confine(sandbox, 'junction');
  assert.equal(at.ok, false);
  if (!at.ok) assert.match(at.reason, /junction|symlink/i);

  // The junction does not make the whole sandbox unusable.
  assert.equal(confine(sandbox, 'a.txt').ok, true);
});

test('containment is case-insensitive on Windows, exact elsewhere', (t) => {
  const sandbox = makeSandbox(t);
  const probe = 'SUB/../a.txt';

  // The containment check compares the whole sandbox prefix; with `..` folded
  // back onto it, a case difference in the temp root must not refuse the path.
  const result = confine(sandbox, probe);
  assert.equal(result.ok, true);
  if (result.ok) {
    const same =
      process.platform === 'win32'
        ? result.path.toLowerCase() === path.join(sandbox, 'a.txt').toLowerCase()
        : result.path === path.join(sandbox, 'a.txt');
    assert.ok(same);
  }
});

test('confine refuses an empty path', (t) => {
  const sandbox = makeSandbox(t);
  const result = confine(sandbox, '');
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.reason, /empty/);
});

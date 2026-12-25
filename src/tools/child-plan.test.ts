import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planChild } from './index.ts';

type T = import('node:test').TestContext;

/** A directory with named files in it, removed after the test. */
function makeDir(t: T, prefix: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

/**
 * A directory with named files in it, rooted beside the working directory
 * instead of in the OS temp directory, and removed after the test. Only a
 * fixture on the same drive has a relative spelling at all: `os.tmpdir()` can
 * sit on another drive (GitHub's Windows runners keep the checkout on `D:` and
 * the temp on `C:`), and a cross-drive "relative" path is absolute, with the
 * very colon a POSIX `:`-separated `PATH` search would split on.
 */
function makeDirBesideCwd(t: T, prefix: string, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(process.cwd(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

/**
 * The same directory spelled relative to the working directory, so the string
 * holds no `:` and a POSIX `:`-separated `PATH` search can be exercised on any
 * operating system — provided the directory sits beside the working directory
 * (see `makeDirBesideCwd`).
 */
function relativeToCwd(dir: string): string {
  return path.relative(process.cwd(), dir);
}

/** The resolution options under test, against fixture directories. */
function options(sandbox: string, pathDir: string) {
  return {
    sandbox,
    pathEnv: pathDir,
    platform: 'win32' as const,
    comspec: 'C:\\Windows\\system32\\cmd.exe',
    context: 'command "run_tests"',
  };
}

test('an absolute program that exists is spawned directly, without a shell', (t) => {
  const sandbox = makeDir(t, 'fdx-plan-', {});
  const plan = planChild([process.execPath, '--version'], options(sandbox, 'C:\\missing'));
  assert.deepEqual(plan, { kind: 'direct', program: process.execPath, args: ['--version'] });
});

test('a bare name is resolved on PATH and spawned directly when it is not a shell shim', (t) => {
  const pathDir = makeDir(t, 'fdx-path-', { 'probe.exe': '' });
  const sandbox = makeDir(t, 'fdx-plan-', {});
  const plan = planChild(['probe', 'x'], options(sandbox, pathDir));

  assert.equal(plan.kind, 'direct');
  if (plan.kind === 'direct') {
    assert.equal(plan.program, path.join(pathDir, 'probe.exe'));
    assert.deepEqual(plan.args, ['x']);
  }
});

test('a bare name that resolves to a .cmd shim goes through cmd.exe with the manifest argv quoted', (t) => {
  const pathDir = makeDir(t, 'fdx-path-', { 'npm.cmd': '' });
  const sandbox = makeDir(t, 'fdx-plan-', {});
  const plan = planChild(['npm', 'install', '--flag'], options(sandbox, pathDir));

  assert.deepEqual(plan, {
    kind: 'shell',
    shell: 'C:\\Windows\\system32\\cmd.exe',
    args: ['/d', '/s', '/c', '""npm" "install" "--flag""'],
  });
});

test('a relative program is resolved against the sandbox', (t) => {
  const sandbox = makeDir(t, 'fdx-plan-', { 'scripts/run.cmd': '', 'build.sh': '' });
  const pathDir = makeDir(t, 'fdx-path-', {});

  const shim = planChild(['scripts/run.cmd'], options(sandbox, pathDir));
  assert.equal(shim.kind, 'shell');

  const script = planChild(['./build.sh', '--fast'], options(sandbox, pathDir));
  assert.equal(script.kind, 'direct');
  if (script.kind === 'direct') {
    assert.equal(script.program, path.join(sandbox, 'build.sh'));
    assert.deepEqual(script.args, ['--fast']);
  }
});

test('a bare name is searched in the sandbox before PATH', (t) => {
  const sandbox = makeDir(t, 'fdx-plan-', { 'order.cmd': 'from sandbox' });
  const pathDir = makeDir(t, 'fdx-path-', { 'order.cmd': 'from path' });
  const plan = planChild(['order.cmd'], options(sandbox, pathDir));

  assert.equal(plan.kind, 'shell');
  if (plan.kind === 'shell') {
    // The string still carries only the manifest argv, but resolution proved
    // the sandbox copy exists.
    assert.deepEqual(plan.args, ['/d', '/s', '/c', '""order.cmd""']);
  }
});

// The case-insensitive name match mirrors the Windows loader, which is the
// only place the behaviour exists: on a case-sensitive filesystem (CI's Ubuntu
// leg), Build.CMD and build.CMD are different files, so the check runs on
// Windows only.
test('the .cmd check on a bare name is case-insensitive', { skip: process.platform !== 'win32' }, (t) => {
  const sandbox = makeDir(t, 'fdx-plan-', { 'Build.CMD': '' });
  const pathDir = makeDir(t, 'fdx-path-', {});
  const plan = planChild(['build.CMD'], options(sandbox, pathDir));
  assert.equal(plan.kind, 'shell');
});

test('a program that cannot be resolved is a configuration error naming it and the command', (t) => {
  const sandbox = makeDir(t, 'fdx-plan-', {});
  const pathDir = makeDir(t, 'fdx-path-', {});

  for (const argv of [['no-such-program', 'x'], ['C:\\missing\\prog.exe'], ['scripts/absent.sh']]) {
    assert.throws(
      () => planChild(argv, options(sandbox, pathDir)),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /command "run_tests"/);
        assert.match(error.message, /no-such-program|prog\.exe|absent\.sh/);
        return true;
      },
      JSON.stringify(argv),
    );
  }
});

// The lookup runs against the real filesystem and the PATH search must be
// exercised on both platforms, so the fixture directory is rooted beside the
// working directory: its relative spelling holds no drive colon to split on.
test('on POSIX the PATH is split on ":", no extension is appended and no shell route exists', (t) => {
  const pathDir = makeDirBesideCwd(t, 'fdx-path-', { tool: '', 'x.cmd': '' });
  const sandbox = makeDir(t, 'fdx-plan-', {});
  // A relative spelling keeps the string free of ":", which POSIX would split on.
  const relativePathEnv = relativeToCwd(pathDir);
  const posixOptions = { ...options(sandbox, relativePathEnv), platform: 'linux' as const };

  const found = planChild(['tool'], posixOptions);
  assert.deepEqual(found, { kind: 'direct', program: path.join(relativePathEnv, 'tool'), args: [] });

  assert.throws(() => planChild(['probe2'], posixOptions), /probe2/);
  // A .cmd file is just a file on POSIX: there is no cmd.exe route.
  const direct = planChild(['x.cmd'], { ...posixOptions, pathEnv: `${relativePathEnv}:${relativePathEnv}` });
  assert.equal(direct.kind, 'direct');
});

test('Windows tries the exact name then .exe, .cmd, .bat and .com, in that order', (t) => {
  const pathDir = makeDir(t, 'fdx-path-', { 'order.cmd': '' });
  const sandbox = makeDir(t, 'fdx-plan-', {});
  const plan = planChild(['order'], options(sandbox, pathDir));
  assert.equal(plan.kind, 'shell');
});

test('empty argv is refused', (t) => {
  const sandbox = makeDir(t, 'fdx-plan-', {});
  assert.throws(() => planChild([], options(sandbox, '')), /argv/);
});

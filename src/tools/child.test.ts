import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ManualClock, Services } from '../core/index.ts';
import { createRng, createVirtualTime, withFsRetry } from '../core/index.ts';
import { childEnvironment, childObservation, isChildError, OS_VARIABLES, planChild, runChild } from './index.ts';

type T = import('node:test').TestContext;

/**
 * Real time that flows through the injected services: `sleep` really waits, and
 * each wait advances the injected clock by the same amount, so the runner
 * measures duration on the injected clock while the test itself never sleeps.
 */
function realTimeServices(): Services & { clock: ManualClock; sleeps: number[] } {
  const time = createVirtualTime();
  const sleeps: number[] = [];
  return {
    clock: time.clock,
    rng: createRng(7),
    sleeper: {
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            sleeps.push(ms);
            time.clock.advance(ms);
            resolve();
          }, ms);
        }),
    },
    sleeps,
  };
}

/** A sandbox directory, removed after the test. */
function makeSandbox(t: T): string {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-child-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  return sandbox;
}

/** A direct plan for a Node one-liner, as a resolved manifest program would give. */
function nodePlan(script: string): { kind: 'direct'; program: string; args: string[] } {
  return { kind: 'direct', program: process.execPath, args: ['-e', script] };
}

function envFor(sandbox: string, seed: number) {
  return childEnvironment(process.env, { seed, clockOffsetMs: 0, workspace: sandbox, taskDir: 'C:\\tasks\\demo' });
}

test('stdout and stderr are captured separately with the exit code and duration', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  const result = await runChild(services, {
    plan: nodePlan("console.log('out-line'); console.error('err-line');"),
    cwd: sandbox,
    env: envFor(sandbox, 1),
    timeoutMs: 10000,
  });

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'out-line\n');
  assert.equal(result.stderr, 'err-line\n');
  assert.ok(result.durationMs >= 0);
  // The runner waited through the injected sleeper, never a timer of its own.
  assert.ok(services.sleeps.length > 0);
  assert.ok(!isChildError(result));
});

test('the Observation text shows the exit status, then stdout and stderr under headings', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  const result = await runChild(services, {
    plan: nodePlan("console.log('out-line'); console.error('err-line');"),
    cwd: sandbox,
    env: envFor(sandbox, 1),
    timeoutMs: 10000,
  });

  assert.equal(
    childObservation(result),
    ['exit code 0', '--- stdout ---', 'out-line', '--- stderr ---', 'err-line'].join('\n'),
  );
});

test('a nonzero exit is an error Observation', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  const result = await runChild(services, {
    plan: nodePlan("console.error('boom'); process.exit(3);"),
    cwd: sandbox,
    env: envFor(sandbox, 1),
    timeoutMs: 10000,
  });

  assert.equal(result.exitCode, 3);
  assert.ok(isChildError(result));
  assert.match(childObservation(result), /^exit code 3\n--- stdout ---\n\n--- stderr ---\nboom$/);
});

test('the child runs with the sandbox as its working directory', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  await runChild(services, {
    plan: nodePlan("require('fs').writeFileSync('cwd-mark.txt', 'here');"),
    cwd: sandbox,
    env: envFor(sandbox, 1),
    timeoutMs: 10000,
  });

  assert.equal(fs.readFileSync(path.join(sandbox, 'cwd-mark.txt'), 'utf8'), 'here');
});

/**
 * Variables the Windows loader re-creates in every child process, whatever
 * environment block the parent passes. They are OS-managed account facts, not
 * parent environment values, and they carry no secrets; POSIX children get
 * none of them.
 */
const OS_RECONSTRUCTED = [
  'HOMEDRIVE',
  'HOMEPATH',
  'LOGONSERVER',
  'SYSTEMDRIVE',
  'USERDOMAIN',
  'USERNAME',
  'WINDIR',
  'windir',
];

test('a planted API key is absent from the child environment, and the FLAKEDX_* variables are set', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  const planted = 'planted-fake-key-value-123';
  process.env['FDX_PLANTED_FAKE_KEY'] = planted;
  t.after(() => delete process.env['FDX_PLANTED_FAKE_KEY']);

  const result = await runChild(services, {
    plan: nodePlan('console.log(JSON.stringify(process.env))'),
    cwd: sandbox,
    env: childEnvironment(process.env, {
      seed: 99,
      clockOffsetMs: 5,
      workspace: sandbox,
      taskDir: 'C:\\tasks\\demo',
    }),
    timeoutMs: 10000,
  });

  const seen: Record<string, string> = JSON.parse(result.stdout);
  assert.ok(!Object.values(seen).includes(planted));
  assert.ok(!('FDX_PLANTED_FAKE_KEY' in seen));
  assert.equal(seen['FLAKEDX_SEED'], '99');
  assert.equal(seen['FLAKEDX_CLOCK_OFFSET_MS'], '5');
  assert.equal(seen['FLAKEDX_WORKSPACE'], sandbox);
  assert.equal(seen['FLAKEDX_TASK_DIR'], 'C:\\tasks\\demo');
  for (const name of Object.keys(seen)) {
    assert.ok(
      name.startsWith('FLAKEDX_') ||
        OS_VARIABLES.includes(name) ||
        OS_RECONSTRUCTED.includes(name),
      `variable "${name}" is allowlisted or OS-reconstructed`,
    );
  }
});

test('a long stdout is capped to the first 12000, a truncation line and the last 4000 characters', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  const result = await runChild(services, {
    plan: nodePlan("process.stdout.write('H'.repeat(12000) + 'D'.repeat(4001) + 'T'.repeat(3999))"),
    cwd: sandbox,
    env: envFor(sandbox, 1),
    timeoutMs: 10000,
  });

  // 20000 characters were emitted; the cap keeps indices 0..11999 and the last
  // 4000, which is the final D followed by the 3999 T's.
  assert.equal(
    result.stdout,
    `${'H'.repeat(12000)}\n[truncated 4000 characters]\nD${'T'.repeat(3999)}`,
  );
  assert.equal(result.stdout.length, 12000 + 1 + '[truncated 4000 characters]'.length + 1 + 4000);
});

test('a child that overruns its timeout is killed and reports the timeout', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  const result = await runChild(services, {
    plan: nodePlan('setTimeout(() => {}, 60000);'),
    cwd: sandbox,
    env: envFor(sandbox, 1),
    timeoutMs: 300,
  });

  assert.equal(result.timedOut, true);
  assert.ok(result.durationMs >= 300);
  assert.ok(isChildError(result));
  assert.match(childObservation(result), /^timed out after \d+ ms\n--- stdout ---\n/);
  // And the sandbox can be deleted afterwards: no handle survives.
  await withFsRetry(services, () => fs.rmSync(sandbox, { recursive: true, force: true }));
});

test('a timeout kills the whole process tree, and the sandbox can be deleted afterwards', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  // A child that starts a long-running grandchild and then stays put. If the
  // kill missed the grandchild, it would keep holding the sandbox as its
  // working directory and the deletion below would fail.
  const argv =
    process.platform === 'win32'
      ? ['cmd', '/c', 'start /b ping -n 30 127.0.0.1 & ping -n 30 127.0.0.1']
      : ['sh', '-c', 'sleep 30 & sleep 30'];
  const plan = planChild(argv, {
    sandbox,
    pathEnv: process.env['PATH'] ?? '',
    platform: process.platform,
    comspec: process.env['ComSpec'] ?? 'cmd.exe',
    context: 'command "hang_tool"',
  });

  const result = await runChild(services, {
    plan,
    cwd: sandbox,
    env: envFor(sandbox, 1),
    timeoutMs: 1200,
  });

  assert.equal(result.timedOut, true);
  assert.ok(result.durationMs >= 1200);
  assert.ok(isChildError(result));
  assert.match(childObservation(result), /^timed out after \d+ ms\n--- stdout ---\n/);
  await withFsRetry(services, () => fs.rmSync(sandbox, { recursive: true, force: true }));
  assert.ok(!fs.existsSync(sandbox));
});

test('a program that cannot start is a configuration error', async () => {
  const services = realTimeServices();
  await assert.rejects(
    runChild(services, {
      plan: { kind: 'direct', program: path.join(os.tmpdir(), 'fdx-definitely-absent.exe'), args: [] },
      cwd: os.tmpdir(),
      env: {},
      timeoutMs: 10000,
    }),
    (error: unknown) => {
      assert.match(String(error), /could not be started/);
      return true;
    },
  );
});

test('a Windows .cmd plan runs through cmd.exe with the quoted command line', async (t) => {
  if (process.platform !== 'win32') return;
  const services = realTimeServices();
  const sandbox = makeSandbox(t);
  const fixture = path.join(sandbox, 'echoer.cmd');
  fs.writeFileSync(fixture, '@echo off\r\necho arg-one=[%1]\r\necho arg-two=[%2]\r\n');

  const plan = planChild(['echoer.cmd', 'value with spaces', 'plain'], {
    sandbox,
    pathEnv: '',
    platform: process.platform,
    comspec: process.env['ComSpec'] ?? 'cmd.exe',
    context: 'command "echo_tool"',
  });
  assert.equal(plan.kind, 'shell');

  const result = await runChild(services, { plan, cwd: sandbox, env: envFor(sandbox, 1), timeoutMs: 10000 });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /arg-one=\["value with spaces"\]/);
  assert.match(result.stdout, /arg-two=\["plain"\]/);
});

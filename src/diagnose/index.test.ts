import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { utcDate } from '../providers/index.ts';
import { runDiagnose } from './index.ts';
import { LOCK_NAME } from './lock.ts';
import { FLAKEDX_VERSION } from './version.ts';

type T = import('node:test').TestContext;

// The orchestrator, exercised in-process against real Tasks with Policy
// Models and, for the provider path, a local HTTP server. Nothing here calls
// a real provider; the daily-limit test never even reaches its socket.

/** Real time that flows through the injected services (children are real). */
function realTimeServices(seed: number): Services {
  const time = createVirtualTime();
  return {
    clock: time.clock,
    rng: createRng(seed),
    sleeper: {
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            time.clock.advance(ms);
            resolve();
          }, ms);
        }),
    },
  };
}

function virtualServices(): Services {
  const time = createVirtualTime();
  return { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
}

/**
 * Writes a Task whose policy writes one file and finishes: two Model calls,
 * one Verifier run, a pass. `voiding` makes every call a Void instead.
 */
function makeTaskDir(t: T, voiding = false): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: voiding ? 'voiding-task' : 'diagnose-test',
      title: 'Diagnose test task',
      instruction: 'Write done.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 4,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      policy: './policy.mts',
    }),
  );
  const policy = voiding
    ? [
        'export default () => ({',
        "  meta: { provider: 'policy', model: 'voiding-policy',",
        '    sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
        '  complete: async () => {',
        "    const error = new Error('cut off');",
        "    (error as { voidReason?: unknown }).voidReason = 'length';",
        '    throw error;',
        '  },',
        '});',
      ]
    : [
        'export default () => {',
        '  let call = 0;',
        '  return {',
        "    meta: { provider: 'policy', model: 'diagnose-policy',",
        '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
        '    complete: async () => {',
        '      call += 1;',
        '      if (call === 1) {',
        '        return {',
        '          decision: {',
        "            text: 'Writing done.txt.',",
        "            actions: [{ id: 'c-1', name: 'write_file', args: { path: 'done.txt', content: 'x' } }],",
        '            malformed: null,',
        '          },',
        '          raw: null,',
        '          usage: { inputTokens: 10, outputTokens: 5 },',
        "          stopReason: 'tool_calls',",
        '        };',
        '      }',
        '      return {',
        "        decision: { text: 'Done.', actions: [], malformed: null },",
        '        raw: null,',
        '        usage: { inputTokens: 10, outputTokens: 5 },',
        "        stopReason: 'end',",
        '      };',
        '    },',
        '  };',
        '};',
      ];
  fs.writeFileSync(path.join(dir, 'policy.mts'), policy.join('\n'));
  return dir;
}

function makeOutDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

test('a Diagnosis collects k valid Runs, writes every artifact, and releases the lock', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const lines: string[] = [];
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 2,
    services: realTimeServices(41),
    maxRequests: 10,
    onProgress: (line) => lines.push(line),
  });

  assert.equal(outcome.exitCode, 0);
  const dir = outcome.diagnosisDir;
  assert.equal(path.dirname(dir), outDir);
  for (const name of ['request.json', 'diagnosis.json', 'state.json', 'report.md']) {
    assert.ok(fs.existsSync(path.join(dir, name)), `${name} exists`);
  }
  for (const name of ['samples', 'experiments']) {
    assert.ok(fs.statSync(path.join(dir, name)).isDirectory(), `${name}/ exists`);
  }
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 2);
  // The lock is gone: a clean exit releases it.
  assert.equal(fs.existsSync(path.join(dir, LOCK_NAME)), false);

  const record = readJson(path.join(dir, 'request.json'));
  assert.equal(record['taskId'], 'diagnose-test');
  assert.equal(record['flakedxVersion'], FLAKEDX_VERSION);
  assert.deepEqual(record['config'], { k: 2, maxStage: '0', provider: null, model: null, maxRequests: 10 });

  const diagnosis = readJson(path.join(dir, 'diagnosis.json'));
  assert.equal(diagnosis['schemaVersion'], 1);
  assert.deepEqual(diagnosis['completeness'], { complete: true, reachedStage: '0', reason: null });
  const stage0 = diagnosis['stage0'] as Record<string, unknown>;
  assert.equal(stage0['k'], 2);
  assert.equal(stage0['passes'], 2);
  assert.equal(stage0['fails'], 0);
  assert.equal(stage0['voids'], 0);
  assert.equal((diagnosis['attribution'] as Record<string, unknown>)['value'], 'not-flaky');
  assert.equal((diagnosis['runs'] as unknown[]).length, 2);
  assert.equal((diagnosis['cost'] as Record<string, unknown>)['requests'], 4);

  const state = readJson(path.join(dir, 'state.json'));
  const stages = state['stages'] as Record<string, Record<string, unknown>>;
  assert.equal(stages['0']?.['status'], 'done');
  assert.equal((stages['0']?.['samples'] as unknown[]).length, 2);
  assert.equal(stages['1a']?.['status'], 'pending');

  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /Not flaky: 0 of 2 Runs failed/);

  // Progress: kind, outcome, requests, and the budget when one is set.
  const sampleLines = lines.filter((line) => line.startsWith('sample '));
  assert.equal(sampleLines.length, 2);
  for (const line of sampleLines) {
    assert.match(line, /sample s-[0-9a-f]{12} \(run\): pass, requests 2, budget \d+\/10 requests/);
  }
});

test('three consecutive Voids abort with exit 2 and an incomplete record', async (t) => {
  const taskDir = makeTaskDir(t, true);
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({ taskDir, outDir, k: 2, services: realTimeServices(42) });

  assert.equal(outcome.exitCode, 2);
  assert.equal(outcome.diagnosis.completeness.complete, false);
  assert.equal(outcome.diagnosis.completeness.reason, 'three consecutive Voids');
  assert.equal(outcome.diagnosis.stage0.voids, 3);
  assert.equal(fs.readdirSync(path.join(outcome.diagnosisDir, 'samples')).length, 3);
  assert.equal(fs.existsSync(path.join(outcome.diagnosisDir, LOCK_NAME)), false);
});

test('the budget stops the Diagnosis cleanly with exit 3, and resume finishes without repeating a Sample', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const stopped = await runDiagnose({
    taskDir,
    outDir,
    k: 3,
    maxRequests: 2,
    services: realTimeServices(43),
  });
  assert.equal(stopped.exitCode, 3);
  assert.equal(stopped.diagnosis.completeness.reason, 'budget');
  assert.equal(stopped.diagnosis.stage0.passes, 1);
  assert.equal(fs.readdirSync(path.join(stopped.diagnosisDir, 'samples')).length, 1);

  const lines: string[] = [];
  const resumed = await runDiagnose({
    taskDir,
    resumeDir: stopped.diagnosisDir,
    maxRequests: 20,
    services: realTimeServices(44),
    onProgress: (line) => lines.push(line),
  });
  assert.equal(resumed.exitCode, 0);
  // No Sample was repeated: three Sample directories, no more.
  assert.equal(fs.readdirSync(path.join(resumed.diagnosisDir, 'samples')).length, 3);
  assert.equal(resumed.diagnosis.stage0.passes, 3);
  assert.equal(resumed.diagnosis.cost.requests, 6);
  const sampleLines = lines.filter((line) => line.startsWith('sample '));
  assert.equal(sampleLines.length, 2); // only the two it still owed
});

test('a changed Task hash or FlakeDx version is refused on resume', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const first = await runDiagnose({ taskDir, outDir, k: 1, services: realTimeServices(45) });
  assert.equal(first.exitCode, 0);

  // The Task changed.
  const manifest = JSON.parse(fs.readFileSync(path.join(taskDir, 'flakedx.task.json'), 'utf8')) as Record<string, unknown>;
  manifest['instruction'] = 'Write other.txt then finish.';
  fs.writeFileSync(path.join(taskDir, 'flakedx.task.json'), JSON.stringify(manifest));
  await assert.rejects(
    runDiagnose({ taskDir, resumeDir: first.diagnosisDir, services: realTimeServices(46) }),
    /the Task changed since this Diagnosis started/,
  );

  // Restore, then age the version beyond compatibility.
  manifest['instruction'] = 'Write done.txt then finish.';
  fs.writeFileSync(path.join(taskDir, 'flakedx.task.json'), JSON.stringify(manifest));
  const record = readJson(path.join(first.diagnosisDir, 'request.json'));
  record['flakedxVersion'] = '9.9.0';
  fs.writeFileSync(path.join(first.diagnosisDir, 'request.json'), JSON.stringify(record));
  await assert.rejects(
    runDiagnose({ taskDir, resumeDir: first.diagnosisDir, services: realTimeServices(47) }),
    /recorded by FlakeDx 9\.9\.0/,
  );
});

test('a live lock refuses a resume unless forced', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const first = await runDiagnose({ taskDir, outDir, k: 1, services: realTimeServices(48) });
  fs.writeFileSync(
    path.join(first.diagnosisDir, LOCK_NAME),
    JSON.stringify({ pid: process.pid, startedMs: Date.now() }),
  );
  await assert.rejects(
    runDiagnose({ taskDir, resumeDir: first.diagnosisDir, k: 1, services: realTimeServices(49) }),
    /held by another FlakeDx process/,
  );
  const forced = await runDiagnose({
    taskDir,
    resumeDir: first.diagnosisDir,
    k: 1,
    force: true,
    services: realTimeServices(50),
  });
  assert.equal(forced.exitCode, 0);
  assert.equal(fs.readdirSync(path.join(forced.diagnosisDir, 'samples')).length, 1);
});

test('a daily limit stops the provider path with exit 3 and the resume command', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const services = realTimeServices(51);
  const ledgerPath = path.join(outDir, 'ledger.json');
  // If a request ever arrived here the test has failed; answer, never hang.
  const server: Server = createServer((_req, res) => {
    res.statusCode = 500;
    res.end('the daily wall must stop the call before any socket is touched');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  // The day is already spent on the clock the client reads: 100 of 100 charged.
  fs.writeFileSync(
    ledgerPath,
    JSON.stringify({
      schemaVersion: 1,
      date: utcDate(services.clock.now()),
      counts: { groq: { 'stub/model': 100 } },
    }),
  );
  const previousKey = process.env['GROQ_API_KEY'];
  process.env['GROQ_API_KEY'] = 'test-key-not-real';
  t.after(() => {
    if (previousKey === undefined) delete process.env['GROQ_API_KEY'];
    else process.env['GROQ_API_KEY'] = previousKey;
  });

  const lines: string[] = [];
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 1,
    provider: 'groq',
    model: 'stub/model',
    baseUrl: `http://127.0.0.1:${address.port}`,
    ledgerPath,
    services,
    onProgress: (line) => lines.push(line),
  });

  assert.equal(outcome.exitCode, 3);
  assert.equal(outcome.diagnosis.completeness.reason, 'daily-limit');
  assert.match(lines.find((line) => line.includes('resume with:')) ?? '', /--resume/);
  assert.equal(fs.existsSync(path.join(outcome.diagnosisDir, 'report.md')), true);
});

test('a Sample a previous crash left unfinished is discarded on resume, its requests still charged', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const stopped = await runDiagnose({ taskDir, outDir, k: 2, maxRequests: 2, services: realTimeServices(52) });
  assert.equal(stopped.exitCode, 3);
  // A crash's leftovers: a Sample directory whose Tape has no finish event.
  const samples = path.join(stopped.diagnosisDir, 'samples');
  const torn = 's-tornsample01';
  fs.mkdirSync(path.join(samples, torn));
  fs.writeFileSync(path.join(samples, torn, 'events.jsonl'), '');
  // Resume with a real cap: the torn Sample is discarded, the two owed run.
  const resumed = await runDiagnose({
    taskDir,
    resumeDir: stopped.diagnosisDir,
    maxRequests: 20,
    services: realTimeServices(53),
  });
  assert.equal(resumed.exitCode, 0);
  assert.equal(resumed.diagnosis.stage0.passes, 2);
  assert.equal(resumed.diagnosis.tapes.includes(torn), false);
});

test('an unimplemented stage or an unknown provider is refused before anything is created', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  await assert.rejects(
    runDiagnose({ taskDir, outDir, maxStage: '1a', services: virtualServices() }),
    /stage 1a is not implemented/,
  );
  await assert.rejects(
    runDiagnose({ taskDir, outDir, provider: 'nope', services: virtualServices() }),
    /no provider named "nope"/,
  );
  assert.deepEqual(fs.readdirSync(outDir), []);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type Server } from 'node:http';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { AGENT_PROFILE_VERSION } from '../agent/index.ts';
import { utcDate } from '../providers/index.ts';
import { readTape, TapeWriter, type SampleStarted } from '../tape/index.ts';
import { deriveState, otherAgentProfiles, runDiagnose, type Diagnosis } from './index.ts';
import { diagnosisToHtml, diagnosisToMarkdown } from '../report/index.ts';
import { LOCK_NAME } from './index.ts';
import { FLAKEDX_VERSION } from './index.ts';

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
 * one Verifier run, a pass. `voiding` makes every call a Void instead;
 * `verifierExit` makes the Verifier deterministic with that exit code.
 */
function makeTaskDir(t: T, voiding = false, verifierExit: 0 | 1 = 0): string {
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
      verifier: { argv: [process.execPath, '-e', `process.exit(${verifierExit})`], timeoutMs: 20_000 },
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

/**
 * Writes a finished Sample's Tape again from its own events, with another Agent
 * profile in its first: a sound chain, as the code of that profile would have
 * left it.
 */
async function recordAs(services: Services, sampleDir: string, agentProfileVersion: string): Promise<void> {
  const read = await readTape(sampleDir, services);
  assert.equal(read.ok, true);
  const first = read.events[0];
  assert.ok(first?.kind === 'sample_started');
  const later = read.events.slice(1).map((event) => [event.kind, event.data] as const);
  fs.rmSync(path.join(sampleDir, 'events.jsonl'));
  const writer = await TapeWriter.open({
    sampleDir,
    services,
    started: { ...(first.data as unknown as SampleStarted), agentProfileVersion },
  });
  for (const [kind, data] of later) await writer.append(kind, data);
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
  for (const name of ['request.json', 'diagnosis.json', 'state.json', 'report.md', 'report.html']) {
    assert.ok(fs.existsSync(path.join(dir, name)), `${name} exists`);
  }
  // The two reports are the Diagnosis on disk, rendered: each file is exactly
  // what its generator makes of the JSON beside it.
  const written = readJson(path.join(dir, 'diagnosis.json')) as unknown as Diagnosis;
  assert.equal(fs.readFileSync(path.join(dir, 'report.html'), 'utf8'), diagnosisToHtml(written));
  assert.equal(fs.readFileSync(path.join(dir, 'report.md'), 'utf8'), diagnosisToMarkdown(written));
  for (const name of ['samples', 'experiments']) {
    assert.ok(fs.statSync(path.join(dir, name)).isDirectory(), `${name}/ exists`);
  }
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 2);
  // The lock is gone: a clean exit releases it.
  assert.equal(fs.existsSync(path.join(dir, LOCK_NAME)), false);

  const record = readJson(path.join(dir, 'request.json'));
  assert.equal(record['taskId'], 'diagnose-test');
  assert.equal(record['flakedxVersion'], FLAKEDX_VERSION);
  // The default ask is now the whole procedure (contracts section 20: stage 2),
  // with the stage's own defaults recorded beside it.
  assert.deepEqual(record['config'], {
    k: 2,
    maxStage: '2',
    provider: null,
    model: null,
    maxRequests: 10,
    scriptedReplays: 12,
    probeFailingReps: 20,
    probeOtherReps: 5,
    probeOtherKeys: 30,
  });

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
  // Each Void finished its Tape, so each is a Sample the cost counts.
  assert.deepEqual(outcome.diagnosis.cost.uncounted, []);
  assert.deepEqual(outcome.diagnosis.cost.durationByStage, [
    { stage: '0', samples: 3, durationMs: outcome.diagnosis.cost.durationMs },
  ]);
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
  // A partial Diagnosis gets its page too, and the page says it is partial.
  const stoppedPage = fs.readFileSync(path.join(stopped.diagnosisDir, 'report.html'), 'utf8');
  assert.match(stoppedPage, /<p class="notice">Incomplete: stopped by budget at stage 0\. What follows is only what was established\.<\/p>/);
  assert.equal(stoppedPage, diagnosisToHtml(stopped.diagnosis));
  // The one Tape that finished is the one Sample the cost counts, and nothing ran that it leaves out.
  assert.deepEqual(stopped.diagnosis.cost.durationByStage, [
    { stage: '0', samples: 1, durationMs: stopped.diagnosis.cost.durationMs },
  ]);
  assert.deepEqual(stopped.diagnosis.cost.uncounted, []);

  const lines: string[] = [];
  const resumed = await runDiagnose({
    taskDir,
    resumeDir: stopped.diagnosisDir,
    maxRequests: 20,
    services: realTimeServices(44),
    onProgress: (line) => lines.push(line),
  });
  assert.equal(resumed.exitCode, 0);
  // The resume rewrote the page with the Diagnosis: whole now, and no notice.
  const resumedPage = fs.readFileSync(path.join(resumed.diagnosisDir, 'report.html'), 'utf8');
  assert.equal(resumedPage.includes('class="notice"'), false);
  assert.equal(resumedPage, diagnosisToHtml(resumed.diagnosis));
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

test('a resume refuses Samples another Agent profile recorded, before it takes the lock or rewrites anything', async (t) => {
  // Until 2026-12-26 a resume checked the Task hash and the FlakeDx version and
  // never the profile each Tape records, so Runs of two Agents could be pooled
  // under one Attribution that named only one (independent review, finding 5).
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const first = await runDiagnose({ taskDir, outDir, k: 2, services: realTimeServices(51) });
  assert.equal(first.exitCode, 0);
  const samples = fs.readdirSync(path.join(first.diagnosisDir, 'samples')).sort();
  const [kept, reRecorded] = samples as [string, string];
  await recordAs(realTimeServices(52), path.join(first.diagnosisDir, 'samples', reRecorded), 'a1');

  // The state reads what each Tape says: one Sample of another profile.
  const state = await deriveState(virtualServices(), first.diagnosisDir);
  assert.deepEqual(otherAgentProfiles(state, AGENT_PROFILE_VERSION), ['a1']);
  // Refused with both profiles named; nothing ran, nothing was rewritten, no lock is left.
  const before = fs.readdirSync(first.diagnosisDir).sort();
  await assert.rejects(
    runDiagnose({ taskDir, resumeDir: first.diagnosisDir, services: realTimeServices(53) }),
    /1 of this Diagnosis's 2 Samples was recorded by FlakeDx's reference Agent at profile a1, not by the reference Agent at profile a2 that is running now; a Diagnosis is of one Agent, so start a new Diagnosis instead/,
  );
  assert.deepEqual(fs.readdirSync(first.diagnosisDir).sort(), before);
  assert.equal(fs.existsSync(path.join(first.diagnosisDir, LOCK_NAME)), false);
  // The other Sample's Tape is as it was.
  const again = await deriveState(virtualServices(), first.diagnosisDir);
  const profiles = (samples: readonly { sampleId: string; agentProfileVersion: string | null }[]): string[] =>
    samples.map((sample) => `${sample.sampleId} ${sample.agentProfileVersion}`).sort();
  assert.deepEqual(profiles(again.samples), [`${kept} ${AGENT_PROFILE_VERSION}`, `${reRecorded} a1`].sort());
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
  assert.equal(fs.existsSync(path.join(outcome.diagnosisDir, 'report.html')), true);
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
  // The discarded Sample's requests stay charged, and the time it ran for is
  // nowhere. The cost says so in words, instead of letting its duration read
  // as every Sample's: the two Tapes that finished are what it counts.
  assert.deepEqual(resumed.diagnosis.cost.uncounted, [
    '1 Sample of Stage 0 was discarded unfinished: the Model requests it had made are counted, the time it ran for is not.',
  ]);
  assert.deepEqual(resumed.diagnosis.cost.durationByStage, [
    { stage: '0', samples: 2, durationMs: resumed.diagnosis.cost.durationMs },
  ]);
});

test('a bad provider or a bad stage config is refused before anything is created', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  await assert.rejects(
    runDiagnose({ taskDir, outDir, provider: 'nope', services: virtualServices() }),
    /no provider named "nope"/,
  );
  await assert.rejects(
    runDiagnose({ taskDir, outDir, scriptedReplays: 0, services: virtualServices() }),
    /scriptedReplays must be an integer of at least 1/,
  );
  await assert.rejects(
    runDiagnose({ taskDir, outDir, probeFailingReps: 0, services: virtualServices() }),
    /probeFailingReps must be an integer of at least 1/,
  );
  await assert.rejects(
    runDiagnose({ taskDir, outDir, probeOtherKeys: -1, services: virtualServices() }),
    /probeOtherKeys must be an integer of at least 0/,
  );
  assert.deepEqual(fs.readdirSync(outDir), []);
});

// ---- Stage 1a: the Verifier replay, wired into the orchestrator -----------

/** The committed seeded Task's directory. */
function seededTaskDir(): string {
  return fileURLToPath(new URL('../../tasks/flaky-verifier-a', import.meta.url));
}

/** Reads the experiment record (contracts section 17). */
function readReverify(dir: string): Array<Record<string, unknown>> {
  return readJson(path.join(dir, 'experiments', 'reverify.json')) as unknown as Array<
    Record<string, unknown>
  >;
}

test('a fixed-seed diagnosis of flaky-verifier-a reaches stage 1a and reports the flaky Verifier', async (t) => {
  const outDir = makeOutDir(t);
  const lines: string[] = [];
  const outcome = await runDiagnose({
    taskDir: seededTaskDir(),
    outDir,
    k: 6,
    maxStage: '1a',
    services: realTimeServices(1),
    onProgress: (line) => lines.push(line),
  });

  assert.equal(outcome.exitCode, 0);
  const dir = outcome.diagnosisDir;
  const diagnosis = readJson(path.join(dir, 'diagnosis.json'));
  assert.deepEqual(diagnosis['completeness'], { complete: true, reachedStage: '1a', reason: null });
  // The pinned draw: 4 of 6 Runs passed, 2 failed — flaky.
  const stage0 = diagnosis['stage0'] as Record<string, unknown>;
  assert.equal(stage0['passes'], 4);
  assert.equal(stage0['fails'], 2);
  const runs = diagnosis['runs'] as Array<{ sampleId: string; outcome: string }>;
  assert.equal(runs.length, 6);
  const outcomes = new Map(runs.map((run) => [run.sampleId, run.outcome]));

  // The experiment record (contracts section 17): one entry per Run, in order.
  const record = readReverify(dir);
  assert.equal(record.length, 6);
  assert.deepEqual(
    record.map((entry) => entry['sampleId']),
    runs.map((run) => run.sampleId),
  );
  for (const entry of record) {
    // The five section-17 fields: the record says how long each Run's
    // re-checks took, so the Diagnosis's cost can count them.
    assert.deepEqual(Object.keys(entry).sort(), ['durationMs', 'originalOutcome', 'repeats', 'sampleId', 'unstable']);
    assert.equal(entry['originalOutcome'], outcomes.get(entry['sampleId'] as string));
    const repeats = entry['repeats'] as string[];
    assert.equal(repeats.length, 5);
    for (const repeat of repeats) assert.ok(repeat === 'pass' || repeat === 'fail');
    assert.equal(typeof entry['unstable'], 'boolean');
    assert.ok(Number.isInteger(entry['durationMs']) && (entry['durationMs'] as number) >= 0, 'a whole number of milliseconds, none negative');
  }

  // The finding: the Verifier is flaky, and BOTH directions show — a failing
  // Run whose verdict reproduced as a pass, and a passing Run whose did not.
  const reverify = diagnosis['reverify'] as { flakyVerifier: boolean; unstableRuns: string[] };
  assert.equal(reverify.flakyVerifier, true);
  assert.ok(reverify.unstableRuns.length > 0);
  for (const sampleId of reverify.unstableRuns) {
    assert.ok(outcomes.has(sampleId), 'unstable Runs are actual Runs');
  }
  assert.ok(reverify.unstableRuns.some((sampleId) => outcomes.get(sampleId) === 'fail'));
  assert.ok(reverify.unstableRuns.some((sampleId) => outcomes.get(sampleId) === 'pass'));
  for (const entry of record) {
    if (reverify.unstableRuns.includes(entry['sampleId'] as string)) {
      assert.equal(entry['unstable'], true);
    }
  }

  // The report shows the stage and its result.
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /## Stage 1a — Verifier replay/);
  assert.match(markdown, /The Verifier is flaky: \d+ of 6 Runs' verdicts did not reproduce/);
  // Stage 1a alone already decides this Task: every failing Run's verdict did
  // not reproduce, so each is Environment (direct) whatever stages 1b and 2
  // would have said — and the caveat names those stages as the ones not run.
  const attribution = diagnosis['attribution'] as {
    value: string;
    perRun: Array<{ sampleId: string; verdict: string; basis: string[] }>;
  };
  assert.equal(attribution.value, 'environment-direct');
  assert.deepEqual(
    attribution.perRun.map((one) => one.verdict),
    ['environment-direct', 'environment-direct'],
  );
  for (const one of attribution.perRun) {
    assert.match(one.basis[0] ?? '', /verifier verdict did not reproduce \([1-5] of 5 repeats differed\)/);
    assert.equal(runs.find((run) => run.sampleId === one.sampleId)?.outcome, 'fail');
  }
  assert.ok((diagnosis['caveats'] as string[]).includes(
    'Stages 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.',
  ));

  // The state records the stage as done, and the re-check sandboxes are kept
  // under the Diagnosis's experiments directory.
  const stages = readJson(path.join(dir, 'state.json'))['stages'] as Record<string, Record<string, unknown>>;
  assert.equal(stages['1a']?.['status'], 'done');
  for (const run of runs) {
    assert.ok(fs.existsSync(path.join(dir, 'experiments', 'reverify', run.sampleId)));
  }
  assert.ok(lines.some((line) => line.startsWith('stage 1a')));
});

test('a Task with a deterministic Verifier reports no Run unstable, whatever the mix', async (t) => {
  // A stochastic policy: each Run writes the right or the wrong word by its own
  // draw seed, so Stage 0 is flaky for the Model's sake — but the Verifier is
  // deterministic, so no verdict may flip on a re-check.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-stochastic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'workspace', 'verify.mjs'),
    [
      'import { readFileSync } from "node:fs";',
      'let ok = false;',
      'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
      'process.exit(ok ? 0 : 1);',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'stochastic-policy',
      title: 'Stochastic policy, deterministic verifier',
      instruction: 'Write answer.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 2,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      policy: './policy.mts',
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'policy.mts'),
    [
      'export default (ctx) => {',
      '  let call = 0;',
      '  const wrong = ctx.rng.int(2) === 1;',
      '  return {',
      "    meta: { provider: 'policy', model: 'stochastic-policy',",
      '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '    complete: async () => {',
      '      call += 1;',
      '      if (call === 1) {',
      '        return {',
      '          decision: {',
      "            text: 'Writing answer.txt.',",
      "            actions: [{ id: 'c-1', name: 'write_file',",
      `              args: { path: 'answer.txt', content: wrong ? 'wrong' : 'kumquat' } }],`,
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
    ].join('\n'),
  );

  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir: dir,
    outDir,
    k: 4,
    maxStage: '1a',
    services: realTimeServices(60),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.equal(diagnosis.completeness.reachedStage, '1a');
  assert.ok(diagnosis.stage0.fails >= 1, 'the mix must include a failing Run');
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [], notRechecked: [] });
  const record = readReverify(outcome.diagnosisDir);
  assert.equal(record.length, 4);
  for (const entry of record) assert.equal(entry['unstable'], false);
  const markdown = fs.readFileSync(path.join(outcome.diagnosisDir, 'report.md'), 'utf8');
  assert.match(markdown, /The Verifier is stable: every Run's verdict reproduced/);
});

test('an all-fail Task still runs stage 1a, per the procedure', async (t) => {
  const taskDir = makeTaskDir(t, false, 1);
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 2,
    maxStage: '1a',
    services: realTimeServices(61),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.equal(diagnosis.completeness.reachedStage, '1a');
  assert.equal(diagnosis.stage0.fails, 2);
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [], notRechecked: [] });
  // Nothing is unstable and stages 1b and 2 did not run: no verdict is possible yet.
  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.deepEqual(diagnosis.runs.map((run) => run.verdict), [null, null]);
  for (const caveat of [
    'All 2 Runs failed.',
    'Attribution undetermined: 2 of 2 failing Runs have no verdict ('
  ]) {
    assert.ok(
      diagnosis.caveats.some((one) => one.startsWith(caveat)),
      `${caveat}… is a caveat; got ${JSON.stringify(diagnosis.caveats)}`,
    );
  }
  assert.ok(
    diagnosis.caveats.includes(
      'Stages 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.',
    ),
  );
  const record = readReverify(outcome.diagnosisDir);
  assert.equal(record.length, 2);
  for (const entry of record) assert.deepEqual(entry['repeats'], ['fail', 'fail', 'fail', 'fail', 'fail']);
});

test('a Task that is not flaky stops at stage 0 even when asked for 1a', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 2,
    maxStage: '1a',
    services: realTimeServices(62),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '0', reason: null });
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [], notRechecked: [] });
  assert.equal(fs.existsSync(path.join(outcome.diagnosisDir, 'experiments', 'reverify.json')), false);
  const stages = readJson(path.join(outcome.diagnosisDir, 'state.json'))['stages'] as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(stages['1a']?.['status'], 'pending');
});

test('a budget-stopped --max-stage 1a Diagnosis resumes into stage 1a and never repeats it', async (t) => {
  const outDir = makeOutDir(t);
  // Seed 7: the first Run passes. The budget stops the collection after it.
  const stopped = await runDiagnose({
    taskDir: seededTaskDir(),
    outDir,
    k: 2,
    maxStage: '1a',
    maxRequests: 2,
    services: realTimeServices(7),
  });
  assert.equal(stopped.exitCode, 3);
  assert.equal(stopped.diagnosis.stage0.passes, 1);
  assert.equal(fs.existsSync(path.join(stopped.diagnosisDir, 'experiments', 'reverify.json')), false);

  // Seed 5: a resumed process draws no diagnosis id, so its first draw is the
  // second Run — a failing one, so the pair is mixed and stage 1a runs. Its
  // re-checks draw from this process's rng.
  const resumed = await runDiagnose({
    taskDir: seededTaskDir(),
    resumeDir: stopped.diagnosisDir,
    maxRequests: 20,
    services: realTimeServices(5),
  });
  assert.equal(resumed.exitCode, 0);
  assert.equal(resumed.diagnosis.completeness.reachedStage, '1a');
  assert.equal(resumed.diagnosis.stage0.passes + resumed.diagnosis.stage0.fails, 2);
  assert.equal(resumed.diagnosis.reverify.flakyVerifier, true);
  const record = readReverify(resumed.diagnosisDir);
  assert.equal(record.length, 2);

  // A second resume reuses the record: the entries are byte-identical, the
  // re-check seeds would differ if the stage had run again.
  const before = fs.readFileSync(path.join(resumed.diagnosisDir, 'experiments', 'reverify.json'), 'utf8');
  const again = await runDiagnose({
    taskDir: seededTaskDir(),
    resumeDir: resumed.diagnosisDir,
    services: realTimeServices(4),
  });
  assert.equal(again.exitCode, 0);
  const after = fs.readFileSync(path.join(again.diagnosisDir, 'experiments', 'reverify.json'), 'utf8');
  assert.equal(after, before);
  assert.equal(fs.readdirSync(path.join(again.diagnosisDir, 'samples')).length, 2);
  // The same Tapes and the same record, read again: the resumed Diagnosis
  // reports the cost it reported before, to the millisecond.
  assert.deepEqual(again.diagnosis.cost, resumed.diagnosis.cost);
  assert.deepEqual(again.diagnosis.tapes, resumed.diagnosis.tapes);
});

test('a stage 1a record from before the re-checks were timed is not trusted: the stage runs again, and times them', async (t) => {
  const outDir = makeOutDir(t);
  const taskDir = seededTaskDir();
  // The same two steps as the test above: a budget-stopped collection of one
  // Run, then a resume that draws a failing second Run, so stage 1a runs.
  const stopped = await runDiagnose({
    taskDir,
    outDir,
    k: 2,
    maxStage: '1a',
    maxRequests: 2,
    services: realTimeServices(7),
  });
  assert.equal(stopped.exitCode, 3);
  const resumed = await runDiagnose({
    taskDir,
    resumeDir: stopped.diagnosisDir,
    maxRequests: 20,
    services: realTimeServices(5),
  });
  assert.equal(resumed.exitCode, 0);
  assert.equal(resumed.diagnosis.completeness.reachedStage, '1a');

  // An earlier FlakeDx wrote the record: the four fields it knew, and no
  // duration. Its re-checks cannot be counted, so it is not the result.
  const recordFile = path.join(resumed.diagnosisDir, 'experiments', 'reverify.json');
  const untimed = readReverify(resumed.diagnosisDir).map((entry) => ({
    sampleId: entry['sampleId'],
    originalOutcome: entry['originalOutcome'],
    repeats: entry['repeats'],
    unstable: entry['unstable'],
  }));
  fs.writeFileSync(recordFile, JSON.stringify(untimed));

  const lines: string[] = [];
  const retimed = await runDiagnose({
    taskDir,
    resumeDir: resumed.diagnosisDir,
    services: realTimeServices(4),
    onProgress: (line) => lines.push(line),
  });
  assert.equal(retimed.exitCode, 0);
  assert.equal(retimed.diagnosis.completeness.reachedStage, '1a');
  // The stage ran again rather than trusting a record it cannot count...
  assert.ok(lines.some((line) => line.startsWith('stage 1a: re-verifying')), 'stage 1a ran again');
  assert.equal(lines.some((line) => line.includes('already covers these Runs')), false);
  // ...its record now says how long the re-checks took, and it is trusted by
  // the next resume, like any record whose shape checks out.
  for (const entry of readReverify(retimed.diagnosisDir)) {
    assert.ok(Number.isInteger(entry['durationMs']), 'the re-checks are timed');
  }
  const onceMore: string[] = [];
  await runDiagnose({ taskDir, resumeDir: retimed.diagnosisDir, services: realTimeServices(3), onProgress: (line) => onceMore.push(line) });
  assert.ok(onceMore.some((line) => line.includes('stage 1a: the experiment record on disk already covers these Runs')));
  // None of this repeated a Run: the two Stage 0 Samples are the same Tapes.
  assert.equal(fs.readdirSync(path.join(retimed.diagnosisDir, 'samples')).length, 2);
});

// ---- Stage 1b: the Scripted replay, wired into the orchestrator ----------

/** The committed intermittent-tool seeded Task's directory. */
function intermittentTaskDir(): string {
  return fileURLToPath(new URL('../../tasks/intermittent-tool-a', import.meta.url));
}

/** Reads the stage 1b experiment record (contracts section 17). */
function readReplays(dir: string): Array<Record<string, unknown>> {
  return readJson(path.join(dir, 'experiments', 'replays.json')) as unknown as Array<
    Record<string, unknown>
  >;
}

test('a fixed-seed diagnosis of intermittent-tool-a reaches stage 1b and shows passing replays for failing Runs', async (t) => {
  const outDir = makeOutDir(t);
  const lines: string[] = [];
  const outcome = await runDiagnose({
    taskDir: intermittentTaskDir(),
    outDir,
    k: 6,
    maxStage: '1b',
    scriptedReplays: 3,
    services: realTimeServices(1),
    onProgress: (line) => lines.push(line),
  });

  assert.equal(outcome.exitCode, 0);
  const dir = outcome.diagnosisDir;
  const diagnosis = readJson(path.join(dir, 'diagnosis.json'));
  assert.deepEqual(diagnosis['completeness'], { complete: true, reachedStage: '1b', reason: null });
  // The pinned draw: 4 of 6 Runs passed, 2 failed — flaky, and the Verifier is
  // deterministic, so stage 1a finds nothing and stage 1b runs after it.
  const stage0 = diagnosis['stage0'] as Record<string, unknown>;
  assert.equal(stage0['passes'], 4);
  assert.equal(stage0['fails'], 2);
  const runs = diagnosis['runs'] as Array<{ sampleId: string; outcome: string }>;
  const failing = runs.filter((run) => run.outcome === 'fail');

  // The experiment record (contracts section 17): one entry per failing Run,
  // in collection order, flat mode, `anyPass` agreeing with its own Samples.
  const record = readReplays(dir);
  assert.deepEqual(
    record.map((entry) => entry['parentSampleId']),
    failing.map((run) => run.sampleId),
  );
  assert.deepEqual(
    record.map((entry) => (entry['samples'] as string[]).length !== 0),
    [true, true],
  );
  const expectedOutcomes = [
    ['pass', 'pass', 'pass'],
    ['pass', 'pass', 'fail'],
  ];
  for (const [index, entry] of record.entries()) {
    assert.deepEqual(Object.keys(entry).sort(), ['anyPass', 'mode', 'parentSampleId', 'samples']);
    assert.equal(entry['mode'], 'flat');
    const samples = entry['samples'] as Array<{ sampleId: string; outcome: string }>;
    assert.equal(samples.length, 3);
    assert.deepEqual(
      samples.map((sample) => sample.outcome),
      expectedOutcomes[index],
    );
    for (const sample of samples) assert.match(sample.sampleId, /^s-[0-9a-f]{12}$/);
    assert.equal(entry['anyPass'], true);
  }

  // The replays are Samples of their own under experiments/, they consult no
  // Model, and the stage added zero requests to the Diagnosis.
  let replayTapes = 0;
  for (const entry of record) {
    const samples = entry['samples'] as Array<{ sampleId: string }>;
    for (let replay = 1; replay <= samples.length; replay += 1) {
      const replayDir = path.join(
        dir,
        'experiments',
        'replays',
        entry['parentSampleId'] as string,
        String(replay),
      );
      const text = fs.readFileSync(path.join(replayDir, 'events.jsonl'), 'utf8');
      assert.match(text, /"kind":"scripted-replay"/);
      assert.ok(text.includes(`"parent":${JSON.stringify(entry['parentSampleId'])}`));
      assert.equal(text.includes('"kind":"model_request"'), false);
      assert.equal(text.includes('"kind":"model_response"'), false);
      replayTapes += 1;
    }
  }
  assert.equal(replayTapes, 6);
  assert.equal((diagnosis['cost'] as Record<string, unknown>)['requests'], 12); // Stage 0's six Runs, two calls each
  // The replays are Samples of the Diagnosis: each is a Tape it lists, after
  // Stage 0's, and the duration counts their time beside the Runs' and the
  // re-checks'. Read back from the disk, the three add up to the whole.
  const typed = outcome.diagnosis;
  assert.deepEqual(typed.tapes.slice(0, 6), typed.runs.map((run) => run.sampleId));
  assert.deepEqual(
    typed.tapes.slice(6),
    record.flatMap((entry) => (entry['samples'] as { sampleId: string }[]).map((sample) => sample.sampleId)),
  );
  assert.equal(typed.tapes.length, 12);
  const tapeMs = (sampleDir: string): number => {
    const lines = fs.readFileSync(path.join(sampleDir, 'events.jsonl'), 'utf8').split('\n').filter((line) => line !== '');
    return (JSON.parse(lines[lines.length - 1] ?? '{}') as { data: { durationMs?: number } }).data.durationMs ?? -1;
  };
  const runsMs = typed.runs.reduce((total, run) => total + tapeMs(path.join(dir, 'samples', run.sampleId)), 0);
  const replaysMs = record.reduce(
    (total, entry) =>
      total +
      (entry['samples'] as { sampleId: string }[]).reduce(
        (sum, _sample, index) => sum + tapeMs(path.join(dir, 'experiments', 'replays', String(entry['parentSampleId']), String(index + 1))),
        0,
      ),
    0,
  );
  const rechecksMs = readReverify(dir).reduce((total, entry) => total + (entry['durationMs'] as number), 0);
  assert.deepEqual(
    typed.cost.durationByStage.map((one) => [one.stage, one.samples]),
    [['0', 6], ['1a', 30], ['1b', 6]],
  );
  assert.equal(typed.cost.durationByStage[0]?.durationMs, runsMs, "Stage 0's time is its six Tapes'");
  assert.equal(typed.cost.durationByStage[2]?.durationMs, replaysMs, "stage 1b's time is its six replays' Tapes'");
  assert.equal(typed.cost.durationByStage[1]?.durationMs, rechecksMs, "stage 1a's time is its record's");
  assert.equal(typed.cost.durationMs, runsMs + rechecksMs + replaysMs);
  assert.deepEqual(typed.cost.uncounted, []);

  // The finding is in the Diagnosis for the report to render.
  const replays = diagnosis['replays'] as {
    count: number;
    entries: Array<{ parentSampleId: string; passes: number; anyPass: boolean }>;
  };
  assert.equal(replays.count, 3);
  assert.deepEqual(
    replays.entries.map((entry) => [entry.parentSampleId, entry.passes, entry.anyPass]),
    failing.map((run, index) => [run.sampleId, expectedOutcomes[index].filter((o) => o === 'pass').length, true]),
  );

  // The report shows the stage and per-Run counts; the state records both
  // stages as done.
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /## Stage 1b — Scripted replay/);
  assert.match(markdown, /3 of 3 replays passed/);
  assert.match(markdown, /2 of 3 replays passed/);
  assert.match(markdown, /the Environment decided its Outcome/);
  const stages = readJson(path.join(dir, 'state.json'))['stages'] as Record<string, Record<string, unknown>>;
  assert.equal(stages['1a']?.['status'], 'done');
  assert.equal(stages['1b']?.['status'], 'done');
  assert.ok(lines.some((line) => line.startsWith('stage 1b')));
});

test('stage 1b runs for a verifier-unstable failing Run too: the stage is unconditional after 1a', async (t) => {
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir: seededTaskDir(),
    outDir,
    k: 4,
    maxStage: '1b',
    scriptedReplays: 3,
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.equal(diagnosis.completeness.reachedStage, '1b');
  // The pinned draw: 3 of 4 passed, and the seeded Verifier's flakiness shows
  // in both directions — several verdicts did not reproduce, the failing Run's
  // among them.
  assert.equal(diagnosis.stage0.fails, 1);
  assert.equal(diagnosis.reverify.flakyVerifier, true);
  const failing = diagnosis.runs.filter((run) => run.outcome === 'fail');
  assert.ok(
    diagnosis.reverify.unstableRuns.includes(failing[0]?.sampleId ?? ''),
    'the failing Run is verifier-unstable',
  );

  // Spec section J: the unstable Run still gets its replays — the verdict
  // table that combines the two findings is ticket 12's, not the stage's.
  const record = readReplays(outcome.diagnosisDir);
  assert.deepEqual(
    record.map((entry) => entry['parentSampleId']),
    failing.map((run) => run.sampleId),
  );
  const samples = record[0]['samples'] as Array<{ outcome: string }>;
  assert.equal(samples.length, 3);
  assert.deepEqual(
    samples.map((sample) => sample.outcome),
    ['pass', 'pass', 'fail'],
  );
  assert.equal(record[0]['anyPass'], true);
});

test('a Task with a deterministic environment: no replay passes, and the report prints the exact bound', async (t) => {
  // The stochastic policy of the stage-1a test: each Run writes the right or
  // the wrong word by its own draw seed, and the Verifier judges
  // deterministically. A failing Run's recorded Action wrote the wrong word,
  // and no re-issue of it can change that.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-detenv-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'workspace', 'verify.mjs'),
    [
      'import { readFileSync } from "node:fs";',
      'let ok = false;',
      'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
      'process.exit(ok ? 0 : 1);',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'deterministic-env',
      title: 'Stochastic policy, deterministic environment',
      instruction: 'Write answer.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 2,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      policy: './policy.mts',
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'policy.mts'),
    [
      'export default (ctx) => {',
      '  let call = 0;',
      '  const wrong = ctx.rng.int(2) === 1;',
      '  return {',
      "    meta: { provider: 'policy', model: 'stochastic-policy',",
      '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '    complete: async () => {',
      '      call += 1;',
      '      if (call === 1) {',
      '        return {',
      '          decision: {',
      "            text: 'Writing answer.txt.',",
      "            actions: [{ id: 'c-1', name: 'write_file',",
      `              args: { path: 'answer.txt', content: wrong ? 'wrong' : 'kumquat' } }],`,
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
    ].join('\n'),
  );

  const outDir = makeOutDir(t);
  // Seed 3, k = 4: the pinned draw is fail, fail, pass, pass. The default
  // twelve replays run, none passes, and the exact bound is printed.
  const outcome = await runDiagnose({
    taskDir: dir,
    outDir,
    k: 4,
    maxStage: '1b',
    services: realTimeServices(3),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.equal(diagnosis.completeness.reachedStage, '1b');
  assert.equal(diagnosis.stage0.fails, 2);
  const record = readReplays(outcome.diagnosisDir);
  assert.equal(record.length, 2);
  for (const entry of record) {
    const samples = entry['samples'] as Array<{ outcome: string }>;
    assert.equal(samples.length, 12);
    assert.deepEqual(samples.map((sample) => sample.outcome), Array.from({ length: 12 }, () => 'fail'));
    assert.equal(entry['anyPass'], false);
  }
  const markdown = fs.readFileSync(path.join(outcome.diagnosisDir, 'report.md'), 'utf8');
  assert.match(markdown, /0 of 12 replays passed/);
  assert.match(markdown, /replay pass rate is at most 0\.2209 \(95%, one-sided\)/);
});

test('a Task that is not flaky stops at stage 0 even when asked for 1b', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 2,
    maxStage: '1b',
    services: realTimeServices(62),
  });

  assert.equal(outcome.exitCode, 0);
  assert.deepEqual(outcome.diagnosis.completeness, { complete: true, reachedStage: '0', reason: null });
  assert.equal(outcome.diagnosis.replays, null);
  assert.equal(fs.existsSync(path.join(outcome.diagnosisDir, 'experiments', 'replays.json')), false);
  const stages = readJson(path.join(outcome.diagnosisDir, 'state.json'))['stages'] as Record<
    string,
    Record<string, unknown>
  >;
  assert.equal(stages['1a']?.['status'], 'pending');
  assert.equal(stages['1b']?.['status'], 'pending');
});

test('a resumed --max-stage 1b Diagnosis reuses the replays record and never repeats a replay', async (t) => {
  const taskDir = makeTaskDir(t, false, 1);
  const outDir = makeOutDir(t);
  // An all-fail Task: every Run fails, both stages run, and the replays are
  // recorded with three Samples per failing Run.
  const first = await runDiagnose({
    taskDir,
    outDir,
    k: 2,
    maxStage: '1b',
    scriptedReplays: 3,
    services: realTimeServices(63),
  });
  assert.equal(first.exitCode, 0);
  assert.equal(first.diagnosis.completeness.reachedStage, '1b');
  const recordFile = path.join(first.diagnosisDir, 'experiments', 'replays.json');
  const before = fs.readFileSync(recordFile, 'utf8');
  const replayDirs = fs.readdirSync(path.join(first.diagnosisDir, 'experiments', 'replays'));

  const again = await runDiagnose({
    taskDir,
    resumeDir: first.diagnosisDir,
    services: realTimeServices(64),
  });
  assert.equal(again.exitCode, 0);
  assert.equal(again.diagnosis.completeness.reachedStage, '1b');
  // The record is byte-identical: the stage did not run again.
  assert.equal(fs.readFileSync(recordFile, 'utf8'), before);
  assert.deepEqual(
    fs.readdirSync(path.join(again.diagnosisDir, 'experiments', 'replays')),
    replayDirs,
  );
  assert.equal(fs.readdirSync(path.join(again.diagnosisDir, 'samples')).length, 2);

  // A crash inside stage 1b leaves replay Tapes behind but no record. The
  // re-run must clear the stage's own directory and start over, not abort on
  // the single-use sandbox ids and the Tape that refuses to be rewritten.
  fs.rmSync(recordFile);
  const redone = await runDiagnose({
    taskDir,
    resumeDir: first.diagnosisDir,
    services: realTimeServices(65),
  });
  assert.equal(redone.exitCode, 0);
  assert.equal(redone.diagnosis.completeness.reachedStage, '1b');
  const fresh = readReplays(first.diagnosisDir);
  assert.equal(fresh.length, 2);
  for (const entry of fresh) {
    assert.equal((entry['samples'] as unknown[]).length, 3);
    assert.equal(entry['anyPass'], false);
  }
});

test('a replays record that disagrees with a replay\u2019s Tape is not trusted: the stage runs again from what the Tapes say', async (t) => {
  // Until 2026-12-26 each replay's answers and cost were read from its Tape and
  // its outcome from the record, so a record edited from fail to pass moved a
  // Run from Model to Environment (direct) while the Tape beside it still
  // recorded a failing Verifier (independent review, finding 10).
  const taskDir = fileURLToPath(new URL('../../tasks/model-stochastic-a', import.meta.url));
  const outDir = makeOutDir(t);
  // To the end: a Model verdict needs the Probe to have ruled out a steered key.
  const first = await runDiagnose({
    taskDir,
    outDir,
    k: 6,
    scriptedReplays: 3,
    services: realTimeServices(66),
  });
  assert.equal(first.exitCode, 0);
  assert.equal(first.diagnosis.attribution?.value, 'model');

  // The record says one replay passed; every replay's Tape says it failed.
  const edited = readReplays(first.diagnosisDir);
  const samples = edited[0]!['samples'] as Array<Record<string, unknown>>;
  samples[0]!['outcome'] = 'pass';
  edited[0]!['anyPass'] = true;
  fs.writeFileSync(path.join(first.diagnosisDir, 'experiments', 'replays.json'), JSON.stringify(edited));

  const lines: string[] = [];
  const again = await runDiagnose({
    taskDir,
    resumeDir: first.diagnosisDir,
    services: realTimeServices(67),
    onProgress: (line) => lines.push(line),
  });
  assert.equal(again.exitCode, 0);
  assert.ok(lines.includes('stage 1b: the experiment record on disk disagrees with a replay Tape; the stage runs again'));
  assert.equal(lines.includes('it is reused'), false);
  // The stage ran again and wrote what its Tapes say: nothing passed.
  assert.ok(again.diagnosis.replays !== null);
  assert.equal(again.diagnosis.replays.entries.length, edited.length);
  assert.deepEqual(again.diagnosis.replays.entries.map((entry) => entry.passes), edited.map(() => 0));
  assert.equal(again.diagnosis.attribution?.value, 'model');
  for (const entry of readReplays(first.diagnosisDir)) assert.equal(entry['anyPass'], false);

  // A replay Tape that cannot be read says nothing the record can lean on either.
  const replaysDir = path.join(again.diagnosisDir, 'experiments', 'replays');
  const parent = String(readReplays(first.diagnosisDir)[0]!['parentSampleId']);
  fs.rmSync(path.join(replaysDir, parent, '1'), { recursive: true });
  const redone = await runDiagnose({ taskDir, resumeDir: first.diagnosisDir, services: realTimeServices(68) });
  assert.equal(redone.exitCode, 0);
  assert.equal(fs.existsSync(path.join(replaysDir, parent, '1', 'events.jsonl')), true);
});

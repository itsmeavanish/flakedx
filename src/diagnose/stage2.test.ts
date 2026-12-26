import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { runDiagnose } from './index.ts';

type T = import('node:test').TestContext;

// Stage 2's wiring (spec section J, contracts sections 17 and 18), exercised
// end to end through the orchestrator on the committed seeded Tasks, the way
// the stage 1a and 1b tests exercise theirs. Nothing here calls a network; the
// Tasks run their own Policy Models and every draw is seeded.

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

/** The committed flaky-verifier seeded Task's directory. */
function seededTaskDir(): string {
  return fileURLToPath(new URL('../../tasks/flaky-verifier-a', import.meta.url));
}

/** The committed intermittent-tool seeded Task's directory. */
function intermittentTaskDir(): string {
  return fileURLToPath(new URL('../../tasks/intermittent-tool-a', import.meta.url));
}

function makeOutDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
}

/** Reads the stage 2 experiment record (contracts section 17). */
function readProbe(dir: string): Array<Record<string, unknown>> {
  return readJson(path.join(dir, 'experiments', 'probe.json')) as unknown as Array<
    Record<string, unknown>
  >;
}

test('a fixed-seed diagnosis of intermittent-tool-a reaches stage 2 and the failing command is intermittent', async (t) => {
  const outDir = makeOutDir(t);
  const lines: string[] = [];
  const outcome = await runDiagnose({
    taskDir: intermittentTaskDir(),
    outDir,
    k: 6,
    maxStage: '2',
    scriptedReplays: 3,
    probeFailingReps: 3,
    probeOtherReps: 2,
    services: realTimeServices(1),
    onProgress: (line) => lines.push(line),
  });

  assert.equal(outcome.exitCode, 0);
  const dir = outcome.diagnosisDir;
  const diagnosis = readJson(path.join(dir, 'diagnosis.json'));
  assert.deepEqual(diagnosis['completeness'], { complete: true, reachedStage: '2', reason: null });

  // The experiment record: exactly the nine section-17 fields, one key.
  const record = readProbe(dir);
  assert.equal(record.length, 1);
  const entry = record[0] as Record<string, unknown>;
  assert.deepEqual(Object.keys(entry).sort(), [
    'args',
    'classification',
    'durationMs',
    'live',
    'onFailingPaths',
    'questionKey',
    'recorded',
    'requestKey',
    'tool',
  ]);
  assert.equal(entry['tool'], 'build_report');
  assert.deepEqual(entry['args'], {});
  assert.equal(entry['onFailingPaths'], true);
  assert.equal(entry['classification'], 'intermittent');
  assert.match(String(entry['requestKey']), /^[0-9a-f]{64}$/);
  assert.notEqual(entry['requestKey'], entry['questionKey']);
  // The key says how long its live repetitions took, so the Diagnosis's cost can count them.
  assert.ok(Number.isInteger(entry['durationMs']) && (entry['durationMs'] as number) > 0);

  // The pool: six Run answers plus the two failing Runs' three replays each,
  // runs carrying Steps and replays carrying none.
  const recorded = entry['recorded'] as Array<Record<string, unknown>>;
  assert.equal(recorded.length, 12);
  assert.equal(recorded.filter((one) => one['isError'] === true).length, 3); // two Runs, one replay
  assert.equal(recorded.filter((one) => one['isError'] === false).length, 9);
  assert.equal(recorded.filter((one) => one['step'] === 1).length, 6);
  assert.equal(recorded.filter((one) => one['step'] === null).length, 6);
  // The recorded error the failing Run saw is in the pool, word for word.
  assert.ok(
    recorded.some((one) => String(one['text']).includes('build failed: the report compiler timed out')),
  );
  // Three live repetitions, a fresh restore and seed each.
  assert.equal((entry['live'] as unknown[]).length, 3);
  for (const answer of entry['live'] as Array<Record<string, unknown>>) {
    assert.deepEqual(Object.keys(answer).sort(), ['isError', 'stateDigest', 'text']);
  }
  // The Probe's sandboxes are kept under experiments/probe/<requestKey>/<n>.
  for (let n = 1; n <= 3; n += 1) {
    const sandbox = path.join(dir, 'experiments', 'probe', String(entry['requestKey']), String(n));
    assert.ok(fs.statSync(sandbox).isDirectory(), `repetition ${n} kept its sandbox`);
    assert.ok(fs.existsSync(path.join(sandbox, 'build_report.mjs')), 'the pre-state was restored into it');
  }

  // The summary the Diagnosis carries (the shape tickets 11 and 12 agree on).
  const probe = diagnosis['probe'] as {
    keys: number;
    byClass: Record<string, number>;
    materialOnFailingPaths: string[];
    detectionLimit: { trials: number };
  };
  assert.equal(probe.keys, 1);
  assert.deepEqual(probe.byClass, { stable: 0, cosmetic: 0, semantic: 0, intermittent: 1, unprobed: 0 });
  assert.deepEqual(probe.materialOnFailingPaths, [entry['requestKey']]);
  assert.equal(probe.detectionLimit.trials, 3);

  // The stage added zero requests: its whole cost is executions.
  assert.equal((diagnosis['cost'] as Record<string, unknown>)['requests'], 12);
  // Every Sample of every stage is in the duration: six Runs, thirty re-checks,
  // six replays and three live probes.
  const cost = diagnosis['cost'] as { durationByStage: { stage: string; samples: number }[]; uncounted: string[] };
  assert.deepEqual(
    cost.durationByStage.map((one) => [one.stage, one.samples]),
    [['0', 6], ['1a', 30], ['1b', 6], ['2', 3]],
  );
  assert.deepEqual(cost.uncounted, []);

  // The report shows the counts, the evidence and the detection limit.
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /## Stage 2 — Probe/);
  assert.match(
    markdown,
    /Of 1 Request key\(s\): 0 stable, 0 cosmetic, 0 semantic, 1 intermittent, 0 unprobed\./,
  );
  assert.match(markdown, /Material key\(s\) on failing paths: 1\./);
  assert.match(markdown, /- `build_report` — intermittent\. The pooled answers that differ:/);
  assert.ok(markdown.includes('build failed: the report compiler timed out'));
  assert.match(markdown, /Detection limit over 3 live repetitions per failing-path key/);
  // The procedure decided over every stage: both failing Runs' replays passed,
  // so each is Environment (direct), and the flaky reading is the headline's now.
  const attribution = diagnosis['attribution'] as {
    value: string;
    perRun: Array<{ sampleId: string; verdict: string }>;
  };
  assert.equal(attribution.value, 'environment-direct');
  const failing = (diagnosis['runs'] as Array<{ sampleId: string; outcome: string }>).filter(
    (run) => run.outcome === 'fail',
  );
  assert.deepEqual(
    attribution.perRun.map((one) => [one.sampleId, one.verdict]),
    failing.map((run) => [run.sampleId, 'environment-direct']),
  );
  assert.equal(
    (diagnosis['caveats'] as string[]).some((caveat) => caveat.startsWith('Flaky: 2 of 6 Runs failed')),
    false,
  );

  // The state records the stage as done, and the progress said so.
  const stages = readJson(path.join(dir, 'state.json'))['stages'] as Record<string, Record<string, unknown>>;
  assert.equal(stages['2']?.['status'], 'done');
  assert.ok(lines.some((line) => line.startsWith('stage 2: 1 Request key(s) classified')));
});

test('on flaky-verifier-a every key is stable: the randomness lives in the Verifier, not in any tool', async (t) => {
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir: seededTaskDir(),
    outDir,
    k: 4,
    maxStage: '2',
    scriptedReplays: 3,
    probeFailingReps: 2,
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const dir = outcome.diagnosisDir;
  assert.equal(outcome.diagnosis.completeness.reachedStage, '2');
  // The Task's only tool is write_file, a workspace tool: nothing opaque was
  // ever asked, so there are no keys at all — trivially, every key is stable.
  assert.deepEqual(readProbe(dir), []);
  const probe = outcome.diagnosis.probe;
  assert.ok(probe !== null);
  assert.equal(probe.keys, 0);
  assert.deepEqual(probe.byClass, { stable: 0, cosmetic: 0, semantic: 0, intermittent: 0, unprobed: 0 });
  assert.deepEqual(probe.materialOnFailingPaths, []);
  // Nothing was probed, so there is no Probe limit: until 2026-12-26 one was
  // carried over the configured 2 repetitions that never ran (review, finding 8).
  assert.equal(probe.detectionLimit, null);

  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /## Stage 2 — Probe/);
  assert.match(
    markdown,
    /Of 0 Request key\(s\): 0 stable, 0 cosmetic, 0 semantic, 0 intermittent, 0 unprobed\./,
  );
  assert.match(markdown, /No material key sat on a failing path\./);
});

test('stage 2 at the defaults probes a failing-path key twenty times and pools it', async (t) => {
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir: intermittentTaskDir(),
    outDir,
    k: 4,
    maxStage: '2',
    scriptedReplays: 1,
    // The probe options are all left at their defaults: 20 / 5 / 30.
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const dir = outcome.diagnosisDir;
  // The recorded ask carries the defaults (contracts section 17's config).
  const config = readJson(path.join(dir, 'request.json'))['config'] as Record<string, unknown>;
  assert.equal(config['probeFailingReps'], 20);
  assert.equal(config['probeOtherReps'], 5);
  assert.equal(config['probeOtherKeys'], 30);

  const record = readProbe(dir);
  assert.equal(record.length, 1);
  const entry = record[0] as Record<string, unknown>;
  assert.equal(entry['onFailingPaths'], true);
  assert.equal((entry['live'] as unknown[]).length, 20);
  assert.equal(entry['classification'], 'intermittent');

  const probe = outcome.diagnosis.probe;
  assert.ok(probe !== null);
  assert.equal(probe.keys, 1);
  assert.equal(probe.byClass.intermittent, 1);
  assert.ok(probe.detectionLimit !== null && probe.detectionLimit.trials === 20);
  // detectionLimit(20) = { 0.03406, 0.13911 } (the stats module's reference).
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(
    markdown,
    /Detection limit over 20 live repetitions per failing-path key: a misbehaviour rate of 0\.0341 would still be missed half the time; a rate of 0\.1391 would be missed about once in 20 diagnoses\./,
  );
});

test('a stage 2 record is reused on resume, and a lost one re-runs the stage without repeating anything', async (t) => {
  const taskDir = intermittentTaskDir();
  const outDir = makeOutDir(t);
  const first = await runDiagnose({
    taskDir,
    outDir,
    k: 4,
    maxStage: '2',
    scriptedReplays: 1,
    probeFailingReps: 2,
    services: realTimeServices(1),
  });
  assert.equal(first.exitCode, 0);
  const dir = first.diagnosisDir;
  const samplesBefore = fs.readdirSync(path.join(dir, 'samples')).length;
  const recordBefore = fs.readFileSync(path.join(dir, 'experiments', 'probe.json'), 'utf8');

  // A resume with the record intact: it is trusted, byte for byte.
  const reused: string[] = [];
  const second = await runDiagnose({
    taskDir,
    resumeDir: dir,
    services: realTimeServices(7),
    onProgress: (line) => reused.push(line),
  });
  assert.equal(second.exitCode, 0);
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, samplesBefore);
  assert.equal(fs.readFileSync(path.join(dir, 'experiments', 'probe.json'), 'utf8'), recordBefore);
  assert.ok(
    reused.some((line) => line.includes('stage 2: the experiment record on disk already covers these keys')),
  );
  // The same Tapes and the same records, read again: the resumed Diagnosis
  // reports the cost it reported before, to the millisecond.
  assert.deepEqual(second.diagnosis.cost, first.diagnosis.cost);
  assert.deepEqual(second.diagnosis.tapes, first.diagnosis.tapes);

  // A record an earlier FlakeDx wrote carries no duration: its repetitions
  // cannot be counted, so it is not the result. The stage runs again, and
  // its record then says how long the repetitions took.
  const recordFile = path.join(dir, 'experiments', 'probe.json');
  const UNTIMED_FIELDS = [
    'args',
    'classification',
    'live',
    'onFailingPaths',
    'questionKey',
    'recorded',
    'requestKey',
    'tool',
  ];
  const untimed = (JSON.parse(fs.readFileSync(recordFile, 'utf8')) as Record<string, unknown>[]).map((entry) =>
    Object.fromEntries(UNTIMED_FIELDS.map((field) => [field, entry[field]])),
  );
  assert.deepEqual(Object.keys(untimed[0] ?? {}).length, UNTIMED_FIELDS.length);
  fs.writeFileSync(recordFile, JSON.stringify(untimed));
  const retimed: string[] = [];
  const rerunTimed = await runDiagnose({
    taskDir,
    resumeDir: dir,
    services: realTimeServices(6),
    onProgress: (line) => retimed.push(line),
  });
  assert.equal(rerunTimed.exitCode, 0);
  assert.ok(retimed.some((line) => line.startsWith('stage 2: probing every recorded question')));
  assert.equal(retimed.some((line) => line.includes('already covers these keys')), false);
  const timed = readProbe(dir);
  assert.equal(timed.length, 1);
  assert.equal(timed[0]?.['durationMs'] !== undefined, true, 'the repetitions are timed');
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, samplesBefore);

  // A crash inside the stage gets the same discard-an-unfinished-experiment
  // rule stage 1b applies: the record and the sandboxes go, the stage re-runs,
  // and no Sample of an earlier stage is repeated.
  fs.rmSync(path.join(dir, 'experiments', 'probe.json'));
  fs.rmSync(path.join(dir, 'experiments', 'probe'), { recursive: true, force: true });
  const rerun: string[] = [];
  const third = await runDiagnose({
    taskDir,
    resumeDir: dir,
    services: realTimeServices(8),
    onProgress: (line) => rerun.push(line),
  });
  assert.equal(third.exitCode, 0);
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, samplesBefore);
  const record = readProbe(dir);
  assert.equal(record.length, 1);
  assert.equal((record[0]['live'] as unknown[]).length, 2);
  assert.equal(record[0]['classification'], 'intermittent');
  assert.ok(rerun.some((line) => line.startsWith('stage 2: probing every recorded question')));
  assert.ok(
    !rerun.some((line) => line.includes('stage 2: the experiment record on disk already covers these keys')),
  );
  // The re-run's own record is trusted by the next resume.
  const fourth = await runDiagnose({ taskDir, resumeDir: dir, services: realTimeServices(9) });
  assert.equal(fourth.exitCode, 0);
  assert.equal(readProbe(dir).length, 1);
});

test('a stage that began and did not complete leaves executions no record counts: the cost says so, in words', async (t) => {
  // The Probe's record is written once, at the end of the stage. A stage that
  // dies before that leaves its live repetitions on no record at all, so the
  // cost cannot count them, and must not print a duration that reads as every
  // Sample's.
  const taskDir = intermittentTaskDir();
  const outDir = makeOutDir(t);
  const first = await runDiagnose({
    taskDir,
    outDir,
    k: 6,
    maxStage: '2',
    scriptedReplays: 3,
    probeFailingReps: 3,
    services: realTimeServices(1),
  });
  assert.equal(first.exitCode, 0);
  const dir = first.diagnosisDir;
  const completeCost = first.diagnosis.cost;

  // A crash's leftover: the Probe's record and sandboxes are gone, and with
  // them the kept sandbox of every replay, so the re-run of stage 2 dies on
  // its first key, whose pre-state can no longer be read.
  fs.rmSync(path.join(dir, 'experiments', 'probe.json'));
  fs.rmSync(path.join(dir, 'experiments', 'probe'), { recursive: true, force: true });
  const replaysRoot = path.join(dir, 'experiments', 'replays');
  for (const parent of fs.readdirSync(replaysRoot)) {
    for (const replay of fs.readdirSync(path.join(replaysRoot, parent))) {
      fs.rmSync(path.join(replaysRoot, parent, replay, 'fdx'), { recursive: true, force: true });
    }
  }
  await assert.rejects(
    runDiagnose({ taskDir, resumeDir: dir, services: realTimeServices(10) }),
    /cannot be read/,
    'the stage died, and the Diagnosis says so rather than inventing a record',
  );

  // The honest incomplete record is on disk: the three stages that finished
  // are counted as they were, and the one that died is named.
  const diagnosis = readJson(path.join(dir, 'diagnosis.json'));
  assert.deepEqual(diagnosis['completeness'], { complete: false, reachedStage: '2', reason: 'stopped by a failure' });
  assert.equal(diagnosis['probe'], null);
  const cost = diagnosis['cost'] as { durationByStage: { stage: string }[]; uncounted: string[] };
  assert.deepEqual(cost.durationByStage, completeCost.durationByStage.slice(0, 3));
  assert.deepEqual(cost.uncounted, [
    'Stage 2 (Probe) began but did not complete; the live repetitions it made before it stopped are not counted.',
  ]);
  assert.deepEqual(diagnosis['tapes'], first.diagnosis.tapes);
  assert.equal((readJson(path.join(dir, 'state.json'))['stages'] as Record<string, Record<string, unknown>>)['2']?.['status'], 'stopped');

  // The report says it beside the cost, and its duration line does not claim
  // every Sample.
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.ok(
    markdown.includes(
      '- not in that duration: Stage 2 (Probe) began but did not complete; the live repetitions it made before it stopped are not counted.\n',
    ),
  );
  assert.equal(markdown.includes('across all Samples'), false);
  assert.match(markdown, /- duration: \d+ ms across the Samples that are recorded: /);
});

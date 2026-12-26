import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { createRng, createVirtualTime, type JsonValue, type Services } from '../core/index.ts';
import { requestKey } from '../experiments/index.ts';
import { readTape } from '../tape/index.ts';
import { decidingStepsSummary, runDiagnose, type Diagnosis } from './index.ts';

type T = import('node:test').TestContext;

// The core tests (spec section "Testing Decisions", end to end): every stage
// runs for real on the committed seeded Tasks, the Tapes are read back, and
// the Diagnosis says what each Task's manifest declares it should — the
// Attribution, and the Deciding step by tool name and occurrence. No network;
// every draw is seeded, and the seeds each test relies on are named.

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

function seededTaskDir(name: string): string {
  return fileURLToPath(new URL(`../../tasks/${name}`, import.meta.url));
}

function makeOutDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-verdicts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Reads one JSON file of a Diagnosis or a Task. */
function readJsonFile(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Makes "needs no network" a checked claim rather than a hope. While the test
 * runs, any attempt to open a socket fails on the spot and is remembered:
 * every outbound TCP connection, HTTP or otherwise, goes through
 * `Socket.prototype.connect`. The test then fails too, naming what tried.
 */
function forbidSockets(t: T): void {
  const prototype = net.Socket.prototype as { connect: unknown };
  const original = prototype.connect;
  const attempts: string[] = [];
  prototype.connect = function (this: unknown, ...args: unknown[]): never {
    const described = args.map((arg) => (typeof arg === 'object' && arg !== null ? '{…}' : String(arg)));
    const attempt = `connect(${described.join(', ')})`;
    attempts.push(attempt);
    throw new Error(`a test that needs no network tried to open a socket: ${attempt}`);
  };
  t.after(() => {
    prototype.connect = original;
    assert.deepEqual(attempts, [], 'no socket was opened');
  });
}

/** What the manifest's `expected` declares the correct Diagnosis to be. `via` names an Environment route only, so a Model expectation omits it. */
interface Expected {
  readonly attribution: string;
  readonly decidingStep: { readonly tool: string; readonly occurrence: number } | null;
  readonly via?: string;
}

function expectedOf(taskDir: string): Expected {
  return (readJsonFile(path.join(taskDir, 'flakedx.task.json')) as { expected: Expected }).expected;
}

/**
 * The Diagnosis says what the manifest declares it should (scoring's rule):
 * the expected Attribution, and the expected Deciding step for every failing
 * Run, identified by tool name and occurrence. `null` means no Deciding step.
 */
function assertMatchesManifest(diagnosis: Diagnosis, taskDir: string): void {
  const expected = expectedOf(taskDir);
  assert.equal(diagnosis.attribution?.value, expected.attribution, 'the Attribution is the expected one');
  const failing = diagnosis.runs.filter((run) => run.outcome === 'fail').map((run) => run.sampleId);
  assert.ok(failing.length > 0, 'the Task is flaky on this draw, so there is a failing Run to attribute');
  const summary = decidingStepsSummary(diagnosis.decidingSteps, failing);
  assert.equal(summary.agree, true, 'the failing Runs agree on their Deciding step');
  assert.deepEqual(
    summary.perRun.map((one) => one.actions),
    failing.map(() => (expected.decidingStep === null ? [] : [expected.decidingStep])),
    'every failing Run names the expected Deciding step, and none other',
  );
}

/** The keys of an object read from JSON, sorted; fails when `value` is not a plain object. */
function keysOf(value: unknown, what: string): string[] {
  assert.ok(typeof value === 'object' && value !== null && !Array.isArray(value), `${what} is an object`);
  return Object.keys(value as Record<string, unknown>).sort();
}

const SECTION_18_FIELDS = [
  'schemaVersion',
  'diagnosisId',
  'task',
  'request',
  'completeness',
  'stage0',
  'reverify',
  'runs',
  'attribution',
  'decidingSteps',
  'caveats',
  'detectionLimit',
  'cost',
  'tapes',
];

/** The fields tickets 10 and 11 added to section 18's shape and recorded: stage 1b's and stage 2's findings. */
const SECTION_18_ADDITIONS = ['replays', 'probe'];

/**
 * The Diagnosis on disk has the shape of contracts section 18: every field it
 * names is there and nothing unnamed sits at the top level, and each leaf has
 * the keys and the vocabulary the section gives it.
 */
function assertSection18Shape(diagnosisDir: string): void {
  const diagnosis = readJsonFile(path.join(diagnosisDir, 'diagnosis.json')) as Record<string, unknown>;
  assert.deepEqual(
    keysOf(diagnosis, 'the Diagnosis'),
    [...SECTION_18_FIELDS, ...SECTION_18_ADDITIONS].sort(),
  );
  assert.equal(diagnosis['schemaVersion'], 1);
  assert.match(String(diagnosis['diagnosisId']), /^d-[0-9a-f]{12}$/);

  assert.deepEqual(keysOf(diagnosis['task'], 'task'), ['hash', 'id', 'title']);
  assert.deepEqual(keysOf(diagnosis['request'], 'request'), ['config']);
  assert.deepEqual(keysOf(diagnosis['completeness'], 'completeness'), ['complete', 'reachedStage', 'reason']);
  assert.ok(['0', '1a', '1b', '2'].includes(String((diagnosis['completeness'] as Record<string, unknown>)['reachedStage'])));
  assert.deepEqual(
    keysOf(diagnosis['stage0'], 'stage0'),
    ['k', 'passes', 'fails', 'voids', 'rate', 'failureBound'].sort(),
  );
  assert.deepEqual(keysOf(diagnosis['reverify'], 'reverify'), ['flakyVerifier', 'notRechecked', 'unstableRuns']);

  const verdicts = ['environment-direct', 'environment-indirect', 'model'];
  for (const run of diagnosis['runs'] as Record<string, unknown>[]) {
    // Ticket 26 added how the loop ended, which is how the report tells a Run
    // that ran out of Steps from one that answered.
    assert.deepEqual(keysOf(run, 'a Run'), ['outcome', 'sampleId', 'steps', 'stopped', 'verdict']);
    assert.ok(run['stopped'] === 'final' || run['stopped'] === 'step-limit');
    assert.ok(run['outcome'] === 'pass' || run['outcome'] === 'fail');
    assert.ok(run['verdict'] === null || verdicts.includes(String(run['verdict'])), 'a Run carries a verdict of the section\'s three, or none');
    for (const step of run['steps'] as Record<string, unknown>[]) {
      // Section 18 names step, message, actions, observations and isError. An
      // Action carries its name, args and occurrence as the section says, and
      // the answer it got beside them (ticket 12: the procedure compares
      // answers). The message is the Model's own text for that Step (ticket 14).
      for (const field of ['step', 'message', 'actions', 'observations', 'isError']) assert.ok(field in step, `a Step has "${field}"`);
      assert.ok(step['message'] === null || typeof step['message'] === 'string', 'a Step\'s message is text, or null when the Model sent none');
      for (const action of step['actions'] as Record<string, unknown>[]) {
        for (const field of ['name', 'args', 'occurrence']) assert.ok(field in action, `an Action has "${field}"`);
      }
      assert.ok(Array.isArray(step['observations']));
      // A Step's own text is kept only where it made no tool call (ticket 26).
      if ((step['actions'] as unknown[]).length > 0) assert.equal('text' in step, false);
    }
  }

  const attribution = diagnosis['attribution'] as Record<string, unknown> | null;
  assert.deepEqual(keysOf(attribution, 'attribution'), ['counts', 'perRun', 'value']);
  assert.ok(
    ['not-flaky', 'systematic', 'environment-direct', 'environment-indirect', 'model', 'mixed', 'undetermined'].includes(
      String(attribution?.['value']),
    ),
  );
  assert.deepEqual(keysOf(attribution?.['counts'], 'attribution.counts'), [
    'environment-direct',
    'environment-indirect',
    'model',
  ]);
  for (const one of attribution?.['perRun'] as Record<string, unknown>[]) {
    for (const field of ['sampleId', 'verdict', 'basis']) assert.ok(field in one, `a verdict has "${field}"`);
    assert.ok(one['verdict'] === null || verdicts.includes(String(one['verdict'])), 'a failing Run is decided by one of the section\'s three verdicts, or not yet');
    assert.ok(Array.isArray(one['basis']));
    // Ticket 26: a Model verdict says where the Run first differs from every
    // passing Run; no other verdict carries it.
    if (one['verdict'] === 'model') {
      const divergence = one['divergence'] as Record<string, unknown> | null | undefined;
      assert.ok(divergence !== null && divergence !== undefined, 'a Model verdict carries its divergence');
      assert.ok(['reply', 'action', 'malformed', 'step-limit', 'none'].includes(String(divergence['kind'])));
      assert.deepEqual(keysOf(divergence, 'a divergence'), ['comparedWith', 'kind', 'passing', 'run', 'step', 'text']);
    } else {
      assert.equal(one['divergence'], null);
    }
  }
  for (const entry of diagnosis['decidingSteps'] as Record<string, unknown>[]) {
    for (const field of ['sampleId', 'kind', 'actions', 'evidence']) assert.ok(field in entry, `a Deciding step has "${field}"`);
    assert.ok(['verifier', 'replay', 'steered', 'none', 'separating-set'].includes(String(entry['kind'])));
    for (const action of entry['actions'] as Record<string, unknown>[]) {
      assert.deepEqual(keysOf(action, 'a Deciding step Action'), ['occurrence', 'tool']);
    }
  }

  assert.ok(Array.isArray(diagnosis['caveats']));
  assert.deepEqual(keysOf(diagnosis['detectionLimit'], 'detectionLimit'), ['at50', 'at95', 'trials']);
  // The cost covers every Sample of every stage (ticket 27): the three totals,
  // the same duration stage by stage, and what could not be counted, in words.
  const cost = diagnosis['cost'] as Record<string, unknown>;
  assert.deepEqual(keysOf(cost, 'cost'), ['durationByStage', 'durationMs', 'requests', 'tokens', 'uncounted']);
  const stagesSeen: string[] = [];
  for (const one of cost['durationByStage'] as Record<string, unknown>[]) {
    assert.deepEqual(keysOf(one, 'a stage of the cost'), ['durationMs', 'samples', 'stage']);
    assert.ok(['0', '1a', '1b', '2'].includes(String(one['stage'])), 'a stage of the procedure');
    assert.ok(Number.isInteger(one['samples']) && Number.isInteger(one['durationMs']));
    stagesSeen.push(String(one['stage']));
  }
  assert.deepEqual(
    ['0', '1a', '1b', '2'].filter((stage) => stagesSeen.includes(stage)),
    stagesSeen,
    'the stages that ran, in the procedure\u2019s order',
  );
  assert.ok(Array.isArray(cost['uncounted']) && (cost['uncounted'] as unknown[]).every((one) => typeof one === 'string'));
  assert.ok(Array.isArray(diagnosis['tapes']));
}

/** One Tape's `sample_finished`, read from its last line with nothing but the file system; null when the Tape has none. */
function finishedOf(sampleDir: string): { outcome: string | null; requests: number; tokens: number; durationMs: number } | null {
  const file = path.join(sampleDir, 'events.jsonl');
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
  const last = JSON.parse(lines[lines.length - 1] ?? 'null') as { kind?: string; data?: { outcome: string | null; requests: number; tokens: number; durationMs: number } } | null;
  return last !== null && last.kind === 'sample_finished' ? last.data ?? null : null;
}

/** The `sample_started` of a Tape: its first line. */
function startedOf(sampleDir: string): { sampleId: string; kind: string } {
  const first = fs.readFileSync(path.join(sampleDir, 'events.jsonl'), 'utf8').split('\n')[0] ?? 'null';
  return (JSON.parse(first) as { data: { sampleId: string; kind: string } }).data;
}

/** An experiment record as the tests read it, or null when the stage left none. */
function recordOf(dir: string, name: string): Record<string, unknown>[] | null {
  const file = path.join(dir, 'experiments', `${name}.json`);
  return fs.existsSync(file) ? (readJsonFile(file) as Record<string, unknown>[]) : null;
}

/**
 * The Diagnosis's cost covers every Sample of the Diagnosis, and its numbers
 * are exactly what they say. Recomputed here from what each Sample left on
 * disk, with none of the product's reading code: the last line of every Tape
 * under `samples/` and under `experiments/replays/`, and the two experiment
 * records. A stage that left a record is in the cost; the `tapes` list names
 * every finished Tape and nothing else.
 */
function assertCostIsEverySample(dir: string, diagnosis: Diagnosis): void {
  const samplesRoot = path.join(dir, 'samples');
  const runIds = fs.readdirSync(samplesRoot).sort();
  const runTapes = runIds.map((id) => finishedOf(path.join(samplesRoot, id)));
  for (const [index, tape] of runTapes.entries()) {
    assert.ok(tape !== null, `the Stage 0 Sample ${runIds[index]} finished its Tape`);
  }
  const sum = (values: readonly number[]): number => values.reduce((total, one) => total + one, 0);
  const stage0 = {
    samples: runTapes.length,
    requests: sum(runTapes.map((one) => one?.requests ?? 0)),
    tokens: sum(runTapes.map((one) => one?.tokens ?? 0)),
    durationMs: sum(runTapes.map((one) => one?.durationMs ?? 0)),
  };

  const reverify = recordOf(dir, 'reverify');
  const stage1a = reverify === null ? null : {
    samples: sum(reverify.map((one) => (one['repeats'] as unknown[]).length)),
    durationMs: sum(reverify.map((one) => one['durationMs'] as number)),
  };

  const replaysRecord = recordOf(dir, 'replays');
  const replayDirs = (replaysRecord ?? []).flatMap((entry) =>
    (entry['samples'] as { sampleId: string }[]).map((sample, index) => ({
      sampleId: sample.sampleId,
      dir: path.join(dir, 'experiments', 'replays', String(entry['parentSampleId']), String(index + 1)),
    })),
  );
  const replayTapes = replayDirs.map((one) => {
    // The Tape in the directory the record names is the Sample the record names.
    assert.equal(startedOf(one.dir).sampleId, one.sampleId, `the Tape of replay ${one.sampleId} is where the record says`);
    assert.equal(startedOf(one.dir).kind, 'scripted-replay');
    const finished = finishedOf(one.dir);
    assert.ok(finished !== null, `replay ${one.sampleId} finished its Tape`);
    return finished;
  });
  const stage1b = replaysRecord === null ? null : {
    samples: replayTapes.length,
    requests: sum(replayTapes.map((one) => one?.requests ?? 0)),
    tokens: sum(replayTapes.map((one) => one?.tokens ?? 0)),
    durationMs: sum(replayTapes.map((one) => one?.durationMs ?? 0)),
  };

  const probe = recordOf(dir, 'probe');
  const stage2 = probe === null ? null : {
    samples: sum(probe.map((one) => (one['live'] as unknown[]).length)),
    durationMs: sum(probe.map((one) => one['durationMs'] as number)),
  };

  // The duration, stage by stage, is what each stage's own records say; a
  // stage that left none has no entry; the whole is their sum.
  const stages: { stage: string; samples: number; durationMs: number }[] = [];
  const add = (stage: string, one: { samples: number; durationMs: number } | null): void => {
    if (one !== null) stages.push({ stage, samples: one.samples, durationMs: one.durationMs });
  };
  add('0', stage0);
  add('1a', stage1a);
  add('1b', stage1b);
  add('2', stage2);
  assert.deepEqual(diagnosis.cost.durationByStage, stages);
  assert.equal(diagnosis.cost.durationMs, sum(stages.map((one) => one.durationMs)), 'the duration is the sum of its stages');
  // Requests and tokens are every Tape's, the replays' included (they consult no Model, so they add none).
  assert.equal(diagnosis.cost.requests, stage0.requests + (stage1b?.requests ?? 0));
  assert.equal(diagnosis.cost.tokens, stage0.tokens + (stage1b?.tokens ?? 0));
  // Nothing ran that a record does not count.
  assert.deepEqual(diagnosis.cost.uncounted, []);
  // The tapes list: every Stage 0 Sample, then every replay in record order.
  assert.equal(diagnosis.tapes.length, stage0.samples + (stage1b?.samples ?? 0), 'one entry per finished Tape');
  assert.deepEqual([...diagnosis.tapes.slice(0, stage0.samples)].sort(), runIds, 'every Stage 0 Sample is a Tape of the Diagnosis');
  assert.deepEqual(diagnosis.tapes.slice(stage0.samples), replayDirs.map((one) => one.sampleId), 'every replay Tape, in record order');
}

/** The order the report's sections come in (contracts section 21). */
const REPORT_SECTIONS = ['## Stage 0 — Runs', '## Verdicts', '## Deciding steps', '## Cost', '## Caveats'];

/**
 * The report presents what contracts section 21 asks of it, generated from the
 * Diagnosis as written: every verdict beside its basis, each failing Run under
 * Deciding steps, every caveat, and the cost. A Diagnosis without a failing
 * Run has no verdict and no Deciding step to present, and presents neither.
 */
function assertReportPresents(diagnosis: Diagnosis, markdown: string): void {
  const failing = diagnosis.runs.some((run) => run.outcome === 'fail');
  const sections = failing ? REPORT_SECTIONS : ['## Stage 0 — Runs', '## Cost', '## Caveats'];
  let after = -1;
  for (const section of sections) {
    const at = markdown.indexOf(`\n${section}\n`);
    assert.ok(at > after, `"${section}" is in the report, in order`);
    after = at;
  }
  if (!failing) {
    assert.equal(markdown.includes('\n## Verdicts\n'), false, 'no failing Run: no verdict to present');
    assert.equal(markdown.includes('\n## Deciding steps\n'), false, 'no failing Run: no Deciding step to present');
  }
  assert.ok(diagnosis.attribution !== null);
  for (const one of diagnosis.attribution.perRun) {
    const block = `- Run ${one.sampleId} — ${one.verdict ?? 'no verdict'}\n${one.basis.map((basis) => `  - basis: ${basis}\n`).join('')}`;
    assert.ok(markdown.includes(block), `Run ${one.sampleId}'s verdict is presented beside its basis`);
  }
  // Only the section itself counts: a line under Verdicts names the Run too.
  const decidingAt = markdown.indexOf('\n## Deciding steps\n');
  const decidingStepsSection = markdown.slice(decidingAt + 1, markdown.indexOf('\n## ', decidingAt + 1));
  for (const entry of diagnosis.decidingSteps) {
    assert.ok(
      decidingStepsSection.includes(`- Run ${entry.sampleId} — `),
      `Run ${entry.sampleId} is under Deciding steps`,
    );
  }
  for (const caveat of diagnosis.caveats) {
    assert.ok(markdown.includes(`\n- ${caveat}\n`), `the caveat "${caveat}" is presented`);
  }
  assert.ok(
    markdown.includes(`- requests: ${diagnosis.cost.requests}\n- tokens: ${diagnosis.cost.tokens}\n`),
    'the cost is presented',
  );
}

test('flaky-verifier-a at the default ask: Environment (direct) by the Verifier, with no Deciding step', async (t) => {
  forbidSockets(t);
  const taskDir = seededTaskDir('flaky-verifier-a');
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 4,
    scriptedReplays: 3,
    probeFailingReps: 2,
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  // The pinned draw: 3 of 4 passed; the failing Run's verdict did not reproduce.
  assert.equal(diagnosis.stage0.fails, 1);
  const verdict = diagnosis.attribution?.perRun[0];
  assert.equal(verdict?.verdict, 'environment-direct');
  assert.match(verdict?.basis[0] ?? '', /^verifier verdict did not reproduce \(\d of 5 repeats differed\)$/);
  assert.match(verdict?.basis[1] ?? '', /^\d of 3 scripted replays (passed|failed)/);
  assert.equal(diagnosis.runs.find((run) => run.outcome === 'fail')?.verdict, 'environment-direct');
  assert.equal(diagnosis.runs.filter((run) => run.outcome === 'pass').every((run) => run.verdict === null), true);

  // The Verifier route names no Step, and no entry names one: nothing the
  // tools did differs between the Run and its passing replays (write_file
  // answered alike), so the replay route finds no Step either.
  assert.equal(diagnosis.decidingSteps[0]?.kind, 'verifier');
  assert.deepEqual(
    diagnosis.decidingSteps.map((entry) => [entry.sampleId, entry.kind, entry.actions]),
    [
      [verdict?.sampleId, 'verifier', []],
      [verdict?.sampleId, 'none', []],
    ],
  );
  assert.match(
    diagnosis.decidingSteps[1]?.evidence.kind === 'none' ? diagnosis.decidingSteps[1].evidence.note : '',
    /^\d of 3 replays passed, but no Step of the Run differs in every passing replay\.$/,
  );
  // The manifest expects Environment (direct) and no Deciding step; the
  // Diagnosis on disk and the report have the shapes the contracts give them.
  assertMatchesManifest(diagnosis, taskDir);
  assertSection18Shape(outcome.diagnosisDir);
  assertCostIsEverySample(outcome.diagnosisDir, diagnosis);
  assertReportPresents(diagnosis, fs.readFileSync(path.join(outcome.diagnosisDir, 'report.md'), 'utf8'));
});

test('intermittent-tool-a at the default ask: Environment (direct) by the replay, with the command\u2019s call as the Deciding step', async (t) => {
  forbidSockets(t);
  const taskDir = seededTaskDir('intermittent-tool-a');
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 6,
    scriptedReplays: 3,
    probeFailingReps: 3,
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  // The pinned draw: 4 of 6 passed, 2 failed.
  assert.equal(diagnosis.stage0.fails, 2);
  const failing = diagnosis.runs.filter((run) => run.outcome === 'fail');
  assert.deepEqual(
    diagnosis.attribution?.perRun.map((one) => [one.sampleId, one.verdict]),
    failing.map((run) => [run.sampleId, 'environment-direct']),
  );
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.match(one.basis[0] ?? '', /^verifier verdict reproduced \(0 of 5 repeats differed\)$/);
    assert.match(one.basis[1] ?? '', /^[23] of 3 scripted replays passed$/);
  }

  // The Deciding step is identified by tool name and occurrence, never by
  // index: the earliest Step that differs in every passing replay and in no
  // failing replay is the build's own call.
  for (const run of failing) {
    const entries = diagnosis.decidingSteps.filter((entry) => entry.sampleId === run.sampleId);
    assert.equal(entries.length, 1, `one entry for Run ${run.sampleId}`);
    assert.equal(entries[0]?.kind, 'replay');
    assert.deepEqual(entries[0]?.actions, [{ tool: 'build_report', occurrence: 1 }]);
    assert.equal(entries[0]?.evidence.kind, 'replay');
    assert.equal(entries[0]?.evidence.kind === 'replay' && entries[0].evidence.steps[0]?.step, 1);
  }
  // Scoring needs nothing beyond the Diagnosis: the manifest's expected
  // Attribution and Deciding step are what it says; the Diagnosis on disk and
  // the report have the shapes the contracts give them.
  assertMatchesManifest(diagnosis, taskDir);
  assertSection18Shape(outcome.diagnosisDir);
  assertCostIsEverySample(outcome.diagnosisDir, diagnosis);
  assertReportPresents(diagnosis, fs.readFileSync(path.join(outcome.diagnosisDir, 'report.md'), 'utf8'));
});

test('the shorter asks apply the procedure to whatever ran, and say what did not', async (t) => {
  const taskDir = seededTaskDir('intermittent-tool-a');
  const results: Record<string, Diagnosis> = {};
  for (const maxStage of ['0', '1a', '1b'] as const) {
    const outcome = await runDiagnose({
      taskDir,
      outDir: makeOutDir(t),
      k: 6,
      maxStage,
      scriptedReplays: 3,
      probeFailingReps: 3,
      services: realTimeServices(1),
    });
    assert.equal(outcome.exitCode, 0, `--max-stage ${maxStage} reaches the stage it asked for`);
    results[maxStage] = outcome.diagnosis;
    // Every ask: the cost covers the Samples of the stages that ran, and only those.
    assertCostIsEverySample(outcome.diagnosisDir, outcome.diagnosis);
    assert.deepEqual(
      outcome.diagnosis.cost.durationByStage.map((one) => one.stage),
      ['0', '1a', '1b'].slice(0, ['0', '1a', '1b'].indexOf(maxStage) + 1),
      `--max-stage ${maxStage}: the stages that ran are in the cost`,
    );
  }

  // Stage 0 alone decides nothing; the Verifier is stable, so stage 1a adds
  // no verdict either; the passing replays of stage 1b decide every Run.
  assert.equal(results['0']?.attribution?.value, 'undetermined');
  assert.equal(results['1a']?.attribution?.value, 'undetermined');
  assert.equal(results['1b']?.attribution?.value, 'environment-direct');
  assert.deepEqual(
    results['1b']?.decidingSteps.map((entry) => entry.kind),
    ['replay', 'replay'],
  );
  for (const [maxStage, caveat] of [
    ['0', 'Stages 1a (Verifier replay), 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.'],
    ['1a', 'Stages 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.'],
    ['1b', 'Stage 2 (Probe) did not run: this Diagnosis was not asked to run it.'],
  ] as const) {
    assert.equal(results[maxStage]?.caveats.includes(caveat), true, `--max-stage ${maxStage}: ${caveat}`);
  }
  assert.equal(results['0']?.runs.every((run) => run.verdict === null), true);
  assert.equal(results['1a']?.runs.every((run) => run.verdict === null), true);
});

/** A Task whose policy writes the right or the wrong word by its own draw seed, and whose Verifier judges deterministically: nothing in the Environment varies. */
function wordTaskDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-verdicts-words-'));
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
      id: 'model-stochasticity-fixture',
      title: 'Model stochasticity, deterministic environment',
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
      "            actions: [{ id: 'c-1', name: 'write_file', args: { path: 'answer.txt', content: wrong ? 'wrong' : 'kumquat' } }],",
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
  return dir;
}

test('a Task flaky purely because of the Model: Model, with its Detection limit and caveats; all-fail, systematic', async (t) => {
  const taskDir = wordTaskDir(t);
  // Seed 3, k = 4: the pinned draw is fail, fail, pass, pass.
  const flaky = await runDiagnose({
    taskDir,
    outDir: makeOutDir(t),
    k: 4,
    scriptedReplays: 3,
    probeFailingReps: 2,
    services: realTimeServices(3),
  });
  assert.equal(flaky.exitCode, 0);
  const diagnosis = flaky.diagnosis;
  assert.equal(diagnosis.completeness.reachedStage, '2');
  assert.equal(diagnosis.stage0.fails, 2);
  assert.equal(diagnosis.attribution?.value, 'model');
  assert.deepEqual(diagnosis.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 2 });
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.deepEqual(one.basis, [
      'verifier verdict reproduced (0 of 5 repeats differed)',
      '0 of 3 scripted replays passed; the replay pass rate is at most 0.6316 (95%, one-sided)',
      'no Request key on the path: no opaque tool was asked, so no answer could steer the Model',
    ]);
    // The only tool is a workspace tool, so no Request key sits on the path:
    // the trials are the replays alone.
    assert.equal(one.detectionLimit?.trials, 3);
    assert.deepEqual(one.trials, { replays: 3, liveProbes: 0, recordedAnswers: 0 });
    assert.deepEqual(one.caveats, []);
  }
  // The method's own limits, said once.
  assert.equal(
    diagnosis.caveats.includes(
      "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
    ),
    true,
  );
  assert.equal(diagnosis.caveats.includes('State outside the sandbox and the time of day are never tested.'), true);
  assert.deepEqual(diagnosis.decidingSteps.map((entry) => [entry.kind, entry.actions]), [
    ['none', []],
    ['none', []],
  ]);
  // The Diagnosis's Detection limit is the weakest Model verdict's.
  assert.equal(diagnosis.detectionLimit?.trials, 3);

  // The same Task with a Verifier that always refuses: every Run fails, the
  // Verifier's verdict reproduces, no replay passes, nothing steers — so the
  // failure is systematic.
  const manifestPath = path.join(taskDir, 'flakedx.task.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { verifier: { argv: string[] } };
  manifest.verifier.argv = [process.execPath, '-e', 'process.exit(1)'];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const allFail = await runDiagnose({
    taskDir,
    outDir: makeOutDir(t),
    k: 2,
    maxStage: '2',
    scriptedReplays: 3,
    probeFailingReps: 2,
    services: realTimeServices(3),
  });
  assert.equal(allFail.exitCode, 0);
  assert.equal(allFail.diagnosis.stage0.fails, 2);
  assert.equal(allFail.diagnosis.attribution?.value, 'systematic');
  assert.deepEqual(allFail.diagnosis.attribution?.perRun.map((one) => one.verdict), ['model', 'model']);
});

// ---- the control: a Task flaky purely because of the Model -------------------

/** The string value of `key` in an Action's JSON arguments, or undefined when the arguments hold no such string. */
function stringArg(args: JsonValue, key: string): string | undefined {
  const value: JsonValue | undefined =
    typeof args === 'object' && args !== null && !Array.isArray(args) ? args[key] : undefined;
  return typeof value === 'string' ? value : undefined;
}

/** The committed model-stochastic seeded Task's directory: the control of spec section K. */
function controlTaskDir(): string {
  return seededTaskDir('model-stochastic-a');
}

/** The Detection limit over `trials` trials, by the contract's own definition (section 16): 1 - q^(1/trials). */
function limitOver(trials: number): { trials: number; at50: number; at95: number } {
  return { trials, at50: 1 - 0.5 ** (1 / trials), at95: 1 - 0.05 ** (1 / trials) };
}

/** Asserts that `limit` is the contract's Detection limit over `trials` trials, within floating-point arithmetic. */
function assertLimit(
  limit: { readonly trials: number; readonly at50: number; readonly at95: number } | null | undefined,
  trials: number,
  what: string,
): void {
  const wanted = limitOver(trials);
  assert.ok(limit !== null && limit !== undefined, `${what} carries a Detection limit`);
  assert.equal(limit.trials, trials, `${what}: the trials the limit counts`);
  assert.ok(Math.abs(limit.at50 - wanted.at50) < 1e-12, `${what}: at50 is ${limit.at50}`);
  assert.ok(Math.abs(limit.at95 - wanted.at95) < 1e-12, `${what}: at95 is ${limit.at95}`);
}

/** The limits of the method a Model verdict is read with (spec section J), said once in a Diagnosis that has a Model verdict. */
const METHOD_LIMITS = [
  "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
  'State outside the sandbox and the time of day are never tested.',
];

/** The caveat every report carries, whatever its verdicts (ADR-0002). */
const AGENT_CAVEAT = "Results describe FlakeDx's reference Agent (profile a2), not any other agent.";

/** The one caveat beside an Environment (indirect) verdict (contracts section 18, amended 2026-12-25): the steered Step is observed, not tested. */
const STEERED_CAVEAT =
  'The steered Step is observed on the Tape, not tested: the Answer split and the Reaction split show a different answer ' +
  'and a different next Action together, not that the answer is what changed the Action. A Frozen world, where the Model ' +
  'decides afresh and the Environment answers from the Cassette, is the experiment that would test it, and it does not ' +
  'exist in this version.';

/** Said once in the Diagnosis's caveats when the Probe holds a material key (independent review, finding 11): not beside any verdict. */
const MATERIAL_CAVEAT =
  'A key is material when the canonical forms of its answers differ, and that form is a set of masks with known gaps: ' +
  'a bare date, a long numeric id and a difference of case survive them, so two answers can differ materially on one of those alone.';

test('model-stochastic-a, a fixed seed: Model and never Environment, with no Deciding step, its Detection limit and every caveat the spec requires', async (t) => {
  forbidSockets(t);
  const taskDir = controlTaskDir();
  const outDir = makeOutDir(t);
  // Services seeded 1, k = 6: the pinned draw is fail, pass, fail, pass, pass,
  // pass. The replay and Probe counts are shrunk the way the spec lets a test
  // do; the defaults themselves run through the CLI.
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 6,
    scriptedReplays: 3,
    probeFailingReps: 3,
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  assert.deepEqual(
    [diagnosis.stage0.k, diagnosis.stage0.passes, diagnosis.stage0.fails, diagnosis.stage0.voids],
    [6, 4, 2, 0],
  );

  // Nothing in the Environment varies. Every Run asked the two reads in the
  // same state and got the same answers, passing and failing alike; only what
  // the Model then wrote differs: a wrong total (the order's 3 items at the
  // first rate listed, 40) in a failing Run, the right one (3 x 70) in a passing.
  const runs = diagnosis.runs;
  assert.deepEqual(
    runs.map((run) => run.outcome),
    ['fail', 'pass', 'fail', 'pass', 'pass', 'pass'],
  );
  for (const run of runs) {
    assert.equal(run.steps.length, 3, `Run ${run.sampleId}: read, write, answer`);
    assert.deepEqual(
      run.steps[0]?.actions.map((action) => [action.name, stringArg(action.args, 'path')]),
      [
        ['read_file', 'rates.txt'],
        ['read_file', 'order.txt'],
      ],
    );
    assert.equal(run.steps[1]?.actions[0]?.name, 'write_file');
  }
  assert.equal(new Set(runs.map((run) => JSON.stringify(run.steps[0]?.observations))).size, 1);
  assert.equal(runs.some((run) => run.steps.some((step) => step.isError)), false);
  const written = (run: (typeof runs)[number]): string | undefined =>
    stringArg(run.steps[1]?.actions[0]?.args ?? null, 'content');
  const failing = runs.filter((run) => run.outcome === 'fail');
  assert.deepEqual(failing.map(written), ['120', '120']);
  assert.deepEqual(runs.filter((run) => run.outcome === 'pass').map(written), ['210', '210', '210', '210']);

  // Stage 1a: the Verifier is deterministic. No verdict moved in five re-checks
  // on any of the six final workspaces.
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [], notRechecked: [] });
  const reverify = readJsonFile(path.join(outcome.diagnosisDir, 'experiments', 'reverify.json')) as {
    sampleId: string;
    originalOutcome: string;
    repeats: string[];
    unstable: boolean;
  }[];
  assert.equal(reverify.length, 6);
  for (const entry of reverify) {
    assert.deepEqual(entry.repeats, Array.from({ length: 5 }, () => entry.originalOutcome));
    assert.equal(entry.unstable, false);
  }

  // Stage 1b: a failing Run's own Actions fail when re-issued, every time.
  assert.ok(diagnosis.replays !== null);
  assert.equal(diagnosis.replays.count, 3);
  assert.deepEqual(
    diagnosis.replays.entries.map((entry) => [entry.parentSampleId, entry.passes, entry.anyPass]),
    failing.map((run) => [run.sampleId, 0, false]),
  );

  // Stage 2: the Task has no opaque tool, so it has no Request key and the
  // Probe had nothing to ask. "Every key is stable" therefore holds with
  // nothing behind it: no key is classified at all, and none is material.
  assert.ok(diagnosis.probe !== null);
  assert.equal(diagnosis.probe.keys, 0);
  assert.deepEqual(diagnosis.probe.byClass, { stable: 0, cosmetic: 0, semantic: 0, intermittent: 0, unprobed: 0 });
  assert.deepEqual(diagnosis.probe.materialOnFailingPaths, []);
  assert.deepEqual(diagnosis.probe.material, []);
  assert.deepEqual(readJsonFile(path.join(outcome.diagnosisDir, 'experiments', 'probe.json')), []);

  // Never Environment: both failing Runs are Model, and no Run carries another
  // verdict than that, or none.
  assert.equal(diagnosis.attribution?.value, 'model');
  assert.deepEqual(diagnosis.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 2 });
  assert.deepEqual(
    diagnosis.attribution?.perRun.map((one) => one.sampleId),
    failing.map((run) => run.sampleId),
  );
  for (const run of runs) {
    assert.equal(run.verdict, run.outcome === 'fail' ? 'model' : null, `Run ${run.sampleId}`);
  }

  // What every Model verdict carries (spec section J), bullet by bullet.
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.equal(one.verdict, 'model');
    assert.deepEqual(one.basis, [
      'verifier verdict reproduced (0 of 5 repeats differed)',
      '0 of 3 scripted replays passed; the replay pass rate is at most 0.6316 (95%, one-sided)',
      'no Request key on the path: no opaque tool was asked, so no answer could steer the Model',
    ]);
    // The Detection limit, computed from the replays, the live probes and the
    // recorded answers at the failing-path keys: here the replays alone, and
    // the count is there to be checked beside the claim.
    assert.deepEqual(one.trials, { replays: 3, liveProbes: 0, recordedAnswers: 0 });
    assertLimit(one.detectionLimit, 3, `Run ${one.sampleId}`);
    // Every volatile key not shown to steer, every cosmetic key, every unprobed
    // key: the path holds no key, so each list is empty, and nothing else is
    // left open for this Run.
    assert.deepEqual(one.caveats, []);
  }
  // The limits of the method, said once beside the verdicts; the Agent every
  // report names; and nothing else.
  assert.deepEqual(diagnosis.caveats, [...METHOD_LIMITS, AGENT_CAVEAT]);
  // The Diagnosis's Detection limit is the weakest Model verdict's.
  assertLimit(diagnosis.detectionLimit, 3, 'the Diagnosis');

  // Each Step carries the Model's own text for that Step and nothing of the
  // history it was shown: the policy's three answers, passing and failing alike
  // (ticket 14: the reports show a Step's own message, not the whole history).
  const POLICY_MESSAGES = ['Reading the rate table and the order.', 'Writing total.txt.'];
  for (const run of runs) {
    assert.deepEqual(
      run.steps.map((step) => step.message),
      [...POLICY_MESSAGES, `The total is ${run.outcome === 'fail' ? '120' : '210'}.`],
      `Run ${run.sampleId}: each Step's own message`,
    );
  }

  // No Deciding step: one entry per failing Run, naming no Action, which is
  // exactly what the manifest expects.
  assert.deepEqual(
    diagnosis.decidingSteps,
    failing.map((run) => ({
      sampleId: run.sampleId,
      kind: 'none',
      actions: [],
      evidence: { kind: 'none', route: 'model', note: 'None found in this tier.' },
    })),
  );
  // Which is what the manifest declares: Model, and no Deciding step. The
  // Diagnosis on disk has the shape of contracts section 18.
  assertMatchesManifest(diagnosis, taskDir);
  assertSection18Shape(outcome.diagnosisDir);
  assertCostIsEverySample(outcome.diagnosisDir, diagnosis);

  // The requests and the tokens are Stage 0's: six Runs of three Model calls
  // each, and not one request more for the re-checks, the replays or the
  // Probe. Those still took time, and the duration counts every Sample.
  assert.deepEqual([diagnosis.cost.requests, diagnosis.cost.tokens], [18, 270]);
  assert.deepEqual(diagnosis.cost.durationByStage.map((one) => one.stage), ['0', '1a', '1b', '2']);
  // A Task with no opaque tool: the Probe was asked nothing, so it executed nothing.
  assert.deepEqual(diagnosis.cost.durationByStage.at(-1), { stage: '2', samples: 0, durationMs: 0 });

  // The report makes the verdict's honesty visible: the verdict, its basis and
  // its Detection limit together, and each caveat with its reason.
  const markdown = fs.readFileSync(path.join(outcome.diagnosisDir, 'report.md'), 'utf8');
  assertReportPresents(diagnosis, markdown);
  assert.match(
    markdown,
    /Flaky: 2 of 6 Runs failed\. Attribution: Model — 2 of 2 failing Runs; nothing in the Environment was shown to differ between passing and failing\./,
  );
  assert.match(markdown, /The Verifier is stable: every Run's verdict reproduced over five re-checks from a fresh restore\./);
  assert.match(
    markdown,
    /## Stage 2 — Probe\n\nNo opaque tool was asked in any Run or replay, so there was no question to put to the Environment again\. Nothing was probed\./,
  );
  assert.equal(markdown.includes('live repetitions per failing-path key'), false, 'no live repetition ran');
  assert.match(markdown, /A Model verdict names what varies; it does not assign blame\./);
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.ok(
      markdown.includes(
        `- Run ${one.sampleId} — model\n` +
          '  - basis: verifier verdict reproduced (0 of 5 repeats differed)\n' +
          '  - basis: 0 of 3 scripted replays passed; the replay pass rate is at most 0.6316 (95%, one-sided)\n' +
          '  - basis: no Request key on the path: no opaque tool was asked, so no answer could steer the Model\n' +
          "  - Detection limit over 3 trials (3 replays, 0 live probes, 0 recorded answers at the Request keys on this Run's path that were not a replay's): " +
          'a misbehaviour rate of 0.2063 would still be missed half the time; a rate of 0.6316 would be missed about once in 20 diagnoses.\n',
      ),
      `Run ${one.sampleId}'s verdict, basis and Detection limit sit together in the report`,
    );
    assert.ok(markdown.includes(`- Run ${one.sampleId} — none. None found in this tier.\n`));
  }
  assert.match(markdown, /The failing Runs agree: none has a Deciding step\./);
  assert.ok(
    markdown.includes(`## Caveats\n\n${[...METHOD_LIMITS, AGENT_CAVEAT].map((caveat) => `- ${caveat}`).join('\n')}\n`),
    'every caveat, each with its reason',
  );
});

test('model-stochastic-a on the other draws a fixed seed can give: every Run failing is systematic, every Run passing is not flaky, and neither is Environment', async (t) => {
  // A Task whose Environment never varies has exactly three readings by its
  // draw: some failing Runs (Model), every Run failing, every Run passing. The
  // first test pins the first; this one pins the other two, and that neither
  // is ever read as the Environment's doing.

  forbidSockets(t);
  // Services seeded 2, k = 2: both Runs drew a wrong answer.
  const allFail = await runDiagnose({
    taskDir: controlTaskDir(),
    outDir: makeOutDir(t),
    k: 2,
    scriptedReplays: 3,
    probeFailingReps: 3,
    services: realTimeServices(2),
  });
  assert.equal(allFail.exitCode, 0);
  const failed = allFail.diagnosis;
  assert.deepEqual(failed.completeness, { complete: true, reachedStage: '2', reason: null });
  assert.deepEqual([failed.stage0.passes, failed.stage0.fails], [0, 2]);
  assert.deepEqual(failed.runs.map((run) => run.outcome), ['fail', 'fail']);
  assert.equal(failed.attribution?.value, 'systematic');
  // Systematic, and not Environment: each Run's verdict is Model, and every
  // Model verdict still carries its Detection limit and its caveats.
  assert.deepEqual(
    failed.attribution?.perRun.map((one) => one.verdict),
    ['model', 'model'],
  );
  assert.deepEqual(failed.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 2 });
  for (const one of failed.attribution?.perRun ?? []) {
    assert.deepEqual(one.caveats, []);
    assertLimit(one.detectionLimit, 3, `Run ${one.sampleId}`);
  }
  assert.deepEqual(failed.decidingSteps.map((entry) => [entry.kind, entry.actions]), [
    ['none', []],
    ['none', []],
  ]);
  assert.deepEqual(failed.caveats, [...METHOD_LIMITS, AGENT_CAVEAT]);
  assertSection18Shape(allFail.diagnosisDir);
  assertCostIsEverySample(allFail.diagnosisDir, failed);
  const failedReport = fs.readFileSync(path.join(allFail.diagnosisDir, 'report.md'), 'utf8');
  assertReportPresents(failed, failedReport);
  assert.match(
    failedReport,
    /All 2 Runs failed\. Systematic: no failing Run has an Environment verdict, and the unseen pass rate is at most 0\.\d{4} \(95%, one-sided\)\./,
  );
  // The Task's Attribution is systematic while each Run's verdict is Model,
  // and the report says both.
  assert.match(failedReport, /## Verdicts\n\nAttribution: systematic\.\n/);
  for (const one of failed.attribution?.perRun ?? []) {
    assert.ok(failedReport.includes(`- Run ${one.sampleId} — model\n`));
  }

  // Services seeded 32, k = 6: every Run drew a right answer. Not flaky at k:
  // Stage 0 alone decides it, and the stages after it do not run.
  const allPass = await runDiagnose({
    taskDir: controlTaskDir(),
    outDir: makeOutDir(t),
    k: 6,
    services: realTimeServices(32),
  });
  assert.equal(allPass.exitCode, 0);
  const passed = allPass.diagnosis;
  assert.deepEqual([passed.stage0.passes, passed.stage0.fails], [6, 0]);
  assert.deepEqual(passed.completeness, { complete: true, reachedStage: '0', reason: null });
  assert.equal(passed.attribution?.value, 'not-flaky');
  assert.deepEqual(passed.attribution?.perRun, []);
  assert.deepEqual(passed.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 0 });
  assert.deepEqual(passed.runs.map((run) => run.verdict), [null, null, null, null, null, null]);
  assert.equal(passed.replays, null);
  assert.equal(passed.probe, null);
  assert.deepEqual(passed.decidingSteps, []);
  assert.deepEqual(passed.caveats, [AGENT_CAVEAT]);
  assertSection18Shape(allPass.diagnosisDir);
  assertCostIsEverySample(allPass.diagnosisDir, passed);
  const passedReport = fs.readFileSync(path.join(allPass.diagnosisDir, 'report.md'), 'utf8');
  assertReportPresents(passed, passedReport);
  assert.match(passedReport, /Not flaky: 0 of 6 Runs failed\. The unseen failure rate is at most 0\.\d{4} \(95%, one-sided\)\./);
});

// ---- the Volatile steering Task: a steered path, proven end to end ------------

/** What the registry of volatile-steering-a answers when its primary answers. */
const CURRENT = '{"registry":"packages.internal","package":"acme-runtime","recommended":"4.21.0"}';

/** What a stale replica answers: the previous release, and nothing that says so. */
const STALE = '{"registry":"packages.internal","package":"acme-runtime","recommended":"4.19.2"}';

/** One entry of the Stage 2 experiment record (contracts section 17), as the tests read it. */
interface ProbeRecord {
  readonly requestKey: string;
  readonly tool: string;
  readonly args: JsonValue;
  readonly onFailingPaths: boolean;
  readonly recorded: readonly { readonly sampleId: string; readonly step: number | null; readonly text: string; readonly stateDigest: string; readonly isError: boolean }[];
  readonly live: readonly { readonly text: string; readonly stateDigest: string; readonly isError: boolean }[];
  readonly classification: string;
}

/** The Request key of the registry's question as every Run asks it: no arguments, asked in the state `preState`. */
function registryKey(preState: string): string {
  return requestKey('lookup_runtime', {}, preState);
}

test('volatile-steering-a, a fixed seed: Environment (indirect), with the registry’s call as the steered Deciding step and both splits beside it', async (t) => {
  forbidSockets(t);
  const taskDir = seededTaskDir('volatile-steering-a');
  const services = realTimeServices(1);
  const outDir = makeOutDir(t);
  // Services seeded 1, k = 6: the pinned draw is pass, pass, pass, fail, pass,
  // fail. The registry's own draw decides each Run: three draw seeds in ten
  // reach a stale replica. The replay and Probe counts are shrunk the way the
  // spec lets a test do; the defaults themselves run through the CLI.
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 6,
    scriptedReplays: 3,
    probeFailingReps: 3,
    services,
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  const dir = outcome.diagnosisDir;
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  assert.deepEqual(
    [diagnosis.stage0.k, diagnosis.stage0.passes, diagnosis.stage0.fails, diagnosis.stage0.voids],
    [6, 4, 2, 0],
  );

  // What each Run did: asked the registry first, before anything touched the
  // workspace; pinned the version it was told; answered. The Model is the same
  // in every Run and faithful every time: what it wrote is exactly what it was
  // told. Nothing errored anywhere.
  const runs = diagnosis.runs;
  assert.deepEqual(
    runs.map((run) => run.outcome),
    ['pass', 'pass', 'pass', 'fail', 'pass', 'fail'],
  );
  const failing = runs.filter((run) => run.outcome === 'fail');
  const passing = runs.filter((run) => run.outcome === 'pass');
  const told = (run: (typeof runs)[number]): string | undefined => run.steps[0]?.actions[0]?.text;
  const pinned = (run: (typeof runs)[number]): string | undefined =>
    stringArg(run.steps[1]?.actions[0]?.args ?? null, 'content');
  for (const run of runs) {
    assert.deepEqual(
      run.steps.map((step) => step.actions.map((action) => action.name)),
      [['lookup_runtime'], ['write_file'], []],
      `Run ${run.sampleId}: ask, pin, answer`,
    );
    assert.equal(run.steps[0]?.actions[0]?.occurrence, 1);
    assert.equal(run.steps[0]?.actions[0]?.isError, false);
    assert.equal(pinned(run), (JSON.parse(told(run) ?? 'null') as { recommended: string }).recommended);
  }
  assert.deepEqual(failing.map(told), [STALE, STALE]);
  assert.deepEqual(failing.map(pinned), ['4.19.2', '4.19.2']);
  assert.deepEqual(passing.map(told), [CURRENT, CURRENT, CURRENT, CURRENT]);
  assert.deepEqual(passing.map(pinned), ['4.21.0', '4.21.0', '4.21.0', '4.21.0']);
  assert.equal(runs.some((run) => run.steps.some((step) => step.isError)), false);

  // The volatile call happened before any Action changed the workspace, so all
  // six Runs asked it in the same state: one Request key for every Run,
  // passing and failing alike. The call reads; it left the state as it found it.
  const lookups = runs.map((run) => run.steps[0]!.actions[0]!);
  const preState = lookups[0]!.preStateDigest;
  assert.ok(preState !== null && preState !== undefined, 'an opaque call carries its pre-state');
  assert.deepEqual(new Set(lookups.map((action) => action.preStateDigest)), new Set([preState]));
  assert.deepEqual(new Set(lookups.map((action) => action.postStateDigest)), new Set([preState]));
  const key = registryKey(preState);

  // Stage 1a: the Verifier is deterministic. No verdict moved in five re-checks
  // on any of the six final workspaces.
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [], notRechecked: [] });
  const reverify = readJsonFile(path.join(dir, 'experiments', 'reverify.json')) as {
    originalOutcome: string;
    repeats: string[];
  }[];
  assert.equal(reverify.length, 6);
  for (const entry of reverify) {
    assert.deepEqual(entry.repeats, Array.from({ length: 5 }, () => entry.originalOutcome));
  }

  // Stage 1b: a failing Run's Actions fail on their own, every time. This is
  // what tells the Volatile class from the Intermittent one, whose failing
  // Actions do pass when re-issued. Each replay re-issued the Run's two
  // Actions, and the second carries the stale pin the Model had already
  // written: no Model is consulted in a replay, so an answer arriving late
  // cannot undo it.
  assert.ok(diagnosis.replays !== null);
  assert.equal(diagnosis.replays.count, 3);
  assert.deepEqual(
    diagnosis.replays.entries.map((entry) => [entry.parentSampleId, entry.passes, entry.anyPass]),
    failing.map((run) => [run.sampleId, 0, false]),
  );
  for (const run of failing) {
    for (const replay of [1, 2, 3]) {
      const read = await readTape(path.join(dir, 'experiments', 'replays', run.sampleId, String(replay)), services);
      assert.equal(read.ok, true, `the Tape of replay ${replay} of Run ${run.sampleId} verifies`);
      const actions = read.events
        .filter((event) => event.kind === 'action')
        .map((event) => event.data as { name: string; args: JsonValue });
      assert.deepEqual(
        actions.map((action) => action.name),
        ['lookup_runtime', 'write_file'],
        `replay ${replay} of Run ${run.sampleId}: the Run's two Actions, in order`,
      );
      assert.deepEqual(actions[0]?.args, {});
      assert.deepEqual(actions[1]?.args, { content: '4.19.2', path: 'runtime.txt' });
    }
  }

  // Stage 2: one Request key, and it is semantic. The pool is every Run's
  // answer, the six replays' and three live ones, and each is one of the two:
  // the replica answers, it does not fail, and no answer touches the state.
  const [entry] = readJsonFile(path.join(dir, 'experiments', 'probe.json')) as ProbeRecord[];
  assert.equal(entry.tool, 'lookup_runtime');
  assert.deepEqual(entry.args, {});
  assert.equal(entry.requestKey, key);
  assert.equal(entry.onFailingPaths, true);
  assert.equal(entry.classification, 'semantic');
  assert.equal(entry.recorded.length, 12);
  assert.equal(entry.recorded.filter((one) => one.step === 1).length, 6);
  assert.equal(entry.recorded.filter((one) => one.step === null).length, 6);
  assert.equal(entry.live.length, 3);
  const pooled = [...entry.recorded, ...entry.live];
  assert.deepEqual(new Set(pooled.map((one) => one.text)), new Set([CURRENT, STALE]));
  assert.equal(pooled.every((one) => !one.isError && one.stateDigest === preState), true);
  // In walk order: the six Runs, then the three replays of each failing Run.
  // The registry answered half the replays from its primary, and every one of
  // them failed all the same.
  const side = (text: string): string => (text === CURRENT ? 'current' : 'stale');
  assert.deepEqual(entry.recorded.map((one) => side(one.text)), [
    'current', 'current', 'current', 'stale', 'current', 'stale',
    'stale', 'current', 'stale',
    'current', 'current', 'current',
  ]);
  assert.ok(diagnosis.probe !== null);
  assert.deepEqual(diagnosis.probe.keys, 1);
  assert.deepEqual(diagnosis.probe.byClass, { stable: 0, cosmetic: 0, semantic: 1, intermittent: 0, unprobed: 0 });
  assert.deepEqual(diagnosis.probe.materialOnFailingPaths, [key]);
  assert.deepEqual(diagnosis.probe.material, [
    {
      requestKey: key,
      tool: 'lookup_runtime',
      classification: 'semantic',
      // The pooled answers that differ, each once: the current one first,
      // because the first Run reached the primary.
      answers: [
        { text: CURRENT, stateDigest: preState, isError: false, origin: 'recorded' },
        { text: STALE, stateDigest: preState, isError: false, origin: 'recorded' },
      ],
    },
  ]);
  assertLimit(diagnosis.probe.detectionLimit, 3, 'the Probe');

  // The verdict table for each failing Run, row by row: the Verifier's verdict
  // reproduced and no replay passed, so not Environment (direct); a material
  // key on the path steered, so Environment (indirect).
  assert.equal(diagnosis.attribution?.value, 'environment-indirect');
  assert.deepEqual(diagnosis.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 2, model: 0 });
  assert.deepEqual(
    diagnosis.attribution?.perRun.map((one) => one.sampleId),
    failing.map((run) => run.sampleId),
  );
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.equal(one.verdict, 'environment-indirect');
    assert.deepEqual(one.basis, [
      'verifier verdict reproduced (0 of 5 repeats differed)',
      '0 of 3 scripted replays passed; the replay pass rate is at most 0.6316 (95%, one-sided)',
      'material key lookup_runtime (call 1) at Step 1 steered: answer split and reaction split',
    ]);
    // Only a Model verdict carries a Detection limit, and this is none. What
    // an Environment (indirect) verdict carries is its one caveat: the Step
    // is observed on the Tape, and nothing here tested it.
    assert.equal(one.detectionLimit, null);
    assert.equal(one.trials, null);
    assert.deepEqual(one.caveats, [STEERED_CAVEAT]);
  }
  for (const run of runs) {
    assert.equal(run.verdict, run.outcome === 'fail' ? 'environment-indirect' : null, `Run ${run.sampleId}`);
  }

  // The Deciding step of each failing Run is the earliest steered Step: the
  // registry's call, by tool name and occurrence. Its evidence is the Answer
  // split (the failing Run's answer, and every passing Run's materially
  // different answer to the same Request key) and the Reaction split (what the
  // failing Run did next, and what each of those passing Runs did next).
  const stalePin = { tool: 'write_file', args: { path: 'runtime.txt', content: '4.19.2' } };
  const currentPin = { tool: 'write_file', args: { path: 'runtime.txt', content: '4.21.0' } };
  const view = (text: string) => ({ text, isError: false, stateDigest: preState });
  assert.deepEqual(
    diagnosis.decidingSteps,
    failing.map((run) => ({
      sampleId: run.sampleId,
      kind: 'steered',
      actions: [{ tool: 'lookup_runtime', occurrence: 1 }],
      evidence: {
        kind: 'steered',
        step: 1,
        requestKey: key,
        classification: 'semantic',
        tool: 'lookup_runtime',
        occurrence: 1,
        failingAnswer: view(STALE),
        answerSplit: passing.map((pass) => ({ sampleId: pass.sampleId, answer: view(CURRENT) })),
        failingNextAction: stalePin,
        passingNextActions: passing.map((pass) => ({ sampleId: pass.sampleId, nextAction: currentPin })),
      },
    })),
  );

  // The method's limits are said beside Model verdicts, and there is none. So
  // the Diagnosis's caveats are each steered verdict's one caveat, beside its
  // Run; then what "material" rests on, said once because a verdict here rests
  // on it; and the Agent caveat every report carries. The Diagnosis's
  // Detection limit is Stage 0's own.
  assert.deepEqual(diagnosis.caveats, [
    ...failing.map((run) => `Run ${run.sampleId}: ${STEERED_CAVEAT}`),
    MATERIAL_CAVEAT,
    AGENT_CAVEAT,
  ]);
  assertLimit(diagnosis.detectionLimit, 6, 'the Diagnosis');
  // The requests and the tokens are Stage 0's: six Runs of three Model calls
  // each, and not one request more for the re-checks, the replays or the
  // Probe. The duration counts every Sample: six Runs, thirty re-checks, six
  // replays and three live probes, and is what their Tapes and records say
  // when each is read back from the disk.
  assert.deepEqual([diagnosis.cost.requests, diagnosis.cost.tokens], [18, 270]);
  assertCostIsEverySample(dir, diagnosis);
  assert.deepEqual(
    diagnosis.cost.durationByStage.map((one) => [one.stage, one.samples]),
    [['0', 6], ['1a', 30], ['1b', 6], ['2', 3]],
  );
  // Twelve Tapes, the Diagnosis's whole: the six Runs and the six replays. The
  // re-checks and the live probes leave none, and are timed by their records.
  assert.equal(diagnosis.tapes.length, 12);

  // Which is what the manifest declares. The Diagnosis on disk has the shape
  // of contracts section 18.
  assertMatchesManifest(diagnosis, taskDir);
  assertSection18Shape(dir);

  // The report makes the path visible end to end.
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assertReportPresents(diagnosis, markdown);
  // The cost line says what it counts: every Sample, by stage and by number,
  // in whole milliseconds that add up to the whole on the page.
  const costLine = /- duration: (\d+) ms across all Samples: stage 0's 6 Runs \((\d+) ms\), stage 1a's 30 Verifier re-checks \((\d+) ms\), stage 1b's 6 Scripted replays \((\d+) ms\), stage 2's 3 live probes \((\d+) ms\)\n/.exec(markdown);
  assert.ok(costLine !== null, 'the cost line');
  const [whole, ...parts] = costLine!.slice(1).map(Number);
  assert.equal(parts.reduce((total, one) => total + one, 0), whole, 'the parts add up to the whole');
  assert.equal(whole, diagnosis.cost.durationMs);
  assert.match(markdown, /Flaky: 2 of 6 Runs failed\. Attribution: Environment \(indirect\) — 2 of 2 failing Runs\./);
  assert.match(markdown, /## Verdicts\n\nAttribution: Environment \(indirect\) — 2 of 2 failing Runs\.\n/);
  assert.equal(markdown.includes('A Model verdict names what varies'), false, 'no verdict here is a Model one');
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.ok(markdown.includes(`- Run ${one.sampleId} — environment-indirect\n`));
    assert.ok(markdown.includes('  - basis: material key lookup_runtime (call 1) at Step 1 steered: answer split and reaction split\n'));
    // Beside the verdict itself: the caveat, and no Detection limit, which is a Model verdict's.
    assert.ok(markdown.includes(`  - caveat: ${STEERED_CAVEAT}\n`), `Run ${one.sampleId}: its caveat beside its verdict`);
  }
  assert.equal(markdown.includes('  - Detection limit'), false, 'no verdict here carries a Detection limit');
  for (const run of failing) {
    assert.ok(
      markdown.includes(
        `- Run ${run.sampleId}: 0 of 3 replays passed — the Actions fail on their own; ` +
          'the replay pass rate is at most 0.6316 (95%, one-sided).\n',
      ),
    );
  }
  assert.match(markdown, /Of 1 Request key\(s\): 0 stable, 0 cosmetic, 1 semantic, 0 intermittent, 0 unprobed\./);
  assert.ok(
    markdown.includes(
      `- \`lookup_runtime\` — semantic. The pooled answers that differ:\n` +
        `  - a recorded answer (state ${preState.slice(0, 8)}):\n\`\`\`text\n${CURRENT}\n\`\`\`\n` +
        `  - a recorded answer (state ${preState.slice(0, 8)}):\n\`\`\`text\n${STALE}\n\`\`\`\n`,
    ),
    'Stage 2 shows the two answers to the one question',
  );

  // Both splits sit beside the steered Step, each named, the failing Run's
  // side first: the Answer split is the stale answer against the current one,
  // and the Reaction split is the stale pin against the current one.
  const fencedAnswer = (text: string): string => `\`\`\`text\n${text}\n\`\`\``;
  const fencedPin = (version: string): string =>
    `\`\`\`json\n{\n  "content": "${version}",\n  "path": "runtime.txt"\n}\n\`\`\``;
  for (const run of failing) {
    // Both halves list the failing Run's side first, then every passing Run's.
    const expected = [
      `- Run ${run.sampleId} — steered: Step 1 — lookup_runtime (call 1). An Answer split and a Reaction split both sit here.`,
      "  Answer split — the failing Run's answer:",
      fencedAnswer(STALE),
      ...passing.flatMap((pass) => [
        `  Answer split — a passing Run's answer to the same Request key (${pass.sampleId}):`,
        fencedAnswer(CURRENT),
      ]),
      '  Reaction split — what the failing Run did next: `write_file`, args:',
      fencedPin('4.19.2'),
      ...passing.flatMap((pass) => [
        `  Reaction split — what passing Run ${pass.sampleId} did next: \`write_file\`, args:`,
        fencedPin('4.21.0'),
      ]),
    ].join('\n');
    assert.ok(markdown.includes(`${expected}\n`), `Run ${run.sampleId}: both splits beside its steered Step`);
  }
  // Every passing Run stands as the comparison, in each split; the stale
  // answer is only ever the failing Run's.
  const failingSides = markdown.split("  Answer split — the failing Run's answer:\n").slice(1);
  assert.equal(failingSides.length, failing.length);
  for (const rest of failingSides) assert.ok(rest.startsWith(`${fencedAnswer(STALE)}\n`));
  const passingSides = markdown.split("  Answer split — a passing Run's answer to the same Request key (").slice(1);
  assert.equal(passingSides.length, failing.length * passing.length);
  for (const rest of passingSides) assert.match(rest, /^s-[0-9a-f]{12}\):\n```text\n\{"registry":"packages\.internal","package":"acme-runtime","recommended":"4\.21\.0"\}\n```\n/);
  // The stale pin is only ever the failing Run's next Action, and the current
  // one only ever a passing Run's.
  assert.equal(
    [...markdown.matchAll(/Reaction split — what the failing Run did next: `write_file`, args:\n```json\n\{\n {2}"content": "4\.19\.2"/g)].length,
    failing.length,
  );
  assert.equal(
    [...markdown.matchAll(/Reaction split — what passing Run s-[0-9a-f]{12} did next: `write_file`, args:\n```json\n\{\n {2}"content": "4\.21\.0"/g)].length,
    failing.length * passing.length,
  );
  assert.match(markdown, /The failing Runs agree on the Deciding step: lookup_runtime \(call 1\)\./);
  // Every caveat in the Diagnosis's list is on the page: each steered verdict's, what "material" rests on, then the Agent's.
  assert.ok(
    markdown.includes(
      `## Caveats\n\n${[...failing.map((run) => `Run ${run.sampleId}: ${STEERED_CAVEAT}`), MATERIAL_CAVEAT, AGENT_CAVEAT].map((caveat) => `- ${caveat}\n`).join('')}`,
    ),
  );
});

test('volatile-steering-a on the other draws a fixed seed can give: every Run passing is not flaky, and every Run answered by the stale replica is systematic, since steering is a comparison against a passing Run', async (t) => {
  // The Task's registry is volatile on every draw. What a Diagnosis can show
  // depends on whether a passing Run exists to compare a failing one with.
  forbidSockets(t);
  const taskDir = seededTaskDir('volatile-steering-a');

  // Services seeded 4, k = 6: all six Runs reached the registry's primary. Not
  // flaky at k: Stage 0 alone decides it, and the stages after it do not run.
  const allPass = await runDiagnose({ taskDir, outDir: makeOutDir(t), k: 6, services: realTimeServices(4) });
  assert.equal(allPass.exitCode, 0);
  const passed = allPass.diagnosis;
  assert.deepEqual([passed.stage0.passes, passed.stage0.fails], [6, 0]);
  assert.deepEqual(passed.completeness, { complete: true, reachedStage: '0', reason: null });
  assert.equal(passed.attribution?.value, 'not-flaky');
  assert.deepEqual(passed.attribution?.perRun, []);
  assert.deepEqual(passed.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 0 });
  assert.deepEqual(passed.decidingSteps, []);
  assert.deepEqual(passed.caveats, [AGENT_CAVEAT]);
  assertSection18Shape(allPass.diagnosisDir);
  assertCostIsEverySample(allPass.diagnosisDir, passed);
  const passedReport = fs.readFileSync(path.join(allPass.diagnosisDir, 'report.md'), 'utf8');
  assertReportPresents(passed, passedReport);
  assert.match(passedReport, /Not flaky: 0 of 6 Runs failed\. The unseen failure rate is at most 0\.\d{4} \(95%, one-sided\)\./);

  // Services seeded 2, k = 2: both Runs were answered by the stale replica, so
  // both pinned the stale release and failed.
  const services = realTimeServices(2);
  const allFail = await runDiagnose({
    taskDir,
    outDir: makeOutDir(t),
    k: 2,
    scriptedReplays: 3,
    probeFailingReps: 3,
    services,
  });
  assert.equal(allFail.exitCode, 0);
  const failed = allFail.diagnosis;
  assert.deepEqual(failed.completeness, { complete: true, reachedStage: '2', reason: null });
  const failing = failed.runs;
  assert.deepEqual(failing.map((run) => run.outcome), ['fail', 'fail']);
  for (const run of failing) {
    assert.equal(run.steps[0]?.actions[0]?.text, STALE);
    assert.equal(stringArg(run.steps[1]?.actions[0]?.args ?? null, 'content'), '4.19.2');
  }
  // The Environment did misbehave and FlakeDx saw that much: the one Request
  // key is semantic, its pool holds both answers, and two of the six replays
  // were answered by the primary.
  const [entry] = readJsonFile(path.join(allFail.diagnosisDir, 'experiments', 'probe.json')) as ProbeRecord[];
  assert.equal(entry.classification, 'semantic');
  assert.deepEqual(new Set([...entry.recorded, ...entry.live].map((one) => one.text)), new Set([CURRENT, STALE]));
  assert.equal(entry.recorded.filter((one) => one.step === null && one.text === CURRENT).length, 2);
  assert.ok(failed.probe !== null);
  assert.deepEqual(failed.probe.byClass, { stable: 0, cosmetic: 0, semantic: 1, intermittent: 0, unprobed: 0 });

  // But no Run can be shown to be steered. An Answer split and a Reaction split
  // are each a comparison against a passing Run that asked the same Request
  // key, and there is none. So each verdict is Model, and a Task where every
  // Run failed with no Environment verdict is systematic.
  assert.equal(failed.attribution?.value, 'systematic');
  assert.deepEqual(failed.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 2 });
  const volatileKey = 'Step 1: volatile key lookup_runtime (call 1) is semantic, but was not shown to steer: ' +
    'no comparison (no passing Run asked the same Request key).';
  for (const one of failed.attribution?.perRun ?? []) {
    assert.equal(one.verdict, 'model');
    assert.deepEqual(one.basis, [
      'verifier verdict reproduced (0 of 5 repeats differed)',
      '0 of 3 scripted replays passed; the replay pass rate is at most 0.6316 (95%, one-sided)',
      'no material key on the path steered the Model',
    ]);
    // What a Model verdict carries: the volatile key, not shown to steer, and
    // why; and the Detection limit over the replays, the live probes and the
    // recorded answers at the key. The pool holds two Runs' and six replays'
    // answers; this Run's own three replays are each counted once, as the
    // replay they are, so 5 recorded answers remain (the other failing Run's
    // three and the two Runs'). Until 2026-12-26 they were counted twice.
    assert.deepEqual(one.caveats, [volatileKey]);
    assert.deepEqual(one.trials, { replays: 3, liveProbes: 3, recordedAnswers: 5 });
    assertLimit(one.detectionLimit, 11, `Run ${one.sampleId}`);
  }
  assert.deepEqual(
    failed.decidingSteps.map((entry) => [entry.kind, entry.actions]),
    [
      ['none', []],
      ['none', []],
    ],
  );
  // Each verdict's own caveat beside its Run; then what "material" rests on,
  // said once because each "volatile key" here rests on it; then the method's limits.
  assert.deepEqual(failed.caveats, [
    ...failing.map((run) => `Run ${run.sampleId}: ${volatileKey}`),
    MATERIAL_CAVEAT,
    ...METHOD_LIMITS,
    AGENT_CAVEAT,
  ]);
  assertLimit(failed.detectionLimit, 11, 'the Diagnosis');
  assertSection18Shape(allFail.diagnosisDir);
  assertCostIsEverySample(allFail.diagnosisDir, failed);
  const failedReport = fs.readFileSync(path.join(allFail.diagnosisDir, 'report.md'), 'utf8');
  assertReportPresents(failed, failedReport);
  assert.match(
    failedReport,
    /All 2 Runs failed\. Systematic: no failing Run has an Environment verdict, and the unseen pass rate is at most 0\.\d{4} \(95%, one-sided\)\./,
  );
  assert.match(failedReport, /## Verdicts\n\nAttribution: systematic\.\n/);
  for (const one of failed.attribution?.perRun ?? []) {
    assert.ok(failedReport.includes(`- Run ${one.sampleId} — model\n`));
    assert.ok(failedReport.includes(`  - caveat: ${volatileKey}\n`), 'the report names the volatile key and why it was not blamed');
  }
  // The same Stage 2 finding as the flaky draw, beside a verdict that could not use it.
  assert.match(failedReport, /Of 1 Request key\(s\): 0 stable, 0 cosmetic, 1 semantic, 0 intermittent, 0 unprobed\./);
  assert.match(failedReport, /Material key\(s\) on failing paths: 1\./);
  assert.equal(failedReport.includes('steered:'), false, 'no Step is shown to be steered');
});

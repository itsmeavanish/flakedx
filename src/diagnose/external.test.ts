import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigurationError, createRng, createVirtualTime, type Services } from '../core/index.ts';
import { runOfflineBenchmark } from '../bench/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { readTape, TapeWriter, type SampleStarted } from '../tape/index.ts';
import { LOCK_NAME, runDiagnose } from './index.ts';
import type { Diagnosis } from './types.ts';

type T = import('node:test').TestContext;

// An external Agent through the whole procedure (contracts section 24): the
// three seeded Tasks under examples/external-agent/tasks/, each to Stage 2
// and to the Attribution its manifest declares; then the cases the adapter
// adds, each through `diagnose` too. Real children, real pipes, no network.

const EXAMPLES = fileURLToPath(new URL('../../examples/external-agent/', import.meta.url));
const TASKS = path.join(EXAMPLES, 'tasks');
const AGENT = path.join(EXAMPLES, 'scripted-agent.mjs');
const RUNNER = path.join(EXAMPLES, 'tool-runner.mjs');

/**
 * The counts the tests diagnose with, small so each runs in seconds. With
 * these and `rngSeed` 1 every Task is flaky on its draw, and comes to the
 * Attribution it declares: the draws are seeded and the seeds are named.
 */
const SMALL = { k: 4, scriptedReplays: 2, probeFailingReps: 2, probeOtherReps: 1 } as const;
const RNG_SEED = 1;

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

function makeOutDir(t: T, label: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fdx-diag-ext-${label}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Makes "no network" a checked claim: any outbound connection a test makes fails on the spot. */
function forbidSockets(t: T): void {
  const prototype = net.Socket.prototype as { connect: unknown };
  const original = prototype.connect;
  const attempts: string[] = [];
  prototype.connect = function (this: unknown, ...args: unknown[]): never {
    attempts.push(`connect(${args.length} arguments)`);
    throw new Error('a test that needs no network tried to open a socket');
  };
  t.after(() => {
    prototype.connect = original;
    assert.deepEqual(attempts, [], 'no socket was opened');
  });
}

/** Diagnoses one Task directory with the small counts, to the stage asked for. */
async function diagnose(t: T, taskDir: string, options: { label: string; provider?: string; maxStage?: '0' | '1a' | '1b' | '2' } = { label: 'task' }) {
  const outDir = makeOutDir(t, options.label);
  const lines: string[] = [];
  const outcome = await runDiagnose({
    taskDir,
    services: realTimeServices(RNG_SEED),
    outDir,
    k: SMALL.k,
    maxStage: options.maxStage ?? '2',
    scriptedReplays: SMALL.scriptedReplays,
    probeFailingReps: SMALL.probeFailingReps,
    probeOtherReps: SMALL.probeOtherReps,
    provider: options.provider ?? null,
    onProgress: (line) => lines.push(line),
  });
  return { ...outcome, lines, diagnosisDir: outcome.diagnosisDir };
}


/** Whether a caveat of the Diagnosis as a whole starts with `start`. */
function caveatSays(diagnosis: Diagnosis, start: string): boolean {
  return diagnosis.caveats.some((caveat) => caveat.startsWith(start));
}

// ---- the three seeded Tasks ----------------------------------------------------

/**
 * What each class leaves behind beyond its Attribution: the evidence the
 * verdict rests on. Asserted on the same Diagnosis as the Attribution, so each
 * Task is run through the procedure once.
 */
function assertEvidenceOf(slug: string, diagnosis: Diagnosis): void {
  const entries = diagnosis.replays?.entries ?? [];
  const material = diagnosis.probe?.material.map((one) => [one.tool, one.classification]);
  switch (slug) {
    case 'intermittent-tool':
      // The replay route decides, and the Probe classes the tool intermittent.
      assert.equal(diagnosis.reverify.flakyVerifier, false);
      for (const entry of entries) assert.equal(entry.anyPass, true, 'the same Actions passed when re-issued');
      assert.deepEqual(material, [['publish', 'intermittent']]);
      return;
    case 'model-stochastic':
      // The Actions fail on their own, and nothing in the Environment is shown to differ.
      for (const entry of entries) assert.equal(entry.anyPass, false);
      assert.deepEqual(diagnosis.probe?.material, []);
      for (const one of diagnosis.attribution?.perRun ?? []) {
        assert.notEqual(one.detectionLimit, null, 'a Model verdict carries its Detection limit');
      }
      return;
    case 'volatile-steering': {
      // The lookup steered the Model, at Step 1, and the replay could not pass.
      for (const entry of entries) assert.equal(entry.anyPass, false, 'the recorded publish is re-issued as recorded');
      assert.deepEqual(material, [['fetch_rate', 'semantic']]);
      const steered = diagnosis.decidingSteps.find((entry) => entry.kind === 'steered');
      assert.ok(steered?.evidence.kind === 'steered');
      if (steered.evidence.kind === 'steered') {
        assert.equal(steered.evidence.step, 1);
        assert.equal(steered.evidence.failingAnswer.text, '99');
        assert.ok(steered.evidence.answerSplit.length > 0, 'a passing Run asked the same key and was told the real rate');
        assert.equal(steered.evidence.answerSplit[0]?.answer.text, '10');
        assert.deepEqual(steered.evidence.failingNextAction, { tool: 'publish', args: { total: '297' } });
      }
      return;
    }
    default:
      throw new Error(`no class is described for the Task "${slug}"`);
  }
}

for (const slug of ['intermittent-tool', 'model-stochastic', 'volatile-steering']) {
  test(`the external-Agent Task ${slug} is diagnosed to the Attribution its manifest declares, on the evidence of its class`, async (t) => {
    forbidSockets(t);
    const taskDir = path.join(TASKS, slug);
    const manifest = JSON.parse(fs.readFileSync(path.join(taskDir, 'flakedx.task.json'), 'utf8')) as {
      id: string;
      expected: { attribution: string; decidingStep: { tool: string; occurrence: number } | null };
      agent: { profile: string };
    };
    const expected = manifest.expected;

    const { exitCode, diagnosis, diagnosisDir, lines } = await diagnose(t, taskDir, { label: slug });

    assert.equal(exitCode, 0);
    assert.equal(diagnosis.completeness.complete, true);
    assert.equal(diagnosis.completeness.reachedStage, '2');
    // The first line names the Agent whose Model the Runs cost.
    const collecting = lines.find((line) => line.includes(': collecting ')) ?? '';
    assert.equal(
      collecting.replace(/^diagnosis d-[0-9a-f]{12}: /, ''),
      `collecting ${SMALL.k} valid Runs of ${manifest.id} (external Agent "${manifest.agent.profile}")`,
    );
    assert.equal(diagnosis.attribution?.value, expected.attribution, lines.join('\n'));
    // Flaky on this draw: something passed and something failed, so there is a failing Run to attribute.
    assert.ok(diagnosis.stage0.passes > 0 && diagnosis.stage0.fails > 0, lines.join('\n'));
    // Every failing Run has the Task's verdict, and names the Deciding step the manifest declares.
    const perRun = diagnosis.attribution?.perRun ?? [];
    assert.equal(perRun.length, diagnosis.stage0.fails);
    for (const one of perRun) assert.equal(one.verdict, expected.attribution, one.basis.join('; '));
    const named = diagnosis.decidingSteps.flatMap((entry) => entry.actions);
    assert.deepEqual(
      named,
      expected.decidingStep === null ? [] : perRun.map(() => expected.decidingStep),
    );
    // The Tape names the Agent the Diagnosis is of, and the report says so.
    const first = await readTape(path.join(diagnosisDir, 'samples', diagnosis.runs[0]!.sampleId), realTimeServices(1));
    assert.equal((first.events[0]?.data as { agentProfileVersion: string }).agentProfileVersion, manifest.agent.profile);
    assert.ok(caveatSays(diagnosis, `Results describe the external Agent "${manifest.agent.profile}"`));
    assert.ok(diagnosis.replays?.entries.every((entry) => entry.replayed !== false));
    // The cost is the Agent's own Model calls, as the Tape counted them: three decisions a Run.
    assert.equal(diagnosis.cost.requests, SMALL.k * 3);
    assertEvidenceOf(slug, diagnosis);
  });
}

// ---- what the adapter adds, each through diagnose --------------------------------

interface FixtureOptions {
  readonly behaviour: string;
  readonly argument?: string;
  readonly tools: readonly { name: string; mode: 'proxied' | 'observed' }[];
  /** The Verifier's exit code: 1 makes every Run fail, so the later stages have a Run to work on. */
  readonly verifierExit?: 0 | 1;
  readonly env?: readonly string[];
  /** The Agent's fingerprint, as the manifest declares it; the default is one a test can name. */
  readonly profile?: string;
}

/** A Task whose Agent is the scripted one, in a temp directory removed after the test. */
async function fixture(t: T, options: FixtureOptions): Promise<{ taskDir: string; task: LoadedTask }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-ext-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), `process.exit(${options.verifierExit ?? 0});\n`);
  const proxied = options.tools.some((tool) => tool.mode === 'proxied');
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'external-fixture',
      title: 'External fixture',
      instruction: 'Do the thing.',
      workspace: './workspace',
      maxSteps: 6,
      workspaceTools: [],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 1,
      agent: {
        kind: 'external',
        argv: ['node', AGENT, options.behaviour, ...(options.argument === undefined ? [] : [options.argument])],
        profile: options.profile ?? 'scripted-agent fixture',
        timeoutMs: 60_000,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(proxied ? { toolRunner: { argv: ['node', RUNNER, 'sound'], timeoutMs: 20_000 } } : {}),
        tools: options.tools,
      },
    }),
  );
  const time = createVirtualTime();
  return { taskDir: dir, task: await loadTask(dir, { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) }) };
}

test('a Run that called an observed tool is not replayed, gets no Model verdict, and the report says why', async (t) => {
  forbidSockets(t);
  const { taskDir } = await fixture(t, {
    behaviour: 'observed',
    tools: [{ name: 'read_notes', mode: 'observed' }],
    verifierExit: 1,
  });

  const { diagnosis, diagnosisDir, lines } = await diagnose(t, taskDir, { label: 'observed' });

  for (const entry of diagnosis.replays?.entries ?? []) {
    assert.equal(entry.replayed, false);
    assert.match(entry.reason ?? '', /called the observed tool "read_notes"/);
  }
  assert.ok(lines.some((line) => line.startsWith('stage 1b: 4 failing Runs were not replayed: ')));
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.equal(one.verdict, null, 'no verdict: the replay route was never tested');
    assert.ok(one.caveats.some((caveat) => caveat.startsWith('its Actions were not re-issued: ')));
  }
  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.equal(diagnosis.probe?.byClass.unprobed, 1);
  assert.ok(caveatSays(diagnosis, 'The recorded question to "read_notes" could not be probed: the tool "read_notes" was observed only'));
  const markdown = fs.readFileSync(path.join(diagnosisDir, 'report.md'), 'utf8');
  assert.match(markdown, /not replayed — its Run called the observed tool "read_notes"/);
  const html = fs.readFileSync(path.join(diagnosisDir, 'report.html'), 'utf8');
  assert.match(html, /its recorded Actions were not re-issued/);
  assert.match(html, /the replay route to Environment \(direct\) is untested for this Run/);
});

test('a Run that called an undeclared tool is not replayed, and the report counts the calls nothing was recorded of', async (t) => {
  forbidSockets(t);
  const { taskDir } = await fixture(t, {
    behaviour: 'undeclared',
    tools: [{ name: 'echo', mode: 'proxied' }],
    verifierExit: 1,
  });

  const { diagnosis, diagnosisDir } = await diagnose(t, taskDir, { label: 'undeclared' });

  for (const run of diagnosis.runs) assert.equal(run.undeclaredCalls, 1);
  for (const entry of diagnosis.replays?.entries ?? []) {
    assert.equal(entry.replayed, false);
    assert.match(entry.reason ?? '', /called the tool "scrape_web", which the Task does not declare/);
  }
  assert.equal(diagnosis.attribution?.value, 'undetermined');
  assert.ok(caveatSays(diagnosis, 'The Agent made 4 tool calls to tools the Task does not declare'));
  const markdown = fs.readFileSync(path.join(diagnosisDir, 'report.md'), 'utf8');
  assert.match(markdown, /### Run s-[0-9a-f]+ — fail, 1 tool call to undeclared tools, not recorded/);
  const html = fs.readFileSync(path.join(diagnosisDir, 'report.html'), 'utf8');
  assert.match(html, /, 1 tool call not recorded/);
});

test('a Run whose Agent changed the workspace outside its proxied tools is not replayed', async (t) => {
  forbidSockets(t);
  const { taskDir } = await fixture(t, { behaviour: 'own-write', tools: [], verifierExit: 1 });

  const { diagnosis } = await diagnose(t, taskDir, { label: 'own-write' });

  for (const entry of diagnosis.replays?.entries ?? []) {
    assert.equal(entry.replayed, false);
    assert.match(entry.reason ?? '', /changed the workspace outside its proxied tools/);
  }
  assert.equal(diagnosis.attribution?.value, 'undetermined');
});

test('an Agent that stopped by its own exception has its Run marked so, in the Diagnosis and in both reports', async (t) => {
  forbidSockets(t);
  const { taskDir } = await fixture(t, { behaviour: 'hello-only', tools: [], verifierExit: 1 });

  const { diagnosis, diagnosisDir } = await diagnose(t, taskDir, { label: 'crashed', maxStage: '0' });

  assert.equal(diagnosis.runs.length, SMALL.k);
  for (const run of diagnosis.runs) assert.equal(run.stopped, 'agent-crashed');
  const markdown = fs.readFileSync(path.join(diagnosisDir, 'report.md'), 'utf8');
  assert.match(markdown, /### Run s-[0-9a-f]+ — fail, stopped by its own exception/);
  const html = fs.readFileSync(path.join(diagnosisDir, 'report.html'), 'utf8');
  assert.match(html, /, stopped by its own exception/);
});

test('a serialised call is counted on its Run, and the report says the Agent’s timing is untested', async (t) => {
  forbidSockets(t);
  const { taskDir } = await fixture(t, { behaviour: 'queued', tools: [{ name: 'echo', mode: 'proxied' }] });

  const { diagnosis } = await diagnose(t, taskDir, { label: 'queued', maxStage: '0' });

  for (const run of diagnosis.runs) assert.equal(run.serializedCalls, 2);
  assert.ok(caveatSays(diagnosis, `The Agent issued ${SMALL.k * 2} calls while another was open`));
});

test('a provider is refused for a Task that names an external Agent', async (t) => {
  const { taskDir } = await fixture(t, { behaviour: 'happy', tools: [] });
  await assert.rejects(diagnose(t, taskDir, { label: 'provider', provider: 'groq' }), (error: unknown) => {
    assert.ok(error instanceof ConfigurationError);
    assert.match(error.message, /names an external Agent: it brings its own Model/);
    return true;
  });
});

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

test('a resume reuses the Runs of the same external Agent, and refuses a Tape recorded under another profile', async (t) => {
  forbidSockets(t);
  const { taskDir } = await fixture(t, { behaviour: 'happy', tools: [] });
  const outDir = makeOutDir(t, 'resume');
  const first = await runDiagnose({ taskDir, outDir, k: 2, maxStage: '0', services: realTimeServices(RNG_SEED) });
  assert.equal(first.exitCode, 0);
  const samplesDir = path.join(first.diagnosisDir, 'samples');
  const samples = fs.readdirSync(samplesDir).sort() as [string, string];
  assert.equal(samples.length, 2);

  // The same Agent, the same fingerprint: both Runs are reused and none is run again.
  const again = await runDiagnose({ taskDir, outDir, resumeDir: first.diagnosisDir, k: 2, maxStage: '0', services: realTimeServices(RNG_SEED) });
  assert.equal(again.exitCode, 0);
  assert.deepEqual(fs.readdirSync(samplesDir).sort(), samples);

  // One Tape as another Agent's code would have left it: refused, with both profiles named, before anything is rewritten.
  await recordAs(realTimeServices(RNG_SEED), path.join(samplesDir, samples[1]), 'scripted-agent fixture 2');
  const before = fs.readdirSync(first.diagnosisDir).sort();
  await assert.rejects(
    runDiagnose({ taskDir, outDir, resumeDir: first.diagnosisDir, k: 2, maxStage: '0', services: realTimeServices(RNG_SEED) }),
    /1 of this Diagnosis's 2 Samples was recorded by an external Agent at profile scripted-agent fixture 2, not by the external Agent at profile scripted-agent fixture that is running now; a Diagnosis is of one Agent, so start a new Diagnosis instead/,
  );
  assert.deepEqual(fs.readdirSync(first.diagnosisDir).sort(), before);
  assert.equal(fs.existsSync(path.join(first.diagnosisDir, LOCK_NAME)), false);
});

test('a resume reuses the Stage 1b record of Runs that were not replayed, and replays nothing', async (t) => {
  forbidSockets(t);
  const { taskDir } = await fixture(t, { behaviour: 'observed', tools: [{ name: 'read_notes', mode: 'observed' }], verifierExit: 1 });
  const first = await diagnose(t, taskDir, { label: 'not-replayed', maxStage: '1b' });
  assert.equal(first.exitCode, 0);
  assert.equal(first.diagnosis.replays?.entries.length, SMALL.k);
  const record = path.join(first.diagnosisDir, 'experiments', 'replays.json');
  const recordBefore = fs.readFileSync(record, 'utf8');
  const samplesBefore = fs.readdirSync(path.join(first.diagnosisDir, 'samples')).length;

  // The record on disk says each Run made no replay because none could be made: that is a record that covers the Runs.
  const lines: string[] = [];
  const second = await runDiagnose({ taskDir, resumeDir: first.diagnosisDir, services: realTimeServices(RNG_SEED), onProgress: (line) => lines.push(line) });
  assert.equal(second.exitCode, 0);
  assert.ok(lines.includes('stage 1b: the experiment record on disk already covers these Runs; it is reused'));
  assert.equal(fs.readFileSync(record, 'utf8'), recordBefore);
  assert.equal(fs.readdirSync(path.join(first.diagnosisDir, 'samples')).length, samplesBefore);
  assert.deepEqual(second.diagnosis.replays?.entries, first.diagnosis.replays?.entries);
});

test('a variable the Agent was declared to receive reaches it, and its value is on no Tape of the Diagnosis', async (t) => {
  process.env['FDX_DIAG_TEST_TOKEN'] = 'tok-diag-secret-7';
  t.after(() => delete process.env['FDX_DIAG_TEST_TOKEN']);
  const { taskDir } = await fixture(t, {
    behaviour: 'env',
    argument: 'FDX_DIAG_TEST_TOKEN',
    tools: [],
    env: ['FDX_DIAG_TEST_TOKEN'],
  });

  const { diagnosis, diagnosisDir } = await diagnose(t, taskDir, { label: 'env', maxStage: '0' });

  const tape = await readTape(path.join(diagnosisDir, 'samples', diagnosis.runs[0]!.sampleId), realTimeServices(1));
  const notes = tape.events.filter((event) => event.kind === 'note').map((event) => JSON.stringify(event.data));
  assert.ok(notes.some((note) => note.includes('[redacted]')), 'the Agent reported the value, and the Tape holds it redacted');
  const onDisk = fs
    .readdirSync(diagnosisDir, { recursive: true })
    .map((name) => path.join(diagnosisDir, String(name)))
    .filter((file) => fs.statSync(file).isFile())
    .map((file) => fs.readFileSync(file, 'utf8'));
  assert.ok(onDisk.every((text) => !text.includes('tok-diag-secret-7')), 'the value is nowhere in the Diagnosis directory');
});

test('the Agent files of each seeded Task are the example’s own, so the copies cannot drift', () => {
  for (const slug of ['intermittent-tool', 'model-stochastic', 'volatile-steering']) {
    for (const file of ['scripted-agent.mjs', 'sdk-client.mjs', 'tool-runner.mjs']) {
      assert.equal(
        fs.readFileSync(path.join(TASKS, slug, 'agent', file), 'utf8'),
        fs.readFileSync(path.join(EXAMPLES, file), 'utf8'),
        `${slug}/agent/${file}`,
      );
    }
  }
});

test('the offline benchmark runs the external-Agent Tasks, and scores what each replicate came to', async (t) => {
  forbidSockets(t);
  const outDir = makeOutDir(t, 'bench');
  const outcome = await runOfflineBenchmark({
    tasksDir: TASKS,
    replicates: 1,
    outDir,
    services: realTimeServices(RNG_SEED),
    ask: { ...SMALL, maxStage: '2', probeOtherKeys: 30 },
  });

  assert.equal(outcome.exitCode, 0);
  assert.equal(outcome.tasks.length, 3);
  assert.deepEqual(outcome.skipped, []);
  for (const task of outcome.tasks) {
    assert.equal(task.complete, 1, `${task.taskId} completed`);
    assert.equal(task.failed, 0);
    // The score is consistent with what the replicate came to on the benchmark's own draw:
    // whether that draw was the Task's expected Attribution is the per-Task tests' claim above.
    const result = JSON.parse(fs.readFileSync(task.resultFile, 'utf8')) as {
      replicates: { attribution: string; expected: string; correct: boolean }[];
      scored: { attributionCorrect: number };
    };
    const replicate = result.replicates[0]!;
    assert.equal(replicate.correct, replicate.attribution === replicate.expected, task.taskId);
    assert.equal(task.attributionCorrect, replicate.correct ? 1 : 0);
    assert.equal(result.scored.attributionCorrect, task.attributionCorrect);
  }
});

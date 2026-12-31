import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApparatusError, ConfigurationError, createRng, createVirtualTime, type ManualClock, type Services } from '../core/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { readTape, type TapeEvent, type TapeReadResult } from '../tape/index.ts';
import { runSample, type SampleResult } from './index.ts';

type T = import('node:test').TestContext;

// The external Driver (contracts section 24.4), exercised end to end through
// `runSample` with the scripted Agent as a real child process on a real pipe.

const EXAMPLES = fileURLToPath(new URL('../../examples/external-agent/', import.meta.url));
const AGENT = path.join(EXAMPLES, 'scripted-agent.mjs');
const RUNNER = path.join(EXAMPLES, 'tool-runner.mjs');
const PROFILE = 'scripted-agent 0.1.0 / fixture';

/** Real time that flows through the injected services: `sleep` really waits and advances the injected clock by as much. */
function realTimeServices(seed = 7): Services {
  const time = createVirtualTime();
  const clock: ManualClock = time.clock;
  return {
    clock,
    rng: createRng(seed),
    sleeper: {
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            clock.advance(ms);
            resolve();
          }, ms);
        }),
    },
  };
}

interface TaskOptions {
  /** The scripted Agent's behaviour, and its argument. */
  readonly behaviour: string;
  readonly argument?: string;
  readonly tools?: readonly { name: string; original?: string; mode: 'proxied' | 'observed' }[];
  readonly maxSteps?: number;
  readonly timeoutMs?: number;
  readonly env?: readonly string[];
  /** The Agent's argv in full, for a test that needs one the default is not. */
  readonly agentArgv?: readonly string[];
}

/** A Task whose Agent is the scripted one, in a temp directory removed after the test. */
async function makeTask(t: T, options: TaskOptions, services: Services): Promise<LoadedTask> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-driver-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), 'process.exit(0);\n');
  const tools = options.tools ?? [
    { name: 'echo', original: 'echo', mode: 'proxied' as const },
    { name: 'read_notes', mode: 'observed' as const },
  ];
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'driver-test',
      title: 'Driver test',
      instruction: 'Do the thing.',
      workspace: './workspace',
      maxSteps: options.maxSteps ?? 6,
      workspaceTools: [],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 1,
      agent: {
        kind: 'external',
        argv: options.agentArgv ?? ['node', AGENT, options.behaviour, ...(options.argument === undefined ? [] : [options.argument])],
        profile: PROFILE,
        timeoutMs: options.timeoutMs ?? 60_000,
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(tools.some((tool) => tool.mode === 'proxied') ? { toolRunner: { argv: ['node', RUNNER, 'sound'], timeoutMs: 20_000 } } : {}),
        tools,
      },
    }),
  );
  return loadTask(dir, services);
}

interface RunOptions extends TaskOptions {
  readonly seed?: number;
  readonly shouldStop?: () => boolean;
  readonly secrets?: readonly string[];
}

/** One Sample of the scripted Agent: what it came to, and its Tape. */
async function run(t: T, options: RunOptions): Promise<{ result: SampleResult; tape: TapeReadResult; sampleDir: string }> {
  const services = realTimeServices(options.seed);
  const task = await makeTask(t, options, services);
  const sampleDir = path.join(task.dir, 'sample');
  const result = await runSample({
    task,
    sampleDir,
    services,
    sampleId: 's-ext00000001',
    drawSeed: 12345,
    shouldStop: options.shouldStop,
    secrets: options.secrets,
  });
  return { result, tape: await readTape(sampleDir, services), sampleDir };
}

const kinds = (tape: TapeReadResult): string[] => tape.events.map((event) => event.kind);
const notes = (tape: TapeReadResult): Record<string, unknown>[] =>
  tape.events.filter((event) => event.kind === 'note').map((event) => event.data as Record<string, unknown>);
const data = (event: TapeEvent | undefined): Record<string, unknown> => (event?.data ?? {}) as Record<string, unknown>;

test('a happy Agent: its Tape carries the handshake, its notes and its one decision, and the Verifier runs', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'happy' });

  assert.equal(result.stopped, 'final');
  assert.equal(result.outcome, 'pass');
  assert.equal(result.incomplete, false);
  assert.equal(result.requests, 1);
  assert.equal(result.tokens, 110);
  assert.equal(result.finalText, 'Done.');
  assert.ok(tape.ok);
  // The runner's first snapshot precedes the Agent: the Tape opens before the Agent starts.
  assert.deepEqual(kinds(tape), [
    'sample_started',
    'snapshot',
    'note',
    'note',
    'model_request',
    'model_response',
    'snapshot',
    'verifier',
    'sample_finished',
  ]);
  assert.equal(data(tape.events[0]).agentProfileVersion, PROFILE);
  assert.equal(data(tape.events[0]).modelIdentity, 'external');
  assert.deepEqual(notes(tape), [
    { hello: { sdk: 'scripted-sdk/0.1.0', runtime: process.version, entry: 'scripted-agent.mjs' } },
    { agent: { node: 'agent', event: 'end' } },
  ]);
  // The notes before the first decision belong to no Step; the decision is Step 1.
  assert.equal(tape.events[2]?.step, null);
  assert.equal(tape.events[3]?.step, null);
  assert.equal(tape.steps.length, 1);
  assert.equal(data(tape.steps[0]?.response).stopReason, 'end');
});

test('an Agent whose program cannot be found is a configuration error before the Sample spends anything', async (t) => {
  const services = realTimeServices();
  const task = await makeTask(t, { behaviour: 'happy', agentArgv: ['no-such-agent-program'] }, services);
  const sampleDir = path.join(task.dir, 'sample');

  await assert.rejects(
    runSample({ task, sampleDir, services, sampleId: 's-ext00000001', drawSeed: 12345 }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.message, /the Agent "agent\.argv": the program "no-such-agent-program" was not found/);
      return true;
    },
  );
  // The Tape holds the Sample's start and not one snapshot: the program was
  // resolved before the Agent could have been started, and nothing was spent.
  assert.deepEqual(kinds(await readTape(sampleDir, services)), ['sample_started']);
});

test('an Agent that exits without done is the crash row: verified on the workspace it left, and incomplete', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'hello-only' });

  assert.equal(result.stopped, 'agent-crashed');
  assert.equal(result.incomplete, true);
  assert.equal(result.outcome, 'pass');
  assert.deepEqual(notes(tape).at(-1), { exit: { code: 7, signal: null, timedOut: false, stderr: '' } });
  const finished = tape.events.at(-1);
  assert.equal(finished?.kind, 'sample_finished');
  assert.equal(data(finished).incomplete, true);
  // The exit note sits after the last snapshot's... no: it is written first, then the last snapshot, then the Verifier.
  assert.deepEqual(kinds(tape).slice(-4), ['note', 'snapshot', 'verifier', 'sample_finished']);
});

test('an Agent that never reports to FlakeDx is a configuration error naming the fix', async (t) => {
  await assert.rejects(run(t, { behaviour: 'no-hello' }), (error: unknown) => {
    assert.ok(error instanceof ConfigurationError);
    assert.match(error.message, /exited with code 3 before it reported to FlakeDx; is flakedx_sdk\.instrument/);
    return true;
  });
});

test('an exception inside the Agent is recorded, with its stderr, before the exit', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'hello-crash' });

  assert.equal(result.stopped, 'agent-crashed');
  const failed = notes(tape).find((note) => 'failed' in note);
  assert.equal((failed?.failed as { message: string }).message, 'Error: boom inside the Agent');
  const exit = notes(tape).at(-1)?.exit as { code: number; stderr: string };
  assert.equal(exit.code, 1);
  assert.match(exit.stderr, /boom inside the Agent/);
});

test('an Agent that hangs is killed at its timeout, and its Run ends as timed out', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'hang', timeoutMs: 1500 });

  assert.equal(result.stopped, 'agent-crashed');
  // How a killed process reports is the platform's (a signal on POSIX, an exit code on Windows); that it was killed on a timeout is FlakeDx's to say.
  const exit = notes(tape).at(-1)?.exit as { timedOut: boolean; stderr: string };
  assert.equal(exit.timedOut, true);
  assert.equal(exit.stderr, '');
});

test('the Step limit: a Model call beyond it is refused, and the Run ends as the reference Agent’s would', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'steps', argument: '4', maxSteps: 2 });

  assert.equal(result.stopped, 'step-limit');
  assert.equal(result.incomplete, true);
  assert.equal(result.requests, 2);
  assert.equal(tape.events.filter((event) => event.kind === 'model_response').length, 2);
  assert.ok(notes(tape).some((note) => JSON.stringify(note) === JSON.stringify({ refused: { call: 'model', reason: 'step-limit' } })));
  // The Verifier still ran, on what the two permitted Steps left.
  assert.ok(kinds(tape).includes('verifier'));
});

test('the budget: a refused call Voids the Sample in flight, and no Verifier runs', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'steps', argument: '4', shouldStop: () => true });

  assert.equal(result.stopped, 'budget');
  assert.equal(result.void, 'budget');
  assert.equal(result.outcome, null);
  assert.ok(!kinds(tape).includes('verifier'));
  assert.equal(tape.events.filter((event) => event.kind === 'model_request').length, 0);
});

test('a proxied tool call is executed by FlakeDx, between two snapshots, and its answer goes back', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'steps', argument: '1' });

  assert.equal(result.stopped, 'final');
  const index = kinds(tape).indexOf('action');
  const action = data(tape.events[index]);
  assert.deepEqual(action, { toolCallId: 'call-1', name: 'echo', args: { step: 1 } });
  // Opaque: a snapshot before it and one after, the same discipline a Run of the reference Agent keeps.
  const around = tape.events.slice(index, index + 5).map((event) => event.kind);
  assert.deepEqual(around, ['action', 'snapshot', 'snapshot', 'observation', 'note']);
  assert.equal(data(tape.events[index + 3]).content, JSON.stringify({ step: 1 }));
  assert.equal(data(tape.events[index + 3]).isError, false);
});

test('an observed tool call is executed by the Agent, after FlakeDx said to proceed, and recorded the same way', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'observed' });

  assert.equal(result.stopped, 'final');
  const index = kinds(tape).indexOf('action');
  assert.deepEqual(kinds(tape).slice(index, index + 4), ['action', 'snapshot', 'snapshot', 'observation']);
  assert.equal(data(tape.events[index]).name, 'read_notes');
  assert.equal(data(tape.events[index + 3]).content, 'the notes');
});

test('a tool the Task does not declare is answered unknown_tool and only counted', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'undeclared' });

  assert.equal(result.stopped, 'final');
  assert.ok(!kinds(tape).includes('action'));
  assert.deepEqual(notes(tape).find((note) => 'undeclared' in note), { undeclared: { name: 'scrape_web' } });
});

test('a call the SDK held back is recorded as serialised, for a Model call and a tool call alike', async (t) => {
  const { tape } = await run(t, { behaviour: 'queued' });

  assert.deepEqual(
    notes(tape).filter((note) => 'serialized' in note),
    [{ serialized: { call: 'model' } }, { serialized: { call: 'tool' } }],
  );
});

test('a call opened while another is open is an apparatus error: the Tape cannot hold it', async (t) => {
  await assert.rejects(run(t, { behaviour: 'violation' }), (error: unknown) => {
    assert.ok(error instanceof ApparatusError);
    assert.match(error.message, /a "tool_start" while the Model call "m-1" is open/);
    return true;
  });
});

test('a Model error is classified by the one table: a daily limit pauses the Diagnosis', async (t) => {
  await assert.rejects(run(t, { behaviour: 'model-error', argument: '429-daily' }), (error: unknown) => {
    assert.equal(error?.constructor.name, 'DailyLimitError');
    return true;
  });
});

test('a Model error is classified by the one table: a refused key is a configuration error', async (t) => {
  await assert.rejects(run(t, { behaviour: 'model-error', argument: '401' }), (error: unknown) => {
    assert.ok(error instanceof ConfigurationError);
    return true;
  });
});

test('a Model error the Agent handles is recorded, and the Run goes on', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'model-error', argument: '500' });

  assert.equal(result.stopped, 'final');
  assert.equal(result.finalText, 'The Model errored; giving up on it.');
  const recorded = notes(tape).find((note) => 'modelError' in note)?.modelError as { status: number; kind: string };
  assert.deepEqual(recorded, { status: 500, headers: { 'content-type': 'application/json' }, body: '{"error":{"message":"nope"}}', kind: 'transport', message: 'HTTP 500' });
});

test('the Agent’s own retry is recorded and waited for by nobody', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'retry' });

  assert.equal(result.stopped, 'final');
  assert.deepEqual(notes(tape).find((note) => 'modelRetry' in note), {
    modelRetry: { attempt: 2, waitMs: 100, error: { status: null, headers: {}, body: null, kind: 'transport', message: 'connection reset' } },
  });
  assert.equal(result.requests, 1);
});

test('an Agent the provider failed is a Void of that reason, not a crash', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'failed', argument: 'transport' });

  assert.equal(result.void, 'transport');
  assert.equal(result.stopped, 'void');
  assert.equal(tape.events.at(-1)?.kind, 'sample_finished');
  assert.equal(data(tape.events.at(-1)).void, 'transport');
});

test('an Agent that fails on its own is the crash row', async (t) => {
  const { result } = await run(t, { behaviour: 'failed', argument: 'agent' });
  assert.equal(result.stopped, 'agent-crashed');
});

test('an Agent that says done and then never exits is killed, and its Run is final', async (t) => {
  const { result } = await run(t, { behaviour: 'done-hang' });
  assert.equal(result.stopped, 'final');
  assert.equal(result.incomplete, false);
});

test('a declared variable reaches the Agent, and its value never reaches the Tape', async (t) => {
  process.env['FDX_DRIVER_TEST_TOKEN'] = 'tok-driver-secret-42';
  process.env['FDX_DRIVER_UNDECLARED'] = 'must-not-cross';
  t.after(() => {
    delete process.env['FDX_DRIVER_TEST_TOKEN'];
    delete process.env['FDX_DRIVER_UNDECLARED'];
  });

  const { tape, sampleDir } = await run(t, {
    behaviour: 'env',
    argument: 'FDX_DRIVER_TEST_TOKEN',
    env: ['FDX_DRIVER_TEST_TOKEN'],
    secrets: ['tok-driver-secret-42'],
  });
  const { tape: other } = await run(t, { behaviour: 'env', argument: 'FDX_DRIVER_UNDECLARED', env: ['FDX_DRIVER_TEST_TOKEN'] });

  // The Agent saw the value; the Tape holds the value redacted, in the Agent's own note too.
  assert.deepEqual(notes(tape).find((note) => 'agent' in note), { agent: { env: { FDX_DRIVER_TEST_TOKEN: '[redacted]' } } });
  assert.deepEqual(notes(other).find((note) => 'agent' in note), { agent: { env: { FDX_DRIVER_UNDECLARED: null } } });
  const onDisk = fs.readFileSync(path.join(sampleDir, 'events.jsonl'), 'utf8');
  assert.ok(!onDisk.includes('tok-driver-secret-42'));
  assert.ok(onDisk.includes('[redacted]'));
});

test('a note sent while a Model call is open is read, and lands in the Step that was open', async (t) => {
  const { result, tape } = await run(t, { behaviour: 'notes-during-call' });

  assert.equal(result.stopped, 'final');
  assert.deepEqual(notes(tape).find((note) => 'agent' in note), { agent: { node: 'model', event: 'start' } });
  assert.equal(tape.steps.length, 1);
});

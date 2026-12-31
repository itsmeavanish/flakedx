import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigurationError, createRng, createVirtualTime, type ManualClock, type Services } from '../core/index.ts';
import { loadTask } from '../task/index.ts';
import { createTools, proxiedTool, TOOL_RESULT_VARIABLE } from './index.ts';

type T = import('node:test').TestContext;

/**
 * Real time that flows through the injected services, as the child-contract
 * tests use: `sleep` really waits and advances the injected clock by the same
 * amount, so a real child can run while the runner measures on the clock.
 */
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

/** A sandbox directory with a runner script in it, removed after the test. */
function makeSandbox(t: T, runnerBody: string): string {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-proxied-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sandbox, 'runner.mjs'), `import fs from 'node:fs';\nconst env = process.env;\n${runnerBody}\n`);
  return sandbox;
}

/** The launch plan and the rest of what a proxied tool needs, bound to one sandbox. */
function depsFor(sandbox: string, services: Services) {
  return {
    services,
    seeds: services.rng.fork('flakedx-child-seeds'),
    sandbox,
    taskDir: path.join(sandbox, '..'),
    clockOffsetMs: 0,
    plan: { kind: 'direct' as const, program: process.execPath, args: [path.join(sandbox, 'runner.mjs')] },
    defaultTimeoutMs: 20_000,
  };
}

/** A proxied tool as the manifest declares one, with an optional timeout of its own. */
const tool = (timeoutMs: number | null = null) => ({
  name: 'lookup_code',
  original: 'LookupCode',
  mode: 'proxied' as const,
  description: 'Look a code point up',
  parameters: { type: 'object' },
  timeoutMs,
  retryable: false,
});

/** A runner that writes the JSON value `result` to its result file. */
const writes = (result: string): string => `fs.writeFileSync(env.${TOOL_RESULT_VARIABLE}, JSON.stringify(${result}));`;

/** A runner whose result's `text` is the JSON of `value`. */
const echoes = (value: string): string => writes(`{ text: JSON.stringify(${value}) }`);

test('the arguments reach the runner through a file, and never on its command line', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(
    t,
    echoes(
      '{ argv: process.argv.slice(2), args: fs.readFileSync(env.FLAKEDX_TOOL_ARGS, "utf8"), ' +
        'name: env.FLAKEDX_TOOL_NAME, cwd: process.cwd() }',
    ),
  );
  const args = { query: 'a b "c" \\d\n\ne — fée ☕', nested: { list: [1, true, null] }, empty: '' };

  const result = await proxiedTool(tool(), depsFor(sandbox, services)).invoke(args);

  assert.equal(result.isError, false);
  const seen = JSON.parse(result.text) as { argv: string[]; args: string; name: string; cwd: string };
  assert.deepEqual(seen.argv, []);
  assert.deepEqual(JSON.parse(seen.args), args);
  assert.equal(seen.name, 'lookup_code');
  assert.equal(path.resolve(seen.cwd), path.resolve(sandbox));
});

test('the result text is the runner’s own, verbatim, past the stdout cap and outside the platform code page', async (t) => {
  const services = realTimeServices();
  const text = `${'x'.repeat(17_000)} ☕ — fée Δ 日本語`;
  const sandbox = makeSandbox(t, writes(`{ text: ${JSON.stringify(text)} }`));

  const result = await proxiedTool(tool(), depsFor(sandbox, services)).invoke({});

  assert.deepEqual(result, { text, isError: false });
});

test('an error result is an error Observation carrying the tool’s own words', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t, writes('{ text: "code point not found", isError: true }'));

  const result = await proxiedTool(tool(), depsFor(sandbox, services)).invoke({ query: 'nope' });

  assert.deepEqual(result, { text: 'code point not found', isError: true });
});

test('a nonzero exit is an error Observation in the named command’s format', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t, 'console.log("half way"); console.error("boom"); process.exit(3);');

  const result = await proxiedTool(tool(), depsFor(sandbox, services)).invoke({});

  assert.equal(result.isError, true);
  assert.equal(result.text, 'exit code 3\n--- stdout ---\nhalf way\n--- stderr ---\nboom');
});

test('a timeout kills the runner and is an error Observation', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t, 'setTimeout(() => {}, 60_000);');

  const result = await proxiedTool(tool(300), depsFor(sandbox, services)).invoke({});

  assert.equal(result.isError, true);
  assert.match(result.text, /^timed out after \d+ ms\n--- stdout ---\n\n--- stderr ---\n$/);
});

test('an exit 0 that wrote no result is an error Observation saying so, beside what it printed', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t, 'console.log("I did things, trust me");');

  const result = await proxiedTool(tool(), depsFor(sandbox, services)).invoke({});

  assert.equal(result.isError, true);
  assert.equal(
    result.text,
    'the runner for tool "lookup_code" ended without writing a result to its result file\n' +
      'exit code 0\n--- stdout ---\nI did things, trust me\n--- stderr ---\n',
  );
});

test('an exit 0 whose result FlakeDx cannot read is the same error', async (t) => {
  const services = realTimeServices();
  const bodies = [
    '"{not json"',
    '["a list"]',
    '{ text: 7 }',
    '{ text: "ok", isError: "yes" }',
    '"a bare string"',
  ];
  for (const body of bodies) {
    const sandbox = makeSandbox(t, writes(body));
    const result = await proxiedTool(tool(), depsFor(sandbox, services)).invoke({});
    assert.equal(result.isError, true, body);
    assert.match(result.text, /ended without writing a result to its result file/, body);
  }
});

test('every invocation draws a fresh child seed, from a stream reproducible from the Sample’s', async (t) => {
  const sandbox = makeSandbox(t, writes('{ text: env.FLAKEDX_SEED }'));
  const first = proxiedTool(tool(), depsFor(sandbox, realTimeServices(11)));
  const again = proxiedTool(tool(), depsFor(sandbox, realTimeServices(11)));

  const seeds = [await first.invoke({}), await first.invoke({}), await again.invoke({}), await again.invoke({})];
  const texts = seeds.map((one) => one.text);

  assert.notEqual(texts[0], texts[1]);
  // The same Sample's stream: the same seeds, in the same order.
  assert.equal(texts[0], texts[2]);
  assert.equal(texts[1], texts[3]);
});

test('the declared variables cross to the runner, and nothing else does', async (t) => {
  const previous = process.env['FDX_PROXIED_TEST_TOKEN'];
  process.env['FDX_PROXIED_TEST_TOKEN'] = 's3cr3t-token';
  process.env['FDX_PROXIED_OTHER'] = 'stays-home';
  t.after(() => {
    if (previous === undefined) delete process.env['FDX_PROXIED_TEST_TOKEN'];
    else process.env['FDX_PROXIED_TEST_TOKEN'] = previous;
    delete process.env['FDX_PROXIED_OTHER'];
  });
  const services = realTimeServices();
  const sandbox = makeSandbox(
    t,
    echoes('{ token: env.FDX_PROXIED_TEST_TOKEN ?? null, other: env.FDX_PROXIED_OTHER ?? null }'),
  );

  const result = await proxiedTool(tool(), { ...depsFor(sandbox, services), envNames: ['FDX_PROXIED_TEST_TOKEN'] }).invoke({});

  assert.deepEqual(JSON.parse(result.text), { token: 's3cr3t-token', other: null });
});

test('nothing is left behind: no file in the sandbox, no call directory under the short root', async (t) => {
  const services = realTimeServices();
  const sandbox = makeSandbox(t, writes('{ text: "done" }'));
  const callRoot = path.join(os.tmpdir(), 'fdx', 'tool');
  const before = fs.existsSync(callRoot) ? fs.readdirSync(callRoot).length : 0;

  await proxiedTool(tool(), depsFor(sandbox, services)).invoke({ a: 1 });
  await proxiedTool(tool(), depsFor(sandbox, services)).invoke({ a: 2 });

  assert.deepEqual(fs.readdirSync(sandbox), ['runner.mjs']);
  assert.equal(fs.existsSync(callRoot) ? fs.readdirSync(callRoot).length : 0, before);
});

/** A Task directory naming an external Agent with the given runner argv, loaded as a Task is. */
async function externalTask(t: T, runnerArgv: string[]): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-proxied-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'proxied-test',
      title: 'Proxied test',
      instruction: 'Do the thing.',
      workspace: './workspace',
      maxSteps: 4,
      workspaceTools: [],
      commands: [],
      verifier: { argv: ['node', '-e', 'process.exit(0)'], timeoutMs: 1000 },
      drawSeed: 1,
      agent: {
        kind: 'external',
        argv: ['node', 'agent.mjs'],
        profile: 'fixture',
        timeoutMs: 1000,
        toolRunner: { argv: runnerArgv, timeoutMs: 5000 },
        tools: [
          { name: 'lookup_code', original: 'LookupCode', mode: 'proxied', description: 'Look a code up', timeoutMs: 900 },
          { name: 'read_notes', mode: 'observed' },
        ],
      },
    }),
  );
  return dir;
}

test('createTools builds one runnable tool per proxied tool of the manifest, and none for an observed one', async (t) => {
  const time = createVirtualTime();
  const services: Services = { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
  const task = await loadTask(await externalTask(t, ['node', 'runner.mjs']), services);

  const tools = await createTools({ task, sandbox: path.join(task.dir, 'workspace'), services, clockOffsetMs: 0 });

  assert.deepEqual(
    tools.map((one) => one.declaration),
    [{ name: 'lookup_code', description: 'Look a code up', parameters: { type: 'object' } }],
  );
  assert.equal(tools[0]?.retryable, false);
});

test('a runner that cannot start is a configuration error before the Sample spends anything', async (t) => {
  const time = createVirtualTime();
  const services: Services = { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
  const task = await loadTask(await externalTask(t, ['no-such-runner-program']), services);

  await assert.rejects(
    createTools({ task, sandbox: path.join(task.dir, 'workspace'), services, clockOffsetMs: 0 }),
    (error: unknown) => {
      assert.ok(error instanceof ConfigurationError);
      assert.match(error.message, /the tool runner "agent\.toolRunner"/);
      return true;
    },
  );
});

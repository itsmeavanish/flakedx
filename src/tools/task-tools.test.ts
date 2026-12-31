import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { loadTask, type LoadedTask, type TaskManifest } from '../task/index.ts';
import { createTools, type Tool, type ToolResult } from './index.ts';

type T = import('node:test').TestContext;

/** Services that wait for real children when a task tool calls `ctx.run`. */
function services(seed: number): Services {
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

function manifest(): TaskManifest {
  return {
    schemaVersion: 1,
    id: 'task-tool-test',
    title: 'Task tool test',
    instruction: 'Do the thing.',
    workspace: './workspace',
    ignore: [],
    maxSteps: 6,
    workspaceTools: [],
    commands: [],
    taskTools: './tools',
    verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 1000 },
    drawSeed: 2026,
    volatileFields: [],
    expected: null,
    policy: null,
    agent: null,
  };
}

/**
 * A task directory whose `tools/` holds the given `.mts` files, plus any other
 * files verbatim. Everything is removed after the test.
 */
function makeTaskDir(t: T, files: Record<string, string>): { dir: string; sandbox: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-task-'));
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-task-sb-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(sandbox, { recursive: true, force: true });
  });
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, ...name.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return { dir, sandbox };
}

/** The tools of a task dir keyed by name, plus the Sample rng they were built from. */
async function makeTools(
  t: T,
  files: Record<string, string>,
  seed = 42,
): Promise<{ byName: Map<string, Tool>; rng: ReturnType<typeof createRng> }> {
  const { dir, sandbox } = makeTaskDir(t, files);
  const rng = createRng(seed);
  const theServices = { ...services(seed), rng };
  const tools = await createTools({ task: { dir, manifest: manifest(), contentHash: 'h' }, sandbox, services: theServices, clockOffsetMs: 0 });
  return { byName: new Map(tools.map((tool) => [tool.declaration.name, tool])), rng };
}

test('a task tool is loaded from its .mts file, with the declaration the file exports', async (t) => {
  const { byName } = await makeTools(t, {
    'tools/dice.mts': [
      'export default {',
      "  name: 'roll_die',",
      "  description: 'Roll a die.',",
      "  kind: 'opaque',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async (_args, ctx) => ({ text: `draw ${ctx.rng.next()}` }),',
      '};',
    ].join('\n'),
  });

  const tool = byName.get('roll_die');
  assert.ok(tool);
  assert.equal(tool.declaration.description, 'Roll a die.');
  assert.deepEqual(tool.declaration.parameters, { type: 'object', properties: {}, additionalProperties: false });
  assert.equal(tool.retryable, false);
});

test('a task tool receives an rng forked under its own name, and re-rolls per invocation', async (t) => {
  const { byName, rng } = await makeTools(t, {
    'tools/dice.mts': [
      'export default {',
      "  name: 'roll_die',",
      "  description: 'Roll a die.',",
      "  kind: 'opaque',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async (_args, ctx) => ({ text: `draw ${ctx.rng.next()}` }),',
      '};',
    ].join('\n'),
  });

  // The expected draws are derived independently: the Sample rng forked under
  // the tool's own name.
  const forked = createRng(42).fork('roll_die');
  const first = await byName.get('roll_die')!.invoke({});
  const second = await byName.get('roll_die')!.invoke({});

  assert.equal(first.text, `draw ${forked.next()}`);
  assert.equal(second.text, `draw ${forked.next()}`);
  // Drawing through the tool leaves the Sample's own stream untouched.
  assert.equal(rng.next(), createRng(42).next());
});

test('a task tool sees the sandbox, the injected clock and ctx.run', async (t) => {
  const { dir, sandbox } = makeTaskDir(t, {
    'tools/maker.mts': [
      'export default {',
      "  name: 'make_mark',",
      "  description: 'Make a mark through a child process.',",
      "  kind: 'opaque',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async (_args, ctx) => {',
      '    const before = ctx.clock.now();',
      "    const result = await ctx.run([process.execPath, '-e', \"require('fs').writeFileSync('made.txt', 'made')\"], { timeoutMs: 5000 });",
      '    return { text: `sandbox=${ctx.sandboxPath} clock=${before} exit=${result.exitCode}` };',
      '  },',
      '};',
    ].join('\n'),
  });

  const tools = await createTools({
    task: { dir, manifest: manifest(), contentHash: 'h' },
    sandbox,
    services: services(1),
    clockOffsetMs: 0,
  });
  const result = await tools[0].invoke({});

  assert.equal(result.isError, false);
  assert.match(result.text, /sandbox=.*fdx-task-sb-.* clock=0 exit=0/);
  assert.equal(fs.readFileSync(path.join(sandbox, 'made.txt'), 'utf8'), 'made');
});

test("a task tool's errors become error Observations, never crashes", async (t) => {
  const { byName } = await makeTools(t, {
    'tools/boom.mts': [
      'export default {',
      "  name: 'boom',",
      "  description: 'Always fails.',",
      "  kind: 'opaque',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async () => { throw new Error("kapow"); },',
      '};',
    ].join('\n'),
  });

  const result = await byName.get('boom')!.invoke({});
  assert.equal(result.isError, true);
  assert.match(result.text, /task tool "boom" failed: kapow/);
});

test('a task tool that returns an invalid result becomes an error Observation', async (t) => {
  const { byName } = await makeTools(t, {
    'tools/garbage.mts': [
      'export default {',
      "  name: 'garbage',",
      "  description: 'Returns nonsense.',",
      "  kind: 'opaque',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async () => 42,',
      '};',
    ].join('\n'),
  });

  const result = await byName.get('garbage')!.invoke({});
  assert.equal(result.isError, true);
  assert.match(result.text, /task tool "garbage" returned an invalid result/);
});

test('only .mts files load, in file-name order', async (t) => {
  const { byName } = await makeTools(t, {
    'tools/notes.txt': 'not a tool',
    'tools/zzz.mts': toolFile('zeta'),
    'tools/aaa.mts': toolFile('alpha'),
  });

  assert.deepEqual([...byName.keys()].sort(), ['alpha', 'zeta']);
});

/** A minimal task tool definition exporting the given name. */
function toolFile(name: string): string {
  return [
    'export default {',
    `  name: '${name}',`,
    `  description: 'Tool ${name}.',`,
    "  kind: 'opaque',",
    '  parameters: { type: "object", properties: {}, additionalProperties: false },',
    '  invoke: async () => ({ text: "ok" }),',
    '};',
  ].join('\n');
}

test('a definition that does not match the contract is refused, naming the file and the field', async (t) => {
  const cases: Record<string, string> = {
    'tools/bad_name.mts': toolFile('NotOk'),
    'tools/no_invoke.mts': [
      'export default {',
      "  name: 'no_invoke',",
      "  description: 'No invoke.',",
      "  kind: 'opaque',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '};',
    ].join('\n'),
    'tools/bad_kind.mts': [
      'export default {',
      "  name: 'bad_kind',",
      "  description: 'Wrong kind.',",
      "  kind: 'transparent',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async () => ({ text: "ok" }),',
      '};',
    ].join('\n'),
    'tools/broken.mts': 'export default {',
    'tools/not_object.mts': 'export default 42;',
    'tools/unknown_field.mts': [
      'export default {',
      "  name: 'unknown_field',",
      "  description: 'Has junk.',",
      "  kind: 'opaque',",
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async () => ({ text: "ok" }),',
      '  surprise: true,',
      '};',
    ].join('\n'),
  };

  for (const [file, content] of Object.entries(cases)) {
    const { dir, sandbox } = makeTaskDir(t, { [file]: content });
    await assert.rejects(
      createTools({
        task: { dir, manifest: manifest(), contentHash: 'h' },
        sandbox,
        services: services(1),
        clockOffsetMs: 0,
      }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, new RegExp(file.split('/').pop()!.replace(/\.mts$/, '')), file);
        return true;
      },
      file,
    );
  }
});

test('a task tool may mark itself retryable', async (t) => {
  const { byName } = await makeTools(t, {
    'tools/retry.mts': [
      'export default {',
      "  name: 'retry_me',",
      "  description: 'Try again.',",
      "  kind: 'opaque',",
      '  retryable: true,',
      '  parameters: { type: "object", properties: {}, additionalProperties: false },',
      '  invoke: async () => ({ text: "ok" }),',
      '};',
    ].join('\n'),
  });

  assert.equal(byName.get('retry_me')!.retryable, true);
});

// ---- the committed volatile-steering Task's opaque tool ----------------------

/** What the registry reports when its primary answers: the current release. */
const CURRENT = '{"registry":"packages.internal","package":"acme-runtime","recommended":"4.21.0"}';

/** What a stale replica reports: the previous release, and nothing that says so. */
const STALE = '{"registry":"packages.internal","package":"acme-runtime","recommended":"4.19.2"}';

/** The committed volatile-steering seeded Task (spec section K), loaded as a Diagnosis loads it. */
async function volatileSteeringTask(): Promise<LoadedTask> {
  const time = createVirtualTime();
  return loadTask(fileURLToPath(new URL('../../tasks/volatile-steering-a', import.meta.url)), {
    clock: time.clock,
    rng: createRng(1),
    sleeper: time.sleeper,
  });
}

/**
 * What the Task's registry tool answers on one draw seed, asked the way a
 * Sample asks it: a fresh sandbox's tools, from the Sample's own stream.
 */
async function answerOn(task: LoadedTask, sandbox: string, drawSeed: number): Promise<ToolResult> {
  const time = createVirtualTime();
  const tools = await createTools({
    task,
    sandbox,
    services: { clock: time.clock, rng: createRng(drawSeed), sleeper: time.sleeper },
    clockOffsetMs: 0,
  });
  const tool = tools.find((one) => one.declaration.name === 'lookup_runtime');
  assert.ok(tool, 'the Task declares the registry tool');
  return tool.invoke({});
}

test('the volatile-steering Task’s registry tool answers one question with two contents, stale on three draw seeds in ten, and touches nothing', async (t) => {
  const task = await volatileSteeringTask();
  assert.equal(task.manifest.taskTools, 'tools');
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-volatile-sb-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sandbox, 'keep.txt'), 'as the template left it');

  const time = createVirtualTime();
  const tools = await createTools({
    task,
    sandbox,
    services: { clock: time.clock, rng: createRng(1), sleeper: time.sleeper },
    clockOffsetMs: 0,
  });
  // The one opaque tool, declared to the Model with no arguments: a question
  // with nothing to get wrong, and nothing a re-roll could vary but its answer.
  assert.deepEqual(
    tools.map((one) => one.declaration.name),
    ['write_file', 'lookup_runtime'],
  );
  const declared = tools[1]!.declaration;
  assert.equal(declared.name, 'lookup_runtime');
  assert.deepEqual(declared.parameters, { type: 'object', properties: {}, additionalProperties: false });
  assert.equal(tools[1]!.retryable, false);

  // Pinned by the tool's own forked rng (`ctx.rng.int(10) < 3` is a stale
  // answer): draw seeds 1 and 2 reach the primary, 3 and 5 a stale replica.
  const current = await answerOn(task, sandbox, 1);
  const stale = await answerOn(task, sandbox, 3);
  assert.equal(current.text, CURRENT);
  assert.equal(stale.text, STALE);

  // Both are successes. The replica answers; it does not fail. What differs is
  // the content, and only in the one field the Task needs.
  assert.equal(current.isError, false);
  assert.equal(stale.isError, false);
  const currentAnswer = JSON.parse(current.text) as Record<string, unknown>;
  const staleAnswer = JSON.parse(stale.text) as Record<string, unknown>;
  assert.equal(currentAnswer['recommended'], '4.21.0');
  assert.equal(staleAnswer['recommended'], '4.19.2');
  const withoutTheVersion = (answer: Record<string, unknown>): Record<string, unknown> => {
    const rest = { ...answer };
    delete rest['recommended'];
    return rest;
  };
  assert.deepEqual(withoutTheVersion(staleAnswer), withoutTheVersion(currentAnswer));

  // The answer follows the draw seed: the same seed, asked again, is the same.
  assert.equal((await answerOn(task, sandbox, 2)).text, CURRENT);
  assert.equal((await answerOn(task, sandbox, 3)).text, STALE);
  assert.equal((await answerOn(task, sandbox, 5)).text, STALE);

  // Over 300 consecutive draw seeds exactly two answers exist, and about three
  // in ten are the stale one. A true rate of 30% lands inside 20% to 40% far
  // more often than 19 times in 20, so the band says "about" and cannot flake.
  const seen = new Set<string>();
  let staleSeeds = 0;
  for (let drawSeed = 1; drawSeed <= 300; drawSeed += 1) {
    const answer = await answerOn(task, sandbox, drawSeed);
    seen.add(answer.text);
    if (answer.text === STALE) staleSeeds += 1;
  }
  assert.deepEqual([...seen].sort(), [CURRENT, STALE].sort());
  assert.ok(staleSeeds >= 60 && staleSeeds <= 120, `stale on ${staleSeeds} of 300 draw seeds`);

  // The tool reads the registry and the workspace not at all: every sandbox it
  // answered in is exactly as it was.
  assert.deepEqual(fs.readdirSync(sandbox), ['keep.txt']);
  assert.equal(fs.readFileSync(path.join(sandbox, 'keep.txt'), 'utf8'), 'as the template left it');
});

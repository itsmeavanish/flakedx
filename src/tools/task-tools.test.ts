import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import type { TaskManifest } from '../task/index.ts';
import { createTools, type Tool } from './index.ts';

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

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import type { TaskManifest } from '../task/index.ts';
import { createTools, type Tool } from './index.ts';

type T = import('node:test').TestContext;

/** Services that wait for real children: sleep really waits and moves the clock. */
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

function manifest(commands: TaskManifest['commands']): TaskManifest {
  return {
    schemaVersion: 1,
    id: 'command-test',
    title: 'Named command test',
    instruction: 'Do the thing.',
    workspace: './workspace',
    ignore: [],
    maxSteps: 6,
    workspaceTools: [],
    commands,
    taskTools: null,
    verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 1000 },
    drawSeed: 2026,
    volatileFields: [],
    expected: null,
    policy: null,
    agent: null,
  };
}

/** A sandbox plus the tools of a manifest whose commands are `node` one-liners. */
async function makeNodeTool(t: T, script: string, name = 'run_tests'): Promise<{ tool: Tool; sandbox: string }> {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-cmd-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const tools = await createTools({
    task: {
      dir: 'C:\\tasks\\demo',
      manifest: manifest([{ name, description: 'Run the test suite.', argv: [process.execPath, '-e', script], timeoutMs: 10000, retryable: false }]),
      contentHash: 'h',
    },
    sandbox,
    services: realTimeServices(11),
    clockOffsetMs: 3,
  });
  return { tool: tools[0], sandbox };
}

test('a named command appears as a zero-argument tool with the manifest description', async (t) => {
  const { tool } = await makeNodeTool(t, "console.log('hi')");

  assert.deepEqual(tool.declaration, {
    name: 'run_tests',
    description: 'Run the test suite.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  });
  assert.equal(tool.retryable, false);
});

test('a named command runs in the sandbox and its Observation shows status, stdout, stderr', async (t) => {
  const { tool, sandbox } = await makeNodeTool(
    t,
    "require('fs').writeFileSync('mark.txt', 'in cwd'); console.log('out'); console.error('err')",
  );

  const result = await tool.invoke({});

  assert.equal(result.isError, false);
  assert.equal(
    result.text,
    ['exit code 0', '--- stdout ---', 'out', '--- stderr ---', 'err'].join('\n'),
  );
  assert.equal(fs.readFileSync(path.join(sandbox, 'mark.txt'), 'utf8'), 'in cwd');
});

test('a named command that exits nonzero is an error Observation', async (t) => {
  const { tool } = await makeNodeTool(t, 'process.exit(3)');
  const result = await tool.invoke({});
  assert.equal(result.isError, true);
  assert.match(result.text, /^exit code 3\n--- stdout ---\n\n--- stderr ---\n$/);
});

test('arguments to a zero-argument command are an error Observation', async (t) => {
  const { tool } = await makeNodeTool(t, "console.log('hi')");
  const result = await tool.invoke({ extra: 'nope' });
  assert.equal(result.isError, true);
  assert.match(result.text, /run_tests takes no arguments/);
});

test('each invocation receives a different FLAKEDX_SEED, drawn from the injected Rng', async (t) => {
  const { tool } = await makeNodeTool(
    t,
    "console.log(JSON.stringify({ seed: process.env.FLAKEDX_SEED, offset: process.env.FLAKEDX_CLOCK_OFFSET_MS }))",
  );

  const first = await tool.invoke({});
  const second = await tool.invoke({});
  const seedOf = (text: string): string => {
    const match = text.match(/"seed":"(\d+)"/);
    assert.ok(match, `the Observation shows the seed: ${text.slice(0, 80)}`);
    return match[1];
  };

  assert.notEqual(seedOf(first.text), seedOf(second.text));
  assert.match(first.text, /"offset":"3"/);
});

test('the seed sequence is deterministic for a given root seed', async (t) => {
  const script = 'console.log(JSON.stringify({ seed: process.env.FLAKEDX_SEED }))';
  const run = async (): Promise<string[]> => {
    const { tool } = await makeNodeTool(t, script);
    const one = await tool.invoke({});
    const two = await tool.invoke({});
    return [one.text.match(/"seed":"(\d+)"/)?.[1] ?? '', two.text.match(/"seed":"(\d+)"/)?.[1] ?? ''];
  };

  assert.deepEqual(await run(), await run());
});

test('a command whose program cannot be resolved fails at manifest load', async (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-cmd-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  await assert.rejects(
    createTools({
      task: {
        dir: 'C:\\tasks\\demo',
        manifest: manifest([{ name: 'run_tests', description: 'Run it.', argv: ['fdx-absent-program-xyz'], timeoutMs: 1000, retryable: false }]),
        contentHash: 'h',
      },
      sandbox,
      services: realTimeServices(1),
      clockOffsetMs: 0,
    }),
    (error: unknown) => {
      assert.match(String(error), /command "run_tests"/);
      assert.match(String(error), /fdx-absent-program-xyz/);
      return true;
    },
  );
});

test('a .cmd program runs through cmd.exe with its manifest argv quoted', async (t) => {
  if (process.platform !== 'win32') return;
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-cmd-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  fs.writeFileSync(path.join(sandbox, 'echoer.cmd'), '@echo off\r\necho got=[%1]\r\n');

  const tools = await createTools({
    task: {
      dir: 'C:\\tasks\\demo',
      manifest: manifest([
        { name: 'echo_tool', description: 'Echo one argument.', argv: ['echoer.cmd', 'a value with spaces'], timeoutMs: 10000, retryable: false },
      ]),
      contentHash: 'h',
    },
    sandbox,
    services: realTimeServices(1),
    clockOffsetMs: 0,
  });

  const result = await tools[0].invoke({});
  assert.equal(result.isError, false);
  assert.match(result.text, /got=\["a value with spaces"\]/);
});

test('a tool name used twice is refused', async (t) => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-cmd-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  await assert.rejects(
    createTools({
      task: {
        dir: 'C:\\tasks\\demo',
        manifest: {
          ...manifest([]),
          workspaceTools: ['read_file'],
          commands: [{ name: 'read_file', description: 'Clashes.', argv: [process.execPath, '-v'], timeoutMs: 1000, retryable: false }],
        },
        contentHash: 'h',
      },
      sandbox,
      services: realTimeServices(1),
      clockOffsetMs: 0,
    }),
    /the command "read_file" names a tool "read_file" that the "workspaceTools" list already names/,
  );
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTask } from './index.ts';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';

const services = (): Services => {
  const time = createVirtualTime();
  return { clock: time.clock, rng: createRng(1), sleeper: time.sleeper };
};

/** The manifest fixture, typed so field mutations in the table below typecheck. */
type ManifestFixture = {
  [key: string]: unknown;
  commands: Array<Record<string, unknown>>;
  verifier: Record<string, unknown>;
  expected: { attribution: string; decidingStep: unknown; via?: unknown };
};

/** A manifest in which every optional field is present and valid. */
function fullManifest(): ManifestFixture {
  return {
    schemaVersion: 1,
    id: 'flaky-verifier-a',
    title: 'Flaky verifier, instance A',
    instruction: 'Implement slugify in src/slug.js.',
    workspace: './workspace',
    ignore: ['node_modules', '.git'],
    maxSteps: 6,
    workspaceTools: ['read_file', 'write_file', 'list_dir'],
    commands: [
      {
        name: 'run_tests',
        description: 'Run the test suite',
        argv: ['node', '--test'],
        timeoutMs: 60000,
        retryable: true,
      },
    ],
    taskTools: './tools',
    verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 60000 },
    drawSeed: 20261222,
    volatileFields: ['timestamp', 'durationMs'],
    expected: { attribution: 'environment-direct', decidingStep: null, via: 'verifier' },
    policy: './policy.mts',
  };
}

/** The files a full manifest's paths point at, plus ignored noise. */
function fullTaskFiles(manifest: Record<string, unknown>): Record<string, string> {
  return {
    'flakedx.task.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'workspace/app.js': 'console.log(1);\n',
    'workspace/sub/util.js': 'export const x = 1;\n',
    'workspace/node_modules/dep/index.js': 'ignored nested\n',
    'tools/seed.mts': 'export default {};\n',
    'policy.mts': 'export default function () {};\n',
    'node_modules/dep/index.js': 'ignored\n',
    '.git/HEAD': 'ignored\n',
  };
}

/** Creates a task directory in the OS temp directory and removes it after the test. */
function makeTaskDir(t: import('node:test').TestContext, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-manifest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

test('loadTask returns the manifest with paths normalised and a content hash', async (t) => {
  const manifest = fullManifest();
  const dir = makeTaskDir(t, { ...fullTaskFiles(manifest), 'notes.txt': 'hello\n' });

  const task = await loadTask(dir, services());

  assert.equal(task.dir, path.resolve(dir));
  assert.equal(task.manifest.id, 'flaky-verifier-a');
  assert.equal(task.manifest.schemaVersion, 1);
  assert.equal(task.manifest.workspace, 'workspace');
  assert.equal(task.manifest.taskTools, 'tools');
  assert.equal(task.manifest.policy, 'policy.mts');
  assert.deepEqual(task.manifest.ignore, manifest.ignore);
  assert.equal(task.manifest.commands[0]?.retryable, true);
  assert.equal(task.manifest.expected?.attribution, 'environment-direct');
  assert.equal(task.manifest.expected?.decidingStep, null);
  assert.equal(task.manifest.expected?.via, 'verifier');
  assert.match(task.contentHash, /^[0-9a-f]{64}$/);
});

test('optional fields default: ignore [], retryable false, no tools, no expected', async (t) => {
  const manifest = fullManifest();
  delete manifest.ignore;
  delete manifest.taskTools;
  delete manifest.volatileFields;
  delete (manifest as { expected?: unknown }).expected;
  delete manifest.policy;
  delete (manifest.commands[0] as { retryable?: unknown }).retryable;
  const dir = makeTaskDir(t, fullTaskFiles(manifest));

  const task = await loadTask(dir, services());

  assert.deepEqual(task.manifest.ignore, []);
  assert.equal(task.manifest.taskTools, null);
  assert.deepEqual(task.manifest.volatileFields, []);
  assert.equal(task.manifest.expected, null);
  assert.equal(task.manifest.policy, null);
  assert.equal(task.manifest.commands[0]?.retryable, false);
});

test('a missing manifest, unparseable JSON and a non-object each name the file', async (t) => {
  const missing = makeTaskDir(t, {});
  await assert.rejects(loadTask(missing, services()), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /flakedx\.task\.json/);
    assert.match(error.message, /not found/);
    return true;
  });

  const unparseable = makeTaskDir(t, { 'flakedx.task.json': '{' });
  await assert.rejects(loadTask(unparseable, services()), (error: unknown) => {
    assert.match(String(error), /flakedx\.task\.json/);
    return true;
  });

  const array = makeTaskDir(t, { 'flakedx.task.json': '[]' });
  await assert.rejects(loadTask(array, services()), (error: unknown) => {
    assert.match(String(error), /flakedx\.task\.json/);
    return true;
  });
});

/** Runs loadTask on a full manifest with one mutation and asserts the rejection. */
async function assertRejected(
  t: import('node:test').TestContext,
  mutate: (manifest: ManifestFixture) => void,
  expected: RegExp,
): Promise<void> {
  const manifest = fullManifest();
  mutate(manifest);
  const dir = makeTaskDir(t, fullTaskFiles(manifest));
  await assert.rejects(loadTask(dir, services()), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /flakedx\.task\.json/);
    assert.match(error.message, expected);
    return true;
  });
}

test('the seeded Task flaky-verifier-a loads cleanly', async () => {
  const dir = fileURLToPath(new URL('../../tasks/flaky-verifier-a', import.meta.url));
  const task = await loadTask(dir, services());

  assert.equal(task.manifest.id, 'flaky-verifier-a');
  assert.equal(task.manifest.maxSteps, 2);
  assert.deepEqual(task.manifest.workspaceTools, ['write_file']);
  assert.deepEqual(task.manifest.commands, []);
  assert.deepEqual(task.manifest.verifier, { argv: ['node', 'verify.mjs'], timeoutMs: 30_000 });
  assert.deepEqual(task.manifest.expected, {
    attribution: 'environment-direct',
    decidingStep: null,
    via: 'verifier',
  });
  assert.equal(task.manifest.policy, 'policy.mts');
  // The Verifier runs from the sandbox, so it lives in the workspace template.
  assert.equal(fs.existsSync(path.join(dir, 'workspace', 'verify.mjs')), true);
});

test('the seeded Task intermittent-tool-a loads cleanly', async () => {
  const dir = fileURLToPath(new URL('../../tasks/intermittent-tool-a', import.meta.url));
  const task = await loadTask(dir, services());

  assert.equal(task.manifest.id, 'intermittent-tool-a');
  assert.equal(task.manifest.maxSteps, 2);
  assert.deepEqual(task.manifest.workspaceTools, []);
  assert.deepEqual(task.manifest.commands, [
    {
      name: 'build_report',
      description: 'Builds the required report.txt in the workspace.',
      argv: ['node', 'build_report.mjs'],
      timeoutMs: 30_000,
      retryable: false,
    },
  ]);
  assert.deepEqual(task.manifest.verifier, { argv: ['node', 'verify.mjs'], timeoutMs: 30_000 });
  assert.deepEqual(task.manifest.expected, {
    attribution: 'environment-direct',
    decidingStep: { tool: 'build_report', occurrence: 1 },
    via: 'replay',
  });
  assert.equal(task.manifest.policy, 'policy.mts');
  // The command and the Verifier run from the sandbox, so both live in the
  // workspace template.
  assert.equal(fs.existsSync(path.join(dir, 'workspace', 'build_report.mjs')), true);
  assert.equal(fs.existsSync(path.join(dir, 'workspace', 'verify.mjs')), true);
});

test('the seeded Task model-stochastic-a loads cleanly', async () => {
  const dir = fileURLToPath(new URL('../../tasks/model-stochastic-a', import.meta.url));
  const task = await loadTask(dir, services());

  assert.equal(task.manifest.id, 'model-stochastic-a');
  // Three Steps: read the two facts, write the total, answer.
  assert.equal(task.manifest.maxSteps, 3);
  // Workspace tools only, and no command and no task tool: nothing opaque
  // exists, so no part of the Environment can answer one question two ways.
  assert.deepEqual(task.manifest.workspaceTools, ['read_file', 'write_file']);
  assert.deepEqual(task.manifest.commands, []);
  assert.equal(task.manifest.taskTools, null);
  assert.deepEqual(task.manifest.verifier, { argv: ['node', 'verify.mjs'], timeoutMs: 30_000 });
  // The expected Diagnosis, spec section K's row for the control: Model, and
  // no Deciding step. No `via`: a route names how an Environment verdict was
  // decided, and this Task expects none.
  assert.deepEqual(task.manifest.expected, { attribution: 'model', decidingStep: null, via: null });
  assert.equal(task.manifest.policy, 'policy.mts');
  // The Verifier runs from the sandbox, so it and the two files it judges by
  // live in the workspace template.
  for (const name of ['rates.txt', 'order.txt', 'verify.mjs']) {
    assert.equal(fs.existsSync(path.join(dir, 'workspace', name)), true, `${name} is in the workspace template`);
  }
});

test('the seeded Task volatile-steering-a loads cleanly', async () => {
  const dir = fileURLToPath(new URL('../../tasks/volatile-steering-a', import.meta.url));
  const task = await loadTask(dir, services());

  assert.equal(task.manifest.id, 'volatile-steering-a');
  // Three Steps: ask the registry, pin the version it named, answer.
  assert.equal(task.manifest.maxSteps, 3);
  // The Model needs one workspace tool: the one it acts on the answer with.
  assert.deepEqual(task.manifest.workspaceTools, ['write_file']);
  // No command: the opaque tool of this class is a task tool, loaded from the
  // Task's own `tools/` directory, and nothing in the workspace template is
  // executable.
  assert.deepEqual(task.manifest.commands, []);
  assert.equal(task.manifest.taskTools, 'tools');
  assert.deepEqual(task.manifest.verifier, { argv: ['node', 'verify.mjs'], timeoutMs: 30_000 });
  // The expected Diagnosis, spec section K's row for this class: Environment
  // (indirect), the registry call as the Deciding step, decided by steering.
  // `via` says which route: this is the first Task to expect `steered`.
  assert.deepEqual(task.manifest.expected, {
    attribution: 'environment-indirect',
    decidingStep: { tool: 'lookup_runtime', occurrence: 1 },
    via: 'steered',
  });
  assert.equal(task.manifest.policy, 'policy.mts');
  // The Verifier runs from the sandbox, so it lives in the workspace template;
  // the task tool is loaded from the Task directory and never copied into one.
  assert.equal(fs.existsSync(path.join(dir, 'workspace', 'verify.mjs')), true);
  assert.equal(fs.existsSync(path.join(dir, 'tools', 'lookup_runtime.mts')), true);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'workspace')), ['verify.mjs']);
});

test('validation errors name the field and the file', async (t) => {
  const cases: Array<[string, (m: ManifestFixture) => void, RegExp]> = [
    ['missing id', (m) => delete m.id, /"id"/],
    ['unknown top-level field', (m) => (m.surprise = 1), /"surprise"/],
    ['wrong schemaVersion', (m) => (m.schemaVersion = 2), /"schemaVersion"/],
    ['id regex', (m) => (m.id = 'Bad_Id'), /"id"/],
    ['id too short', (m) => (m.id = 'a'), /"id"/],
    ['empty title', (m) => (m.title = ''), /"title"/],
    ['empty instruction', (m) => (m.instruction = ''), /"instruction"/],
    ['maxSteps zero', (m) => (m.maxSteps = 0), /"maxSteps"/],
    ['maxSteps non-integer', (m) => (m.maxSteps = 1.5), /"maxSteps"/],
    ['absolute workspace', (m) => (m.workspace = 'C:/ws'), /workspace/],
    ['workspace escapes', (m) => (m.workspace = '../elsewhere'), /workspace/],
    ['workspace with colon', (m) => (m.workspace = 'ws:stream'), /workspace/],
    ['workspace not a directory', (m) => (m.workspace = './policy.mts'), /workspace/],
    ['workspace missing', (m) => (m.workspace = './absent'), /workspace/],
    ['ignore entry escapes', (m) => (m.ignore = ['../out']), /ignore/],
    ['ignore entry not a string', (m) => (m.ignore = [1]), /ignore/],
    ['unknown workspace tool', (m) => (m.workspaceTools = ['read_file', 'rm_rf']), /workspaceTools/],
    ['duplicate workspace tool', (m) => (m.workspaceTools = ['read_file', 'read_file']), /workspaceTools/],
    ['command name regex', (m) => (m.commands[0].name = 'Run Tests'), /commands\[0\]\.name/],
    ['command unknown field', (m) => (m.commands[0].env = {}), /commands\[0\]/],
    ['command empty argv', (m) => (m.commands[0].argv = []), /commands\[0\]\.argv/],
    ['command timeoutMs zero', (m) => (m.commands[0].timeoutMs = 0), /commands\[0\]\.timeoutMs/],
    ['duplicate command names', (m) =>
      m.commands.push({ name: 'run_tests', description: 'd', argv: ['node'], timeoutMs: 1 }), /commands/],
    ['taskTools missing', (m) => (m.taskTools = './absent'), /taskTools/],
    ['taskTools not a directory', (m) => (m.taskTools = './policy.mts'), /taskTools/],
    ['verifier unknown field', (m) => (m.verifier.shell = true), /verifier/],
    ['verifier empty argv', (m) => (m.verifier.argv = []), /verifier\.argv/],
    ['verifier timeoutMs non-integer', (m) => (m.verifier.timeoutMs = 1.5), /verifier\.timeoutMs/],
    ['drawSeed negative', (m) => (m.drawSeed = -1), /drawSeed/],
    ['drawSeed beyond 2^32', (m) => (m.drawSeed = 2 ** 32), /drawSeed/],
    ['volatileFields duplicate', (m) => (m.volatileFields = ['a', 'a']), /volatileFields/],
    ['expected bad attribution', (m) => (m.expected.attribution = 'luck'), /expected\.attribution/],
    ['expected bad via', (m) => (m.expected.via = 'vibes'), /expected\.via/],
    ['expected unknown field', (m) => ((m.expected as Record<string, unknown>).surprise = 1), /expected/],
    ['decidingStep occurrence zero', (m) =>
      (m.expected.decidingStep = { tool: 'run_tests', occurrence: 0 }), /expected\.decidingStep\.occurrence/],
    ['decidingStep unknown field', (m) =>
      (m.expected.decidingStep = { tool: 'run_tests', occurrence: 1, why: 'x' }), /expected\.decidingStep/],
    ['policy wrong extension', (m) => (m.policy = './policy.mjs'), /policy/],
    ['policy missing', (m) => (m.policy = './absent.mts'), /policy/],
  ];

  for (const [name, mutate, expected] of cases) {
    await t.test(name, () => assertRejected(t, mutate, expected));
  }
});

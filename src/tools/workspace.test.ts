import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import type { TaskManifest } from '../task/index.ts';
import { createTools, type Tool } from './index.ts';

type T = import('node:test').TestContext;

/** Injected services: virtual time, deterministic randomness, no real waits. */
function services(): Services {
  const time = createVirtualTime();
  return { clock: time.clock, rng: createRng(1), sleeper: time.sleeper };
}

function manifest(overrides: Partial<TaskManifest> = {}): TaskManifest {
  return {
    schemaVersion: 1,
    id: 'workspace-test',
    title: 'Workspace tool test',
    instruction: 'Do the thing.',
    workspace: './workspace',
    ignore: [],
    maxSteps: 6,
    workspaceTools: ['read_file', 'write_file', 'list_dir', 'delete_file'],
    commands: [],
    taskTools: null,
    verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 1000 },
    drawSeed: 2026,
    volatileFields: [],
    expected: null,
    policy: null,
    agent: null,
    ...overrides,
  };
}

/** A loaded task shell: the manifest is the only part the tools read. */
function loadedTask(m: TaskManifest) {
  return { dir: 'C:\\tasks\\demo', manifest: m, contentHash: 'h' };
}

/** A sandbox and the tools named by the manifest, ready for use. */
async function makeTools(
  t: T,
  workspaceTools: TaskManifest['workspaceTools'] = ['read_file', 'write_file', 'list_dir', 'delete_file'],
): Promise<{ byName: Map<string, Tool>; sandbox: string }> {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-ws-'));
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
  const tools = await createTools({
    task: loadedTask(manifest({ workspaceTools })),
    sandbox,
    services: services(),
    clockOffsetMs: 0,
  });
  return { byName: new Map(tools.map((tool) => [tool.declaration.name, tool])), sandbox };
}

const invoke = (tool: Tool | undefined, args: Record<string, unknown>) => {
  assert.ok(tool, 'the tool exists');
  return tool.invoke(args);
};

test('write_file creates parent directories and reports the bytes written', async (t) => {
  const { byName } = await makeTools(t);

  const written = await invoke(byName.get('write_file'), { path: 'notes/deep/todo.md', content: 'buy milk\n' });
  assert.equal(written.isError, false);
  assert.equal(written.text, 'wrote 9 bytes to notes/deep/todo.md');
});

test('read_file returns the file content, and write_file overwrites', async (t) => {
  const { byName, sandbox } = await makeTools(t);

  await invoke(byName.get('write_file'), { path: 'a.txt', content: 'first' });
  await invoke(byName.get('write_file'), { path: 'a.txt', content: 'second' });
  const read = await invoke(byName.get('read_file'), { path: 'a.txt' });

  assert.equal(read.isError, false);
  assert.equal(read.text, 'second');
  assert.equal(fs.readFileSync(path.join(sandbox, 'a.txt'), 'utf8'), 'second');
});

test('read_file caps what the Model sees at 4000 characters', async (t) => {
  const { byName } = await makeTools(t);
  const content = `H${'x'.repeat(2999)}${'y'.repeat(5000)}T${'z'.repeat(999)}`;

  await invoke(byName.get('write_file'), { path: 'big.txt', content: `${content}\n` });
  const read = await invoke(byName.get('read_file'), { path: 'big.txt' });

  // The file is 9001 characters; the Observation keeps the first 3000 and the
  // last 1000, which is the trailing newline preceded by 999 z's.
  assert.equal(read.text, `H${'x'.repeat(2999)}\n[truncated 5001 characters]\n${'z'.repeat(999)}\n`);
});

test('list_dir lists one directory sorted, with directories suffixed "/"', async (t) => {
  const { byName, sandbox } = await makeTools(t);

  fs.mkdirSync(path.join(sandbox, 'src', 'inner'), { recursive: true });
  fs.writeFileSync(path.join(sandbox, 'readme.md'), 'r');
  fs.writeFileSync(path.join(sandbox, 'a.txt'), 'a');

  const root = await invoke(byName.get('list_dir'), { path: '.' });
  assert.equal(root.isError, false);
  assert.equal(root.text, ['a.txt', 'readme.md', 'src/'].join('\n'));

  const nested = await invoke(byName.get('list_dir'), { path: 'src' });
  assert.equal(nested.text, 'inner/');
});

test('list_dir of a missing directory or a file is an error Observation', async (t) => {
  const { byName } = await makeTools(t);
  await invoke(byName.get('write_file'), { path: 'a.txt', content: 'x' });

  const missing = await invoke(byName.get('list_dir'), { path: 'absent' });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /no such directory: "absent"/);

  const file = await invoke(byName.get('list_dir'), { path: 'a.txt' });
  assert.equal(file.isError, true);
  assert.match(file.text, /not a directory/);
});

test('delete_file deletes one file and confirms; the next read errors', async (t) => {
  const { byName, sandbox } = await makeTools(t);
  fs.mkdirSync(path.join(sandbox, 'keep'));

  const gone = await invoke(byName.get('delete_file'), { path: 'keep' });
  assert.equal(gone.isError, true);
  assert.match(gone.text, /is a directory/);

  await invoke(byName.get('write_file'), { path: 'kill.me', content: 'x' });
  const deleted = await invoke(byName.get('delete_file'), { path: 'kill.me' });
  assert.equal(deleted.isError, false);
  assert.equal(deleted.text, 'deleted kill.me');
  assert.ok(!fs.existsSync(path.join(sandbox, 'kill.me')));

  const again = await invoke(byName.get('delete_file'), { path: 'kill.me' });
  assert.equal(again.isError, true);
  assert.match(again.text, /no such file: "kill.me"/);
});

test('paths that would escape the sandbox are refused as error Observations', async (t) => {
  const { byName, sandbox } = await makeTools(t);

  for (const args of [
    { path: '../escape.txt', content: 'no' },
    { path: 'a/../../escape.txt', content: 'no' },
    { path: 'C:/windows/system32/config', content: 'no' },
    { path: '/etc/passwd', content: 'no' },
  ]) {
    const result = await invoke(byName.get('write_file'), args);
    assert.equal(result.isError, true, JSON.stringify(args));
    assert.match(result.text, /escape|absolute|":|colon/, JSON.stringify(args));
  }
  assert.equal(fs.existsSync(path.join(path.dirname(sandbox), 'escape.txt')), false);

  const read = await invoke(byName.get('read_file'), { path: '../outside.txt' });
  assert.equal(read.isError, true);
});

test('missing or non-string arguments are error Observations', async (t) => {
  const { byName } = await makeTools(t);

  const missing = await invoke(byName.get('read_file'), {});
  assert.equal(missing.isError, true);
  assert.match(missing.text, /read_file requires a string "path"/);

  const nonString = await invoke(byName.get('write_file'), { path: 'a.txt', content: 42 });
  assert.equal(nonString.isError, true);
  assert.match(nonString.text, /write_file requires a string "content"/);

  const extra = await invoke(byName.get('read_file'), { path: 'a.txt', encoding: 'utf8' });
  assert.equal(extra.isError, true);
  assert.match(extra.text, /read_file does not take "encoding"/);
});

test('only the workspace tools the manifest names are exposed', async (t) => {
  const { byName } = await makeTools(t, ['read_file']);

  assert.deepEqual([...byName.keys()], ['read_file']);
  const read = await invoke(byName.get('read_file'), { path: 'x' });
  assert.equal(read.isError, true);
});

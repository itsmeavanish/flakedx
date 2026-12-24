import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTask } from './index.ts';
import { createRng, createVirtualTime, sha256Hex, type Services } from '../core/index.ts';

const services = (): Services => {
  const time = createVirtualTime();
  return { clock: time.clock, rng: createRng(1), sleeper: time.sleeper };
};

/** A manifest whose only optional field is `ignore`, so the fixture stays small. */
function manifestWith(ignore: string[]): string {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      id: 'hash-probe',
      title: 'Hash probe',
      instruction: 'Do nothing.',
      workspace: './workspace',
      ignore,
      maxSteps: 3,
      workspaceTools: ['read_file'],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 5000 },
      drawSeed: 1,
    },
    null,
    2,
  )}\n`;
}

/** Creates a task directory in the OS temp directory and removes it after the test. */
function makeTaskDir(t: import('node:test').TestContext, files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-hash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

const APP_CONTENT = 'console.log(1);\n';
const UTIL_CONTENT = 'export const x = 1;\n';
const README_CONTENT = 'readme\n';
const MANIFEST_CONTENT = manifestWith(['node_modules', '.git', 'workspace/dist']);

function baseFiles(): Record<string, string> {
  return {
    'flakedx.task.json': MANIFEST_CONTENT,
    'workspace/README.md': README_CONTENT,
    'workspace/app.js': APP_CONTENT,
    'workspace/sub/util.js': UTIL_CONTENT,
    'workspace/dist/out.js': 'built output\n',
    'node_modules/dep/index.js': 'ignored\n',
    '.git/HEAD': 'ignored\n',
  };
}

test('the content hash is the SHA-256 of the hand-listed canonical form', async (t) => {
  const dir = makeTaskDir(t, baseFiles());

  const task = await loadTask(dir, services());

  // The listing below is written out by hand from the contracts: paths with
  // `/`, sorted by UTF-8 byte order, one {path, sha256} per non-ignored file,
  // canonical JSON, SHA-256 of the text.
  const entries = [
    { path: 'flakedx.task.json', sha256: sha256Hex(MANIFEST_CONTENT) },
    { path: 'workspace/README.md', sha256: sha256Hex(README_CONTENT) },
    { path: 'workspace/app.js', sha256: sha256Hex(APP_CONTENT) },
    { path: 'workspace/sub/util.js', sha256: sha256Hex(UTIL_CONTENT) },
  ];
  const expected = sha256Hex(
    `[${entries.map((entry) => `{"path":"${entry.path}","sha256":"${entry.sha256}"}`).join(',')}]`,
  );
  assert.equal(task.contentHash, expected);
});

test('the hash changes when a non-ignored file changes, moves or appears', async (t) => {
  const before = await loadTask(makeTaskDir(t, baseFiles()), services());

  const changed = await loadTask(
    makeTaskDir(t, { ...baseFiles(), 'workspace/app.js': 'console.log(2);\n' }),
    services(),
  );
  assert.notEqual(changed.contentHash, before.contentHash);

  const withoutApp = baseFiles();
  delete withoutApp['workspace/app.js'];
  const moved = await loadTask(
    makeTaskDir(t, { ...withoutApp, 'workspace/app2.js': APP_CONTENT }),
    services(),
  );
  assert.notEqual(moved.contentHash, before.contentHash);

  const added = await loadTask(makeTaskDir(t, { ...baseFiles(), 'notes.txt': 'n\n' }), services());
  assert.notEqual(added.contentHash, before.contentHash);
});

test('the hash ignores ignored files, at any depth for a bare name', async (t) => {
  const before = await loadTask(makeTaskDir(t, baseFiles()), services());

  const depChanged = await loadTask(
    makeTaskDir(t, { ...baseFiles(), 'node_modules/dep/index.js': 'changed but ignored\n' }),
    services(),
  );
  assert.equal(depChanged.contentHash, before.contentHash);

  const gitChanged = await loadTask(makeTaskDir(t, { ...baseFiles(), '.git/HEAD': 'other ref\n' }), services());
  assert.equal(gitChanged.contentHash, before.contentHash);

  // `node_modules` matches at any depth, like gitignore.
  const nested = await loadTask(
    makeTaskDir(t, { ...baseFiles(), 'workspace/node_modules/dep/index.js': 'x\n' }),
    services(),
  );
  assert.equal(nested.contentHash, before.contentHash);

  // `workspace/dist` matches a prefix rooted at the task directory only.
  const elsewhere = await loadTask(
    makeTaskDir(t, { ...baseFiles(), 'other/workspace/dist/out.js': 'x\n' }),
    services(),
  );
  assert.notEqual(elsewhere.contentHash, before.contentHash);
});

test('a symlink or junction in the task directory is refused, unless ignored', async (t) => {
  const isWindows = process.platform === 'win32';
  const dir = makeTaskDir(t, baseFiles());
  fs.symlinkSync(path.join(dir, 'workspace'), path.join(dir, 'link'), isWindows ? 'junction' : 'dir');
  await assert.rejects(loadTask(dir, services()), (error: unknown) => {
    assert.match(String(error), /link/);
    return true;
  });

  const ignored = makeTaskDir(t, baseFiles());
  fs.symlinkSync(path.join(ignored, 'workspace'), path.join(ignored, 'node_modules', 'link'), isWindows ? 'junction' : 'dir');
  const task = await loadTask(ignored, services());
  assert.match(task.contentHash, /^[0-9a-f]{64}$/);
});

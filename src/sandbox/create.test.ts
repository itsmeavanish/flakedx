import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSandbox } from './index.ts';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';

const services = (): Services => {
  const time = createVirtualTime();
  return { clock: time.clock, rng: createRng(1), sleeper: time.sleeper };
};

/** A caller-controlled temp root, removed after the test. */
function makeTempRoot(t: import('node:test').TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-create-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function makeDir(t: import('node:test').TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

/** The relative paths of every file under `dir`, with `/` separators. */
function relativeFiles(dir: string): string[] {
  const found: string[] = [];
  const recurse = (absDir: string, prefix: string): void => {
    for (const name of fs.readdirSync(absDir)) {
      const abs = path.join(absDir, name);
      if (fs.statSync(abs).isDirectory()) recurse(abs, `${prefix}${name}/`);
      else found.push(`${prefix}${name}`);
    }
  };
  recurse(dir, '');
  return found.sort();
}

test('createSandbox copies the template under <tempDir>/fdx/<id>, without ignored entries', async (t) => {
  const root = makeTempRoot(t);
  const template = makeDir(t, 'fdx-template-');
  writeFiles(template, {
    'readme.md': 'read me\n',
    'src/app.js': 'console.log(1);\n',
    'src/deep/util.js': 'export const x = 1;\n',
    'node_modules/dep/index.js': 'not copied\n',
    'src/node_modules/other/index.js': 'not copied either\n',
    'build/out.js': 'not copied\n',
  });

  const sandbox = await createSandbox(services(), {
    id: 'd-000000000001',
    templateDir: template,
    ignore: ['node_modules', 'build'],
    tempDir: root,
  });

  assert.equal(sandbox, path.join(root, 'fdx', 'd-000000000001'));
  assert.deepEqual(relativeFiles(sandbox), ['readme.md', 'src/app.js', 'src/deep/util.js']);
  assert.equal(fs.readFileSync(path.join(sandbox, 'src', 'app.js'), 'utf8'), 'console.log(1);\n');
});

test('an empty template yields an empty sandbox directory', async (t) => {
  const root = makeTempRoot(t);
  const template = makeDir(t, 'fdx-template-');

  const sandbox = await createSandbox(services(), { id: 'd-1', templateDir: template, tempDir: root });

  assert.ok(fs.statSync(sandbox).isDirectory());
  assert.deepEqual(relativeFiles(sandbox), []);
});

test('a sandbox id is single-use', async (t) => {
  const root = makeTempRoot(t);
  const template = makeDir(t, 'fdx-template-');
  const options = { id: 'd-1', templateDir: template, tempDir: root };

  await createSandbox(services(), options);
  await assert.rejects(createSandbox(services(), options), (error: unknown) => {
    assert.match(String(error), /already exists/);
    return true;
  });
});

test('a template that is not a directory is refused', async (t) => {
  const root = makeTempRoot(t);
  await assert.rejects(
    createSandbox(services(), { id: 'd-1', templateDir: path.join(root, 'absent'), tempDir: root }),
    (error: unknown) => {
      assert.match(String(error), /not a directory/);
      return true;
    },
  );
});

test('sandbox ids that are not one safe segment are refused', async (t) => {
  const root = makeTempRoot(t);
  const template = makeDir(t, 'fdx-template-');
  for (const id of ['', '..', 'a/b', 'a\\b', 'CON', 'com3', 'x.', 'x ', 'a:b', '.hidden', 'x'.repeat(65)]) {
    await assert.rejects(
      createSandbox(services(), { id, templateDir: template, tempDir: root }),
      (error: unknown) => {
        assert.match(String(error), /id/, `id ${JSON.stringify(id)}`);
        return true;
      },
      `id ${JSON.stringify(id)}`,
    );
  }
});

test('a symlink or junction in the template is refused, unless ignored', async (t) => {
  const isWindows = process.platform === 'win32';
  const root = makeTempRoot(t);
  const template = makeDir(t, 'fdx-template-');
  writeFiles(template, { 'a.txt': 'a\n' });
  fs.mkdirSync(path.join(template, 'node_modules'));
  fs.symlinkSync(template, path.join(template, 'link'), isWindows ? 'junction' : 'dir');

  await assert.rejects(
    createSandbox(services(), { id: 'd-1', templateDir: template, tempDir: root }),
    (error: unknown) => {
      assert.match(String(error), /link/);
      return true;
    },
  );

  const sandbox = await createSandbox(services(), {
    id: 'd-2',
    templateDir: template,
    ignore: ['link'],
    tempDir: root,
  });
  assert.deepEqual(relativeFiles(sandbox), ['a.txt']);
});

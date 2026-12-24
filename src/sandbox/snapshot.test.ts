import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { restore, snapshot, snapshotWithContents } from './index.ts';
import { createRng, createVirtualTime, sha256Hex, type Services } from '../core/index.ts';

const services = (): Services => {
  const time = createVirtualTime();
  return { clock: time.clock, rng: createRng(1), sleeper: time.sleeper };
};

function makeDir(t: import('node:test').TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFiles(dir: string, files: Record<string, string | Buffer>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

/** The relative paths and contents of every file under `dir`. */
function readAllFiles(dir: string): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  const recurse = (absDir: string, prefix: string): void => {
    for (const name of fs.readdirSync(absDir)) {
      const abs = path.join(absDir, name);
      if (fs.statSync(abs).isDirectory()) recurse(abs, `${prefix}${name}/`);
      else found.set(`${prefix}${name}`, fs.readFileSync(abs));
    }
  };
  recurse(dir, '');
  return found;
}

/** Serves a snapshot's contents back to a restore, like the tape blob store will. */
const serveFrom = (contents: Map<string, Buffer>) => (sha256: string): Buffer => {
  const blob = contents.get(sha256);
  if (blob === undefined) throw new Error(`no blob ${sha256}`);
  return blob;
};

test('a snapshot records sorted paths, hashes and sizes, with the digest of the listing', async (t) => {
  const dir = makeDir(t, 'fdx-snap-');
  const alpha = 'alpha\n';
  const beta = 'beta\n';
  writeFiles(dir, { 'sub/b.txt': beta, 'a.txt': alpha });

  const snap = await snapshot(services(), dir);

  assert.deepEqual(
    snap.files.map((file) => file.path),
    ['a.txt', 'sub/b.txt'],
  );
  assert.deepEqual(snap.files[0], { path: 'a.txt', sha256: sha256Hex(alpha), size: alpha.length });
  assert.deepEqual(snap.files[1], { path: 'sub/b.txt', sha256: sha256Hex(beta), size: beta.length });
  // The digest is written out by hand from the contracts: canonical JSON of
  // the files listing, sorted by path in UTF-8 byte order, then SHA-256.
  assert.equal(
    snap.digest,
    sha256Hex(
      `[{"path":"a.txt","sha256":"${sha256Hex(alpha)}","size":${alpha.length}}` +
        `,{"path":"sub/b.txt","sha256":"${sha256Hex(beta)}","size":${beta.length}}]`,
    ),
  );
});

test('an empty directory snapshots to no files', async (t) => {
  const dir = makeDir(t, 'fdx-snap-');
  const snap = await snapshot(services(), dir);
  assert.deepEqual(snap.files, []);
  assert.equal(snap.digest, sha256Hex('[]'));
});

test('snapshotWithContents returns a blob per distinct hash', async (t) => {
  const dir = makeDir(t, 'fdx-snap-');
  writeFiles(dir, { 'one.txt': 'same\n', 'two.txt': 'same\n', 'three.txt': 'other\n' });

  const { snapshot: snap, contents } = await snapshotWithContents(services(), dir);

  assert.equal(contents.size, 2);
  assert.deepEqual(contents.get(sha256Hex('same\n')), Buffer.from('same\n'));
  assert.equal(snap.files.length, 3);
});

test('snapshots refuse symlinks and junctions with a clear error', async (t) => {
  const isWindows = process.platform === 'win32';
  const dir = makeDir(t, 'fdx-snap-');
  writeFiles(dir, { 'a.txt': 'a\n' });
  const outside = makeDir(t, 'fdx-outside-');
  fs.symlinkSync(outside, path.join(dir, 'junction'), isWindows ? 'junction' : 'dir');
  await assert.rejects(snapshot(services(), dir), (error: unknown) => {
    assert.match(String(error), /junction/);
    return true;
  });

  if (!isWindows) {
    const withLink = makeDir(t, 'fdx-snap-');
    writeFiles(withLink, { 'a.txt': 'a\n' });
    fs.symlinkSync(path.join(withLink, 'a.txt'), path.join(withLink, 'link.txt'), 'file');
    await assert.rejects(snapshot(services(), withLink), /link\.txt/);
  }
});

test('snapshots refuse files over 1 MiB and accept exactly 1 MiB', async (t) => {
  const over = makeDir(t, 'fdx-snap-');
  writeFiles(over, { 'big.bin': Buffer.alloc(1024 * 1024 + 1, 7) });
  await assert.rejects(snapshot(services(), over), (error: unknown) => {
    assert.match(String(error), /1 MiB/);
    return true;
  });

  const exact = makeDir(t, 'fdx-snap-');
  writeFiles(exact, { 'max.bin': Buffer.alloc(1024 * 1024, 7) });
  const snap = await snapshot(services(), exact);
  assert.equal(snap.files[0]?.size, 1024 * 1024);
});

test('restore makes the sandbox byte-identical after arbitrary writes and deletes', async (t) => {
  const dir = makeDir(t, 'fdx-snap-');
  writeFiles(dir, {
    'keep.txt': 'kept\n',
    'change.txt': 'before\n',
    'sub/deep.txt': 'deep\n',
  });
  const { snapshot: snap, contents } = await snapshotWithContents(services(), dir);

  // Arbitrary damage: modify, delete, add files and directories.
  writeFiles(dir, {
    'change.txt': 'after\n',
    'new.txt': 'added\n',
    'new/nested/dir/file.txt': 'added deeply\n',
  });
  fs.rmSync(path.join(dir, 'keep.txt'));
  fs.rmSync(path.join(dir, 'sub', 'deep.txt'));

  await restore(services(), dir, snap, serveFrom(contents));

  const files = readAllFiles(dir);
  assert.deepEqual(
    [...files.keys()].sort(),
    ['change.txt', 'keep.txt', 'sub/deep.txt'],
  );
  assert.equal(files.get('keep.txt')?.toString(), 'kept\n');
  assert.equal(files.get('change.txt')?.toString(), 'before\n');
  assert.equal(files.get('sub/deep.txt')?.toString(), 'deep\n');
  assert.equal(fs.existsSync(path.join(dir, 'new.txt')), false);
  assert.equal(fs.existsSync(path.join(dir, 'new')), false);

  const after = await snapshot(services(), dir);
  assert.equal(after.digest, snap.digest);
});

test('restore rebuilds a sandbox from nothing, and swaps files with directories both ways', async (t) => {
  const dir = makeDir(t, 'fdx-snap-');
  writeFiles(dir, { 'file.txt': 'f\n', 'dir/inner.txt': 'i\n' });
  const { snapshot: snap, contents } = await snapshotWithContents(services(), dir);

  const empty = makeDir(t, 'fdx-snap-');
  await restore(services(), empty, snap, serveFrom(contents));
  assert.deepEqual([...readAllFiles(empty).keys()].sort(), ['dir/inner.txt', 'file.txt']);

  // A file where the snapshot wants a directory, and a directory where it wants a file.
  fs.rmSync(path.join(dir, 'dir'), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, 'dir'), 'now a file\n');
  fs.rmSync(path.join(dir, 'file.txt'));
  fs.mkdirSync(path.join(dir, 'file.txt'));

  await restore(services(), dir, snap, serveFrom(contents));

  const files = readAllFiles(dir);
  assert.equal(files.get('file.txt')?.toString(), 'f\n');
  assert.equal(files.get('dir/inner.txt')?.toString(), 'i\n');
});

test('restore deletes a file carrying the read-only attribute', async (t) => {
  const dir = makeDir(t, 'fdx-snap-');
  writeFiles(dir, { 'keep.txt': 'kept\n' });
  const { snapshot: snap, contents } = await snapshotWithContents(services(), dir);

  const locked = path.join(dir, 'locked.txt');
  fs.writeFileSync(locked, 'read only\n');
  fs.chmodSync(locked, 0o444);
  // The attribute really is set: Windows says EPERM, POSIX EACCES.
  assert.throws(
    () => fs.writeFileSync(locked, 'no\n'),
    (error: unknown) => error instanceof Error && ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? ''),
  );

  await restore(services(), dir, snap, serveFrom(contents));

  assert.equal(fs.existsSync(locked), false);
});

test('restore refuses a blob whose bytes do not match their hash', async (t) => {
  const dir = makeDir(t, 'fdx-snap-');
  writeFiles(dir, { 'a.txt': 'a\n' });
  const { snapshot: snap } = await snapshotWithContents(services(), dir);

  fs.rmSync(path.join(dir, 'a.txt'));
  await assert.rejects(
    restore(services(), dir, snap, () => Buffer.from('tampered\n')),
    (error: unknown) => {
      assert.match(String(error), /tamper|hash|blob/i);
      return true;
    },
  );
});

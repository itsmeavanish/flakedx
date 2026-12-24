import fs from 'node:fs';
import path from 'node:path';
import {
  ApparatusError,
  canonicalJson,
  ConfigurationError,
  sha256Hex,
  withFsRetry,
  type Services,
} from '../core/index.ts';
import { byByteOrder } from './paths.ts';

/** One file of a snapshot: its workspace path, content hash and size in bytes. */
export type SnapshotFile = { readonly path: string; readonly sha256: string; readonly size: number };

/** A snapshot of a workspace: the file listing and the digest of that listing. */
export type Snapshot = { readonly digest: string; readonly files: readonly SnapshotFile[] };

/** Reads back a content-addressed blob: the tape blob store in production. */
export type ReadBlob = (sha256: string) => Buffer | Promise<Buffer>;

/** Snapshots never carry more than this; benchmark files are tiny. */
const MAX_FILE_BYTES = 1024 * 1024;

/**
 * Snapshots `dir` (contracts section 14): every file's relative path with `/`,
 * sorted by UTF-8 byte order, with its SHA-256 and size. `digest` is the
 * SHA-256 of the canonical JSON of the file listing. Directories are not
 * represented; symlinks, junctions and files over 1 MiB are refused.
 */
export async function snapshot(services: Services, dir: string): Promise<Snapshot> {
  return (await snapshotWithContents(services, dir)).snapshot;
}

/**
 * `snapshot` plus the bytes behind every hash, for a caller that persists
 * them as content-addressed blobs. The tape store (ticket 04) writes the
 * blobs and serves them back to `restore` through a `ReadBlob`.
 */
export async function snapshotWithContents(
  services: Services,
  dir: string,
): Promise<{ snapshot: Snapshot; contents: Map<string, Buffer> }> {
  const files: SnapshotFile[] = [];
  const contents = new Map<string, Buffer>();
  for (const entry of walk(dir)) {
    if (entry.isLink) {
      throw new ConfigurationError(`${entry.abs} is a symlink or junction; snapshots refuse links`);
    }
    if (entry.size > MAX_FILE_BYTES) {
      throw new ConfigurationError(
        `${entry.abs} is ${entry.size} bytes; snapshots refuse files over 1 MiB`,
      );
    }
    const bytes = await withFsRetry(services, () => fs.readFileSync(entry.abs));
    const sha256 = sha256Hex(bytes);
    files.push({ path: entry.rel, sha256, size: bytes.length });
    if (!contents.has(sha256)) contents.set(sha256, bytes);
  }
  return { snapshot: { digest: digestOf(files), files }, contents };
}

/**
 * Makes `dir` byte-identical to `snap` (contracts section 14): differing
 * files are rewritten from blobs, extra files and directories are deleted,
 * and the read-only attribute is cleared before a delete or a rewrite.
 * A blob that does not hash to its name is refused.
 */
export async function restore(
  services: Services,
  dir: string,
  snap: Snapshot,
  readBlob: ReadBlob,
): Promise<void> {
  await withFsRetry(services, () => fs.mkdirSync(dir, { recursive: true }));
  const entries = new Map(walk(dir).map((entry) => [entry.rel, entry]));
  const wanted = new Map(snap.files.map((file) => [file.path, file]));

  // Delete what the snapshot does not want, and links whatever their target.
  for (const entry of entries.values()) {
    const target = wanted.get(entry.rel);
    if (target !== undefined && !entry.isLink) continue;
    await remove(services, entry.abs);
  }

  // Rewrite what differs, taking blobs through the caller.
  const blobs = new Map<string, Buffer>();
  for (const file of snap.files) {
    const current = entries.get(file.path);
    if (current !== undefined && !current.isLink && current.size === file.size) {
      const bytes = await withFsRetry(services, () => fs.readFileSync(current.abs));
      if (sha256Hex(bytes) === file.sha256) continue;
    }
    const destination = path.join(dir, ...file.path.split('/'));
    await clearPathToFile(services, destination);
    let blob = blobs.get(file.sha256);
    if (blob === undefined) {
      blob = await readBlob(file.sha256);
      if (!(blob instanceof Buffer) || sha256Hex(blob) !== file.sha256 || blob.length !== file.size) {
        throw new ApparatusError(
          `blob ${file.sha256} for ${file.path} does not hash to its name or size; the store is corrupt`,
        );
      }
      blobs.set(file.sha256, blob);
    }
    await withFsRetry(services, () => fs.writeFileSync(destination, blob));
  }

  // Prune directories no wanted file lives in, deepest first.
  const needed = new Set<string>();
  for (const file of snap.files) {
    const segments = file.path.split('/');
    for (let keep = 1; keep < segments.length; keep += 1) needed.add(segments.slice(0, keep).join('/'));
  }
  for (const rel of listDirs(dir).sort(byDepthFirst)) {
    if (!needed.has(rel)) {
      await withFsRetry(services, () => fs.rmdirSync(path.join(dir, ...rel.split('/'))));
    }
  }
}

const digestOf = (files: readonly SnapshotFile[]): string => sha256Hex(canonicalJson([...files]));

/** One filesystem object under a walked directory. */
interface WalkEntry {
  readonly rel: string;
  readonly abs: string;
  readonly size: number;
  readonly isLink: boolean;
}

/**
 * Every file and link under `dir`, relative paths with `/`, sorted by UTF-8
 * byte order. Does not follow links and does not judge them; callers do.
 */
function walk(dir: string): WalkEntry[] {
  const entries: WalkEntry[] = [];
  const recurse = (absDir: string, prefix: string): void => {
    for (const name of fs.readdirSync(absDir).sort(byByteOrder)) {
      const abs = path.join(absDir, name);
      const stats = fs.lstatSync(abs);
      if (stats.isSymbolicLink()) {
        entries.push({ rel: `${prefix}${name}`, abs, size: stats.size, isLink: true });
        continue;
      }
      if (stats.isDirectory()) {
        recurse(abs, `${prefix}${name}/`);
        continue;
      }
      entries.push({ rel: `${prefix}${name}`, abs, size: stats.size, isLink: false });
    }
  };
  recurse(dir, '');
  return entries.sort((a, b) => byByteOrder(a.rel, b.rel));
}

/** Every directory under `dir`, relative paths with `/`, unsorted. */
function listDirs(dir: string): string[] {
  const dirs: string[] = [];
  const recurse = (absDir: string, prefix: string): void => {
    for (const name of fs.readdirSync(absDir)) {
      const abs = path.join(absDir, name);
      if (!fs.lstatSync(abs).isDirectory()) continue;
      if (fs.lstatSync(abs).isSymbolicLink()) continue;
      dirs.push(`${prefix}${name}`);
      recurse(abs, `${prefix}${name}/`);
    }
  };
  recurse(dir, '');
  return dirs;
}

const byDepthFirst = (a: string, b: string): number => b.split('/').length - a.split('/').length;

/** Deletes a file, link or tree, clearing the read-only attribute first. */
async function remove(services: Services, abs: string): Promise<void> {
  await withFsRetry(services, () => {
    let stats: fs.Stats;
    try {
      stats = fs.lstatSync(abs);
    } catch {
      return;
    }
    if (stats.isFile()) {
      try {
        fs.chmodSync(abs, 0o666);
      } catch {
        // Nothing to clear on every filesystem; rmSync will say if it matters.
      }
    }
    fs.rmSync(abs, { recursive: true, force: true });
  });
}

/** Makes `abs` a clear slot for a file: removes file, link or tree, then makes parents. */
async function clearPathToFile(services: Services, abs: string): Promise<void> {
  await remove(services, abs);
  await withFsRetry(services, () => fs.mkdirSync(path.dirname(abs), { recursive: true }));
}

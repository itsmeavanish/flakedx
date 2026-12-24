import path from 'node:path';
import { Buffer } from 'node:buffer';
import { ApparatusError, withFsRetry, type Services } from '../core/index.ts';
import {
  restore,
  snapshotWithContents,
  type ReadBlob,
  type Snapshot,
  type SnapshotFile,
} from '../sandbox/index.ts';
import type { LoadedTask } from '../task/index.ts';
import { isChildError, launchChild, planChild } from '../tools/index.ts';
import { readTape, type Outcome, type TapeReadResult } from '../tape/index.ts';

/**
 * Verifier replay, Stage 1a's experiment (spec sections H and J; ADR-0001: a
 * claim that is the measured result of a controlled experiment): for every
 * Run, passing and failing, restore the final workspace the Tape recorded and
 * run the Verifier five more times — each re-check from a fresh restore and a
 * fresh child seed. A Run is verifier-unstable when its original verdict and
 * its five repeats are not all equal. No Model is consulted, so the stage
 * costs no requests; the record of it is the caller's experiment file
 * (contracts section 17), not a Tape.
 */

/** How many times each Run's Verifier is re-run (spec section H: five). */
export const REVERIFY_REPEATS = 5;

/** The label the re-checks' child-seed pool is forked under (contracts section 4). */
export const REVERIFY_SEED_LABEL = 'flakedx-reverify-seeds';

/** One Run to re-check, as Stage 0 recorded it. */
export interface ReverifyRun {
  readonly sampleId: string;
  /** The verdict the Run's own Verifier gave it. */
  readonly outcome: Outcome;
}

/** What `reverifyRuns` needs. */
export interface ReverifyOptions {
  /** The loaded Task: its Verifier's argv and timeout come from the manifest. */
  readonly task: LoadedTask;
  /** The Diagnosis's services; the re-check seeds are forked from its rng. */
  readonly services: Services;
  /** The valid Runs, in collection order, with the verdicts Stage 0 recorded. */
  readonly runs: readonly ReverifyRun[];
  /** The directory holding `samples/<id>`: each Run's Tape and kept sandbox. */
  readonly samplesDir: string;
  /** The directory the re-check sandboxes live in, one per Run; created here. */
  readonly reverifyDir: string;
}

/** One Run's experiment record (contracts section 17). */
export interface ReverifyEntry {
  readonly sampleId: string;
  readonly originalOutcome: Outcome;
  readonly repeats: readonly Outcome[];
  /** True when the original verdict and the repeats are not all equal. */
  readonly unstable: boolean;
}

/** Why one Run's final workspace could not be reconstructed for re-checking. */
export interface ReverifyProblem {
  readonly sampleId: string;
  readonly reason: string;
}

/** What the whole experiment came to. */
export interface ReverifyResult {
  readonly entries: readonly ReverifyEntry[];
  /** True when any Run is verifier-unstable. */
  readonly flakyVerifier: boolean;
  /** The sample ids of the unstable Runs, in collection order. */
  readonly unstableRuns: readonly string[];
  /** The Runs that could not be re-checked at all: zero repeats each. */
  readonly problems: readonly ReverifyProblem[];
}

/** Runs the Verifier replay over every Run. */
export async function reverifyRuns(options: ReverifyOptions): Promise<ReverifyResult> {
  const { task, services } = options;
  if (options.runs.length === 0) {
    return { entries: [], flakyVerifier: false, unstableRuns: [], problems: [] };
  }
  // One pool for the whole stage, forked under a stable label, so the stage is
  // reproducible from the Diagnosis's seed stream alone: draws happen in
  // collection order, one fresh seed per Verifier invocation.
  const seeds = services.rng.fork(REVERIFY_SEED_LABEL);
  const entries: ReverifyEntry[] = [];
  const problems: ReverifyProblem[] = [];
  for (const run of options.runs) {
    const outcome = await reverifyRun(task, services, seeds, options.samplesDir, options.reverifyDir, run);
    entries.push(outcome.entry);
    if (outcome.problem !== null) problems.push(outcome.problem);
  }
  const unstableRuns = entries.filter((entry) => entry.unstable).map((entry) => entry.sampleId);
  return { entries, flakyVerifier: unstableRuns.length > 0, unstableRuns, problems };
}

/** One Run: read the Tape, restore the final workspace, re-check five times. */
async function reverifyRun(
  task: LoadedTask,
  services: Services,
  seeds: ReturnType<Services['rng']['fork']>,
  samplesDir: string,
  reverifyDir: string,
  run: ReverifyRun,
): Promise<{ entry: ReverifyEntry; problem: ReverifyProblem | null }> {
  const read = await readTape(path.join(samplesDir, run.sampleId), services);
  if (!read.ok) {
    throw new ApparatusError(`the Tape of Run ${run.sampleId} does not verify; it cannot be re-checked`);
  }
  const snap = finalSnapshot(read, run.sampleId);
  // The Tape records the snapshot's listing; the bytes live in the kept sandbox
  // (contracts section 13: a Sample's directory holds the Tape and the sandbox).
  const contents = await keptContents(services, samplesDir, run.sampleId);
  const missing = snap.files.filter((file) => !contents.has(file.sha256));
  if (missing.length > 0) {
    // The Run's own Verifier (or anything after the final snapshot) changed the
    // workspace it judged, and the Tape kept only the listing. The honest
    // record is zero repeats, not an invented verdict and not a dead
    // Diagnosis; the caller reports it.
    return {
      entry: { sampleId: run.sampleId, originalOutcome: run.outcome, repeats: [], unstable: false },
      problem: {
        sampleId: run.sampleId,
        reason: `the kept sandbox no longer holds ${missing.map((file) => file.path).join(', ')}`,
      },
    };
  }
  const readBlob: ReadBlob = (sha256) => {
    const bytes = contents.get(sha256);
    if (bytes === undefined) {
      throw new ApparatusError(
        `the kept sandbox of Run ${run.sampleId} no longer holds a file that hashes to ${sha256}; ` +
          'the final workspace cannot be restored',
      );
    }
    return bytes;
  };

  const sandboxDir = path.join(reverifyDir, run.sampleId);
  // The first restore creates the sandbox, so the Verifier's program can be
  // resolved against it (contracts section 7) before any re-check runs.
  await restore(services, sandboxDir, snap, readBlob);
  const plan = planChild(task.manifest.verifier.argv, {
    sandbox: sandboxDir,
    pathEnv: process.env['PATH'] ?? '',
    platform: process.platform,
    comspec: process.env['ComSpec'] ?? 'cmd.exe',
    context: 'the verifier',
  });

  const repeats: Outcome[] = [];
  for (let repeat = 0; repeat < REVERIFY_REPEATS; repeat += 1) {
    // A fresh restore before every re-check: no re-check may inherit another
    // one's side effects, and each sees byte-for-byte the workspace the Tape
    // named as final.
    await restore(services, sandboxDir, snap, readBlob);
    const result = await launchChild(
      { services, seeds, sandbox: sandboxDir, taskDir: task.dir, clockOffsetMs: 0 },
      plan,
      task.manifest.verifier.timeoutMs,
    );
    repeats.push(isChildError(result) ? 'fail' : 'pass');
  }
  return {
    entry: {
      sampleId: run.sampleId,
      originalOutcome: run.outcome,
      repeats,
      unstable: repeats.some((outcome) => outcome !== run.outcome),
    },
    problem: null,
  };
}

/** The final `snapshot` event of a Tape: the Run's final workspace, verified. */
function finalSnapshot(read: TapeReadResult, sampleId: string): Snapshot {
  for (let index = read.events.length - 1; index >= 0; index -= 1) {
    const event = read.events[index];
    if (event.kind !== 'snapshot') continue;
    return checkedSnapshot(event.data, sampleId);
  }
  throw new ApparatusError(`the Tape of Run ${sampleId} holds no snapshot event; its final workspace is not recorded`);
}

/** A snapshot event's payload, checked against the shape `restore` needs. */
function checkedSnapshot(data: unknown, sampleId: string): Snapshot {
  const bad = (why: string): ApparatusError =>
    new ApparatusError(`the final snapshot of Run ${sampleId} is not a well-formed snapshot: ${why}`);
  if (typeof data !== 'object' || data === null) throw bad('not an object');
  const record = data as Record<string, unknown>;
  if (typeof record['digest'] !== 'string' || !/^[0-9a-f]{64}$/.test(record['digest'])) {
    throw bad('digest is not a sha256');
  }
  if (!Array.isArray(record['files'])) throw bad('files is not an array');
  const files: SnapshotFile[] = [];
  for (const file of record['files']) {
    if (typeof file !== 'object' || file === null) throw bad('a file entry is not an object');
    const entry = file as Record<string, unknown>;
    if (typeof entry['path'] !== 'string' || entry['path'] === '') throw bad('a file path is not a string');
    if (typeof entry['sha256'] !== 'string' || !/^[0-9a-f]{64}$/.test(entry['sha256'])) {
      throw bad('a file hash is not a sha256');
    }
    if (typeof entry['size'] !== 'number' || !Number.isInteger(entry['size']) || entry['size'] < 0) {
      throw bad('a file size is not a non-negative integer');
    }
    files.push({ path: entry['path'], sha256: entry['sha256'], size: entry['size'] });
  }
  return { digest: record['digest'], files };
}

/** Every content-addressed byte the kept sandbox still holds. */
async function keptContents(
  services: Services,
  samplesDir: string,
  sampleId: string,
): Promise<Map<string, Buffer>> {
  const kept = path.join(samplesDir, sampleId, 'fdx', sampleId);
  try {
    return (await snapshotWithContents(services, kept)).contents;
  } catch (cause) {
    throw new ApparatusError(
      `the kept sandbox of Run ${sampleId} at ${kept} cannot be read; ` +
        'the final workspace cannot be restored',
      { cause },
    );
  }
}

import path from 'node:path';
import {
  ApparatusError,
  ConfigurationError,
  createRng,
  newSampleId,
  type JsonValue,
  type Services,
} from '../core/index.ts';
import { AGENT_PROFILE_VERSION, renderObservation } from '../agent/index.ts';
import { createSandbox, snapshot } from '../sandbox/index.ts';
import { readTape, TapeWriter, type Outcome, type TapeReadResult } from '../tape/index.ts';
import type { LoadedTask } from '../task/index.ts';
import {
  childObservation,
  createTools,
  isChildError,
  launchChild,
  planChild,
  type Tool,
} from '../tools/index.ts';

/**
 * Scripted replay, Stage 1b's experiment (spec sections H and J; ADR-0001: a
 * claim that is the measured result of a controlled experiment): a failing
 * Run's recorded Actions are re-issued, exactly as recorded and in order, on a
 * fresh sandbox with a fresh draw seed — the Environment live, the Verifier
 * live, and no Model consulted anywhere (so the stage costs no requests). If
 * the same Actions now pass, they were not what failed.
 */

/** How many replays each failing Run gets (spec section H: twelve). */
export const SCRIPTED_REPLAYS = 12;

/** The label the replays' draw-seed pool is forked under (contracts section 4). */
export const REPLAY_SEED_LABEL = 'flakedx-replay-seeds';

/** One failing Run to replay, as Stage 0 recorded it. */
export interface ReplayRun {
  readonly sampleId: string;
}

/** What `replayFailingRuns` needs. */
export interface ReplayOptions {
  /** The loaded Task: the sandbox template, the tools and the Verifier come from the manifest. */
  readonly task: LoadedTask;
  /** The Diagnosis's services; the replays' seeds are forked from its rng. */
  readonly services: Services;
  /** The failing Runs, in collection order. */
  readonly runs: readonly ReplayRun[];
  /** The directory holding `samples/<id>`: each Run's Tape. */
  readonly samplesDir: string;
  /** The directory the replays live in, one subdirectory per failing Run; created here. */
  readonly replaysDir: string;
  /** How many replays per failing Run; twelve when omitted (the config's `scriptedReplays`). */
  readonly replays?: number;
  /** Values whose occurrences never reach a Tape (the live provider's key, when there is one). */
  readonly secrets?: readonly string[];
}

/** One replayed execution as the record names it (contracts section 17). */
export interface ReplaySample {
  readonly sampleId: string;
  readonly outcome: Outcome;
}

/** One failing Run's experiment record (contracts section 17). */
export interface ReplayEntry {
  readonly parentSampleId: string;
  /** How the Actions were paced: `flat`, back to back. Paced replay is a later ticket. */
  readonly mode: 'flat';
  readonly samples: readonly ReplaySample[];
  /** True when any replay of this Run passed. */
  readonly anyPass: boolean;
}

/** What the whole experiment came to. */
export interface ReplaysResult {
  readonly entries: readonly ReplayEntry[];
}

/** One recorded Action, read back from a Run's Tape. */
interface RecordedAction {
  readonly toolCallId: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/** Re-issues every failing Run's recorded Actions, N replays each. */
export async function replayFailingRuns(options: ReplayOptions): Promise<ReplaysResult> {
  const replays = options.replays ?? SCRIPTED_REPLAYS;
  if (!Number.isInteger(replays) || replays < 1) {
    throw new ConfigurationError(`replays must be an integer of at least 1, got ${replays}`);
  }
  if (options.runs.length === 0) {
    return { entries: [] };
  }
  // One pool for the whole stage, forked under a stable label, so the stage is
  // reproducible from the Diagnosis's seed stream alone: draws happen in
  // collection order, the Sample id first and the draw seed second (the pinned
  // order `runSample` established).
  const pool = options.services.rng.fork(REPLAY_SEED_LABEL);
  const entries: ReplayEntry[] = [];
  for (const run of options.runs) {
    const read = await readTape(path.join(options.samplesDir, run.sampleId), options.services);
    if (!read.ok) {
      throw new ApparatusError(
        `the Tape of Run ${run.sampleId} does not verify; its Actions cannot be re-issued`,
      );
    }
    const actions = await recordedActions(read, run.sampleId);
    const samples: ReplaySample[] = [];
    for (let replay = 1; replay <= replays; replay += 1) {
      samples.push(
        await replayOnce({
          task: options.task,
          caller: options.services,
          secrets: options.secrets ?? [],
          parent: run.sampleId,
          sampleId: newSampleId(pool),
          drawSeed: pool.int(2 ** 32),
          actions,
          replayDir: path.join(options.replaysDir, run.sampleId, String(replay)),
        }),
      );
    }
    entries.push({
      parentSampleId: run.sampleId,
      mode: 'flat',
      samples,
      anyPass: samples.some((sample) => sample.outcome === 'pass'),
    });
  }
  return { entries };
}

/**
 * One replay: a Sample of kind `scripted-replay` in its own directory under
 * `experiments/replays/<parent>/<n>/` — a Tape beside its kept sandbox, the
 * same layout a Run has — executing the recorded Actions through the same tool
 * machinery a Run used, then running the Verifier for real.
 */
async function replayOnce(input: {
  readonly task: LoadedTask;
  readonly caller: Services;
  readonly secrets: readonly string[];
  readonly parent: string;
  readonly sampleId: string;
  readonly drawSeed: number;
  readonly actions: readonly RecordedAction[];
  readonly replayDir: string;
}): Promise<ReplaySample> {
  const { task, parent, sampleId, drawSeed } = input;
  const manifest = task.manifest;
  // The Environment's own stream, seeded by this replay's draw seed exactly as
  // a Run's is: the child seeds the tools draw, and the Verifier's seeds fork
  // from it, all reproducible from the draw seed alone.
  const services: Services = {
    clock: input.caller.clock,
    sleeper: input.caller.sleeper,
    rng: createRng(drawSeed),
  };

  const tape = await TapeWriter.open({
    sampleDir: input.replayDir,
    services: input.caller,
    started: {
      sampleId,
      kind: 'scripted-replay',
      parent,
      drawSeed,
      clockOffsetMs: 0,
      agentProfileVersion: AGENT_PROFILE_VERSION,
      modelIdentity: 'none/scripted-replay',
    },
    secrets: input.secrets,
  });

  const sandbox = await createSandbox(services, {
    id: sampleId,
    templateDir: path.resolve(task.dir, ...manifest.workspace.split('/')),
    ignore: manifest.ignore,
    tempDir: input.replayDir,
  });
  const tools = await createTools({ task, sandbox, services, clockOffsetMs: 0 });
  const toolByName = new Map<string, Tool>(tools.map((tool) => [tool.declaration.name, tool] as const));
  const verifierPlan = planChild(manifest.verifier.argv, {
    sandbox,
    pathEnv: process.env['PATH'] ?? '',
    platform: process.platform,
    comspec: process.env['ComSpec'] ?? 'cmd.exe',
    context: 'the verifier',
  });
  const workspaceNames = new Set<string>(manifest.workspaceTools);
  const snapshotOnce = async (): Promise<void> => {
    const snap = await snapshot(services, sandbox);
    await tape.append('snapshot', { digest: snap.digest, files: snap.files } as unknown as JsonValue);
  };

  await snapshotOnce();
  for (const action of input.actions) {
    await tape.append('action', {
      toolCallId: action.toolCallId,
      name: action.name,
      args: action.args,
    } as unknown as JsonValue);
    // The same opaque-call discipline a Run's loop keeps (contracts section 14).
    const opaque = !workspaceNames.has(action.name);
    if (opaque) await snapshotOnce();
    const tool = toolByName.get(action.name);
    if (tool === undefined) {
      throw new ApparatusError(
        `the Tape of Run ${parent} records an Action for tool "${action.name}", which task ` +
          `${manifest.id} no longer declares`,
      );
    }
    const result = await tool.invoke(action.args);
    if (opaque) await snapshotOnce();
    await tape.append('observation', {
      toolCallId: action.toolCallId,
      name: action.name,
      content: renderObservation(result),
      isError: result.isError,
    } as unknown as JsonValue);
  }
  await snapshotOnce();

  // The Verifier runs for real, from its own seed pool under the same fork
  // label a Run uses, so its draw never moves with the Actions re-issued.
  const result = await launchChild(
    {
      services,
      seeds: services.rng.fork('flakedx-verifier-seeds'),
      sandbox,
      taskDir: task.dir,
      clockOffsetMs: 0,
    },
    verifierPlan,
    manifest.verifier.timeoutMs,
  );
  const outcome: Outcome = isChildError(result) ? 'fail' : 'pass';
  await tape.append(
    'verifier',
    {
      observation: childObservation(result),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      outcome,
      reason: result.timedOut ? 'verifier_timeout' : null,
    } as unknown as JsonValue,
  );
  // No Model was consulted: the stage's whole cost is executions.
  await tape.finish({ outcome, void: null, incomplete: false, requests: 0, tokens: 0 });
  return { sampleId, outcome };
}

/**
 * The Actions a Run actually invoked, in tape order, with oversized arguments
 * read back from their blobs: exactly what must be re-issued, nothing derived.
 */
async function recordedActions(read: TapeReadResult, sampleId: string): Promise<RecordedAction[]> {
  const actions: RecordedAction[] = [];
  for (const event of read.events) {
    if (event.kind !== 'action') continue;
    const data = event.data as { toolCallId?: unknown; name?: unknown; args?: unknown };
    if (typeof data.toolCallId !== 'string' || typeof data.name !== 'string') {
      throw new ApparatusError(
        `the Tape of Run ${sampleId} records an Action without a tool call id or a name`,
      );
    }
    const args = await resolveBlobs(data.args, read.readBlob);
    if (args === null || typeof args !== 'object' || Array.isArray(args)) {
      throw new ApparatusError(
        `the Tape of Run ${sampleId} records an Action of "${data.name}" whose arguments are not an object`,
      );
    }
    actions.push({ toolCallId: data.toolCallId, name: data.name, args: args as Record<string, unknown> });
  }
  return actions;
}

/** Replaces `{ blob, bytes }` references with the content they name. */
async function resolveBlobs(
  value: unknown,
  readBlob: (hash: string) => Promise<string>,
): Promise<unknown> {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolveBlobs(item, readBlob));
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as { blob?: unknown; bytes?: unknown };
    if (typeof record.blob === 'string' && typeof record.bytes === 'number') {
      return readBlob(record.blob);
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) out[key] = await resolveBlobs(item, readBlob);
    return out;
  }
  return value;
}

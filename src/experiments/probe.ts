import path from 'node:path';
import { Buffer } from 'node:buffer';
import {
  ApparatusError,
  canonicalJson,
  ConfigurationError,
  createRng,
  isPlainObject,
  resolveBlobRefs,
  sha256Hex,
  type JsonValue,
  type Services,
} from '../core/index.ts';
import { canonicalForm } from '../canon/index.ts';
import {
  restore,
  snapshot,
  snapshotWithContents,
  type ReadBlob,
  type Snapshot,
} from '../sandbox/index.ts';
import type { LoadedTask } from '../task/index.ts';
import { readTape, type Outcome, type TapeReadResult } from '../tape/index.ts';
import { createTools, type Tool } from '../tools/index.ts';
import { checkedSnapshot } from './snapshot-event.ts';

/**
 * The Probe, Stage 2's experiment (spec sections H and J; ADR-0001: a claim
 * that is the measured result of a controlled experiment): every recorded
 * question is put to the Environment again — the pre-state restored, the tool
 * executed live, a fresh restore and a fresh draw seed each time — and the
 * answers it gets are pooled with every answer already on the Tapes, so a rare
 * failure that was recorded once is recognised even if none of the live
 * repetitions reproduce it. No Model is consulted anywhere, so the stage costs
 * no requests; the record of it is the caller's experiment file (contracts
 * section 17), not a Tape. What the stage does say about its executions is
 * how long they took, so a cost that covers every Sample can count the live
 * repetitions beside the Tapes.
 */

/** How many live repetitions a key on a failing path gets (spec section H: twenty). */
export const PROBE_FAILING_REPS = 20;

/** How many live repetitions a key elsewhere gets (spec section H: five). */
export const PROBE_OTHER_REPS = 5;

/** How many keys not on a failing path are probed at most (spec section J: thirty). */
export const PROBE_OTHER_KEYS = 30;

/** The label the Probe's draw-seed pool is forked under (contracts section 4). */
export const PROBE_SEED_LABEL = 'flakedx-probe-seeds';

/**
 * The reason a key whose pre-state survives nowhere carries — the same words
 * in the fresh-run record and in a reused one, so the caveat never drifts.
 */
export function unreconstructableReason(tool: string): string {
  return (
    `the pre-state of tool "${tool}" could not be reconstructed: the kept sandboxes ` +
    'no longer hold every file the snapshot named'
  );
}

/**
 * The reason a key of an observed tool carries (contracts section 24.7): the
 * Agent invoked it, FlakeDx only recorded it, and FlakeDx cannot invoke it
 * again.
 */
export function observedToolReason(tool: string): string {
  return `the tool "${tool}" was observed only: FlakeDx cannot invoke it again`;
}

/**
 * The Question key (CONTEXT.md): which Tool was asked, with what arguments —
 * the question without its context. The arguments are canonical, so the same
 * question asked with the same arguments in a different key order is the same
 * question.
 */
export function questionKey(tool: string, args: Record<string, unknown>): string {
  return sha256Hex(canonicalJson({ args: args as JsonValue, tool }));
}

/**
 * The Request key (CONTEXT.md): the Question key together with the pre-state
 * digest — the identity of an Action as the Cassette sees it. The same question
 * asked in a different state is a different Request key.
 */
export function requestKey(tool: string, args: Record<string, unknown>, preStateDigest: string): string {
  return sha256Hex(`${questionKey(tool, args)}\n${preStateDigest}`);
}

/** What one answer to a question carries, for pooling (contracts section 17). */
export interface PooledAnswer {
  readonly text: string;
  /** The digest of the workspace state the answer produced (its post-state). */
  readonly stateDigest: string;
  readonly isError: boolean;
}

/** One answer already on a Tape, as the record names it. */
export interface RecordedAnswer extends PooledAnswer {
  readonly sampleId: string;
  /** The Step the Action sat in; null when the Sample has no Steps (a replay). */
  readonly step: number | null;
}

/** How a Request key is classified (spec section J's stage 2). */
export type KeyClassification = 'intermittent' | 'semantic' | 'cosmetic' | 'stable' | 'unprobed';

/** Material means intermittent or semantic (spec section J). */
export function isMaterial(classification: KeyClassification): boolean {
  return classification === 'intermittent' || classification === 'semantic';
}

/** One key's share of the Probe's repetitions (the cap arithmetic's answer). */
export interface PlannedReps {
  /** False when the cap left this key out: it is unprobed. */
  readonly probed: boolean;
  /** How many live repetitions a probed key gets. */
  readonly reps: number;
}

/**
 * The cap arithmetic in one place, so the fresh run, the record validation and
 * the re-derived problems can never drift apart: keys on failing paths are
 * always probed, `failingReps` each; of the rest, the first `otherKeys` in
 * first-seen order are probed, `otherReps` each; the remainder are unprobed.
 */
export function plannedReps(
  keys: readonly { onFailingPaths: boolean }[],
  failingReps: number,
  otherReps: number,
  otherKeys: number,
): PlannedReps[] {
  const plan: PlannedReps[] = [];
  let othersSeen = 0;
  for (const key of keys) {
    if (key.onFailingPaths) {
      plan.push({ probed: true, reps: failingReps });
    } else if (othersSeen < otherKeys) {
      othersSeen += 1;
      plan.push({ probed: true, reps: otherReps });
    } else {
      plan.push({ probed: false, reps: 0 });
    }
  }
  return plan;
}

/**
 * Classifies one Request key over its pooled answers — the recorded answers of
 * every Run and replay, plus the Probe's live ones — as a pure function, so
 * every row is unit-tested without running anything:
 *
 * - `unprobed` when there are no live answers (the key was beyond the cap, or
 *   its pre-state could not be restored). Never reported as stable.
 * - `intermittent` when the pool holds both an error and a success — whatever
 *   the live repetitions alone would say (a rare failure recorded once on any
 *   Tape is recognised).
 * - `semantic` when the canonical texts differ, OR the post-state digests
 *   differ while the canonical texts agree: the tool did something different.
 *   Material.
 * - `cosmetic` when the canonical texts and the post-state digests agree but
 *   the raw texts differ: no new information.
 * - `stable` when everything agrees.
 */
export function classifyKey(
  recorded: readonly PooledAnswer[],
  live: readonly PooledAnswer[],
  volatileFields: readonly string[],
): KeyClassification {
  if (live.length === 0) return 'unprobed';
  const pooled = [...recorded, ...live];
  const errored = pooled.some((one) => one.isError);
  const succeeded = pooled.some((one) => !one.isError);
  if (errored && succeeded) return 'intermittent';
  const canonical = pooled.map((one) => canonicalForm(one.text, volatileFields));
  if (!allEqual(canonical)) return 'semantic';
  if (!allEqual(pooled.map((one) => one.stateDigest))) return 'semantic';
  return allEqual(pooled.map((one) => one.text)) ? 'stable' : 'cosmetic';
}

function allEqual(values: readonly string[]): boolean {
  return values.every((value) => value === values[0]);
}

// ---- collection: the keys and their recorded answers ------------------------

/** One answer as the walk collects it: the record's fields plus the pre-state
 *  and where its bytes are still to be found. */
interface CollectedAnswer extends RecordedAnswer {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  /** The workspace the question was asked in (contracts section 14 listing). */
  readonly preState: Snapshot;
  /** The Sample's clock offset, so a probe reproduces the child environment. */
  readonly clockOffsetMs: number;
  /** The kept sandbox the pre-state's bytes are read from. */
  readonly sandboxSource: string;
  readonly failingPath: boolean;
}

/** One Request key with every answer recorded for it, in walk order. */
interface CollectedKey {
  readonly requestKey: string;
  readonly questionKey: string;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly preState: Snapshot;
  readonly clockOffsetMs: number;
  onFailingPaths: boolean;
  readonly answers: CollectedAnswer[];
}

/** What walking the Tapes needs: everything but the probing. */
export interface ProbeWalkOptions {
  /** The loaded Task: its workspace tools are the transparent ones. */
  readonly task: LoadedTask;
  /** The Diagnosis's services. */
  readonly services: Services;
  /** The valid Runs, in collection order, with the verdicts Stage 0 recorded. */
  readonly runs: readonly { sampleId: string; outcome: Outcome }[];
  /** Stage 1b's replays, per failing Run: a replay's parent puts it on a failing path. */
  readonly replays: readonly {
    readonly parentSampleId: string;
    readonly samples: readonly { readonly sampleId: string }[];
  }[];
  /** The directory holding `samples/<id>`: each Run's Tape and kept sandbox. */
  readonly samplesDir: string;
  /** The directory holding `replays/<parentSampleId>/<n>`: each replay's Tape and kept sandbox. */
  readonly replaysDir: string;
}

/** What `probeRequests` needs (the options mirror `reverifyRuns` and
 *  `replayFailingRuns`, tickets 09 and 10). */
export interface ProbeOptions extends ProbeWalkOptions {
  /** The directory the Probe's sandboxes live in, `probe/<requestKey>/<n>`; created here. */
  readonly probeDir: string;
  /** Live repetitions per key on failing paths; twenty when omitted. */
  readonly probeFailingReps?: number;
  /** Live repetitions per key elsewhere; five when omitted. */
  readonly probeOtherReps?: number;
  /** How many keys not on failing paths are probed at most; thirty when omitted. */
  readonly probeOtherKeys?: number;
  /** Values whose occurrences never reach the record (the live provider's key, when there is one). */
  readonly secrets?: readonly string[];
}

/** Why one key could not be probed, for the caller to report. */
export interface ProbeProblem {
  readonly requestKey: string;
  readonly reason: string;
}

/** One key's experiment record (contracts section 17). */
export interface ProbeEntry {
  readonly requestKey: string;
  readonly questionKey: string;
  readonly tool: string;
  readonly args: JsonValue;
  readonly onFailingPaths: boolean;
  readonly recorded: readonly RecordedAnswer[];
  readonly live: readonly PooledAnswer[];
  readonly classification: KeyClassification;
  /**
   * How long the key's live repetitions took in all, on the injected clock:
   * each from the restore before it to the snapshot after it. Zero for a key
   * that was not probed. A repetition leaves no Tape, so this is where its
   * time lives.
   */
  readonly durationMs: number;
}

/** One Request key with its recorded answers, as the walk alone answers it —
 *  what a caller needs to validate an experiment record on disk. */
export interface ProbeKey {
  readonly requestKey: string;
  readonly questionKey: string;
  readonly tool: string;
  readonly args: JsonValue;
  readonly onFailingPaths: boolean;
  readonly recorded: readonly RecordedAnswer[];
}

/** What the whole experiment came to. */
export interface ProbeResult {
  /** One entry per Request key, in first-seen order across the walk. */
  readonly entries: readonly ProbeEntry[];
  /** The keys that could not be probed at all, and why. */
  readonly problems: readonly ProbeProblem[];
}

/**
 * Walks every Run's and every scripted replay's Tape and answers each Request
 * key with its recorded answers, in first-seen order. The walk half of the
 * Probe, on its own: the orchestrator uses it to check whether an experiment
 * record on disk already covers exactly these keys (the stage is free, so
 * anything else simply re-runs).
 */
export async function collectProbeKeys(options: ProbeWalkOptions): Promise<readonly ProbeKey[]> {
  const keys = await collectKeys(options);
  return [...keys.values()].map((key) => ({
    requestKey: key.requestKey,
    questionKey: key.questionKey,
    tool: key.tool,
    args: key.args as JsonValue,
    onFailingPaths: key.onFailingPaths,
    recorded: key.answers.map(recordedView),
  }));
}

/** One collected answer as the record names it (contracts section 17). */
function recordedView(answer: CollectedAnswer): RecordedAnswer {
  return {
    sampleId: answer.sampleId,
    step: answer.step,
    text: answer.text,
    stateDigest: answer.stateDigest,
    isError: answer.isError,
  };
}

/**
 * Runs Stage 2's experiment: walk every Run's and every scripted replay's Tape,
 * pool the answers of each opaque-tool Action by Request key, then probe — the
 * failing-path keys always, up to `probeOtherKeys` of the rest — by restoring
 * the pre-state and executing the tool live, a fresh restore and a fresh draw
 * seed every time, so only the tool's own nondeterminism is exposed.
 */
export async function probeRequests(options: ProbeOptions): Promise<ProbeResult> {
  const failingReps = options.probeFailingReps ?? PROBE_FAILING_REPS;
  const otherReps = options.probeOtherReps ?? PROBE_OTHER_REPS;
  const otherKeys = options.probeOtherKeys ?? PROBE_OTHER_KEYS;
  if (!Number.isInteger(failingReps) || failingReps < 1) {
    throw new ConfigurationError(`probeFailingReps must be an integer of at least 1, got ${failingReps}`);
  }
  if (!Number.isInteger(otherReps) || otherReps < 1) {
    throw new ConfigurationError(`probeOtherReps must be an integer of at least 1, got ${otherReps}`);
  }
  if (!Number.isInteger(otherKeys) || otherKeys < 0) {
    throw new ConfigurationError(`probeOtherKeys must be an integer of at least 0, got ${otherKeys}`);
  }

  // The walk: Runs in collection order, then the replays of each failing Run.
  // First-seen order over this walk is the keys' order, and it is stable
  // across resumes (the Tapes fix it).
  const keys = await collectKeys(options);

  // One pool for the whole stage, forked under a stable label: the draws are
  // reproducible from the Diagnosis's seed stream alone, one per probed
  // repetition, in key order.
  const pool = options.services.rng.fork(PROBE_SEED_LABEL);
  const keyList = [...keys.values()];
  // An observed tool's key is never probed, so it takes no slot of the cap:
  // the plan is made over the keys that can be probed (contracts section 24.7).
  const observed = new Set(
    (options.task.manifest.agent?.tools ?? []).filter((tool) => tool.mode === 'observed').map((tool) => tool.name),
  );
  const probeable = keyList.filter((key) => !observed.has(key.tool));
  const plan = plannedReps(probeable, failingReps, otherReps, otherKeys);
  const entries: ProbeEntry[] = [];
  const problems: ProbeProblem[] = [];
  let probeableIndex = 0;
  for (const key of keyList) {
    if (observed.has(key.tool)) {
      problems.push({ requestKey: key.requestKey, reason: observedToolReason(key.tool) });
      entries.push(entryOf(key, [], 'unprobed', 0));
      continue;
    }
    const planned = plan[probeableIndex]!;
    probeableIndex += 1;
    if (!planned.probed) {
      // A key beyond the cap is unprobed and never reported as stable.
      entries.push(entryOf(key, [], 'unprobed', 0));
      continue;
    }
    const blobs = await preStateContents(options.services, key);
    if (blobs === null) {
      problems.push({ requestKey: key.requestKey, reason: unreconstructableReason(key.tool) });
      entries.push(entryOf(key, [], 'unprobed', 0));
      continue;
    }
    const live: PooledAnswer[] = [];
    let durationMs = 0;
    for (let repetition = 1; repetition <= planned.reps; repetition += 1) {
      // The restore is part of the repetition, so its time is the
      // repetition's too, measured like a Tape measures a Sample's.
      const begun = options.services.clock.now();
      live.push(
        await probeOnce({
          task: options.task,
          caller: options.services,
          secrets: options.secrets ?? [],
          key,
          blobs,
          sandboxDir: path.join(options.probeDir, key.requestKey, String(repetition)),
          drawSeed: pool.int(2 ** 32),
        }),
      );
      durationMs += options.services.clock.now() - begun;
    }
    entries.push(entryOf(key, live, classifyKey(key.answers, live, options.task.manifest.volatileFields), durationMs));
  }
  return { entries, problems };
}

/** Reads a Tape and refuses one that does not verify: its answers cannot be pooled. */
async function readVerifiedTape(dir: string, services: Services, context: string): Promise<TapeReadResult> {
  const read = await readTape(dir, services);
  if (!read.ok) {
    throw new ApparatusError(`the Tape of ${context} does not verify; its answers cannot be pooled`);
  }
  return read;
}

/**
 * The walk itself: every Run's Tape, then every scripted replay's, pooling the
 * answers of each opaque-tool Action by Request key, first-seen order.
 */
async function collectKeys(options: ProbeWalkOptions): Promise<Map<string, CollectedKey>> {
  const workspaceNames = new Set<string>(options.task.manifest.workspaceTools);
  const keys = new Map<string, CollectedKey>();
  for (const run of options.runs) {
    const dir = path.join(options.samplesDir, run.sampleId);
    const read = await readVerifiedTape(dir, options.services, `Run ${run.sampleId}`);
    const answers = await walkTape(read, workspaceNames);
    collectInto(keys, answers, {
      sandboxSource: path.join(dir, 'fdx', run.sampleId),
      failingPath: run.outcome === 'fail',
    });
  }
  for (const replay of options.replays) {
    for (let index = 0; index < replay.samples.length; index += 1) {
      const dir = path.join(options.replaysDir, replay.parentSampleId, String(index + 1));
      const read = await readVerifiedTape(dir, options.services, `the replay of Run ${replay.parentSampleId}`);
      const answers = await walkTape(read, workspaceNames);
      collectInto(keys, answers, {
        sandboxSource: path.join(dir, 'fdx', replay.samples[index].sampleId),
        // A Sample whose parent is a failing Run sits on a failing path.
        failingPath: true,
      });
    }
  }
  return keys;
}

/** One opaque-tool Action as the Tape holds it, mid-walk. */
interface PendingAction {
  readonly toolCallId: string;
  readonly tool: string;
  readonly args: unknown;
  readonly step: number | null;
  readonly snapshots: Snapshot[];
}

/** One Sample's answers, before the walk says where their bytes live. */
type WalkedAnswer = Omit<CollectedAnswer, 'sandboxSource' | 'failingPath'>;

/**
 * Walks one Tape and collects every opaque-tool Action's recorded answer: the
 * observation that answered it, the pre-state snapshot taken before the tool
 * ran, and the post-state digest behind it (contracts section 14: snapshots
 * sit around every opaque call). Workspace-tool actions produce no key.
 */
async function walkTape(
  read: TapeReadResult,
  workspaceNames: ReadonlySet<string>,
): Promise<WalkedAnswer[]> {
  const started = read.events[0];
  if (started === undefined || started.kind !== 'sample_started') {
    throw new ApparatusError('a Tape without a sample_started event cannot be walked');
  }
  const startedData = started.data as { sampleId?: unknown; clockOffsetMs?: unknown };
  if (typeof startedData.sampleId !== 'string') {
    throw new ApparatusError('the sample_started event records no sample id');
  }
  const clockOffsetMs = typeof startedData.clockOffsetMs === 'number' ? startedData.clockOffsetMs : 0;

  const answers: WalkedAnswer[] = [];
  let pending: PendingAction | null = null;
  for (const event of read.events) {
    if (event.kind === 'action') {
      const data = event.data as { toolCallId?: unknown; name?: unknown; args?: unknown };
      if (typeof data.toolCallId !== 'string' || typeof data.name !== 'string') {
        throw new ApparatusError(
          `the Tape of Sample ${startedData.sampleId} records an Action without a tool call id or a name`,
        );
      }
      pending = workspaceNames.has(data.name)
        ? null
        : {
            toolCallId: data.toolCallId,
            tool: data.name,
            args: data.args,
            step: event.step,
            snapshots: [],
          };
      continue;
    }
    if (pending === null) continue;
    if (event.kind === 'snapshot') {
      pending.snapshots.push(
        checkedSnapshot(
          event.data,
          `the pre-state snapshot before "${pending.tool}" of Sample ${startedData.sampleId}`,
        ),
      );
      continue;
    }
    if (event.kind === 'observation') {
      const data = event.data as { toolCallId?: unknown; content?: unknown; isError?: unknown };
      if (data.toolCallId !== pending.toolCallId) {
        throw new ApparatusError(
          `the Tape of Sample ${startedData.sampleId} answers tool call ${String(data.toolCallId)} ` +
            `while tool call ${pending.toolCallId} is still open`,
        );
      }
      if (pending.snapshots.length < 2) {
        throw new ApparatusError(
          `the Tape of Sample ${startedData.sampleId} records an opaque Action of "${pending.tool}" ` +
            'without the snapshots taken around it; its pre-state is not recorded',
        );
      }
      const args = await resolveBlobRefs(pending.args, read.readBlob);
      if (!isPlainObject(args)) {
        throw new ApparatusError(
          `the Tape of Sample ${startedData.sampleId} records an Action of "${pending.tool}" ` +
            'whose arguments are not an object',
        );
      }
      const text = await resolveBlobRefs(data.content, read.readBlob);
      if (typeof text !== 'string') {
        throw new ApparatusError(
          `the Tape of Sample ${startedData.sampleId} records an answer of "${pending.tool}" that is not text`,
        );
      }
      answers.push({
        sampleId: startedData.sampleId,
        step: pending.step,
        tool: pending.tool,
        args,
        text,
        stateDigest: pending.snapshots[1].digest,
        isError: data.isError === true,
        preState: pending.snapshots[0],
        clockOffsetMs,
      });
      pending = null;
    }
  }
  return answers;
}

/** Adds one Sample's answers to the key map, creating keys in first-seen order. */
function collectInto(
  keys: Map<string, CollectedKey>,
  answers: readonly WalkedAnswer[],
  walk: { sandboxSource: string; failingPath: boolean },
): void {
  for (const answer of answers) {
    const keyOf = requestKey(answer.tool, answer.args, answer.preState.digest);
    let key = keys.get(keyOf);
    if (key === undefined) {
      key = {
        requestKey: keyOf,
        questionKey: questionKey(answer.tool, answer.args),
        tool: answer.tool,
        args: answer.args,
        preState: answer.preState,
        clockOffsetMs: answer.clockOffsetMs,
        onFailingPaths: false,
        answers: [],
      };
      keys.set(keyOf, key);
    }
    key.answers.push({ ...answer, sandboxSource: walk.sandboxSource, failingPath: walk.failingPath });
    if (walk.failingPath) key.onFailingPaths = true;
  }
}

/**
 * Every content-addressed byte the pre-state needs, from the kept sandboxes of
 * the Samples that recorded the key. The snapshot lists only hashes; the bytes
 * live on, and a file that none of them holds any more makes the key
 * unprobeable — answered as null, not as an abort.
 */
async function preStateContents(services: Services, key: CollectedKey): Promise<Map<string, Buffer> | null> {
  const merged = new Map<string, Buffer>();
  for (const source of new Set(key.answers.map((answer) => answer.sandboxSource))) {
    let contents: Map<string, Buffer>;
    try {
      contents = (await snapshotWithContents(services, source)).contents;
    } catch (cause) {
      throw new ApparatusError(
        `the kept sandbox of a Sample that recorded tool "${key.tool}" cannot be read at ${source}`,
        { cause },
      );
    }
    for (const [sha256, bytes] of contents) {
      if (!merged.has(sha256)) merged.set(sha256, bytes);
    }
  }
  const missing = key.preState.files.filter((file) => !merged.has(file.sha256));
  return missing.length === 0 ? merged : null;
}

/** One live repetition: fresh restore, fresh draw seed, the tool for real. */
async function probeOnce(input: {
  readonly task: LoadedTask;
  readonly caller: Services;
  readonly secrets: readonly string[];
  readonly key: CollectedKey;
  readonly blobs: Map<string, Buffer>;
  readonly sandboxDir: string;
  readonly drawSeed: number;
}): Promise<PooledAnswer> {
  const { task, caller, key } = input;
  const readBlob: ReadBlob = (sha256) => {
    const bytes = input.blobs.get(sha256);
    if (bytes === undefined) {
      throw new ApparatusError(
        `a file of the pre-state of tool "${key.tool}" (hash ${sha256}) is no longer available`,
      );
    }
    return bytes;
  };
  // A fresh restore every time: no repetition inherits another's side effects.
  await restore(caller, input.sandboxDir, key.preState, readBlob);
  // The Environment's own stream, seeded by this repetition's draw seed
  // exactly as a Run's is: a named command's FLAKEDX_SEED and a task tool's
  // forked rng both re-roll per repetition, and nothing else moves.
  const services: Services = {
    clock: caller.clock,
    sleeper: caller.sleeper,
    rng: createRng(input.drawSeed),
  };
  const tools = await createTools({
    task,
    sandbox: input.sandboxDir,
    services,
    clockOffsetMs: key.clockOffsetMs,
  });
  const tool = tools.find((one: Tool) => one.declaration.name === key.tool);
  if (tool === undefined) {
    throw new ApparatusError(
      `the Tape records an Action for tool "${key.tool}", which task ${task.manifest.id} no longer declares`,
    );
  }
  const result = await tool.invoke(key.args);
  const post = await snapshot(services, input.sandboxDir);
  return {
    text: redact(result.text, input.secrets),
    stateDigest: post.digest,
    isError: result.isError,
  };
}

/** One key's record entry (contracts section 17). */
function entryOf(
  key: CollectedKey,
  live: readonly PooledAnswer[],
  classification: KeyClassification,
  durationMs: number,
): ProbeEntry {
  return {
    requestKey: key.requestKey,
    questionKey: key.questionKey,
    tool: key.tool,
    args: key.args as JsonValue,
    onFailingPaths: key.onFailingPaths,
    recorded: key.answers.map(recordedView),
    live: [...live],
    classification,
    durationMs,
  };
}

/** Replaces every occurrence of every secret; an empty secret matches nothing. */
function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret !== '') out = out.split(secret).join('[redacted]');
  }
  return out;
}

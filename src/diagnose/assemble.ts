import { ApparatusError, resolveBlobRefs, type JsonValue } from '../core/index.ts';
import { isMaterial, type ProbeEntry, type RecordedAnswer, type ReverifyEntry } from '../experiments/index.ts';
import { detectionLimit, failureBound, rate } from '../stats/index.ts';
import type { TapeReadResult } from '../tape/index.ts';
import { decideProcedure, STAGE_NAMES, type AgentIdentity, type ProbeFinding, type ReplayFindingEntry } from './procedure.ts';
import type { DerivedState, Stage } from './state.ts';
import type {
  Diagnosis,
  DiagnosisCost,
  DiagnosisRun,
  DiagnoseConfig,
  DiagnosisStep,
  StageDuration,
  TapeAnswer,
} from './types.ts';

/**
 * Stage 0's reading (spec section J), the Diagnosis's cost over every Sample
 * of it, and the placing of the procedure's decision into the Diagnosis
 * (contracts section 18), as pure functions of persisted results. The
 * decision itself — verdicts, Attribution, Deciding steps, caveats, Detection
 * limit — is `procedure.ts`'s; what runs is only the reading of Tapes into
 * the shapes it decides over.
 */

/** What assembling a Diagnosis needs, all of it already measured. */
export interface AssembleInput {
  readonly diagnosisId: string;
  readonly task: { readonly id: string; readonly title: string; readonly hash: string };
  readonly config: DiagnoseConfig;
  readonly state: DerivedState;
  /** The valid Runs' Step summaries, covering exactly the state's valid Samples, in collection order. */
  readonly runs: DiagnosisRun[];
  /** Whether the stage the command asked for was reached. */
  readonly complete: boolean;
  /** Why it stopped, when it is not complete: 'budget', 'daily-limit', or the abort's words. */
  readonly stoppedReason: string | null;
  /** The last stage the procedure actually reached. */
  readonly reachedStage: Stage;
  /** Stage 1a's record, or null when Stage 1a did not run. */
  readonly reverify: readonly ReverifyEntry[] | null;
  /** Stage 1b's finding, or null when Stage 1b did not run. */
  readonly replays: readonly ReplayFindingEntry[] | null;
  /** Stage 2's finding, or null when Stage 2 did not run. */
  readonly probe: ProbeFinding | null;
  /** The Task's declared volatile fields, for comparing answers (contracts section 15). */
  readonly volatileFields: readonly string[];
  /** The Agent under diagnosis; the reference Agent when omitted (contracts section 24.8). */
  readonly agent?: AgentIdentity;
}

/** Assembles the Diagnosis (contracts section 18) from what the Tapes said. */
export function assembleDiagnosis(input: AssembleInput): Diagnosis {
  const { state } = input;
  const valid = state.samples.filter((sample) => sample.outcome !== null);
  const passes = valid.filter((sample) => sample.outcome === 'pass').length;
  const fails = valid.length - passes;
  // A Void the budget caused is not a replaced Void: it is a discard, and the
  // Diagnosis is incomplete anyway.
  const voids = state.samples.filter((sample) => sample.void !== null && sample.void !== 'budget').length;
  const n = valid.length;
  const measured = n > 0;
  if (input.runs.length !== n) {
    // The procedure decides over the Runs it is given; Stage 0 counts the
    // Samples. A Diagnosis where the two disagreed would contradict itself.
    throw new ApparatusError(
      `the Run summaries cover ${input.runs.length} of the ${n} valid Runs; the procedure cannot decide over fewer`,
    );
  }
  const completeness = {
    complete: input.complete,
    reachedStage: input.reachedStage,
    reason: input.complete ? null : (input.stoppedReason ?? 'stopped'),
  };

  const procedure = decideProcedure({
    runs: input.runs,
    reverify: input.reverify,
    replays: input.replays,
    probe: input.probe,
    config: input.config,
    completeness,
    volatileFields: input.volatileFields,
    agent: input.agent,
  });
  const verdictOf = new Map(procedure.attribution?.perRun.map((one) => [one.sampleId, one.verdict] as const));

  return {
    schemaVersion: 1,
    diagnosisId: input.diagnosisId,
    task: input.task,
    request: { config: input.config },
    completeness,
    stage0: {
      k: input.config.k,
      passes,
      fails,
      voids,
      rate: measured ? rate(passes, n) : null,
      failureBound: measured ? failureBound(fails, n) : null,
    },
    reverify:
      input.reverify === null
        ? { flakyVerifier: false, unstableRuns: [], notRechecked: [] }
        : reverifySummary(input.reverify),
    replays:
      input.replays === null
        ? null
        : {
            count: input.config.scriptedReplays,
            entries: input.replays.map((entry) => ({
              parentSampleId: entry.parentSampleId,
              passes: entry.samples.filter((sample) => sample.outcome === 'pass').length,
              anyPass: entry.anyPass,
              // A Run that was not replayed says so, and why (contracts section 24.7).
              ...(entry.replayable === false ? { replayed: false, reason: entry.notReplayed ?? 'unknown reason' } : {}),
            })),
          },
    probe: probeSummary(input),
    runs: input.runs.map((run) => ({ ...run, verdict: verdictOf.get(run.sampleId) ?? null })),
    attribution: procedure.attribution,
    decidingSteps: [...procedure.decidingSteps],
    caveats: [...procedure.caveats],
    detectionLimit: procedure.detectionLimit,
    cost: costOf(state, input),
    tapes: [
      ...state.samples.map((sample) => sample.sampleId),
      ...(input.replays ?? []).flatMap((entry) => entry.samples.map((sample) => sample.sampleId)),
    ],
  };
}

/** What a stage's executions are called, for the sentence that says they are not counted. */
const EXECUTIONS = { '1a': 're-checks', '1b': 'replays', '2': 'live repetitions' } as const;

/**
 * Stage 1a's summary for the Diagnosis. With no Run re-checked there is no
 * finding to make, so `flakyVerifier` is null rather than false: the reports
 * must not read "stable" there (review, finding 4).
 */
function reverifySummary(entries: readonly ReverifyEntry[]): Diagnosis['reverify'] {
  const rechecked = entries.filter((entry) => entry.repeats.length > 0);
  return {
    flakyVerifier: rechecked.length === 0 ? null : rechecked.some((entry) => entry.unstable),
    unstableRuns: rechecked.filter((entry) => entry.unstable).map((entry) => entry.sampleId),
    notRechecked: entries.filter((entry) => entry.repeats.length === 0).map((entry) => entry.sampleId),
  };
}

/** What the Diagnosis spent and how long it took, over every Sample of it, with what could not be counted said in words. */
function costOf(state: DerivedState, input: AssembleInput): DiagnosisCost {
  const sum = (values: readonly number[]): number => values.reduce((total, one) => total + one, 0);
  // What each stage's own record says, null for a stage that left none. The
  // re-checks and the live repetitions have no Tape: their time is in their
  // experiment records. The replays have Tapes, read like a Run's.
  const replays =
    input.replays === null
      ? null
      : {
          samples: input.replays.reduce((total, entry) => total + entry.samples.length, 0),
          requests: sum(input.replays.flatMap((entry) => entry.samples.map((sample) => sample.cost.requests))),
          tokens: sum(input.replays.flatMap((entry) => entry.samples.map((sample) => sample.cost.tokens))),
          durationMs: sum(input.replays.flatMap((entry) => entry.samples.map((sample) => sample.cost.durationMs))),
        };
  const byStage: readonly [Stage, { readonly samples: number; readonly durationMs: number } | null][] = [
    ['0', { samples: state.samples.length, durationMs: sum(state.samples.map((sample) => sample.durationMs)) }],
    [
      '1a',
      input.reverify === null
        ? null
        : {
            samples: sum(input.reverify.map((entry) => entry.repeats.length)),
            durationMs: sum(input.reverify.map((entry) => entry.durationMs)),
          },
    ],
    ['1b', replays],
    [
      '2',
      input.probe === null
        ? null
        : {
            samples: sum(input.probe.entries.map((entry) => entry.live.length)),
            durationMs: sum(input.probe.entries.map((entry) => entry.durationMs)),
          },
    ],
  ];
  const durationByStage: StageDuration[] = byStage.flatMap(([stage, one]) =>
    one === null ? [] : [{ stage, samples: one.samples, durationMs: one.durationMs }],
  );
  return {
    // A Model call spent is spent: a discarded Sample's requests are in what
    // the state says was spent. A replay consults no Model, so adds none.
    requests: state.spent.requests + (replays?.requests ?? 0),
    tokens: state.spent.tokens + (replays?.tokens ?? 0),
    durationMs: sum(durationByStage.map((one) => one.durationMs)),
    durationByStage,
    uncounted: uncountedOf(state, input),
  };
}

/**
 * What ran and is not in the cost's duration, in words. A Sample of Stage 0
 * that never finished its Tape has no recorded time, though its requests are
 * charged. A stage after 0 writes its record once, at its end: one that began
 * and did not complete left executions on no record at all, and the stages
 * after it never began. A stage that did not run made nothing, so it is not
 * here.
 */
function uncountedOf(state: DerivedState, input: AssembleInput): string[] {
  const out: string[] = [];
  const discarded = state.discarded.length;
  if (discarded > 0) {
    const one = discarded === 1;
    out.push(
      `${discarded} Sample${one ? '' : 's'} of Stage 0 ${one ? 'was' : 'were'} discarded unfinished: ` +
        `the Model requests ${one ? 'it' : 'they'} had made are counted, the time ${one ? 'it' : 'they'} ran for ` +
        `${one ? 'is' : 'are'} not.`,
    );
  }
  if (!input.complete) {
    for (const stage of ['1a', '1b', '2'] as const) {
      if (stage !== input.reachedStage) continue;
      const recorded = stage === '1a' ? input.reverify : stage === '1b' ? input.replays : input.probe;
      if (recorded !== null) continue;
      out.push(
        `Stage ${STAGE_NAMES[stage]} began but did not complete; the ${EXECUTIONS[stage]} it made before it stopped ` +
          'are not counted.',
      );
    }
  }
  return out;
}

/**
 * Stage 2's summary for the Diagnosis (the shape tickets 11 and 12 agree on):
 * the key and class counts, the material keys on failing paths — with their
 * pooled answers, since the report is generated from this JSON alone — and
 * the Detection limit over the live repetitions that ran.
 */
function probeSummary(input: AssembleInput): Diagnosis['probe'] {
  if (input.probe === null) return null;
  const entries = input.probe.entries;
  const byClass = {
    stable: count(entries, 'stable'),
    cosmetic: count(entries, 'cosmetic'),
    semantic: count(entries, 'semantic'),
    intermittent: count(entries, 'intermittent'),
    unprobed: count(entries, 'unprobed'),
  };
  const material = entries
    .filter(
      (entry): entry is ProbeEntry & { classification: 'intermittent' | 'semantic' } =>
        entry.onFailingPaths && isMaterial(entry.classification),
    )
    .map((entry) => ({
      requestKey: entry.requestKey,
      tool: entry.tool,
      classification: entry.classification,
      // The pooled answers, deduplicated: what actually differed, the evidence
      // the claim rests on, recorded first then live.
      answers: distinctAnswers(entry.recorded, entry.live),
    }));
  // The limit is over what ran: the fewest live repetitions any probed key on
  // a failing path received, and none at all when none was probed.
  const probed = entries.filter((entry) => entry.onFailingPaths && entry.live.length > 0);
  const fewest = probed.length === 0 ? 0 : Math.min(...probed.map((entry) => entry.live.length));
  return {
    keys: entries.length,
    byClass,
    materialOnFailingPaths: material.map((one) => one.requestKey),
    material,
    detectionLimit: fewest === 0 ? null : { trials: fewest, ...detectionLimit(fewest) },
  };
}

function count(entries: readonly ProbeEntry[], classification: ProbeEntry['classification']): number {
  return entries.filter((entry) => entry.classification === classification).length;
}

/** The pooled answers of one key, each distinct one once, in pool order. */
function distinctAnswers(
  recorded: readonly RecordedAnswer[],
  live: readonly { text: string; stateDigest: string; isError: boolean }[],
): { text: string; stateDigest: string; isError: boolean; origin: 'recorded' | 'live' }[] {
  const seen = new Set<string>();
  const out: { text: string; stateDigest: string; isError: boolean; origin: 'recorded' | 'live' }[] = [];
  const add = (answer: { text: string; stateDigest: string; isError: boolean }, origin: 'recorded' | 'live'): void => {
    const identity = JSON.stringify([answer.text, answer.stateDigest, answer.isError]);
    if (seen.has(identity)) return;
    seen.add(identity);
    out.push({ text: answer.text, stateDigest: answer.stateDigest, isError: answer.isError, origin });
  };
  for (const answer of recorded) add(answer, 'recorded');
  for (const answer of live) add(answer, 'live');
  return out;
}

/** Summarises one valid Run's Tape into the Diagnosis's `runs` entry. */
export async function summarizeRun(read: TapeReadResult): Promise<DiagnosisRun> {
  const started = read.events[0]?.data as { sampleId?: unknown } | undefined;
  const finished = read.events[read.events.length - 1]?.data as { outcome?: unknown; incomplete?: unknown } | undefined;
  // What the Driver wrote about the Agent itself: how it ended when it did
  // not finish, and the calls that were serialised or not recorded (contracts
  // sections 24.4, 24.6 and 24.9). Each is counted over the whole Tape.
  let crashed = false;
  let serializedCalls = 0;
  let undeclaredCalls = 0;
  for (const event of read.events) {
    if (event.kind !== 'note') continue;
    const data = event.data as Record<string, unknown>;
    if ('exit' in data) crashed = true;
    if ('serialized' in data) serializedCalls += 1;
    if ('undeclared' in data) undeclaredCalls += 1;
  }
  const steps = new Map<number, DiagnosisStep>();
  for (const derived of read.steps) {
    const observations: string[] = [];
    let isError = false;
    for (const observation of derived.observations) {
      const data = observation.data as { content?: unknown; isError?: unknown };
      observations.push(String(await resolveBlobRefs(data.content, (hash) => read.readBlob(hash))));
      if (data.isError === true) isError = true;
    }
    // A Step's own words are kept twice, for two readers. `message` is the
    // Model's text at every Step, for the HTML timeline: only those, since the
    // request's history stays on the Tape (contracts section 18). `text` is
    // the reply's, for the divergence (ticket 26): only where the Step made
    // no tool call, since a decision may talk and act at once. Both are read
    // through the Tape's blobs, like the Observations above, so a reply too
    // long to sit inline in a Tape's events is still read as its words.
    const decision = (derived.response.data as { decision?: { text?: unknown; actions?: unknown[] } }).decision;
    const said = await resolveBlobRefs(decision?.text, read.readBlob);
    const message = typeof said === 'string' ? said : null;
    const reply = message !== null && (decision?.actions?.length ?? 0) === 0;
    steps.set(derived.step, {
      step: derived.step,
      message,
      actions: [],
      observations,
      isError,
      ...(reply ? { text: message } : {}),
    });
  }
  const occurrences = new Map<string, number>();
  for (const { step, answer } of await answeredActions(read)) {
    const occurrence = (occurrences.get(answer.name) ?? 0) + 1;
    occurrences.set(answer.name, occurrence);
    const summary = step === null ? undefined : steps.get(step);
    summary?.actions.push({ ...answer, occurrence });
  }
  return {
    sampleId: typeof started?.sampleId === 'string' ? started.sampleId : '?',
    outcome: finished?.outcome === 'fail' ? 'fail' : 'pass',
    verdict: null,
    steps: [...steps.values()],
    stopped: crashed ? 'agent-crashed' : finished?.incomplete === true ? 'step-limit' : 'final',
    ...(serializedCalls > 0 ? { serializedCalls } : {}),
    ...(undeclaredCalls > 0 ? { undeclaredCalls } : {}),
  };
}

/**
 * Every Action a Tape holds with the answer it got, in tape order, each with
 * the Step it sat in: the Observation that answered it, and for an opaque
 * call the workspace digests of the snapshots taken around it (contracts
 * section 14). A workspace tool takes no snapshots, so its digests are null.
 * An error Observation on no Action — a malformed decision's — belongs to no
 * answer here. A replay's Tape is read the same way; its Step is null.
 */
export async function answeredActions(
  read: TapeReadResult,
): Promise<{ readonly step: number | null; readonly answer: TapeAnswer }[]> {
  const out: { step: number | null; answer: TapeAnswer }[] = [];
  let pending: { toolCallId: string; name: string; args: unknown; step: number | null; digests: string[] } | null =
    null;
  for (const event of read.events) {
    if (event.kind === 'action') {
      const data = event.data as { toolCallId?: unknown; name?: unknown; args?: unknown };
      if (typeof data.toolCallId !== 'string' || typeof data.name !== 'string') {
        throw new ApparatusError(`event ${event.seq} of the Tape records an Action without a tool call id or a name`);
      }
      pending = { toolCallId: data.toolCallId, name: data.name, args: data.args, step: event.step, digests: [] };
      continue;
    }
    if (pending === null) continue;
    if (event.kind === 'snapshot') {
      const digest = (event.data as { digest?: unknown }).digest;
      if (typeof digest === 'string') pending.digests.push(digest);
      continue;
    }
    if (event.kind !== 'observation') continue;
    const data = event.data as { toolCallId?: unknown; content?: unknown; isError?: unknown };
    if (data.toolCallId !== pending.toolCallId) {
      throw new ApparatusError(
        `the Tape answers tool call ${String(data.toolCallId)} while tool call ${pending.toolCallId} is still open`,
      );
    }
    const args = await resolveBlobRefs(pending.args, read.readBlob);
    const text = await resolveBlobRefs(data.content, read.readBlob);
    out.push({
      step: pending.step,
      answer: {
        name: pending.name,
        args: args as JsonValue,
        text: String(text),
        isError: data.isError === true,
        preStateDigest: pending.digests[0] ?? null,
        postStateDigest: pending.digests[1] ?? null,
      },
    });
    pending = null;
  }
  return out;
}

import { resolveBlobRefs } from '../core/index.ts';
import type { ProbeEntry, ProbeProblem, RecordedAnswer } from '../experiments/index.ts';
import { detectionLimit, failureBound, rate } from '../stats/index.ts';
import type { TapeReadResult } from '../tape/index.ts';
import type { DerivedState, Stage } from './state.ts';
import type { Diagnosis, DiagnosisAction, DiagnosisRun, DiagnoseConfig, DiagnosisStep } from './types.ts';

/**
 * The Stage 0 decision and the Stage 1a, 1b and 2 readings, as a pure function
 * of persisted results (spec section J): everything here is unit-tested without
 * running anything. The Attribution is decided only where the stages that ran
 * can decide it — f = 0 is not-flaky; everything else stays null with the
 * reason in a caveat, and the per-Run verdicts are ticket 12's.
 */

/** What Stage 1a found, or null when it did not run. */
export interface ReverifyFinding {
  /** Whether any Run's verdict failed to reproduce. */
  readonly flakyVerifier: boolean;
  /** The sample ids of the unstable Runs, in collection order. */
  readonly unstableRuns: readonly string[];
  /** How many Runs were actually re-checked, five re-checks each. */
  readonly rechecked: number;
}

/** What Stage 1b found, or null when it did not run. */
export interface ReplaysFinding {
  /** How many replays each failing Run got. */
  readonly count: number;
  /** One entry per failing Run, in collection order. */
  readonly entries: readonly {
    readonly parentSampleId: string;
    readonly passes: number;
    readonly anyPass: boolean;
  }[];
}

/** What Stage 2 found, or null when it did not run. */
export interface ProbeFinding {
  /** The record's entries, in first-seen order (contracts section 17). */
  readonly entries: readonly ProbeEntry[];
  /** The keys whose pre-state could not be reconstructed, and why. */
  readonly problems: readonly ProbeProblem[];
}

/** What assembling a Diagnosis needs, all of it already measured. */
export interface AssembleInput {
  readonly diagnosisId: string;
  readonly task: { readonly id: string; readonly title: string; readonly hash: string };
  readonly config: DiagnoseConfig;
  readonly state: DerivedState;
  /** The valid Runs' Step summaries, in the state's collection order. */
  readonly runs: DiagnosisRun[];
  /** Whether the stage the command asked for was reached. */
  readonly complete: boolean;
  /** Why it stopped, when it is not complete: 'budget', 'daily-limit', or the abort's words. */
  readonly stoppedReason: string | null;
  /** The last stage the procedure actually reached. */
  readonly reachedStage: Stage;
  /** Stage 1a's finding, or null when Stage 1a did not run. */
  readonly reverify: ReverifyFinding | null;
  /** Stage 1b's finding, or null when Stage 1b did not run. */
  readonly replays: ReplaysFinding | null;
  /** Stage 2's finding, or null when Stage 2 did not run. */
  readonly probe: ProbeFinding | null;
}

/** The Agent caveat every report carries (ADR-0002). */
const AGENT_CAVEAT = "Results describe FlakeDx's reference Agent (profile a1), not any other agent.";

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

  const caveats: string[] = [];
  if (!measured) {
    caveats.push('No valid Run completed, so no pass rate or bound is computed.');
  } else if (fails === 0) {
    // not-flaky: the one Attribution Stage 0 decides on its own.
  } else if (input.reverify === null) {
    // Stage 1a did not run: the reading defers to it, naming that it was the
    // ask, not this version, that stopped here (stage 1a exists as of ticket 09).
    caveats.push(
      fails === n
        ? `All ${n} Runs failed. A systematic failure is only pronounced after stages 1a and above, which this Diagnosis was not asked to run.`
        : `Flaky: ${fails} of ${n} Runs failed. Attribution is decided by stages 1a and above, which this Diagnosis was not asked to run.`,
    );
  } else if (input.probe !== null) {
    // Stage 2 ran: every experiment stage this version has exists and ran.
    // What is still missing is the verdict table itself, ticket 12's.
    caveats.push(
      fails === n
        ? `All ${n} Runs failed. The verdict is decided by the procedure after stage 2, which this version does not implement.`
        : `Flaky: ${fails} of ${n} Runs failed. The verdict is decided by the procedure after stage 2, which this version does not implement.`,
    );
  } else if (!input.complete && input.reachedStage === '2') {
    // Stage 2 began but did not complete: nothing it gathered is a finding.
    caveats.push(
      fails === n
        ? `All ${n} Runs failed. A systematic failure is only pronounced after stage 2, which began but did not complete.`
        : `Flaky: ${fails} of ${n} Runs failed.`,
    );
  } else if (input.replays !== null) {
    // Stage 1b ran and the ask stopped there (stage 2 exists as of ticket 11):
    // the reading defers to 2 the way it deferred to 1b before it existed.
    caveats.push(
      fails === n
        ? `All ${n} Runs failed. A systematic failure is only pronounced after stage 2 and above, which this Diagnosis was not asked to run.`
        : `Flaky: ${fails} of ${n} Runs failed.`,
    );
  } else if (!input.complete && input.reachedStage === '1b') {
    // Stage 1b began but did not complete: nothing it gathered is a finding.
    caveats.push(
      fails === n
        ? `All ${n} Runs failed. A systematic failure is only pronounced after stages 1b and above, which began but did not complete.`
        : `Flaky: ${fails} of ${n} Runs failed.`,
    );
  } else {
    // Stage 1a ran and the ask stopped there (stage 1b exists as of ticket 10):
    // the reading defers to 1b the way it deferred to 1a before it existed.
    caveats.push(
      fails === n
        ? `All ${n} Runs failed. A systematic failure is only pronounced after stages 1b and above, which this Diagnosis was not asked to run.`
        : `Flaky: ${fails} of ${n} Runs failed.`,
    );
  }
  if (input.reverify !== null) {
    const skipped = n - input.reverify.rechecked;
    if (skipped > 0) {
      caveats.push(
        `${skipped} of ${n} Runs could not be re-checked: their final workspace could not be restored ` +
          'from what the Verifier left behind.',
      );
    }
  }
  if (input.probe !== null) {
    const unprobed = input.probe.entries.filter((entry) => entry.classification === 'unprobed').length;
    if (unprobed > 0) {
      caveats.push(
        `${unprobed} of ${input.probe.entries.length} Request keys were not probed: at most ` +
          `${input.config.probeOtherKeys} keys off the failing paths are taken, and a key whose pre-state ` +
          'survives nowhere is skipped. An unprobed key is never reported as stable.',
      );
    }
    for (const problem of input.probe.problems) {
      const tool = input.probe.entries.find((entry) => entry.requestKey === problem.requestKey)?.tool ?? 'a tool';
      caveats.push(
        `The recorded question to "${tool}" could not be probed: ${problem.reason}.`,
      );
    }
  }
  if (!input.complete) {
    caveats.push(stoppedCaveat(input.stoppedReason));
  }
  caveats.push(AGENT_CAVEAT);

  return {
    schemaVersion: 1,
    diagnosisId: input.diagnosisId,
    task: input.task,
    request: { config: input.config },
    completeness: {
      complete: input.complete,
      reachedStage: input.reachedStage,
      reason: input.complete ? null : (input.stoppedReason ?? 'stopped'),
    },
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
        ? { flakyVerifier: false, unstableRuns: [] }
        : {
            flakyVerifier: input.reverify.flakyVerifier,
            unstableRuns: [...input.reverify.unstableRuns],
          },
    replays:
      input.replays === null
        ? null
        : {
            count: input.replays.count,
            entries: input.replays.entries.map((entry) => ({
              parentSampleId: entry.parentSampleId,
              passes: entry.passes,
              anyPass: entry.anyPass,
            })),
          },
    probe: probeSummary(input),
    runs: input.runs,
    attribution:
      measured && fails === 0
        ? {
            value: 'not-flaky',
            perRun: [],
            counts: { 'environment-direct': 0, 'environment-indirect': 0, model: 0 },
          }
        : null,
    decidingSteps: [],
    caveats,
    detectionLimit: measured ? { trials: n, ...detectionLimit(n) } : null,
    cost: {
      requests: state.spent.requests,
      tokens: state.spent.tokens,
      durationMs: state.samples.reduce((total, sample) => total + sample.durationMs, 0),
    },
    tapes: state.samples.map((sample) => sample.sampleId),
  };
}

function stoppedCaveat(reason: string | null): string {
  if (reason === 'budget') {
    return 'Incomplete: the request budget ran out before Stage 0 could finish.';
  }
  if (reason === 'daily-limit') {
    return 'Incomplete: the provider daily allowance ran out before Stage 0 could finish.';
  }
  if (reason === 'three consecutive Voids') {
    return 'Incomplete: three consecutive Voids aborted the collection.';
  }
  return `Incomplete: ${reason ?? 'stopped'}.`;
}

/**
 * Stage 2's summary for the Diagnosis (the shape tickets 11 and 12 agree on):
 * the key and class counts, the material keys on failing paths — with their
 * pooled answers, since the report is generated from this JSON alone — and
 * the Detection limit over the failing-path repetitions.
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
        entry.onFailingPaths && (entry.classification === 'intermittent' || entry.classification === 'semantic'),
    )
    .map((entry) => ({
      requestKey: entry.requestKey,
      tool: entry.tool,
      classification: entry.classification,
      // The pooled answers, deduplicated: what actually differed, the evidence
      // the claim rests on, recorded first then live.
      answers: distinctAnswers(entry.recorded, entry.live),
    }));
  return {
    keys: entries.length,
    byClass,
    materialOnFailingPaths: material.map((one) => one.requestKey),
    material,
    detectionLimit: {
      trials: input.config.probeFailingReps,
      ...detectionLimit(input.config.probeFailingReps),
    },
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
  const finished = read.events[read.events.length - 1]?.data as { outcome?: unknown } | undefined;
  const occurrences = new Map<string, number>();
  const steps: DiagnosisStep[] = [];
  for (const derived of read.steps) {
    const actions: DiagnosisAction[] = [];
    for (const action of derived.actions) {
      const data = action.data as { name?: unknown; args?: unknown };
      const name = typeof data.name === 'string' ? data.name : '?';
      const occurrence = (occurrences.get(name) ?? 0) + 1;
      occurrences.set(name, occurrence);
      actions.push({
        name,
        args: (await resolveBlobRefs(data.args, (hash) => read.readBlob(hash))) as DiagnosisAction['args'],
        occurrence,
      });
    }
    const observations: string[] = [];
    let isError = false;
    for (const observation of derived.observations) {
      const data = observation.data as { content?: unknown; isError?: unknown };
      observations.push(String(await resolveBlobRefs(data.content, (hash) => read.readBlob(hash))));
      if (data.isError === true) isError = true;
    }
    steps.push({ step: derived.step, actions, observations, isError });
  }
  return {
    sampleId: typeof started?.sampleId === 'string' ? started.sampleId : '?',
    outcome: finished?.outcome === 'fail' ? 'fail' : 'pass',
    verdict: null,
    steps,
  };
}

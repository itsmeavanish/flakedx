import { detectionLimit, failureBound, rate } from '../stats/index.ts';
import type { TapeReadResult } from '../tape/index.ts';
import type { DerivedState } from './state.ts';
import type { Diagnosis, DiagnosisAction, DiagnosisRun, DiagnoseConfig, DiagnosisStep } from './types.ts';

/**
 * The Stage 0 decision, as a pure function of persisted results (spec section
 * J): everything here is unit-tested without running anything. At this ticket
 * the Attribution is decided only where Stage 0 alone can decide it — f = 0 is
 * not-flaky — and every other reading stays null with the reason in a caveat.
 */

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
  } else if (fails === n) {
    caveats.push(
      `All ${n} Runs failed. A systematic failure is only pronounced after stages 1a and above, which this version does not implement.`,
    );
  } else {
    caveats.push(
      `Flaky: ${fails} of ${n} Runs failed. Attribution is decided by stages 1a and above, which this version does not implement.`,
    );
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
      reachedStage: '0',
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
    reverify: { flakyVerifier: false, unstableRuns: [] },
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
        args: (await resolveBlobs(data.args, read)) as DiagnosisAction['args'],
        occurrence,
      });
    }
    const observations: string[] = [];
    let isError = false;
    for (const observation of derived.observations) {
      const data = observation.data as { content?: unknown; isError?: unknown };
      observations.push(String(await resolveBlobs(data.content, read)));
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

/** Replaces `{ blob, bytes }` references with the content they name. */
async function resolveBlobs(value: unknown, read: TapeReadResult): Promise<unknown> {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolveBlobs(item, read));
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as { blob?: unknown; bytes?: unknown };
    if (typeof record.blob === 'string' && typeof record.bytes === 'number') {
      return read.readBlob(record.blob);
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      out[key] = await resolveBlobs(item, read);
    }
    return out;
  }
  return value;
}

// Review fixture kit (throwaway): builders modelled on src/diagnose/procedure.test.ts,
// so every demonstration feeds the real `decideProcedure` the same shapes its own tests do.
import { requestKey, type KeyClassification, type ProbeEntry, type ReverifyEntry } from '../../../src/experiments/index.ts';
import type { Outcome } from '../../../src/tape/index.ts';
import type {
  DiagnosisAction,
  DiagnosisRun,
  DiagnosisStep,
  NextActionView,
  ProcedureInput,
  ReplayFindingEntry,
} from '../../../src/diagnose/index.ts';
import type { JsonValue } from '../../../src/core/index.ts';

type Digest = string;
export const PRE: Digest = '1'.repeat(64);
export const POST_OK: Digest = '2'.repeat(64);
export const POST_ERR: Digest = '3'.repeat(64);

export interface AnswerSpec {
  readonly text: string;
  readonly isError?: boolean;
  readonly pre?: Digest | null;
  readonly post?: Digest | null;
}

export function action(name: string, args: JsonValue, spec: AnswerSpec): DiagnosisAction {
  return {
    name,
    args,
    occurrence: 0,
    text: spec.text,
    isError: spec.isError === true,
    preStateDigest: spec.pre === undefined ? PRE : spec.pre,
    postStateDigest: spec.post === undefined ? POST_OK : spec.post,
  };
}

export function step(number: number, ...actions: DiagnosisAction[]): DiagnosisStep {
  return {
    step: number,
    actions,
    observations: actions.map((one) => one.text),
    isError: actions.some((one) => one.isError),
  };
}

/** A reply Step: no Action, the Model's own words. */
export function reply(number: number, text: string): DiagnosisStep {
  return { step: number, actions: [], observations: [], isError: false, message: text, text };
}

/** A malformed decision: no Action, an error Observation. */
export function malformed(number: number, reason: string): DiagnosisStep {
  return { step: number, actions: [], observations: [reason], isError: true, message: null };
}

export function run(sampleId: string, outcome: Outcome, steps: readonly DiagnosisStep[], stopped: 'final' | 'step-limit' = 'final'): DiagnosisRun {
  const seen = new Map<string, number>();
  return {
    sampleId,
    outcome,
    verdict: null,
    stopped,
    steps: steps.map((one) => ({
      ...one,
      actions: one.actions.map((oneAction) => {
        const occurrence = (seen.get(oneAction.name) ?? 0) + 1;
        seen.set(oneAction.name, occurrence);
        return { ...oneAction, occurrence };
      }),
    })),
  };
}

const other = (outcome: Outcome): Outcome => (outcome === 'pass' ? 'fail' : 'pass');

/** Stage 1a over these Runs: every verdict reproduces, except the unstable ones' (2 of 5). */
export function reverifyOf(runs: readonly DiagnosisRun[], unstable: readonly string[] = []): ReverifyEntry[] {
  return runs.map((one) => {
    const isUnstable = unstable.includes(one.sampleId);
    return {
      sampleId: one.sampleId,
      originalOutcome: one.outcome,
      repeats: Array.from({ length: 5 }, (_, index) => (isUnstable && (index === 1 || index === 3) ? other(one.outcome) : one.outcome)),
      unstable: isUnstable,
      durationMs: 50,
    };
  });
}

export interface ReplayAnswer {
  readonly text: string;
  readonly isError?: boolean;
  readonly post?: Digest;
}

export function replaysOf(
  runs: readonly DiagnosisRun[],
  byRun: Readonly<Record<string, readonly { outcome: Outcome; answers?: readonly ReplayAnswer[] }[]>> = {},
  count = 12,
): ReplayFindingEntry[] {
  const out: ReplayFindingEntry[] = [];
  for (const one of runs) {
    if (one.outcome !== 'fail') continue;
    const specs = byRun[one.sampleId] ?? Array.from({ length: count }, () => ({ outcome: 'fail' as const }));
    const samples = specs.map((spec, index) => ({
      sampleId: `r-${one.sampleId}-${index + 1}`,
      outcome: spec.outcome,
      cost: { requests: 0, tokens: 0, durationMs: 30 },
      answers: one.steps.flatMap((aStep) => aStep.actions).map((parent, position) => {
        const override = spec.answers?.[position];
        return {
          name: parent.name,
          args: parent.args,
          text: override?.text ?? parent.text,
          isError: override?.isError ?? parent.isError,
          preStateDigest: parent.preStateDigest,
          postStateDigest: override?.post ?? parent.postStateDigest,
        };
      }),
    }));
    out.push({ parentSampleId: one.sampleId, mode: 'flat', samples, anyPass: samples.some((sample) => sample.outcome === 'pass') });
  }
  return out;
}

export function keyOf(tool: string, args: JsonValue = {}, pre: Digest = PRE): string {
  return requestKey(tool, args as Record<string, unknown>, pre);
}

export interface KeySpec {
  readonly tool: string;
  readonly args?: JsonValue;
  readonly pre?: Digest;
  readonly classification: KeyClassification;
  readonly onFailingPaths?: boolean;
  readonly recorded?: number;
  readonly live?: number;
}

export function key(spec: KeySpec): ProbeEntry {
  const n = (count: number | undefined): number => count ?? (spec.classification === 'unprobed' ? 2 : 1);
  const liveCount = spec.classification === 'unprobed' ? 0 : (spec.live ?? 20);
  return {
    requestKey: keyOf(spec.tool, spec.args, spec.pre),
    questionKey: 'q'.repeat(64),
    tool: spec.tool,
    args: spec.args ?? {},
    onFailingPaths: spec.onFailingPaths ?? true,
    recorded: Array.from({ length: n(spec.recorded) }, (_, index) => ({
      sampleId: `s-recorded${index}`,
      step: 1,
      text: 'a recorded answer',
      stateDigest: POST_OK,
      isError: false,
    })),
    live: Array.from({ length: liveCount }, () => ({ text: 'a live answer', stateDigest: POST_OK, isError: false })),
    classification: spec.classification,
    durationMs: liveCount * 20,
  };
}

export function inputOf(overrides: Partial<ProcedureInput> & { readonly runs: readonly DiagnosisRun[] }): ProcedureInput {
  const { runs } = overrides;
  return {
    reverify: reverifyOf(runs),
    replays: replaysOf(runs),
    probe: { entries: [], problems: [] },
    config: {
      k: runs.length,
      maxStage: '2',
      provider: null,
      model: null,
      maxRequests: null,
      scriptedReplays: 12,
      probeFailingReps: 20,
      probeOtherReps: 5,
      probeOtherKeys: 30,
    },
    completeness: { complete: true, reachedStage: '2', reason: null },
    volatileFields: [],
    ...overrides,
  };
}

/** One write_file Run whose workspace is what `content` says. */
export function writingRun(sampleId: string, outcome: Outcome, content = 'kumquat'): DiagnosisRun {
  return run(
    sampleId,
    outcome,
    [
      step(1, action('write_file', { path: 'answer.txt', content }, { text: `wrote ${content.length} bytes to answer.txt`, pre: null, post: null })),
      reply(2, 'The answer file is written.'),
    ],
  );
}

export const WROTE: (content: string) => NextActionView = (content: string) => ({ tool: 'write_file', args: { path: 'runtime.txt', content } });

export function show(label: string, value: unknown): void {
  console.log(`\n=== ${label}`);
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

// ---- assembling a whole Diagnosis, so the reports can be rendered from it ----
import { assembleDiagnosis } from '../../../src/diagnose/index.ts';
import { diagnosisToMarkdown } from '../../../src/report/index.ts';
import { diagnosisToHtml } from '../../../src/report/index.ts';

export function assemble(input: ProcedureInput, overrides: Partial<Parameters<typeof assembleDiagnosis>[0]> = {}) {
  return assembleDiagnosis({
    diagnosisId: 'd-000000000000',
    task: { id: 'fixture-task', title: 'Fixture task', hash: 'a'.repeat(64) },
    config: input.config,
    state: {
      samples: input.runs.map((one, index) => ({
        sampleId: one.sampleId,
        kind: 'run',
        outcome: one.outcome,
        void: null,
        incomplete: false,
        requests: 4,
        tokens: 60,
        durationMs: 100,
        finishedAtMs: index,
      })),
      discarded: [],
      spent: { requests: 4 * input.runs.length, tokens: 60 * input.runs.length },
    },
    runs: input.runs,
    complete: input.completeness.complete,
    stoppedReason: input.completeness.reason,
    reachedStage: input.completeness.reachedStage,
    reverify: input.reverify,
    replays: input.replays,
    probe: input.probe,
    volatileFields: input.volatileFields,
    ...overrides,
  });
}

export function markdown(input: ProcedureInput): string {
  return diagnosisToMarkdown(assemble(input));
}

export function html(input: ProcedureInput): string {
  return diagnosisToHtml(assemble(input));
}

/** The lines of `text` that match `pattern`, with the line before for context. */
export function grep(text: string, pattern: RegExp): string[] {
  return text.split('\n').filter((line) => pattern.test(line));
}

import { failureBound } from '../stats/index.ts';
// Types only: diagnose renders nothing itself, and writes the reports this
// module produces, so report must not depend on it at run time.
import type {
  DecidingAction,
  Diagnosis,
  DiagnosisAttribution,
  DiagnosisDecidingStep,
  ModelTrials,
} from '../diagnose/index.ts';

/**
 * The sentences both reports say (contracts section 21): the Markdown and the
 * HTML report render the same Diagnosis, so what they assert about it — the
 * headline, the Attribution in words, whether the failing Runs agree, the
 * Detection limit — is decided here once and only laid out differently.
 */

/** The procedure's stage order, for "is this stage at least that one". */
const STAGE_ORDER = ['0', '1a', '1b', '2'] as const;

/** Whether `reached` is at least `wanted` in the procedure's order. */
export function stageAtLeast(
  reached: Diagnosis['completeness']['reachedStage'],
  wanted: '1a' | '1b' | '2',
): boolean {
  return STAGE_ORDER.indexOf(reached) >= STAGE_ORDER.indexOf(wanted);
}

/** The headline: the reading of Stage 0, the Verifier's finding once known, and the Attribution. */
export function headlineText(diagnosis: Diagnosis): string {
  const { stage0 } = diagnosis;
  const n = stage0.passes + stage0.fails;
  if (n === 0) return 'No valid Run completed.';
  if (stage0.fails === 0) {
    return `Not flaky: 0 of ${n} Runs failed. The unseen failure rate is at most ${fixed(stage0.failureBound)} (95%, one-sided).`;
  }
  const f = stage0.fails;
  const attribution = diagnosis.attribution;
  const flakyVerifierLine =
    stageAtLeast(diagnosis.completeness.reachedStage, '1a') && diagnosis.reverify.flakyVerifier
      ? ` The Verifier is flaky: ${diagnosis.reverify.unstableRuns.length} of ${n} verdicts did not reproduce.`
      : '';
  if (f === n) {
    // Every Run failed. The Attribution says whether that is a systematic
    // failure or a flaky one every draw of Stage 0 happened to lose.
    const value = attribution?.value ?? 'undetermined';
    if (value === 'systematic') {
      return (
        `All ${n} Runs failed. Systematic: no failing Run has an Environment verdict, and the unseen pass rate ` +
        `is at most ${fixed(failureBound(stage0.passes, n))} (95%, one-sided).${flakyVerifierLine}`
      );
    }
    const decided = environmentVerdicts(attribution);
    const reading =
      value === 'undetermined'
        ? `All ${n} Runs failed. Not yet called systematic.`
        : `All ${n} Runs failed, but the failure is not systematic: ${decided} of ${f} failing Runs ` +
          'have an Environment verdict.';
    return `${reading}${flakyVerifierLine} Attribution: ${attributionText(diagnosis)}.`;
  }
  return `Flaky: ${f} of ${n} Runs failed.${flakyVerifierLine} Attribution: ${attributionText(diagnosis)}.`;
}

function environmentVerdicts(attribution: DiagnosisAttribution | null): number {
  if (attribution === null) return 0;
  return attribution.counts['environment-direct'] + attribution.counts['environment-indirect'];
}

/** The Attribution in words: its value, and how the failing Runs divide. */
export function attributionText(diagnosis: Diagnosis): string {
  const f = diagnosis.stage0.fails;
  const failing = `of ${f} failing Run${f === 1 ? '' : 's'}`;
  const attribution = diagnosis.attribution;
  if (attribution === null) return `undetermined — ${f === 1 ? '1 failing Run has' : `all ${f} failing Runs have`} no verdict`;
  const { value, counts, perRun } = attribution;
  switch (value) {
    case 'not-flaky':
      return 'not-flaky';
    case 'environment-direct':
      return `Environment (direct) — ${counts['environment-direct']} ${failing}`;
    case 'environment-indirect':
      return `Environment (indirect) — ${counts['environment-indirect']} ${failing}`;
    case 'model':
      return (
        `Model — ${counts.model} ${failing}; ` +
        'nothing in the Environment was shown to differ between passing and failing'
      );
    case 'mixed':
      return (
        `mixed — ${counts['environment-direct']} Environment (direct), ` +
        `${counts['environment-indirect']} Environment (indirect), ${counts.model} Model`
      );
    case 'systematic':
      return 'systematic';
    case 'undetermined': {
      const undecided = perRun.filter((one) => one.verdict === null);
      const settled = perRun.filter((one) => one.verdict !== null);
      const decided = settled.map((one) => `${one.sampleId} is ${one.verdict}`).join('; ');
      return (
        `undetermined — ${undecided.length} ${failing} ${undecided.length === 1 ? 'has' : 'have'} no verdict` +
        ` (${undecided.map((one) => one.sampleId).join(', ')})` +
        (settled.length > 0 ? `; ${decided}` : '')
      );
    }
  }
}

/** Whether any failing Run carries a Model verdict: only then does a report say that a Model verdict assigns no blame. */
export function hasModelVerdict(diagnosis: Diagnosis): boolean {
  return diagnosis.attribution?.perRun.some((one) => one.verdict === 'model') === true;
}

/** The Detection limit over a number of trials, as one sentence. */
export function detectionLimitText(
  limit: { readonly trials: number; readonly at50: number; readonly at95: number },
  trialsInWords: string,
): string {
  return `Detection limit over ${limit.trials} trials${trialsInWords}: ${limitRates(limit)}`;
}

/** The Probe's Detection limit: over the live repetitions each key on a failing path got, not over trials. */
export function probeLimitText(limit: { readonly trials: number; readonly at50: number; readonly at95: number }): string {
  return `Detection limit over ${limit.trials} live repetitions per failing-path key: ${limitRates(limit)}`;
}

/** The two rates a Detection limit is made of: the one missed half the time, and the one missed in 19 of 20. */
function limitRates(limit: { readonly at50: number; readonly at95: number }): string {
  return `a misbehaviour rate of ${fixed(limit.at50)} would still be missed half the time, ${fixed(limit.at95)} in 19 of 20 diagnoses.`;
}

/** What a Model verdict's trials count, as a list: "12 replays, 0 live probes, 0 recorded answers …"; null when the count is not recorded. */
export function trialsNamed(trials: ModelTrials | null): string | null {
  if (trials === null) return null;
  return (
    `${trials.replays} replays, ${trials.liveProbes} live probes, ` +
    `${trials.recordedAnswers} recorded answers at the Request keys on this Run's path`
  );
}

/** The same, in parentheses, to follow a count of trials in a sentence. */
export function trialsInWords(trials: ModelTrials | null): string {
  const named = trialsNamed(trials);
  return named === null ? '' : ` (${named})`;
}

/** The Model that answered: the Task's own Policy Model, a preset's default, or a named provider and model. */
export function modelName(diagnosis: Diagnosis): string {
  const { provider, model } = diagnosis.request.config;
  if (provider === null) return 'the Task policy Model';
  return model === null ? `${provider} (preset default)` : `${provider}/${model}`;
}

export function rateText(proportion: number | undefined, interval: { lower: number; upper: number } | null): string {
  if (proportion === undefined || interval === null) return '— (no valid Run)';
  return `${fixed(proportion)} (95% Wilson interval ${fixed(interval.lower)} to ${fixed(interval.upper)})`;
}

export function fixed(value: number | null): string {
  return value === null ? '—' : value.toFixed(4);
}

/** Actions as a Deciding step names them: "build_report (call 1), write_file (call 1)". */
export function named(actions: readonly DecidingAction[]): string {
  return actions.map((action) => `${action.tool} (call ${action.occurrence})`).join(', ');
}

/** The Steps a Deciding step names, each with its own Actions: the entry's Actions are shared out among the Steps in order, as many as each Step's answers. */
export function stepsWithActions(
  entry: DiagnosisDecidingStep,
  steps: readonly { readonly step: number; readonly count: number }[],
): { readonly step: number; readonly actions: readonly DecidingAction[] }[] {
  let cursor = 0;
  return steps.map(({ step, count }) => {
    const actions = entry.actions.slice(cursor, cursor + count);
    cursor += count;
    return { step, actions };
  });
}

function sameActions(a: readonly DecidingAction[], b: readonly DecidingAction[]): boolean {
  return (
    a.length === b.length &&
    a.every((action, index) => {
      const other = b[index];
      return other !== undefined && other.tool === action.tool && other.occurrence === action.occurrence;
    })
  );
}

/**
 * Whether the failing Runs agree on their Deciding steps. A local twin of the
 * diagnose module's `decidingStepsSummary`: this module's dependency on
 * `diagnose` is type-only (ticket 07), and `diagnose` imports this one to
 * write the report. To be lifted into `core` when a module that may import
 * `diagnose` needs it.
 */
export function agreementText(diagnosis: Diagnosis): string {
  const failing = diagnosis.runs.filter((run) => run.outcome === 'fail').map((run) => run.sampleId);
  const decided = failing.filter((sampleId) => diagnosis.decidingSteps.some((entry) => entry.sampleId === sampleId));
  const perRun = decided.map((sampleId) => ({
    sampleId,
    actions: diagnosis.decidingSteps.find((entry) => entry.sampleId === sampleId && entry.actions.length > 0)?.actions ?? [],
  }));
  const withSteps = perRun.filter((one) => one.actions.length > 0);
  const pending = failing.filter((sampleId) => !decided.includes(sampleId));
  const pendingText =
    pending.length === 0 ? '' : ` (${pending.map((sampleId) => `Run ${sampleId}`).join(', ')} has no verdict yet.)`;
  const agree = perRun.every((one) => sameActions(one.actions, perRun[0]?.actions ?? []));
  if (agree) {
    return withSteps.length > 0
      ? `The failing Runs agree on the Deciding step: ${named(withSteps[0]!.actions)}.${pendingText}`
      : `The failing Runs agree: none has a Deciding step.${pendingText}`;
  }
  return (
    'The failing Runs disagree on the Deciding step: ' +
    perRun.map((one) => `Run ${one.sampleId} names ${one.actions.length > 0 ? named(one.actions) : 'none'}`).join('; ') +
    '.'
  );
}

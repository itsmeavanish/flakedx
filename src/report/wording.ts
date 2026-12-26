import { failureBound } from '../stats/index.ts';
// Types only: diagnose renders nothing itself, and writes the reports this
// module produces, so report must not depend on it at run time.
import type {
  DecidingAction,
  Diagnosis,
  DiagnosisAttribution,
  DiagnosisDecidingStep,
  Divergence,
  ModelTrials,
  NoNextAction,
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

// ---- where a Model verdict's Run first differs (ticket 26) --------------------

/**
 * Why a Run's Model took no next Action, as the Reaction split shows it. An
 * absent reason is a Diagnosis written before 2026-12-26, when a null there
 * meant only that the Run ended.
 */
export function noNextActionText(reason: NoNextAction | undefined): string {
  switch (reason) {
    case 'reply':
      return 'nothing — it replied with no tool call';
    case 'malformed':
      return 'nothing — its next decision could not be executed';
    case 'step-limit':
      return 'nothing — the Run stopped at its Step limit';
    default:
      return 'nothing — the Run ended';
  }
}

/**
 * Stage 1a's two sentences: what was re-checked, and what the re-checks
 * showed. Never "every Run" or "stable" while a Run was not re-checked
 * (review, finding 4): until 2026-12-26 a stage that could restore no
 * workspace printed the whole experiment — "every Run's verdict reproduced
 * over five re-checks" — over nothing.
 */
export function reverifySaid(
  reverify: Diagnosis['reverify'],
  runs: number,
): { readonly whatRan: string; readonly finding: string } {
  const notRechecked = reverify.notRechecked ?? [];
  const rechecked = runs - notRechecked.length;
  const one = notRechecked.length === 1;
  const whatRan =
    notRechecked.length === 0
      ? "Every Run's final workspace was restored and the Verifier ran five more times, each from a fresh restore and a fresh seed."
      : rechecked === 0
        ? "No Run's final workspace could be restored from what the Verifier left behind, so the Verifier was re-checked on none."
        : `${rechecked} of ${runs} Runs' final workspaces were restored and the Verifier ran five more times on each, from a fresh ` +
          `restore and a fresh seed; ${notRechecked.length} ${one ? 'was' : 'were'} beyond restore, so not re-checked.`;
  const finding =
    reverify.flakyVerifier === null
      ? 'The Verifier is neither shown stable nor shown flaky: no re-check was made.'
      : reverify.flakyVerifier
        ? `The Verifier is flaky: ${reverify.unstableRuns.length} of ${runs} Runs' verdicts did not reproduce over five re-checks each.`
        : notRechecked.length === 0
          ? "The Verifier is stable: every Run's verdict reproduced over five re-checks from a fresh restore."
          : `Every re-checked verdict reproduced (${rechecked} of ${runs} Runs); the ${notRechecked.length} not re-checked ${one ? 'is' : 'are'} shown neither way.`;
  return { whatRan, finding };
}

/**
 * The Deciding step of a Verifier route (contracts section 21, amended
 * 2026-12-26). The route holds whenever the Verifier's verdict on the Run's
 * final workspace did not reproduce; which way it did not reproduce is said,
 * because the two read very differently. Until 2026-12-26 every such Step read
 * "The workspace was not the difference; the Verifier was", which only the
 * first case supports (review, finding 2).
 */
export function verifierStepSaid(repeats: readonly string[]): string {
  const r = repeats.length;
  // Only a failing Run has a Deciding step: a re-check that passed is one that differed from the Run's verdict.
  const passed = repeats.filter((one) => one === 'pass').length;
  if (r === 0) return 'verifier: no Step. The Verifier could not be re-checked on this workspace.';
  if (2 * passed > r) {
    return (
      `verifier: no Step. The Verifier passed the Run's final workspace in ${passed} of ${r} re-checks: ` +
      'the workspace was acceptable to it, and its verdict here was the difference.'
    );
  }
  return (
    `verifier: no Step. The Verifier's verdict did not reproduce — it passed the Run's final workspace in ` +
    `${passed} of ${r} re-checks and failed it in ${r - passed} — but most re-checks confirm the failure: ` +
    "a lenient Verifier can let wrong work through, and the failure may be the work's."
  );
}

/** What the comparison is and is not, said after it; the lead says where it is read from. */
export const DIVERGENCE_NOTE =
  'Read from the Tapes: the earliest Step at which the Run differs from every passing Run that reached it. A difference, not a demonstrated cause.';

/**
 * Where a Model verdict's Run first differs from every passing Run, as one
 * sentence in three parts: so each report can lay out the Step its own way —
 * the HTML page links it into the Run's timeline — while both say the same
 * words. Read in order: `before` ("at "), the Step ("Step 2"), `after` (" this
 * Run replied …"). `at` is that Step's number. Where the Run differs nowhere
 * there is no Step, and the sentence is "nowhere." and why.
 */
export function divergenceSaid(divergence: Divergence): {
  readonly before: string;
  readonly step: string;
  readonly after: string;
  readonly at: number | null;
} {
  const many = `${divergence.comparedWith} passing Run${divergence.comparedWith === 1 ? '' : 's'}`;
  if (divergence.kind === 'none') {
    return {
      before: '',
      step: 'nowhere.',
      after:
        divergence.comparedWith === 0
          ? ' There was no passing Run to compare with.'
          : ` No Step separates this Run from every passing Run (${many} compared).`,
      at: null,
    };
  }
  const step = divergence.step ?? 0;
  // A Run stopped at its Step limit differs after its last Step: that is the Step named.
  const named = divergence.kind === 'step-limit' ? step - 1 : step;
  const at = (preposition: string): { readonly before: string; readonly step: string; readonly at: number } => ({
    before: `${preposition} `,
    step: `Step ${named}`,
    at: named,
  });
  switch (divergence.kind) {
    case 'step-limit':
      return {
        ...at('after'),
        after: ` this Run reached its Step limit and stopped, where every passing Run went on (${many}).`,
      };
    case 'action':
      return {
        ...at('at'),
        after: ` this Run took a different Action from every passing Run that reached it (${many}).`,
      };
    case 'malformed':
      return {
        ...at('at'),
        // "Did otherwise", as the reply case says: a passing Run that reached the Step may have replied there (review, finding 13).
        after: ` this Run made ${divergence.run}, where every passing Run that reached it did otherwise (${many}).`,
      };
    default:
      return {
        ...at('at'),
        after: ` this Run ${divergence.run}, where every passing Run that reached it did otherwise (${many}).`,
      };
  }
}

/** The failing Run's side of the comparison, on one line: what it did at the Step, and its own words there in quotes when it gave any. */
export function divergenceOwn(divergence: Divergence): string {
  return divergence.text === null ? divergence.run : `${divergence.run} — "${divergence.text}"`;
}

/** The Detection limit over a number of trials, as one sentence. */
export function detectionLimitText(
  limit: { readonly trials: number; readonly at50: number; readonly at95: number },
  trialsInWords: string,
): string {
  return `Detection limit over ${limit.trials} trials${trialsInWords}: ${limitRates(limit)}`;
}

/**
 * What Stage 2 asked, in one sentence, from the counts (contracts section 21,
 * amended 2026-12-26): every key, some of them with the rest named, or none.
 * Until then the section opened with "every recorded question … was asked
 * again" whether or not any was (review, finding 8).
 */
export function probeAskedSaid(probe: NonNullable<Diagnosis['probe']>): string {
  const asked = probe.keys - probe.byClass.unprobed;
  const how =
    ' — the pre-state restored, the tool executed live, a fresh restore and a fresh draw seed each time — ' +
    'and the answers pooled with every answer the Tapes already held';
  if (probe.byClass.unprobed === 0) return `Every recorded question to an opaque tool was asked of the Environment again${how}`;
  if (asked === 0) {
    return (
      `No recorded question to an opaque tool was asked of the Environment again: all ${probe.keys} Request ` +
      `${probe.keys === 1 ? 'key was' : 'keys were'} not probed, and nothing was executed live`
    );
  }
  return (
    `${asked} of ${probe.keys} recorded questions to opaque tools were asked of the Environment again${how}; ` +
    `${probe.byClass.unprobed} ${probe.byClass.unprobed === 1 ? 'was' : 'were'} not probed`
  );
}

/** The Probe's Detection limit: over the live repetitions each key on a failing path got, not over trials. */
export function probeLimitText(limit: { readonly trials: number; readonly at50: number; readonly at95: number }): string {
  return `Detection limit over ${limit.trials} live repetitions per failing-path key: ${limitRates(limit)}`;
}

/**
 * The two rates a Detection limit is made of: the one missed half the time,
 * and the one found in 19 of 20 Diagnoses — `(1 − at95)^trials` is 0.05 — so
 * missed about once in 20. Until 2026-12-26 the second clause read "…, at95
 * in 19 of 20 diagnoses" under the first clause's verb, which said the
 * opposite (review, finding 6).
 */
function limitRates(limit: { readonly at50: number; readonly at95: number }): string {
  return (
    `a misbehaviour rate of ${fixed(limit.at50)} would still be missed half the time; ` +
    `a rate of ${fixed(limit.at95)} would be missed about once in 20 diagnoses.`
  );
}

/** What a Model verdict's trials count, as a list: "12 replays, 0 live probes, 0 recorded answers …"; null when the count is not recorded. */
export function trialsNamed(trials: ModelTrials | null): string | null {
  if (trials === null) return null;
  return (
    `${trials.replays} replays, ${trials.liveProbes} live probes, ` +
    `${trials.recordedAnswers} recorded answers at the Request keys on this Run's path that were not a replay's`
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
    pending.length === 0
      ? ''
      : ` (${pending.map((sampleId) => `Run ${sampleId}`).join(', ')} ${pending.length === 1 ? 'has' : 'have'} no verdict yet.)`;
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

// ---- the cost ----------------------------------------------------------------

/**
 * Why a Diagnosis is incomplete, as the words after "Incomplete:": the reason
 * with "stopped by" before it — unless the reason already says so, as the
 * orchestrator's own phrase for a failure does ("stopped by a failure"), which
 * printed as "stopped by stopped by a failure" until 2026-12-26 (review,
 * finding 16).
 */
export function incompleteBecause(reason: string | null): string {
  const why = reason ?? 'the unknown';
  return /^(stopped|halted|cut|aborted)\b/.test(why) ? why : `stopped by ${why}`;
}

/**
 * The cost in words (ticket 27). The duration line says exactly what it
 * counts: the whole, and the same time stage by stage with how many Samples of
 * each. It is in whole milliseconds, as the Diagnosis holds it, so the parts
 * add up to the whole. While any Sample ran that is not in it, the line does
 * not say "all Samples", and each thing left out is said in a sentence of its
 * own. The page and the Markdown say the same words.
 */
export function costText(diagnosis: Diagnosis): {
  readonly requests: number;
  readonly tokens: number;
  /** The duration line, as a sentence: "12159 ms across all Samples: stage 0's 10 Runs (1427 ms), …". */
  readonly duration: string;
  /** What ran and is not in the duration, each in a sentence; empty when the duration covers every Sample. */
  readonly uncounted: readonly string[];
} {
  // Read as partial: the type says otherwise, but a Diagnosis recorded before
  // ticket 27 holds Stage 0's time alone and no stage breakdown (the live
  // evidence committed under docs/evidence/ is one). It is rendered as what
  // it is, and the line says so.
  const held = diagnosis.cost as Partial<Diagnosis['cost']>;
  const cost = {
    requests: required(held.requests, 'requests'),
    tokens: required(held.tokens, 'tokens'),
    durationMs: required(held.durationMs, 'durationMs'),
  };
  if (held.durationByStage === undefined || held.uncounted === undefined) {
    return {
      ...cost,
      duration: `${milliseconds(cost.durationMs)} across Stage 0's Samples (recorded before the cost covered every stage)`,
      uncounted: [],
    };
  }
  const parts = held.durationByStage.map(
    (one) => `stage ${one.stage}'s ${stageSamples(one, diagnosis)} (${milliseconds(one.durationMs)})`,
  );
  const scope = held.uncounted.length === 0 ? 'across all Samples' : 'across the Samples that are recorded';
  return {
    ...cost,
    duration: `${milliseconds(cost.durationMs)} ${scope}${parts.length > 0 ? `: ${parts.join(', ')}` : ''}`,
    uncounted: held.uncounted,
  };
}

/** A cost field every Diagnosis has had since the first; a file without it is not rendered as a number. */
function required<T>(value: T | undefined, field: string): T {
  if (value === undefined) throw new Error(`the Diagnosis's cost has no ${field}; it is not a Diagnosis this version can render`);
  return value;
}

/** A stage's Samples by their number and kind: "10 Runs", "1 Run and 1 Void", "50 Verifier re-checks", "12 Scripted replays", "20 live probes". */
export function stageSamples(one: Diagnosis['cost']['durationByStage'][number], diagnosis: Diagnosis): string {
  const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;
  switch (one.stage) {
    case '0': {
      // Stage 0's Samples are its valid Runs and its Voids, a budget Void included.
      const runs = diagnosis.stage0.passes + diagnosis.stage0.fails;
      const voids = one.samples - runs;
      return voids === 0 ? plural(runs, 'Run') : runs === 0 ? plural(voids, 'Void') : `${plural(runs, 'Run')} and ${plural(voids, 'Void')}`;
    }
    case '1a':
      return plural(one.samples, 'Verifier re-check');
    case '1b':
      return plural(one.samples, 'Scripted replay');
    case '2':
      return plural(one.samples, 'live probe');
  }
}

/** A duration in whole milliseconds, as the Diagnosis holds it: no rounding, so the parts of the cost line add up to its whole. */
export function milliseconds(durationMs: number): string {
  return `${durationMs} ms`;
}

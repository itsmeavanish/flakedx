import type { Diagnosis } from '../diagnose/index.ts';
import { rate } from '../stats/index.ts';
import type { Attribution, TaskDecidingStep, TaskExpected } from '../task/index.ts';
import type { BenchCost, BenchReplicate, BenchResult, BenchScored } from './types.ts';
import { ATTRIBUTIONS } from './types.ts';

/**
 * Scoring (contracts section 22): pure functions from a Diagnosis to its
 * replicate record, from records to a file's totals, and from result files to
 * the numbers the score table prints. No clock, no randomness, no filesystem:
 * the same functions score a Diagnosis still in memory and one read back from
 * `diagnosis.json`, through the facts they share.
 *
 * Nothing here decides whether a result is good. A replicate that says
 * `not-flaky` where the Task expects Environment (direct) is recorded as
 * incorrect, in those words, and lands in the confusion matrix off the
 * diagonal: that is a measurement of the procedure, not something to smooth.
 */

/**
 * The result file's cost: what was spent, and whether the time is whole. The
 * Diagnosis's own cost carries more (ticket 27); the result file keeps its
 * three fields and carries that one fact across.
 */
function costOf(cost: Diagnosis['cost']): BenchCost {
  const spent = { requests: cost.requests, tokens: cost.tokens, durationMs: cost.durationMs };
  return cost.uncounted.length === 0 ? spent : { ...spent, timeIncomplete: true };
}

/** The cost of a Diagnosis that wrote none. */
const NO_COST: BenchCost = { requests: 0, tokens: 0, durationMs: 0 };

/**
 * Everything scoring reads of one Diagnosis. `factsOf` derives it from a
 * Diagnosis in memory; the benchmark derives it from `diagnosis.json` on disk
 * through a shape check, so both score the same way.
 */
export interface DiagnosisFacts {
  /** Whether the Diagnosis reached the stage it was asked for. */
  readonly complete: boolean;
  /** Why it is incomplete, in its own words; null when it is complete. */
  readonly reason: string | null;
  /** Its `attribution.value`; null when it never had one. */
  readonly attribution: Attribution | null;
  /**
   * The Deciding steps it names: the Actions of every `decidingSteps` entry
   * that names any, one list per entry in the Diagnosis's order.
   */
  readonly namedSteps: readonly (readonly TaskDecidingStep[])[];
  readonly cost: BenchCost;
  /** The Samples that were Void and replaced. */
  readonly voids: number;
}

/** Reads the facts scoring needs from a Diagnosis. */
export function factsOf(diagnosis: Diagnosis): DiagnosisFacts {
  return {
    complete: diagnosis.completeness.complete,
    reason: diagnosis.completeness.reason,
    attribution: diagnosis.attribution?.value ?? null,
    namedSteps: diagnosis.decidingSteps
      .filter((entry) => entry.actions.length > 0)
      .map((entry) => entry.actions.map((action) => ({ tool: action.tool, occurrence: action.occurrence }))),
    cost: costOf(diagnosis.cost),
    voids: diagnosis.stage0.voids,
  };
}

/** One Diagnosis to score. */
export interface ScoreInput {
  /** The Diagnosis directory's name. */
  readonly diagnosisId: string;
  /** The Diagnosis's facts, or null when it wrote none. */
  readonly facts: DiagnosisFacts | null;
  /** What the manifest declares the correct Diagnosis to be. */
  readonly expected: TaskExpected;
  /** The error that aborted the Diagnosis, when one did. */
  readonly failure?: { readonly class: string; readonly message: string } | null;
}

/**
 * Scores one Diagnosis against its Task's expectation (contracts section 22,
 * as built). Only a complete Diagnosis is scored; an incomplete one is kept,
 * with the reason it stopped, and is never right or wrong.
 */
export function scoreDiagnosis(input: ScoreInput): BenchReplicate {
  const { facts, expected } = input;
  const complete = facts?.complete === true;
  const attribution = facts?.attribution ?? null;
  // Not scored means not scored: partial evidence names no Deciding step.
  const named = complete && facts !== null ? facts.namedSteps : [];
  const decidingExpected = expected.decidingStep;
  return {
    diagnosisId: input.diagnosisId,
    attribution,
    expected: expected.attribution,
    correct: complete ? attribution === expected.attribution : null,
    decidingExpected,
    decidingActual: singleStep(named),
    decidingRank: rankOf(decidingExpected, named),
    cost: facts?.cost ?? NO_COST,
    complete,
    stopped: complete ? null : stoppedOf(input),
    decidingNamed: named.length > 0,
    voids: facts?.voids ?? 0,
  };
}

function stoppedOf(input: ScoreInput): string {
  if (input.failure != null) return `a failure: ${input.failure.class}: ${input.failure.message}`;
  return input.facts?.reason ?? 'interrupted';
}

/** The one step every named list names, when they are all the same single Action; else null. */
function singleStep(named: readonly (readonly TaskDecidingStep[])[]): TaskDecidingStep | null {
  const first = named[0];
  if (first === undefined || first.length !== 1) return null;
  return named.every((list) => sameList(list, first)) ? first[0]! : null;
}

/** Where the expected step sits among the named lists, 1-based; null when none is expected or none has it. */
function rankOf(expected: TaskDecidingStep | null, named: readonly (readonly TaskDecidingStep[])[]): number | null {
  if (expected === null) return null;
  const index = named.findIndex((list) => list.some((step) => sameStep(step, expected)));
  return index < 0 ? null : index + 1;
}

/** Whether two Actions are the same Deciding step: the same tool, and the same call of it. */
export function sameStep(a: TaskDecidingStep | null, b: TaskDecidingStep | null): boolean {
  return a !== null && b !== null && a.tool === b.tool && a.occurrence === b.occurrence;
}

function sameList(a: readonly TaskDecidingStep[], b: readonly TaskDecidingStep[]): boolean {
  return a.length === b.length && a.every((step, index) => sameStep(step, b[index] ?? null));
}

/**
 * A file's `scored` totals, from its replicates. Complete replicates only:
 * `attributionTotal` is how many they are; `decidingTotal` counts those in
 * which the expectation or the Diagnosis names a Deciding step, so a
 * none-for-none match, which could not have failed, counts in neither.
 */
export function scoreTotals(replicates: readonly BenchReplicate[]): BenchScored {
  const scored = replicates.filter((one) => one.correct !== null);
  return {
    attributionCorrect: scored.filter((one) => one.correct === true).length,
    attributionTotal: scored.length,
    decidingCorrect: scored.filter((one) => sameStep(one.decidingExpected, one.decidingActual)).length,
    decidingTotal: scored.filter((one) => one.decidingExpected !== null || one.decidingNamed).length,
  };
}

/** `k` of `n`: the proportion with its Wilson interval. Over nothing, both are null: no proportion is printed over nothing. */
export interface Proportion {
  readonly k: number;
  readonly n: number;
  readonly proportion: number | null;
  readonly interval: { readonly lower: number; readonly upper: number } | null;
}

/** The proportion `k / n` with its 95% Wilson score interval, from the statistics module; `n` 0 gives no proportion. */
export function proportion(k: number, n: number): Proportion {
  if (n === 0) return { k: 0, n: 0, proportion: null, interval: null };
  const { proportion: value, lower, upper } = rate(k, n);
  return { k, n, proportion: value, interval: { lower, upper } };
}

/** The Deciding step of some scored replicates, each in exactly one of the four counts. */
export interface DecidingCounts {
  /** The expectation and the Diagnosis both name a Deciding step. */
  readonly bothName: number;
  /** Of those, the ones that name the same single step. */
  readonly bothNameAgree: number;
  /** A step was expected; the Diagnosis names none. */
  readonly expectedOnly: number;
  /** None was expected; the Diagnosis names at least one. */
  readonly actualOnly: number;
  /** None was expected and none was named: a match that could not have failed. */
  readonly neither: number;
  /** The Diagnosis names steps but no single one: the failing Runs disagree, or a Step names several Actions. */
  readonly noSingle: number;
}

/** Some replicates counted: a Task's, or every Task's. */
export interface Tally {
  /** Every replicate listed, scored or not. */
  readonly replicates: number;
  readonly scored: number;
  readonly notScored: number;
  /** Scored replicates whose Attribution is the expected one. */
  readonly attributionCorrect: number;
  /** `attributionCorrect` of `scored`. */
  readonly correct: Proportion;
  readonly deciding: DecidingCounts;
  /** `bothNameAgree` of `bothName`: the agreement over exactly the replicates where both sides name a step. */
  readonly decidingAgreement: Proportion;
  /** Summed over every replicate listed: what was spent, was spent. */
  readonly cost: BenchCost;
  readonly voids: number;
  /** Why each replicate that is not scored stopped: each reason once, in code point order. */
  readonly stopped: readonly { readonly reason: string; readonly count: number }[];
}

/** One Task's replicates counted. */
export interface TaskTally extends Tally {
  readonly taskId: string;
  readonly taskHash: string;
}

/** Expected against actual Attribution over scored replicates: `counts[row][column]`. */
export interface ConfusionMatrix {
  /** The expected values present, in the Attribution type's order. */
  readonly expected: readonly Attribution[];
  /** The actual values present, in the Attribution type's order. */
  readonly actual: readonly Attribution[];
  readonly counts: readonly (readonly number[])[];
}

/** Every result file, counted per Task and pooled. */
export interface BenchAggregate {
  readonly tasks: readonly TaskTally[];
  readonly matrix: ConfusionMatrix;
  readonly all: Tally;
}

/** Counts replicates: per Task in `results`, then all of them pooled, with the confusion matrix. */
export function aggregateResults(results: readonly BenchResult[]): BenchAggregate {
  return {
    tasks: results.map((result) => ({
      taskId: result.taskId,
      taskHash: result.taskHash,
      ...tallyOf(result.replicates),
    })),
    matrix: matrixOf(results),
    all: tallyOf(results.flatMap((result) => result.replicates)),
  };
}

function tallyOf(replicates: readonly BenchReplicate[]): Tally {
  const scored = replicates.filter((one) => one.correct !== null);
  // Counted in place, then handed out as the readonly shape.
  const deciding = { bothName: 0, bothNameAgree: 0, expectedOnly: 0, actualOnly: 0, neither: 0, noSingle: 0 };
  for (const one of scored) {
    const expectedNames = one.decidingExpected !== null;
    if (expectedNames && one.decidingNamed) {
      deciding.bothName += 1;
      if (sameStep(one.decidingExpected, one.decidingActual)) deciding.bothNameAgree += 1;
    } else if (expectedNames) {
      deciding.expectedOnly += 1;
    } else if (one.decidingNamed) {
      deciding.actualOnly += 1;
    } else {
      deciding.neither += 1;
    }
    if (one.decidingNamed && one.decidingActual === null) deciding.noSingle += 1;
  }
  const cost = replicates.reduce<BenchCost>(
    (total, one) => ({
      requests: total.requests + one.cost.requests,
      tokens: total.tokens + one.cost.tokens,
      durationMs: total.durationMs + one.cost.durationMs,
      // A pooled time is whole only when every replicate's is.
      ...(total.timeIncomplete === true || one.cost.timeIncomplete === true ? { timeIncomplete: true as const } : {}),
    }),
    { ...NO_COST },
  );
  const attributionCorrect = scored.filter((one) => one.correct === true).length;
  return {
    replicates: replicates.length,
    scored: scored.length,
    notScored: replicates.length - scored.length,
    attributionCorrect,
    correct: proportion(attributionCorrect, scored.length),
    deciding,
    decidingAgreement: proportion(deciding.bothNameAgree, deciding.bothName),
    cost,
    voids: replicates.reduce((total, one) => total + one.voids, 0),
    stopped: countBy(
      replicates.filter((one) => one.correct === null).map((one) => one.stopped ?? 'interrupted'),
    ),
  };
}

function countBy(reasons: readonly string[]): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([reason, count]) => ({ reason, count }));
}

function matrixOf(results: readonly BenchResult[]): ConfusionMatrix {
  const scored = results.flatMap((result) => result.replicates).filter((one) => one.correct !== null);
  // Both follow the order contracts section 18 lists the values in.
  const expected = ATTRIBUTIONS.filter((value) => scored.some((one) => one.expected === value));
  const actual = ATTRIBUTIONS.filter((value) => scored.some((one) => one.attribution === value));
  return {
    expected,
    actual,
    counts: expected.map((row) =>
      actual.map(
        (column) => scored.filter((one) => one.expected === row && one.attribution === column).length,
      ),
    ),
  };
}

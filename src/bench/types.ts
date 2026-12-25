import type { DiagnoseConfig } from '../diagnose/index.ts';
import type { Attribution, TaskDecidingStep } from '../task/index.ts';

/**
 * The benchmark result file (contracts section 22, as built in ticket 15).
 * One file per Task: every replicate the Task has, finished or not, and the
 * totals scored from them. The benchmark writes it; `bench report` reads it
 * and nothing else.
 */

/** The result file's schema version. */
export const BENCH_SCHEMA_VERSION = 1;

/**
 * The label every offline output carries, verbatim (ticket 15): what the
 * numbers are, so that no reader mistakes them for live-model accuracy.
 */
export const SIMULATION_LABEL = "simulation against each Task's Policy Model";

/** The sentence beside the label: what the offline result measures, and what it is not. */
export const SIMULATION_NOTE =
  "Measures the procedure against each Task's stated model of behaviour: the Policy Model its author wrote. " +
  'It is not an accuracy on real Models.';

/**
 * The label every live output carries, verbatim (ticket 16): each number
 * comes from one Diagnosis per Task against a real Model, so n is what it is.
 */
export const LIVE_LABEL = 'live: each replicate is one Diagnosis against a real Model';

/** The sentence beside the label: what a live result is, and how little of it there is. */
export const LIVE_NOTE =
  'Each number comes from the Diagnoses listed and from no others: read n beside every proportion. ' +
  'A Diagnosis is itself a random draw.';

/** The file name of a Task's result file, inside its directory under the result directory. */
export const RESULT_FILE = 'result.json';

/** The Attribution values of contracts section 18, in the order it lists them; the confusion matrix's rows and columns follow it. */
export const ATTRIBUTIONS: readonly Attribution[] = [
  'not-flaky',
  'systematic',
  'environment-direct',
  'environment-indirect',
  'model',
  'mixed',
  'undetermined',
];

/** What one replicate cost, as its Diagnosis recorded it. */
export interface BenchCost {
  readonly requests: number;
  readonly tokens: number;
  readonly durationMs: number;
  /**
   * Set only when the replicate's Diagnosis says its time leaves out Samples
   * that ran (its `uncounted`, ticket 27). Absent when the time is whole, and
   * in every result file written before this field existed.
   */
  readonly timeIncomplete?: true;
}

/** One replicate of one Task: one Diagnosis directory, scored. */
export interface BenchReplicate {
  /** The Diagnosis directory's name. */
  readonly diagnosisId: string;
  /** The Diagnosis's `attribution.value`; null when it never had one. */
  readonly attribution: Attribution | null;
  /** The manifest's `expected.attribution`. */
  readonly expected: Attribution;
  /** `attribution === expected`; null when the replicate is not scored. */
  readonly correct: boolean | null;
  /** The manifest's `expected.decidingStep`. */
  readonly decidingExpected: TaskDecidingStep | null;
  /** The one Deciding step the Diagnosis names for the Task, when it names exactly one; else null. */
  readonly decidingActual: TaskDecidingStep | null;
  /** The 1-based position of the expected step among the named lists that contain it; else null. */
  readonly decidingRank: number | null;
  readonly cost: BenchCost;
  /** Whether the Diagnosis reached the stage it was asked for. */
  readonly complete: boolean;
  /** Why an incomplete replicate stopped; null when it is complete. */
  readonly stopped: string | null;
  /** Whether the Diagnosis names any Deciding step. */
  readonly decidingNamed: boolean;
  /** The Samples that were Void and replaced (`stage0.voids`). */
  readonly voids: number;
}

/** The totals scored from a file's replicates. */
export interface BenchScored {
  readonly attributionCorrect: number;
  readonly attributionTotal: number;
  readonly decidingCorrect: number;
  readonly decidingTotal: number;
}

/** A Task's result file. */
export interface BenchResult {
  readonly schemaVersion: 1;
  readonly taskId: string;
  readonly taskHash: string;
  readonly mode: 'offline' | 'live';
  /** Null offline: the Task's own Policy Model, as a Diagnosis records the ask. */
  readonly provider: string | null;
  readonly model: string | null;
  readonly flakedxVersion: string;
  /** `SIMULATION_LABEL` for an offline file, exactly; `LIVE_LABEL` for one `bench live` wrote. */
  readonly label: string;
  /** The sentence beside the label: what the result measures and, offline, that it is not an accuracy on real Models. */
  readonly note: string;
  /** The ask every replicate of this file ran under. */
  readonly config: DiagnoseConfig;
  readonly replicates: readonly BenchReplicate[];
  readonly scored: BenchScored;
}

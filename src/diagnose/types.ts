import type { JsonValue } from '../core/index.ts';
import type { Rate } from '../stats/index.ts';
import type { Attribution } from '../task/index.ts';
import type { Outcome } from '../tape/index.ts';
import type { Stage } from './state.ts';

/**
 * The Diagnosis's shape (contracts section 18), as ticket 07 fills it: Stage 0
 * complete, every later field present but empty, and the Attribution decided
 * only where Stage 0 alone can decide it (not-flaky).
 */

/** The command line's ask, recorded in `request.json` and echoed in the Diagnosis. */
export interface DiagnoseConfig {
  readonly k: number;
  readonly maxStage: Stage;
  /** The preset name, or null: the Task's own Policy Model. */
  readonly provider: string | null;
  /** The model id, or null: the preset's (or the policy's) own. */
  readonly model: string | null;
  /** The request cap, or null: no cap. */
  readonly maxRequests: number | null;
}

/** What Stage 0 gathered (contracts section 18), with its statistics. */
export interface Stage0 {
  readonly k: number;
  readonly passes: number;
  readonly fails: number;
  readonly voids: number;
  /** The pass rate with its Wilson interval; null while no Run finished. */
  readonly rate: Rate | null;
  /** The one-sided exact upper bound on the failure rate; null while no Run finished. */
  readonly failureBound: number | null;
}

/** One Action as the Diagnosis names it: which tool, and which call of it. */
export interface DiagnosisAction {
  readonly name: string;
  readonly args: JsonValue;
  readonly occurrence: number;
}

/** One Step of a Run, summarised from its Tape. */
export interface DiagnosisStep {
  readonly step: number;
  readonly actions: DiagnosisAction[];
  readonly observations: string[];
  readonly isError: boolean;
}

/** One valid Run in the Diagnosis. */
export interface DiagnosisRun {
  readonly sampleId: string;
  readonly outcome: Outcome;
  /** The per-Run verdict of stages 1a+; null while only Stage 0 has run. */
  readonly verdict: 'environment-direct' | 'environment-indirect' | 'model' | null;
  readonly steps: DiagnosisStep[];
}

/** The Task's Attribution (contracts section 18); null until the evidence decides it. */
export interface DiagnosisAttribution {
  readonly value: Attribution;
  readonly perRun: { sampleId: string; verdict: string; basis: string[] }[];
  readonly counts: { 'environment-direct': number; 'environment-indirect': number; model: number };
}

/** The whole Diagnosis (contracts section 18). */
export interface Diagnosis {
  readonly schemaVersion: 1;
  readonly diagnosisId: string;
  readonly task: { readonly id: string; readonly title: string; readonly hash: string };
  readonly request: { readonly config: DiagnoseConfig };
  readonly completeness: { readonly complete: boolean; readonly reachedStage: Stage; readonly reason: string | null };
  readonly stage0: Stage0;
  readonly reverify: { readonly flakyVerifier: boolean; readonly unstableRuns: string[] };
  readonly runs: DiagnosisRun[];
  readonly attribution: DiagnosisAttribution | null;
  readonly decidingSteps: [];
  readonly caveats: string[];
  readonly detectionLimit: { readonly trials: number; readonly at50: number; readonly at95: number } | null;
  readonly cost: { readonly requests: number; readonly tokens: number; readonly durationMs: number };
  readonly tapes: string[];
}

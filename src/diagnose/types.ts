import type { JsonValue } from '../core/index.ts';
import type { Rate } from '../stats/index.ts';
import type { Attribution } from '../task/index.ts';
import type { Outcome } from '../tape/index.ts';
import type { Stage } from './state.ts';

/**
 * The Diagnosis's shape (contracts section 18), as tickets 07, 09, 10 and 11
 * fill it: Stage 0 complete, the findings of stages 1a, 1b and 2 where they
 * ran, every later field present but empty, and the Attribution decided only
 * where the stages that ran can decide it (not-flaky at Stage 0; the rest is
 * ticket 12).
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
  /** How many Scripted replays each failing Run gets (spec section H: 12). */
  readonly scriptedReplays: number;
  /** How many live Probe repetitions a key on a failing path gets (spec section H: 20). */
  readonly probeFailingReps: number;
  /** How many live Probe repetitions a key elsewhere gets (spec section H: 5). */
  readonly probeOtherReps: number;
  /** How many keys not on failing paths the Probe takes at most (spec section J: 30). */
  readonly probeOtherKeys: number;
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

/** One failing Run's Scripted replays as the Diagnosis carries them. */
export interface DiagnosisReplaysEntry {
  readonly parentSampleId: string;
  /** How many of the Run's replays passed. */
  readonly passes: number;
  readonly anyPass: boolean;
}

/** Stage 1b's finding; null when the stage did not run (ticket 10's addition to section 18). */
export interface DiagnosisReplays {
  /** How many replays each failing Run got (`config.scriptedReplays`). */
  readonly count: number;
  readonly entries: readonly DiagnosisReplaysEntry[];
}

/** Stage 2's classification counts, one per class (ticket 11's addition to section 18). */
export interface ProbeByClass {
  readonly stable: number;
  readonly cosmetic: number;
  readonly semantic: number;
  readonly intermittent: number;
  readonly unprobed: number;
}

/** One material key on a failing path, with the evidence the claim rests on. */
export interface DiagnosisProbeMaterial {
  readonly requestKey: string;
  readonly tool: string;
  readonly classification: 'intermittent' | 'semantic';
  /**
   * The pooled answers that differ, each distinct one once, recorded answers
   * first then live ones. The report is generated from the Diagnosis JSON
   * alone, so the evidence travels with the claim.
   */
  readonly answers: readonly {
    readonly text: string;
    readonly stateDigest: string;
    readonly isError: boolean;
    readonly origin: 'recorded' | 'live';
  }[];
}

/** Stage 2's finding; null when the stage did not run (ticket 11's addition to section 18). */
export interface DiagnosisProbe {
  /** How many Request keys the Tapes held. */
  readonly keys: number;
  readonly byClass: ProbeByClass;
  /** The material keys that sat on a failing path, in first-seen order. */
  readonly materialOnFailingPaths: readonly string[];
  /** Those same material keys, with their pooled differing answers. */
  readonly material: readonly DiagnosisProbeMaterial[];
  /** The Detection limit over the failing-path repetitions (`probeFailingReps`). */
  readonly detectionLimit: { readonly trials: number; readonly at50: number; readonly at95: number };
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
  readonly replays: DiagnosisReplays | null;
  readonly probe: DiagnosisProbe | null;
  readonly runs: DiagnosisRun[];
  readonly attribution: DiagnosisAttribution | null;
  readonly decidingSteps: [];
  readonly caveats: string[];
  readonly detectionLimit: { readonly trials: number; readonly at50: number; readonly at95: number } | null;
  readonly cost: { readonly requests: number; readonly tokens: number; readonly durationMs: number };
  readonly tapes: string[];
}

import type { JsonValue } from '../core/index.ts';
import type { Rate } from '../stats/index.ts';
import type { Attribution } from '../task/index.ts';
import type { Outcome } from '../tape/index.ts';
import type { Stage } from './state.ts';

/**
 * The Diagnosis's shape (contracts section 18), as tickets 07, 09, 10, 11 and
 * 12 fill it: Stage 0 complete, the findings of stages 1a, 1b and 2 where they
 * ran, and the procedure's decision (spec section J) — the per-Run verdicts,
 * the Attribution, the Deciding steps, the caveats and the Detection limit —
 * over whatever stages ran.
 */

/** The command line's ask, recorded in `request.json` and echoed in the Diagnosis. */
import type { Divergence } from './divergence.ts';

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

/**
 * One Action as a Tape records it, with the answer it got (CONTEXT.md: an
 * Action is a Tool invocation the Model requested; an Observation is what the
 * Tool returned for it).
 */
export interface TapeAnswer {
  readonly name: string;
  readonly args: JsonValue;
  /** The Observation text that answered the Action. */
  readonly text: string;
  /** Whether that Observation was an error. */
  readonly isError: boolean;
  /**
   * The digest of the workspace before the call: an opaque call's pre-state,
   * the state half of its Request key. Null for a workspace tool, which takes
   * no snapshots (contracts section 14).
   */
  readonly preStateDigest: string | null;
  /** The digest of the workspace after the call; null for a workspace tool. */
  readonly postStateDigest: string | null;
}

/** One Action as the Diagnosis names it: which tool, and which call of it. */
export interface DiagnosisAction extends TapeAnswer {
  /** Which call of that tool this is, counted over the whole Run. */
  readonly occurrence: number;
}

/** One Step of a Run, summarised from its Tape. */
export interface DiagnosisStep {
  readonly step: number;
  /**
   * The Model's own text for this Step — what it said beside its Actions, not
   * the history it was shown (contracts section 18, ticket 14) — null when the
   * Model sent none. Absent in a Diagnosis written before ticket 14. It is at
   * every Step; `text` below is the same words at a Step that made no tool
   * call, kept for the divergence.
   */
  readonly message?: string | null;
  readonly actions: DiagnosisAction[];
  /** Every Observation of the Step in order, a malformed decision's errors included. */
  readonly observations: string[];
  readonly isError: boolean;
  /** The decision's own text, when the Step made no tool call; absent otherwise. */
  readonly text?: string | null;
}

/** The verdict the procedure decides for one failing Run (spec section J's table). */
export type Verdict = 'environment-direct' | 'environment-indirect' | 'model';

/** One valid Run in the Diagnosis. */
export interface DiagnosisRun {
  readonly sampleId: string;
  readonly outcome: Outcome;
  /** The per-Run verdict; null for a passing Run, and for a failing Run the stages that ran could not decide. */
  readonly verdict: Verdict | null;
  readonly steps: DiagnosisStep[];
  /**
   * How the loop ended: at the Step limit, or with the Model's reply. For an
   * external Agent also `agent-crashed`: it exited before it said it was
   * finished (contracts section 24.4).
   */
  readonly stopped?: 'final' | 'step-limit' | 'agent-crashed';
  /**
   * How many of the Agent's calls waited for another to finish, because the
   * SDK executes one call at a time (contracts section 24.6). Absent when
   * none did, and in every Diagnosis written before the field.
   */
  readonly serializedCalls?: number;
  /**
   * How many tool calls the Agent made to tools its Task does not declare
   * (contracts section 24.9). Absent when none did, and in every Diagnosis
   * written before the field.
   */
  readonly undeclaredCalls?: number;
}

/** One failing Run's Scripted replays as the Diagnosis carries them. */
export interface DiagnosisReplaysEntry {
  readonly parentSampleId: string;
  /** How many of the Run's replays passed. */
  readonly passes: number;
  readonly anyPass: boolean;
  /**
   * False when the Run's Actions were not re-issued at all, with `reason`
   * saying why (contracts section 24.7). Absent, or true, when they were, and
   * in every Diagnosis written before the fields.
   */
  readonly replayed?: boolean;
  readonly reason?: string;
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
  /**
   * The Detection limit over the fewest live repetitions any probed key on a
   * failing path received; null when none was probed. Until 2026-12-26 it was
   * the configured count, printed even when nothing ran (review, finding 8).
   */
  readonly detectionLimit: DetectionLimitTrials | null;
}

/** The Detection limit over a number of trials (contracts section 16). */
export interface DetectionLimitTrials {
  readonly trials: number;
  /** The misbehaviour rate with a 50% chance of at least one hit. */
  readonly at50: number;
  /** The misbehaviour rate with a 95% chance of at least one hit. */
  readonly at95: number;
}

/** The trials a Model verdict's Detection limit counts, so the number can be checked beside the claim. */
export interface ModelTrials {
  /** The Run's Scripted replays. */
  readonly replays: number;
  /** The Probe's live answers at the Request keys on the Run's path. */
  readonly liveProbes: number;
  /** The answers already on the Tapes for those keys, less this Run's own replays': each of those is counted once, as the replay it is (amended 2026-12-26). */
  readonly recordedAnswers: number;
}

/** What the procedure decided for one failing Run. */
export interface RunVerdict {
  readonly sampleId: string;
  /** The verdict; null when the stages that ran could not decide it (an incomplete Diagnosis). */
  readonly verdict: Verdict | null;
  /** The experiment results that produced the verdict, in words (contracts section 18). */
  readonly basis: string[];
  /** The Detection limit every Model verdict carries; null beside every other verdict. */
  readonly detectionLimit: DetectionLimitTrials | null;
  /** What that Detection limit counts; null beside every other verdict. */
  readonly trials: ModelTrials | null;
  /**
   * What this verdict does not rule out. A Model verdict's are its own, key
   * by key; an Environment (indirect) verdict carries one, that its steered
   * Step is observed on the Tape and not tested (contracts section 18,
   * amended 2026-12-25); and a Run whose Actions were not re-issued carries
   * one beside every verdict it has, saying so (contracts section 24.7).
   * Beside Environment (direct) without one of those, and beside no verdict,
   * it is empty.
   */
  readonly caveats: string[];
  /**
   * Where the Run first differs from every passing Run: written beside every
   * Model verdict, null beside every other. Absent in Diagnoses recorded
   * before ticket 26, so a reader treats a missing field as null.
   */
  readonly divergence?: Divergence | null;
}

/** The Task's Attribution (contracts section 18); null until Stage 0 has a Run to attribute. */
export interface DiagnosisAttribution {
  readonly value: Attribution;
  /** One entry per failing Run, in collection order. */
  readonly perRun: readonly RunVerdict[];
  /** How many failing Runs carry each verdict; an undecided Run counts nowhere. */
  readonly counts: { 'environment-direct': number; 'environment-indirect': number; model: number };
}

/** How a failing Run's verdict names its Deciding step (contracts section 18). */
export type DecidingStepKind = 'verifier' | 'replay' | 'steered' | 'none' | 'separating-set';

/** An Action as a Deciding step names it (contracts sections 5 and 18): which tool, and which call of it. */
export interface DecidingAction {
  readonly tool: string;
  readonly occurrence: number;
}

/** One recorded answer, as evidence shows it. */
export interface AnswerView {
  readonly text: string;
  readonly isError: boolean;
  readonly stateDigest: string | null;
}

/** An Action a Model took next: a tool and its arguments; null when its next decision asked for none. */
export interface NextActionView {
  readonly tool: string;
  readonly args: JsonValue;
}

/**
 * Why a Run's Model took no next Action (contracts section 18, amended
 * 2026-12-26): it replied, its next decision could not be executed, the Run
 * ended, or the Run stopped at its Step limit before it could decide again.
 */
export type NoNextAction = 'reply' | 'malformed' | 'ended' | 'step-limit';

/** One Step that separates a failing Run from its passing replays. */
export interface StepSeparation {
  readonly step: number;
  /** The Run's own answers in that Step. */
  readonly run: readonly AnswerView[];
  /** Each replay whose Step differs materially from the Run's. */
  readonly replays: readonly {
    readonly sampleId: string;
    readonly outcome: Outcome;
    readonly answers: readonly AnswerView[];
  }[];
}

/** The evidence behind a Deciding step, by kind. */
export type DecidingStepEvidence =
  /** The Verifier, not the workspace: the re-checks that did not reproduce the verdict. */
  | { readonly kind: 'verifier'; readonly repeats: readonly Outcome[] }
  /** The Step(s) whose material difference from the Run appears in every passing replay. */
  | {
      readonly kind: 'replay' | 'separating-set';
      readonly steps: readonly StepSeparation[];
      readonly passingReplays: number;
      readonly failingReplays: number;
    }
  /** The Answer split and the Reaction split at the steered Step. */
  | {
      readonly kind: 'steered';
      readonly step: number;
      readonly requestKey: string;
      readonly classification: 'intermittent' | 'semantic';
      /** The Action whose key steered the Model. */
      readonly tool: string;
      readonly occurrence: number;
      /** The failing Run's answer. */
      readonly failingAnswer: AnswerView;
      /** Each passing Run's materially different answer to the same Request key. */
      readonly answerSplit: readonly { readonly sampleId: string; readonly answer: AnswerView }[];
      /**
       * What the failing Run did next: the first Action of its first decision
       * after the answer. Null when that decision asked for none — or, in a
       * Diagnosis written before 2026-12-26, when the Run ended; until then an
       * Action requested in the same decision as the call was also read here,
       * before the answer existed.
       */
      readonly failingNextAction: NextActionView | null;
      /** Why `failingNextAction` is null, when it is; absent beside an Action, and in every Diagnosis written before 2026-12-26. */
      readonly failingNoNextAction?: NoNextAction;
      /** What each passing Run that asked the same key did next. */
      readonly passingNextActions: readonly {
        readonly sampleId: string;
        readonly nextAction: NextActionView | null;
        /** Why `nextAction` is null, when it is; absent beside an Action, and in every Diagnosis written before 2026-12-26. */
        readonly noNextAction?: NoNextAction;
      }[];
    }
  /** No Deciding step, and why: `replay` when a replay passed yet no Step separates passing from failing; `model` for a Model verdict, which names none in this tier. */
  | {
      readonly kind: 'none';
      readonly route: 'replay' | 'model';
      readonly note: string;
    };

/** One failing Run's Deciding step (contracts section 18). */
export interface DiagnosisDecidingStep {
  readonly sampleId: string;
  readonly kind: DecidingStepKind;
  /** The Actions of the Deciding step by tool name and occurrence; empty for `verifier` and `none`. */
  readonly actions: readonly DecidingAction[];
  readonly evidence: DecidingStepEvidence;
}

/** One stage's share of the Diagnosis's duration: how many Samples it executed, and how long they took in all. */
export interface StageDuration {
  readonly stage: Stage;
  readonly samples: number;
  readonly durationMs: number;
}

/**
 * What the Diagnosis spent, over every Sample of it (contracts section 18,
 * amended 2026-12-25: until then it covered Stage 0's Samples alone).
 */
export interface DiagnosisCost {
  /** Every Model request any Sample spent: the Runs' and Voids', a discarded Sample's included. No stage after 0 consults a Model. */
  readonly requests: number;
  readonly tokens: number;
  /** The time every counted Sample took, all stages alike: the sum of `durationByStage`. */
  readonly durationMs: number;
  /** The same time, stage by stage, in the procedure's order. A stage that left no record has no entry. */
  readonly durationByStage: readonly StageDuration[];
  /**
   * What ran and is not in `durationMs`, in words: a stage that began and did
   * not complete, or a Sample of Stage 0 discarded unfinished. Empty when the
   * duration covers every Sample. The report prints each sentence beside the
   * cost, and never says "all Samples" while one is here.
   */
  readonly uncounted: readonly string[];
}

/** The whole Diagnosis (contracts section 18). */
export interface Diagnosis {
  readonly schemaVersion: 1;
  readonly diagnosisId: string;
  readonly task: { readonly id: string; readonly title: string; readonly hash: string };
  readonly request: { readonly config: DiagnoseConfig };
  readonly completeness: { readonly complete: boolean; readonly reachedStage: Stage; readonly reason: string | null };
  readonly stage0: Stage0;
  /**
   * Stage 1a's finding (contracts section 18, amended 2026-12-26). Until then
   * `flakyVerifier` was false whenever no re-check was unstable, including
   * when none could be made, and the reports read that as "stable".
   */
  readonly reverify: {
    /** Whether any re-checked Run's verdict did not reproduce. Null when the stage ran and no Run could be re-checked: a finding the stage could not make. False when the stage did not run. */
    readonly flakyVerifier: boolean | null;
    readonly unstableRuns: string[];
    /** The Runs the stage could not re-check, their final workspace being beyond restore. Absent in a Diagnosis written before 2026-12-26, where none was. */
    readonly notRechecked?: readonly string[];
  };
  readonly replays: DiagnosisReplays | null;
  readonly probe: DiagnosisProbe | null;
  readonly runs: DiagnosisRun[];
  readonly attribution: DiagnosisAttribution | null;
  /** One entry per verdict route of each failing Run that has a verdict. */
  readonly decidingSteps: readonly DiagnosisDecidingStep[];
  readonly caveats: string[];
  /**
   * Beside every Model verdict, the weakest of them (the fewest trials); when
   * there is none, Stage 0's, over the valid Runs. Null when no Run finished.
   */
  readonly detectionLimit: DetectionLimitTrials | null;
  readonly cost: DiagnosisCost;
  /**
   * Every Sample that finished with a Tape: Stage 0's Runs and Voids in
   * collection order, then Stage 1b's Scripted replays in record order. The
   * re-checks of stage 1a and the live repetitions of stage 2 leave no Tape
   * and are not here; their time is in `cost`.
   */
  readonly tapes: string[];
}

import { compareTexts } from '../canon/index.ts';
import {
  isMaterial,
  requestKey,
  type KeyClassification,
  type ProbeEntry,
  type ProbeProblem,
  type ReverifyEntry,
} from '../experiments/index.ts';
import { failureBound } from '../stats/index.ts';
import type { Outcome } from '../tape/index.ts';
import type {
  AnswerView,
  DiagnoseConfig,
  DiagnosisAction,
  DiagnosisAttribution,
  DiagnosisDecidingStep,
  DiagnosisRun,
  NextActionView,
  RunVerdict,
  TapeAnswer,
  Verdict,
} from './types.ts';
import type { Stage } from './state.ts';

/**
 * The procedure (spec section J): a pure function from persisted experimental
 * results to the Diagnosis's `attribution`, `decidingSteps`, `caveats` and
 * `detectionLimit`. Every row of its tables is decided here and unit-tested
 * without running anything; there is no clock, no randomness and no
 * filesystem, and nothing asks a Model (ADR-0001: a claim is the measured
 * result of an experiment).
 */

/**
 * One replay as the procedure reads it: its Tape holds no Model Steps, only
 * the answers to the parent's re-issued Actions.
 */
export interface ReplayFindingSample {
  readonly sampleId: string;
  readonly outcome: Outcome;
  /** The answers the replay's Tape holds, flat, in the order the parent's Actions were re-issued. */
  readonly answers: readonly TapeAnswer[];
}

/** Stage 1b's finding for one failing Run: the record, with every replay's answers. */
export interface ReplayFindingEntry {
  readonly parentSampleId: string;
  /** How the Actions were paced: `flat`, back to back. */
  readonly mode: 'flat';
  readonly samples: readonly ReplayFindingSample[];
  readonly anyPass: boolean;
}

/** Stage 2's finding, or null when the stage did not run. */
export interface ProbeFinding {
  /** The record's entries, in first-seen order (contracts section 17). */
  readonly entries: readonly ProbeEntry[];
  /** The keys whose pre-state could not be reconstructed, and why. */
  readonly problems: readonly ProbeProblem[];
}

/** What the procedure decides from, all of it already measured. */
export interface ProcedureInput {
  /** Every valid Run in collection order, its Steps summarised from its Tape. */
  readonly runs: readonly DiagnosisRun[];
  /** Stage 1a's record, or null when the stage did not run. */
  readonly reverify: readonly ReverifyEntry[] | null;
  /** Stage 1b's finding, or null when the stage did not run. */
  readonly replays: readonly ReplayFindingEntry[] | null;
  /** Stage 2's finding, or null when the stage did not run. */
  readonly probe: ProbeFinding | null;
  readonly config: DiagnoseConfig;
  readonly completeness: { readonly complete: boolean; readonly reachedStage: Stage; reason: string | null };
  /** The Task's declared volatile fields (contracts section 15). */
  readonly volatileFields: readonly string[];
}

/** The Diagnosis fields the procedure owns (contracts section 18). */
export interface ProcedureResult {
  readonly attribution: DiagnosisAttribution;
  readonly decidingSteps: readonly DiagnosisDecidingStep[];
  readonly caveats: readonly string[];
  readonly detectionLimit: null;
}

interface RunDecision {
  readonly verdict: Verdict | null;
  readonly basis: string[];
  readonly detectionLimit: null;
  readonly caveats: readonly string[];
  readonly decidingSteps: readonly DiagnosisDecidingStep[];
}

/** Decides the verdicts, the Attribution and the Deciding steps, as a pure function of persisted results. */
export function decideProcedure(input: ProcedureInput): ProcedureResult {
  const failing = input.runs.filter((run) => run.outcome === 'fail');
  const decided = failing.map((run) => decideRun(run, input));
  const verdicts = decided.map((one) => one.verdict);
  const first = verdicts[0] ?? null;
  const perRun: RunVerdict[] = decided.map((one, index) => ({
    sampleId: failing[index]!.sampleId,
    verdict: one.verdict,
    basis: [...one.basis],
    detectionLimit: one.detectionLimit,
    caveats: [...one.caveats],
  }));
  return {
    attribution: {
      value: first !== null && verdicts.every((verdict) => verdict === first) ? first : 'undetermined',
      perRun,
      counts: tally(verdicts),
    },
    decidingSteps: decided.flatMap((one) => one.decidingSteps),
    caveats: decided.flatMap((one, index) => one.caveats.map((caveat) => `Run ${failing[index]!.sampleId}: ${caveat}`)),
    detectionLimit: null,
  };
}

function tally(verdicts: readonly (Verdict | null)[]): DiagnosisAttribution['counts'] {
  const count = (verdict: Verdict): number => verdicts.filter((one) => one === verdict).length;
  return {
    'environment-direct': count('environment-direct'),
    'environment-indirect': count('environment-indirect'),
    model: count('model'),
  };
}

/** The verdict table for one failing Run: the first row whose condition holds wins. */
function decideRun(run: DiagnosisRun, input: ProcedureInput): RunDecision {
  const reverify = input.reverify?.find((entry) => entry.sampleId === run.sampleId) ?? null;
  const replays = input.replays?.find((entry) => entry.parentSampleId === run.sampleId) ?? null;
  const basis: string[] = [];
  if (reverify !== null) {
    const differed = reverify.repeats.filter((outcome) => outcome !== reverify.originalOutcome).length;
    basis.push(
      reverify.unstable
        ? `verifier verdict did not reproduce (${differed} of ${reverify.repeats.length} repeats differed)`
        : `verifier verdict reproduced (${differed} of ${reverify.repeats.length} repeats differed)`,
    );
  }
  if (replays !== null) {
    const passes = replays.samples.filter((sample) => sample.outcome === 'pass').length;
    basis.push(
      passes > 0
        ? `${passes} of ${replays.samples.length} scripted replays passed`
        : `0 of ${replays.samples.length} scripted replays passed; the replay pass rate is at most ` +
          `${failureBound(0, replays.samples.length).toFixed(4)} (95%, one-sided)`,
    );
  }

  if (reverify?.unstable === true || replays?.anyPass === true) {
    return {
      verdict: 'environment-direct',
      basis,
      detectionLimit: null,
      caveats: [],
      decidingSteps:
        reverify?.unstable === true
          ? [
              {
                sampleId: run.sampleId,
                kind: 'verifier',
                actions: [],
                evidence: { kind: 'verifier', repeats: [...reverify.repeats] },
              },
            ]
          : [],
    };
  }
  // Neither route to Environment (direct) held. The rows below need every
  // experiment's answer, so a stage that did not run leaves the Run undecided.
  if (reverify === null || replays === null || input.probe === null) {
    return { verdict: null, basis, detectionLimit: null, caveats: [], decidingSteps: [] };
  }

  const keys = pathKeys(run, input);
  const steered = keys.filter((one) => isMaterial(one.entry.classification) && one.steering.steered);
  if (steered.length > 0) {
    const first_ = steered[0]!;
    basis.push(
      `material key ${first_.action.name} (call ${first_.action.occurrence}) at Step ${first_.step} steered: ` +
        'answer split and reaction split',
    );
    return {
      verdict: 'environment-indirect',
      basis,
      detectionLimit: null,
      caveats: [],
      decidingSteps: [steeredStep(run, first_)],
    };
  }
  basis.push('no material key on the path steered the Model');
  return {
    verdict: 'model',
    basis,
    detectionLimit: null,
    caveats: keys
      .filter((one) => isMaterial(one.entry.classification))
      .map(
        (one) =>
          `Step ${one.step}: volatile key ${one.action.name} (call ${one.action.occurrence}) is ` +
          `${one.entry.classification}, but was not shown to steer: ${one.steering.missing.join('; ')}.`,
      ),
    decidingSteps: [
      { sampleId: run.sampleId, kind: 'none', actions: [], evidence: { kind: 'none', note: 'None found in this tier.' } },
    ],
  };
}

// ---- steering evidence: from the Tapes alone --------------------------------

/** A passing Run that asked the same Request key, and what it did next. */
interface Comparator {
  readonly run: DiagnosisRun;
  /** The passing Run's Action that asked the key. */
  readonly action: DiagnosisAction;
  /** What it did next; null when the Run ended instead. */
  readonly next: NextActionView | null;
}

/** What is missing for a Step to be steered, in words. */
type MissingSplit =
  | 'no comparison (no passing Run asked the same Request key)'
  | "no Answer split (no passing Run recorded a materially different answer)"
  | "no Reaction split (the failing Run's next Action matched a passing Run's)";

/** One Request key at one Step of a failing Run, with the steering evidence the Tapes hold for it. */
interface PathKey {
  readonly step: number;
  /** The failing Run's Action that asked the key. */
  readonly action: DiagnosisAction;
  /** What the failing Run did next; null when it ended. */
  readonly next: NextActionView | null;
  /** The Probe's record of the key. */
  readonly entry: ProbeEntry;
  readonly comparators: readonly Comparator[];
  readonly steering: {
    readonly steered: boolean;
    readonly answerSplit: readonly Comparator[];
    readonly missing: readonly MissingSplit[];
  };
}

/**
 * Every Request key of the Probe's record that the Run asked, in Step order,
 * each with its steering evidence: the passing Runs that asked the same key,
 * whether any recorded a materially different answer (the Answer split), and
 * whether the failing Run's next Action differs from every one of theirs (the
 * Reaction split). With no passing Run to compare against there is no
 * comparison, never a split.
 */
function pathKeys(run: DiagnosisRun, input: ProcedureInput): PathKey[] {
  const entries = input.probe?.entries ?? [];
  const passing = input.runs.filter((one) => one.outcome === 'pass');
  const keys = new Map(entries.map((entry) => [entry.requestKey, entry] as const));
  const out: PathKey[] = [];
  run.steps.forEach((oneStep, stepIndex) => {
    oneStep.actions.forEach((action, actionIndex) => {
      if (action.preStateDigest === null) return;
      const entry = keys.get(keyOf(action));
      if (entry === undefined) return;
      const next = nextAction(run, stepIndex, actionIndex);
      const comparators = passing.flatMap((pass) =>
        askedKey(pass, entry.requestKey).map((at) => ({
          run: pass,
          action: at.action,
          next: nextAction(pass, at.stepIndex, at.actionIndex),
        })),
      );
      const answerSplit = comparators.filter((one) => answersDiffer(action, one.action, input.volatileFields));
      const missing: MissingSplit[] = [];
      if (comparators.length === 0) missing.push('no comparison (no passing Run asked the same Request key)');
      else {
        if (answerSplit.length === 0) {
          missing.push("no Answer split (no passing Run recorded a materially different answer)");
        }
        if (comparators.some((one) => sameAction(next, one.next))) {
          missing.push("no Reaction split (the failing Run's next Action matched a passing Run's)");
        }
      }
      out.push({ step: oneStep.step, action, next, entry, comparators, steering: { steered: missing.length === 0, answerSplit, missing } });
    });
  });
  return out;
}

/** The Request key of a recorded Action: an opaque call always carries object arguments (the Agent loop executes no other). */
function keyOf(action: TapeAnswer & { readonly preStateDigest: string }): string {
  return requestKey(action.name, action.args as Record<string, unknown>, action.preStateDigest);
}

/** Every place a Run asked a Request key. */
function askedKey(run: DiagnosisRun, requestKey_: string): { action: DiagnosisAction; stepIndex: number; actionIndex: number }[] {
  const out: { action: DiagnosisAction; stepIndex: number; actionIndex: number }[] = [];
  run.steps.forEach((oneStep, stepIndex) => {
    oneStep.actions.forEach((action, actionIndex) => {
      if (action.preStateDigest !== null && keyOf(action) === requestKey_) out.push({ action, stepIndex, actionIndex });
    });
  });
  return out;
}

/** The Action a Run took after the one at `actionIndex` of `stepIndex`; null when the Run ended instead. */
function nextAction(run: DiagnosisRun, stepIndex: number, actionIndex: number): NextActionView | null {
  const following = run.steps[stepIndex]!.actions[actionIndex + 1];
  if (following !== undefined) return view(following);
  const nextStep = run.steps.slice(stepIndex + 1).find((one) => one.actions.length > 0);
  const first = nextStep?.actions[0];
  return first === undefined ? null : view(first);
}

function view(action: TapeAnswer): NextActionView {
  return { tool: action.name, args: action.args };
}

function sameAction(a: NextActionView | null, b: NextActionView | null): boolean {
  if (a === null || b === null) return a === b;
  return a.tool === b.tool && JSON.stringify(a.args) === JSON.stringify(b.args);
}

/**
 * Whether two answers to the same Request key differ materially, as the Probe
 * classifies (contracts section 15): the canonical texts differ, the states
 * they produced differ, or one is an error and the other a success.
 */
function answersDiffer(a: TapeAnswer, b: TapeAnswer, volatileFields: readonly string[]): boolean {
  return (
    a.isError !== b.isError ||
    a.postStateDigest !== b.postStateDigest ||
    compareTexts(a.text, b.text, volatileFields) === 'material'
  );
}

/** The Deciding step of an Environment (indirect) verdict: the earliest steered Step. */
function steeredStep(run: DiagnosisRun, key: PathKey): DiagnosisDecidingStep {
  return {
    sampleId: run.sampleId,
    kind: 'steered',
    actions: run.steps
      .find((one) => one.step === key.step)!
      .actions.map((action) => ({ tool: action.name, occurrence: action.occurrence })),
    evidence: {
      kind: 'steered',
      step: key.step,
      requestKey: key.entry.requestKey,
      classification: key.entry.classification as 'intermittent' | 'semantic',
      tool: key.action.name,
      occurrence: key.action.occurrence,
      failingAnswer: answerView(key.action),
      answerSplit: key.steering.answerSplit.map((one) => ({ sampleId: one.run.sampleId, answer: answerView(one.action) })),
      failingNextAction: key.next,
      passingNextActions: key.comparators.map((one) => ({ sampleId: one.run.sampleId, nextAction: one.next })),
    },
  };
}

function answerView(answer: TapeAnswer): AnswerView {
  return { text: answer.text, isError: answer.isError, stateDigest: answer.postStateDigest };
}

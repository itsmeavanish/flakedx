import { ApparatusError } from '../core/index.ts';
import { compareTexts } from '../canon/index.ts';
import {
  isMaterial,
  requestKey,
  type KeyClassification,
  type ProbeEntry,
  type ProbeProblem,
  type ReverifyEntry,
} from '../experiments/index.ts';
import { AGENT_PROFILE_VERSION } from '../agent/index.ts';
import { divergenceOf, type Divergence } from './divergence.ts';
import { detectionLimit, failureBound } from '../stats/index.ts';
import type { Outcome } from '../tape/index.ts';
import type {
  AnswerView,
  DecidingAction,
  DiagnoseConfig,
  DiagnosisAction,
  DiagnosisAttribution,
  DiagnosisDecidingStep,
  DiagnosisRun,
  DetectionLimitTrials,
  ModelTrials,
  NextActionView,
  NoNextAction,
  StepSeparation,
  TapeAnswer,
  Verdict,
} from './types.ts';
import type { SampleCost, Stage } from './state.ts';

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
 * the answers to the parent's re-issued Actions. What its Tape says it spent
 * rides along for the cost; the procedure reads nothing of it.
 */
export interface ReplayFindingSample {
  readonly sampleId: string;
  readonly outcome: Outcome;
  /** The answers the replay's Tape holds, flat, in the order the parent's Actions were re-issued. */
  readonly answers: readonly TapeAnswer[];
  /** No Model was consulted, so no request; the time it took is the Sample's. */
  readonly cost: SampleCost;
}

/** Stage 1b's finding for one failing Run: the record, with every replay's answers. */
export interface ReplayFindingEntry {
  readonly parentSampleId: string;
  /** How the Actions were paced: `flat`, back to back. */
  readonly mode: 'flat';
  readonly samples: readonly ReplayFindingSample[];
  readonly anyPass: boolean;
  /**
   * False when the Run's Actions were not re-issued at all, `notReplayed`
   * saying why (contracts section 24.7). Absent when they were.
   */
  readonly replayable?: boolean;
  readonly notReplayed?: string;
}

/** Stage 2's finding, or null when the stage did not run. */
export interface ProbeFinding {
  /** The record's entries, in first-seen order (contracts section 17). */
  readonly entries: readonly ProbeEntry[];
  /** The keys whose pre-state could not be reconstructed, and why. */
  readonly problems: readonly ProbeProblem[];
}

/**
 * The Agent under diagnosis, for the caveat that names it (contracts section
 * 24.8). A caller that says nothing means the reference Agent.
 */
export interface AgentIdentity {
  readonly kind: 'reference' | 'external';
  /** The reference Agent's profile version, or the external Agent's declared fingerprint. */
  readonly profile: string;
}

const REFERENCE_AGENT: AgentIdentity = { kind: 'reference', profile: AGENT_PROFILE_VERSION };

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
  /** The Agent under diagnosis; the reference Agent when omitted. */
  readonly agent?: AgentIdentity;
}

/** The Diagnosis fields the procedure owns (contracts section 18). */
export interface ProcedureResult {
  /** Null when no valid Run completed: there is nothing to attribute. */
  readonly attribution: DiagnosisAttribution | null;
  readonly decidingSteps: readonly DiagnosisDecidingStep[];
  readonly caveats: readonly string[];
  readonly detectionLimit: DetectionLimitTrials | null;
}

/** What a Model verdict carries (spec section J): its Detection limit, and what it counts. */
interface ModelCarries {
  readonly detectionLimit: DetectionLimitTrials;
  readonly trials: ModelTrials;
}

/**
 * The caveat beside every Environment (indirect) verdict (contracts section
 * 18, amended 2026-12-25). The verdict's central claim is a Step where an
 * Answer split and a Reaction split fall together, and both are read off the
 * Tapes: nothing made the Model decide again on the same answers. The
 * experiment that would is a Frozen world, a later tier. A Model verdict's
 * caveats are its own, key by key; this one is the same beside every steered
 * Run, because what it leaves open is the verdict's own kind.
 */
const STEERED_CAVEAT =
  'The steered Step is observed on the Tape, not tested: the Answer split and the Reaction split show a different answer ' +
  'and a different next Action together, not that the answer is what changed the Action. A Frozen world, where the Model ' +
  'decides afresh and the Environment answers from the Cassette, is the experiment that would test it, and it does not ' +
  'exist in this version.';

/**
 * The caveat beside every verdict on a Run whose Verifier could not be
 * re-checked (contracts section 18, amended 2026-12-26). The Verifier route is
 * the first row of the table and outranks the others; for such a Run it was
 * never tested, whatever verdict the rows below gave.
 */
const UNRECHECKED_CAVEAT =
  'the Verifier could not be re-checked on this workspace: a verdict that did not reproduce is not ruled out.';

function unrecheckedCaveats(reverify: ReverifyEntry | null): string[] {
  return reverify !== null && reverify.repeats.length === 0 ? [UNRECHECKED_CAVEAT] : [];
}

/**
 * What "material" rests on, said once in the Diagnosis's caveats whenever the
 * Probe holds a material key (contracts section 18, amended 2026-12-26). A key
 * is classed by the canonical form of its answers, and that form is a set of
 * masks with known gaps; a steered verdict, and a Model verdict's "volatile
 * key", both rest on it. Until 2026-12-26 no report said so. It is a property
 * of the experiment rather than of any Run, so it stands beside no verdict.
 */
const MATERIAL_CAVEAT =
  'A key is material when the canonical forms of its answers differ, and that form is a set of masks with known gaps: ' +
  'a bare date, a long numeric id and a difference of case survive them, so two answers can differ materially on one of those alone.';

function materialCaveat(input: ProcedureInput): string[] {
  return input.probe !== null && input.probe.entries.some((one) => isMaterial(one.classification)) ? [MATERIAL_CAVEAT] : [];
}

/**
 * The caveat beside a Verifier route whose re-checks mostly confirm the Run's
 * failure (contracts section 18, amended 2026-12-26). The Verifier passed the
 * Run's final workspace in some re-checks, so its verdict there is unstable
 * and the route holds: the Verifier's draw is what made this Outcome vary.
 * It failed the workspace in most, though, and a lenient Verifier can let
 * wrong work through, so the route cannot say the work was right. The two
 * readings — a Verifier that fails good work and one that passes bad — look
 * alike in the re-checks alone; which one it is turns on whether the work is
 * right, and only the Verifier says that.
 */
function lenientCaveats(reverify: ReverifyEntry | null): string[] {
  if (reverify === null || !reverify.unstable) return [];
  const r = reverify.repeats.length;
  const d = reverify.repeats.filter((outcome) => outcome !== reverify.originalOutcome).length;
  // Most re-checks contradict the verdict: the Verifier usually accepts this workspace.
  if (r === 0 || 2 * d > r) return [];
  return [
    `the Verifier passed this Run's final workspace in ${d} of ${r} re-checks and failed it in ${r - d}: ` +
      "most re-checks confirm the failure, and a lenient Verifier can let wrong work through, so the work may be the Model's.",
  ];
}

/** A failing Run with everything the procedure decided about it. */
interface RunDecision {
  readonly run: DiagnosisRun;
  readonly verdict: Verdict | null;
  readonly basis: string[];
  /**
   * What the verdict does not rule out: a Model verdict's caveats, key by key;
   * the one caveat an Environment (indirect) verdict carries; and, beside
   * every verdict on a Run whose Verifier could not be re-checked, that. An
   * Environment (direct) verdict carries that one and nothing else; no verdict
   * carries nothing.
   */
  readonly caveats: readonly string[];
  /** Beside a Model verdict only. */
  readonly carries: ModelCarries | null;
  /** Beside a Model verdict only: where the Run first differs from every passing Run. */
  readonly divergence: Divergence | null;
  readonly decidingSteps: readonly DiagnosisDecidingStep[];
}

/** Decides the verdicts, the Attribution, the Deciding steps, the caveats and the Detection limit, as a pure function of persisted results. */
export function decideProcedure(input: ProcedureInput): ProcedureResult {
  const failing = input.runs.filter((run) => run.outcome === 'fail');
  const decided = failing.map((run) => decideRun(run, input));
  const verdicts = decided.map((one) => one.verdict);
  const value = attributionFor(input.runs.length, verdicts);
  const n = input.runs.length;
  return {
    attribution:
      n === 0
        ? null
        : {
            value,
            perRun: decided.map((one) => ({
              sampleId: one.run.sampleId,
              verdict: one.verdict,
              basis: [...one.basis],
              detectionLimit: one.carries?.detectionLimit ?? null,
              trials: one.carries?.trials ?? null,
              caveats: [...one.caveats],
              divergence: one.divergence,
            })),
            counts: tally(verdicts),
          },
    decidingSteps: decided.flatMap((one) => one.decidingSteps),
    caveats: caveatsOf(input, decided, value),
    detectionLimit:
      weakestLimit(decided) ?? (n > 0 ? { trials: n, ...detectionLimit(n) } : null),
  };
}


/** Every caveat of the Diagnosis, in reading order: what is not known, what each verdict does not rule out beside its Run, and the experiments' own gaps. */
function caveatsOf(
  input: ProcedureInput,
  decided: readonly RunDecision[],
  value: DiagnosisAttribution['value'],
): string[] {
  const n = input.runs.length;
  const f = decided.length;
  const out: string[] = [];
  if (n === 0) out.push('No valid Run completed, so no pass rate or bound is computed.');
  if (value === 'undetermined') {
    out.push(f === n ? `All ${n} Runs failed.` : `Flaky: ${f} of ${n} Runs failed.`);
    const undecided = decided.filter((one) => one.verdict === null);
    const settled = decided.filter((one) => one.verdict !== null);
    out.push(
      `Attribution undetermined: ${undecided.length} of ${f} failing Run${f === 1 ? '' : 's'} ` +
        `${undecided.length === 1 ? 'has' : 'have'} no verdict (${undecided.map((one) => one.run.sampleId).join(', ')})` +
        (settled.length > 0
          ? `; ${settled.map((one) => `${one.run.sampleId} is ${one.verdict}`).join('; ')}`
          : '') +
        '.',
    );
  }
  out.push(...stageGaps(input));
  if (input.reverify !== null) {
    const skipped = input.reverify.filter((entry) => entry.repeats.length === 0).length;
    if (skipped > 0) {
      out.push(
        `${skipped} of ${n} Runs could not be re-checked: their final workspace could not be restored ` +
          'from what the Verifier left behind.',
      );
    }
  }
  if (input.probe !== null) {
    const unprobed = input.probe.entries.filter((entry) => entry.classification === 'unprobed').length;
    if (unprobed > 0) {
      out.push(
        `${unprobed} of ${input.probe.entries.length} Request keys were not probed: at most ` +
          `${input.config.probeOtherKeys} keys off the failing paths are taken, and a key whose pre-state ` +
          'survives nowhere is skipped. An unprobed key is never reported as stable.',
      );
    }
    for (const problem of input.probe.problems) {
      const tool = input.probe.entries.find((entry) => entry.requestKey === problem.requestKey)?.tool ?? 'a tool';
      out.push(`The recorded question to "${tool}" could not be probed: ${problem.reason}.`);
    }
  }
  out.push(
    ...decided.flatMap((one) => one.caveats.map((caveat) => `Run ${one.run.sampleId}: ${caveat}`)),
    ...materialCaveat(input),
    ...methodLimits(decided, input),
  );
  if (!input.completeness.complete) out.push(stoppedCaveat(input.completeness.reason));
  // What the Agent's own behaviour left untested, then the caveat that names it.
  out.push(...agentLimits(input), agentCaveat(input.agent ?? REFERENCE_AGENT));
  return out;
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

/**
 * The caveat every report carries (ADR-0002), naming the Agent the Diagnosis
 * is of. For the reference Agent it has never changed. For an external Agent
 * it says what "Model" includes: the Agent's own orchestration, a third
 * source of variation the two Factors do not name (contracts section 24.8).
 */
function agentCaveat(agent: AgentIdentity): string {
  if (agent.kind === 'reference') {
    return `Results describe FlakeDx's reference Agent (profile ${agent.profile}), not any other agent.`;
  }
  return (
    `Results describe the external Agent "${agent.profile}", as the Task declared it, not FlakeDx's reference Agent. ` +
    '"Model" here includes the Agent\'s own orchestration: anything its code decided between Model decisions is not a Factor this procedure names.'
  );
}

/** What the SDK's serialisation and the Agent's undeclared tools leave untested, said once when either happened (contracts sections 24.6 and 24.9). */
function agentLimits(input: ProcedureInput): string[] {
  const total = (field: 'serializedCalls' | 'undeclaredCalls'): number =>
    input.runs.reduce((sum, run) => sum + (run[field] ?? 0), 0);
  const serialized = total('serializedCalls');
  const undeclared = total('undeclaredCalls');
  const out: string[] = [];
  if (serialized > 0) {
    out.push(
      `The Agent issued ${serialized} call${serialized === 1 ? '' : 's'} while another was open; the SDK executed ${serialized === 1 ? 'it' : 'them'} one at a ` +
        "time, so the Agent's own timing between its calls is untested.",
    );
  }
  if (undeclared > 0) {
    out.push(
      `The Agent made ${undeclared} tool call${undeclared === 1 ? '' : 's'} to tools the Task does not declare; nothing about ${undeclared === 1 ? 'it' : 'them'} is ` +
        'recorded, and a Run that made one was not replayed.',
    );
  }
  return out;
}

/** How a stage is named in a sentence. */
export const STAGE_NAMES = { '1a': '1a (Verifier replay)', '1b': '1b (Scripted replay)', '2': '2 (Probe)' } as const;

type LaterStage = '1a' | '1b' | '2';

/** The stages after Stage 0 whose evidence is missing, earliest first. */
function missingStages(input: ProcedureInput): LaterStage[] {
  const later: readonly LaterStage[] = ['1a', '1b', '2'];
  return later.filter(
    (stage) => (stage === '1a' ? input.reverify : stage === '1b' ? input.replays : input.probe) === null,
  );
}

/** The stages by name: "stage 2 (Probe)", or "stages 1a (…), 1b (…) and 2 (…)" for several. */
function namedStages(stages: readonly LaterStage[]): string {
  const names = stages.map((stage) => STAGE_NAMES[stage]);
  if (names.length === 1) return `stage ${names[0]}`;
  return `stages ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The caveat that marks a Diagnosis which did not run every stage while
 * failing Runs existed: which stages are missing, and whether the ask stopped
 * there or the Diagnosis did. A stage that began and died is named as such,
 * and stands for the stages after it, which could not start.
 */
function stageGaps(input: ProcedureInput): string[] {
  const missing = missingStages(input);
  if (missing.length === 0 || !input.runs.some((run) => run.outcome === 'fail')) return [];
  const { complete, reachedStage } = input.completeness;
  const died = missing.filter((stage) => !complete && reachedStage === stage);
  if (died.length > 0) {
    return died.map(
      (stage) => `Stage ${STAGE_NAMES[stage]} began but did not complete; none of its evidence is available.`,
    );
  }
  const named = namedStages(missing);
  return [
    `${named.charAt(0).toUpperCase()}${named.slice(1)} did not run: ` +
      (complete
        ? `this Diagnosis was not asked to run ${missing.length === 1 ? 'it' : 'them'}.`
        : 'the Diagnosis stopped before them.'),
  ];
}

/**
 * The weakest Detection limit among the Model verdicts: the one over the
 * fewest trials. With no Model verdict there is none of theirs to carry.
 */
function weakestLimit(decided: readonly RunDecision[]): DetectionLimitTrials | null {
  const limits = decided.flatMap((one) => (one.carries === null ? [] : [one.carries.detectionLimit]));
  return limits.reduce<DetectionLimitTrials | null>(
    (weakest, one) => (weakest === null || one.trials < weakest.trials ? one : weakest),
    null,
  );
}

/**
 * What the method itself does not rule out, said once beside the Model
 * verdicts: the material keys no failing Run ever asked, and the two limits
 * every Model verdict carries (spec section J).
 */
function methodLimits(decided: readonly RunDecision[], input: ProcedureInput): string[] {
  if (!decided.some((one) => one.verdict === 'model') || input.probe === null) return [];
  const unasked = input.probe.entries.filter((one) => isMaterial(one.classification) && !one.onFailingPaths);
  return [
    ...(unasked.length > 0
      ? [
          `Material keys seen only on passing paths, so no failing Run was compared against them: ` +
            `${unasked.map((one) => one.tool).join(', ')}.`,
        ]
      : []),
    "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
    'State outside the sandbox and the time of day are never tested.',
  ];
}

/**
 * The Attribution for the Task (spec section J's table, first row to match):
 * not-flaky at f = 0; undetermined while any failing Run lacks a verdict;
 * systematic only when every Run failed and no failing Run has an Environment
 * verdict — so a task whose every Run failed is flaky, not systematic, as soon
 * as one verdict did not reproduce or one replay passed.
 */
function attributionFor(n: number, verdicts: readonly (Verdict | null)[]): DiagnosisAttribution['value'] {
  const f = verdicts.length;
  if (f === 0) return 'not-flaky';
  if (verdicts.some((verdict) => verdict === null)) return 'undetermined';
  const environment = (verdict: Verdict | null): boolean => verdict === 'environment-direct' || verdict === 'environment-indirect';
  if (f === n && !verdicts.some(environment)) return 'systematic';
  const decided = verdicts.filter((verdict): verdict is Verdict => verdict !== null);
  return decided.every((verdict) => verdict === decided[0]) ? decided[0]! : 'mixed';
}

function tally(verdicts: readonly (Verdict | null)[]): DiagnosisAttribution['counts'] {
  const count = (verdict: Verdict): number => verdicts.filter((one) => one === verdict).length;
  return {
    'environment-direct': count('environment-direct'),
    'environment-indirect': count('environment-indirect'),
    model: count('model'),
  };
}

/** The Deciding steps of the failing Runs, one list per Run, and whether they agree. */
export interface DecidingStepsSummary {
  /** One entry per failing Run that has a verdict, in the order given. */
  readonly perRun: readonly {
    readonly sampleId: string;
    /** The Actions of the Run's entry that names any; empty when it names none. */
    readonly actions: readonly DecidingAction[];
  }[];
  /** Whether every such Run names the same Actions — the same Step(s), or none at all. */
  readonly agree: boolean;
}

/**
 * Reads the Deciding steps Run by Run, for the report and the scoring: a Run
 * has at most one entry that names Actions (the replay route for Environment
 * (direct), the steered Step for Environment (indirect)), and the report says
 * so when the failing Runs disagree (spec section J).
 */
export function decidingStepsSummary(
  entries: readonly DiagnosisDecidingStep[],
  failingRunIds: readonly string[],
): DecidingStepsSummary {
  const perRun = failingRunIds
    .filter((sampleId) => entries.some((entry) => entry.sampleId === sampleId))
    .map((sampleId) => ({
      sampleId,
      actions: entries.find((entry) => entry.sampleId === sampleId && entry.actions.length > 0)?.actions ?? [],
    }));
  return { perRun, agree: perRun.every((one) => sameActions(one.actions, perRun[0]?.actions ?? [])) };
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

/** The verdict table for one failing Run: the first row whose condition holds wins. */
function decideRun(run: DiagnosisRun, input: ProcedureInput): RunDecision {
  const reverify = input.reverify?.find((entry) => entry.sampleId === run.sampleId) ?? null;
  const replays = input.replays?.find((entry) => entry.parentSampleId === run.sampleId) ?? null;
  const basis = [...verdictBasis(reverify, replays)];
  // A Run whose Actions were not re-issued carries that beside every verdict
  // it has: the replay route to Environment (direct) was never tested.
  const unreplayed = replays?.replayable === false ? [`its Actions were not re-issued: ${replays.notReplayed ?? 'unknown reason'}`] : [];
  if (reverify?.unstable === true || replays?.anyPass === true) {
    return {
      run,
      verdict: 'environment-direct',
      basis,
      // Both routes are measured. What stays open is said: a Verifier that
      // could not be re-checked, and one whose re-checks mostly confirm the
      // failure though some passed the workspace.
      caveats: [...unreplayed, ...unrecheckedCaveats(reverify ?? null), ...lenientCaveats(reverify ?? null)],
      carries: null,
      divergence: null,
      // A Run reached by both routes reports both (spec section J: one row per route).
      decidingSteps: [
        ...(reverify?.unstable === true ? [verifierStep(run, reverify)] : []),
        ...(replays?.anyPass === true ? [replayDecidingStep(run, replays, input)] : []),
      ],
    };
  }
  // Neither route to Environment (direct) held. The rows below need every
  // experiment's answer, so a stage that did not run leaves the Run undecided.
  if (reverify === null || replays === null || input.probe === null) {
    basis.push(`no verdict: ${namedStages(missingStages(input))} did not run`);
    return { run, verdict: null, basis, caveats: unreplayed, carries: null, divergence: null, decidingSteps: [] };
  }

  const keys = pathKeys(run, input);
  const steered = keys.filter((one) => isMaterial(one.entry.classification) && one.steering.steered);
  if (steered.length > 0) {
    const earliest = steered[0]!;
    basis.push(
      `material key ${earliest.action.name} (call ${earliest.action.occurrence}) at Step ${earliest.step} steered: ` +
        'answer split and reaction split',
    );
    // The Step is observed on the Tape, not tested: the verdict says so.
    return {
      run,
      verdict: 'environment-indirect',
      basis,
      caveats: [...unreplayed, ...unrecheckedCaveats(reverify), STEERED_CAVEAT],
      carries: null,
      divergence: null,
      decidingSteps: [steeredStep(run, earliest)],
    };
  }
  // The row of the verdict table that decided, in words: keys on the path,
  // none of them shown to steer, or no key to examine at all.
  basis.push(
    keys.length === 0
      ? 'no Request key on the path: no opaque tool was asked, so no answer could steer the Model'
      : 'no material key on the path steered the Model',
  );
  // A Model verdict claims the Environment was shown not to differ. For a Run
  // whose Actions were not re-issued that was never tested, so there is none:
  // the Run has no verdict, and the basis says why (contracts section 24.7).
  if (replays.replayable === false) {
    basis.push(
      'no Model verdict: the replay route was never tested, so the Environment was not shown not to differ',
    );
    return { run, verdict: null, basis, caveats: unreplayed, carries: null, divergence: null, decidingSteps: [] };
  }
  return {
    run,
    verdict: 'model',
    basis,
    caveats: modelCaveats(keys, reverify),
    carries: modelCarries(replays, keys),
    // What the Model did differently is the one thing an Environment verdict
    // has that this one lacks; the Tapes hold it, so the verdict says it.
    divergence: divergenceOf(
      run,
      input.runs.filter((one) => one.outcome === 'pass'),
    ),
    decidingSteps: [
      { sampleId: run.sampleId, kind: 'none', actions: [], evidence: { kind: 'none', route: 'model', note: 'None found in this tier.' } },
    ],
  };
}

/**
 * The basis of a verdict in words: what each experiment that ran found for
 * this Run. A stage that did not run says nothing here.
 */
function verdictBasis(reverify: ReverifyEntry | null, replays: ReplayFindingEntry | null): string[] {
  const basis: string[] = [];
  if (reverify !== null) {
    const differed = reverify.repeats.filter((outcome) => outcome !== reverify.originalOutcome).length;
    basis.push(
      reverify.repeats.length === 0
        ? 'the Verifier could not be re-checked on this workspace'
        : reverify.unstable
          ? `verifier verdict did not reproduce (${differed} of ${reverify.repeats.length} repeats differed)`
          : `verifier verdict reproduced (${differed} of ${reverify.repeats.length} repeats differed)`,
    );
  }
  if (replays?.replayable === false) {
    // Nothing was re-issued, so there is no replay count to bound (contracts section 24.7).
    basis.push(`the Run's Actions were not re-issued: ${replays.notReplayed ?? 'unknown reason'}`);
  } else if (replays !== null) {
    const passes = replays.samples.filter((sample) => sample.outcome === 'pass').length;
    basis.push(
      passes > 0
        ? `${passes} of ${replays.samples.length} scripted replays passed`
        : `0 of ${replays.samples.length} scripted replays passed; the replay pass rate is at most ` +
          `${failureBound(0, replays.samples.length).toFixed(4)} (95%, one-sided)`,
    );
  }
  return basis;
}

/** The Deciding step of a verifier-unstable Run: no Step. The workspace was not the difference; the Verifier was. */
function verifierStep(run: DiagnosisRun, reverify: ReverifyEntry): DiagnosisDecidingStep {
  return {
    sampleId: run.sampleId,
    kind: 'verifier',
    actions: [],
    evidence: { kind: 'verifier', repeats: [...reverify.repeats] },
  };
}

/**
 * What a Model verdict does not rule out, key by key on the Run's path
 * (spec section J): every volatile key that was not shown to steer, and why;
 * every cosmetic key; every key that was not probed; and, first, a Verifier
 * that could not be re-checked.
 */
function modelCaveats(keys: readonly PathKey[], reverify: ReverifyEntry): string[] {
  const ofClass = (classification: KeyClassification): PathKey[] =>
    keys.filter((one) => one.entry.classification === classification);
  const at = (one: PathKey): string => `Step ${one.step}: `;
  return [
    ...unrecheckedCaveats(reverify),
    ...[...ofClass('intermittent'), ...ofClass('semantic')].map(
      (one) =>
        `${at(one)}volatile key ${one.action.name} (call ${one.action.occurrence}) is ${one.entry.classification}, ` +
        `but was not shown to steer: ${one.steering.missing.join('; ')}.`,
    ),
    ...ofClass('cosmetic').map(
      (one) =>
        `${at(one)}cosmetic key ${one.action.name} (call ${one.action.occurrence}): its answers differ only in ` +
        'volatile parts, but a language model may still react to variation that carries no information.',
    ),
    ...ofClass('unprobed').map(
      (one) =>
        `${at(one)}key ${one.action.name} (call ${one.action.occurrence}) was not probed: its pre-state could not ` +
        'be reconstructed, so its volatility is unknown.',
    ),
  ];
}

/**
 * The Detection limit beside a Model verdict, and what it counts: the Run's
 * replays, plus every answer pooled at each Request key on its path, live and
 * recorded. A key asked at two Steps is one key. Each execution counts once:
 * the Probe's pool holds a replay's answer among the recorded ones, and that
 * replay is already a trial of its own (review, finding 7).
 */
function modelCarries(replays: ReplayFindingEntry, keys: readonly PathKey[]): ModelCarries {
  const byKey = new Map(keys.map((one) => [one.entry.requestKey, one.entry] as const));
  const replayIds = new Set(replays.samples.map((one) => one.sampleId));
  const trials = {
    replays: replays.samples.length,
    liveProbes: [...byKey.values()].reduce((total, entry) => total + entry.live.length, 0),
    recordedAnswers: [...byKey.values()].reduce(
      (total, entry) => total + entry.recorded.filter((answer) => !replayIds.has(answer.sampleId)).length,
      0,
    ),
  };
  const count = trials.replays + trials.liveProbes + trials.recordedAnswers;
  return { detectionLimit: { trials: count, ...detectionLimit(count) }, trials };
}

/**
 * The Deciding step of a Run whose recorded Actions passed when re-issued: the
 * earliest Step whose material difference from the Run appears in every
 * passing replay and in no failing replay. When no Step separates alone, the
 * separating set — the Steps that differ in every passing replay but also in
 * some failing replay. A replay's Actions are the Run's own, so its answers
 * compare with the Run's positionally.
 */
function replayDecidingStep(run: DiagnosisRun, replays: ReplayFindingEntry, input: ProcedureInput): DiagnosisDecidingStep {
  const compared = replays.samples.map((sample) => ({ sample, steps: zipped(run, sample) }));
  const passing = compared.filter((one) => one.sample.outcome === 'pass');
  const failing = compared.filter((one) => one.sample.outcome === 'fail');
  const differs = (stepIndex: number, one: (typeof compared)[number]): boolean =>
    run.steps[stepIndex]!.actions.some((action, actionIndex) =>
      answersDiffer(action, one.steps[stepIndex]![actionIndex]!, input.volatileFields),
    );
  const inEveryPassing = run.steps.flatMap((_one, stepIndex) =>
    passing.every((one) => differs(stepIndex, one)) ? [stepIndex] : [],
  );
  const alone = inEveryPassing.filter((stepIndex) => failing.every((one) => !differs(stepIndex, one)));
  const chosen = alone.length > 0 ? [alone[0]!] : inEveryPassing;
  const passes = passing.length;
  if (chosen.length === 0) {
    return {
      sampleId: run.sampleId,
      kind: 'none',
      actions: [],
      evidence: {
        kind: 'none',
        route: 'replay',
        note: `${passes} of ${replays.samples.length} replays passed, but no Step of the Run differs in every passing replay.`,
      },
    };
  }
  return {
    sampleId: run.sampleId,
    kind: alone.length > 0 ? 'replay' : 'separating-set',
    actions: chosen.flatMap((stepIndex) =>
      run.steps[stepIndex]!.actions.map((action) => ({ tool: action.name, occurrence: action.occurrence })),
    ),
    evidence: {
      kind: alone.length > 0 ? 'replay' : 'separating-set',
      passingReplays: passes,
      failingReplays: failing.length,
      steps: chosen.map(
        (stepIndex): StepSeparation => ({
          step: run.steps[stepIndex]!.step,
          run: run.steps[stepIndex]!.actions.map(answerView),
          replays: [...passing, ...failing]
            .filter((one) => differs(stepIndex, one))
            .map((one) => ({
              sampleId: one.sample.sampleId,
              outcome: one.sample.outcome,
              answers: one.steps[stepIndex]!.map(answerView),
            })),
        }),
      ),
    },
  };
}

/** A replay's answers, grouped into the parent Run's Steps. */
function zipped(run: DiagnosisRun, sample: ReplayFindingSample): TapeAnswer[][] {
  const recorded = run.steps.flatMap((one) => one.actions);
  const parent = `the replay ${sample.sampleId} of Run ${run.sampleId}`;
  if (sample.answers.length !== recorded.length) {
    throw new ApparatusError(`${parent} answers ${sample.answers.length} Actions; the Run recorded ${recorded.length}`);
  }
  const mismatch = sample.answers.findIndex((answer, index) => answer.name !== recorded[index]!.name);
  if (mismatch >= 0) {
    throw new ApparatusError(`${parent} answers "${sample.answers[mismatch]!.name}" where the Run asked "${recorded[mismatch]!.name}"`);
  }
  let cursor = 0;
  return run.steps.map((one) => {
    const answers = sample.answers.slice(cursor, cursor + one.actions.length);
    cursor += one.actions.length;
    return answers;
  });
}

// ---- steering evidence: from the Tapes alone --------------------------------

/**
 * What a Run's Model did in its first decision after an answer (contracts
 * section 18, amended 2026-12-26). Only a Step after the call's counts: an
 * Action beside the call was requested in the same decision as the call,
 * before the answer existed, so nothing about the answer can have changed it.
 * A later Step is a reaction only if the Model asked for an Action there or
 * replied: a decision that could not be executed produced no Action, so there
 * is none that the answer could have changed. No later Step at all is none
 * too: the Run ended, or was cut off at its Step limit before the Model could
 * decide again.
 */
interface Reaction {
  readonly next: NextActionView | null;
  /** Why `next` is null, when it is; null beside an Action. */
  readonly instead: NoNextAction | null;
}

/** A passing Run that asked the same Request key, and what it did next. */
interface Comparator {
  readonly run: DiagnosisRun;
  /** The passing Run's Action that asked the key. */
  readonly action: DiagnosisAction;
  readonly reaction: Reaction;
}

/** What is missing for a Step to be steered, in words. */
type MissingSplit =
  | 'no comparison (no passing Run asked the same Request key)'
  | "no Answer split (no passing Run recorded a materially different answer)"
  | "no Reaction split (what the failing Run did next matched a passing Run's)"
  | 'no Reaction split (the Run ended before the Model could react)'
  | 'no Reaction split (the Run stopped at its Step limit before the Model could react)'
  | "no Reaction split (the Model's next decision could not be executed, so it asked for no Action)";

/** One Request key at one Step of a failing Run, with the steering evidence the Tapes hold for it. */
interface PathKey {
  readonly step: number;
  /** The failing Run's Action that asked the key. */
  readonly action: DiagnosisAction;
  /** What the failing Run's Model did in its first decision after the answer. */
  readonly reaction: Reaction;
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
 * whether what the failing Run did next differs from every one of theirs (the
 * Reaction split). With no passing Run to compare against there is no
 * comparison, never a split; nor is there a Reaction split for a Run whose
 * Model never decided again after the answer.
 */
function pathKeys(run: DiagnosisRun, input: ProcedureInput): PathKey[] {
  const entries = input.probe?.entries ?? [];
  const passing = input.runs.filter((one) => one.outcome === 'pass');
  const keys = new Map(entries.map((entry) => [entry.requestKey, entry] as const));
  const out: PathKey[] = [];
  run.steps.forEach((oneStep, stepIndex) => {
    oneStep.actions.forEach((action) => {
      if (action.preStateDigest === null) return;
      const entry = keys.get(keyOf(action, action.preStateDigest));
      if (entry === undefined) return;
      const reaction = reactionAfter(run, stepIndex);
      const comparators = passing.flatMap((pass) =>
        asksOf(pass, entry.requestKey).map((at) => ({
          run: pass,
          action: at.action,
          reaction: reactionAfter(pass, at.stepIndex),
        })),
      );
      const answerSplit = comparators.filter((one) => answersDiffer(action, one.action, input.volatileFields));
      const missing: MissingSplit[] = [];
      if (comparators.length === 0) missing.push('no comparison (no passing Run asked the same Request key)');
      else {
        if (answerSplit.length === 0) {
          missing.push("no Answer split (no passing Run recorded a materially different answer)");
        }
        if (!reacted(reaction)) {
          missing.push(noReactionOf(reaction));
        } else if (comparators.some((one) => sameReaction(reaction, one.reaction))) {
          missing.push("no Reaction split (what the failing Run did next matched a passing Run's)");
        }
      }
      out.push({ step: oneStep.step, action, reaction, entry, comparators, steering: { steered: missing.length === 0, answerSplit, missing } });
    });
  });
  return out;
}

/** The Request key of a recorded Action asked in `preStateDigest`: an opaque call always carries object arguments (the Agent loop executes no other). */
function keyOf(action: TapeAnswer, preStateDigest: string): string {
  return requestKey(action.name, action.args as Record<string, unknown>, preStateDigest);
}

/** Every place a Run asked a Request key. */
function asksOf(run: DiagnosisRun, key: string): { action: DiagnosisAction; stepIndex: number; actionIndex: number }[] {
  const out: { action: DiagnosisAction; stepIndex: number; actionIndex: number }[] = [];
  run.steps.forEach((oneStep, stepIndex) => {
    oneStep.actions.forEach((action, actionIndex) => {
      if (action.preStateDigest !== null && keyOf(action, action.preStateDigest) === key) {
        out.push({ action, stepIndex, actionIndex });
      }
    });
  });
  return out;
}

/**
 * What the Run's Model did in its first decision after the Step at `stepIndex`:
 * the first Action of the next Step; that Step's reply, or its decision that
 * could not be executed, when it asked for none; nothing when there is no next
 * Step.
 */
function reactionAfter(run: DiagnosisRun, stepIndex: number): Reaction {
  const later = run.steps[stepIndex + 1];
  if (later === undefined) return { next: null, instead: run.stopped === 'step-limit' ? 'step-limit' : 'ended' };
  const first = later.actions[0];
  if (first !== undefined) return { next: view(first), instead: null };
  // A reply is a decision with the Model's words and no Action (`text` is kept
  // only at a Step that made no tool call); a decision with neither could not
  // be executed.
  return { next: null, instead: typeof later.text === 'string' ? 'reply' : 'malformed' };
}

/**
 * Whether the Run's Model reacted to the answer at all: it asked for an Action
 * in its next decision, or replied. A decision that could not be executed, and
 * no decision, are not reactions.
 */
function reacted(reaction: Reaction): boolean {
  return reaction.next !== null || reaction.instead === 'reply';
}

/** Why a Run that did not react did not, in the words of a missing split. */
function noReactionOf(reaction: Reaction): MissingSplit {
  switch (reaction.instead) {
    case 'step-limit':
      return 'no Reaction split (the Run stopped at its Step limit before the Model could react)';
    case 'malformed':
      return "no Reaction split (the Model's next decision could not be executed, so it asked for no Action)";
    default:
      return 'no Reaction split (the Run ended before the Model could react)';
  }
}

/** Whether two Runs did the same thing next: the same Action and arguments, or the same absence of one. */
function sameReaction(a: Reaction, b: Reaction): boolean {
  if (a.next === null || b.next === null) return a.next === b.next && a.instead === b.instead;
  return sameAction(a.next, b.next);
}

function view(action: TapeAnswer): NextActionView {
  return { tool: action.name, args: action.args };
}

function sameAction(a: NextActionView, b: NextActionView): boolean {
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

/**
 * The Deciding step of an Environment (indirect) verdict: the earliest steered
 * Step. It names the one Action whose answer differed, not every Action of
 * that Step: a Task declares the Deciding step it expects as one Action, and
 * the benchmark scores a single one (review, finding 12).
 */
function steeredStep(run: DiagnosisRun, key: PathKey): DiagnosisDecidingStep {
  const withNone = (reaction: Reaction): { readonly nextAction: NextActionView | null; readonly noNextAction?: NoNextAction } =>
    reaction.instead === null ? { nextAction: reaction.next } : { nextAction: null, noNextAction: reaction.instead };
  return {
    sampleId: run.sampleId,
    kind: 'steered',
    actions: [{ tool: key.action.name, occurrence: key.action.occurrence }],
    evidence: {
      kind: 'steered',
      step: key.step,
      requestKey: key.entry.requestKey,
      classification: key.entry.classification as 'intermittent' | 'semantic',
      tool: key.action.name,
      occurrence: key.action.occurrence,
      failingAnswer: answerView(key.action),
      answerSplit: key.steering.answerSplit.map((one) => ({ sampleId: one.run.sampleId, answer: answerView(one.action) })),
      ...(key.reaction.instead === null ? { failingNextAction: key.reaction.next } : { failingNextAction: null, failingNoNextAction: key.reaction.instead }),
      passingNextActions: key.comparators.map((one) => ({ sampleId: one.run.sampleId, ...withNone(one.reaction) })),
    },
  };
}

function answerView(answer: TapeAnswer): AnswerView {
  return { text: answer.text, isError: answer.isError, stateDigest: answer.postStateDigest };
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '../core/index.ts';
import {
  requestKey,
  type KeyClassification,
  type ProbeEntry,
  type ReverifyEntry,
} from '../experiments/index.ts';
import type { Outcome } from '../tape/index.ts';
import {
  decideProcedure,
  type DiagnosisAction,
  type DiagnosisAttribution,
  type DiagnosisRun,
  type DiagnosisStep,
  type NextActionView,
  type ProcedureInput,
  type ReplayFindingEntry,
  type Stage,
  type Verdict,
} from './index.ts';

// The procedure (spec section J) is a pure decision over persisted experimental
// results: every row of every table is decided here without running anything.
// The cases are data — `{ name, input, expected }` — and each names the row.

type Digest = string;

/** The workspace before an opaque call, and two states a call can leave behind. */
const PRE: Digest = '1'.repeat(64);
const POST_OK: Digest = '2'.repeat(64);
const POST_ERR: Digest = '3'.repeat(64);

const REVERIFY_REPEATS = 5;

interface AnswerSpec {
  readonly text: string;
  readonly isError?: boolean;
  /** The pre-state digest; null makes the Action a workspace tool's (no snapshots). */
  readonly pre?: Digest | null;
  readonly post?: Digest | null;
}

/** An Action with the answer it got: opaque unless `pre` is null. */
function action(name: string, args: JsonValue, spec: AnswerSpec): DiagnosisAction {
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

function step(number: number, ...actions: DiagnosisAction[]): DiagnosisStep {
  return {
    step: number,
    actions,
    observations: actions.map((one) => one.text),
    isError: actions.some((one) => one.isError),
  };
}

/** A Run. Occurrences are counted per tool over the whole Run, as the Tape summary counts them. */
function run(sampleId: string, outcome: Outcome, ...steps: DiagnosisStep[]): DiagnosisRun {
  const seen = new Map<string, number>();
  return {
    sampleId,
    outcome,
    verdict: null,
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

/** The caveat beside every Environment (indirect) verdict (contracts section 18, amended 2026-12-25): the steered Step is observed, not tested. */
const STEERED_CAVEAT =
  'The steered Step is observed on the Tape, not tested: the Answer split and the Reaction split show a different answer ' +
  'and a different next Action together, not that the answer is what changed the Action. A Frozen world, where the Model ' +
  'decides afresh and the Environment answers from the Cassette, is the experiment that would test it, and it does not ' +
  'exist in this version.';

/** What the fixture's five re-checks of a Run took; a Run that could not be re-checked took nothing. */
const RECHECK_MS = 50;

/** What one fixture live repetition of a Probe took. */
const LIVE_PROBE_MS = 20;

/** What one fixture Scripted replay took; it consults no Model, so it spent no request. */
const REPLAY_MS = 30;

/**
 * Stage 1a's record over these Runs: every verdict reproduces, except the unstable ones', where 3 of 5 re-checks
 * contradict it. That is the direction of the seeded Flaky Verifier, which fails good work; a Verifier that
 * passes bad work shows the mirror image (1 or 2 of 5) and carries its own caveat.
 */
function reverifyOf(runs: readonly DiagnosisRun[], unstable: readonly string[] = []): ReverifyEntry[] {
  return runs.map((one) => {
    const isUnstable = unstable.includes(one.sampleId);
    return {
      sampleId: one.sampleId,
      originalOutcome: one.outcome,
      repeats: Array.from({ length: REVERIFY_REPEATS }, (_, index) =>
        isUnstable && (index === 0 || index === 2 || index === 4) ? other(one.outcome) : one.outcome,
      ),
      unstable: isUnstable,
      durationMs: RECHECK_MS,
    };
  });
}

interface ReplayAnswer {
  readonly text: string;
  readonly isError?: boolean;
  readonly post?: Digest;
}

/** Stage 1b's record with each replay's answers: the parent's own, unless a Step overrides them. */
function replaysOf(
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
      // The procedure reads nothing of a replay's cost; it rides along as the Tape's.
      cost: { requests: 0, tokens: 0, durationMs: REPLAY_MS },
      answers: one.steps
        .flatMap((aStep) => aStep.actions)
        .map((parent, position) => {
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
    out.push({
      parentSampleId: one.sampleId,
      mode: 'flat',
      samples,
      anyPass: samples.some((sample) => sample.outcome === 'pass'),
    });
  }
  return out;
}

/** The Request key of a question asked in the given pre-state. */
function keyOf(tool: string, args: JsonValue = {}, pre: Digest = PRE): string {
  return requestKey(tool, args as Record<string, unknown>, pre);
}

interface KeySpec {
  readonly tool: string;
  readonly args?: JsonValue;
  readonly pre?: Digest;
  readonly classification: KeyClassification;
  readonly onFailingPaths?: boolean;
  /** How many answers the Tapes hold for the key. */
  readonly recorded?: number;
  /** How many live repetitions answered. */
  readonly live?: number;
}

/** Stage 2's record entry for one Request key. */
function key(spec: KeySpec): ProbeEntry {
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
    live: Array.from({ length: liveCount }, () => ({
      text: 'a live answer',
      stateDigest: POST_OK,
      isError: false,
    })),
    classification: spec.classification,
    durationMs: liveCount * LIVE_PROBE_MS,
  };
}

/** A complete Diagnosis at stage 2 over these Runs, every later field overridable. */
function inputOf(overrides: Partial<ProcedureInput> & { readonly runs: readonly DiagnosisRun[] }): ProcedureInput {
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

/** One write_file Run: the passing and the failing flavor differ in nothing but the Outcome. */
function writingRun(sampleId: string, outcome: Outcome): DiagnosisRun {
  return run(
    sampleId,
    outcome,
    step(1, action('write_file', { path: 'answer.txt' }, { text: 'wrote 7 bytes to answer.txt', pre: null, post: null })),
  );
}

// ---- the verdict table ------------------------------------------------------

test('the verdict table, row 1: a verifier-unstable failing Run is Environment (direct), with no Deciding step', () => {
  const runs = [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')];
  const result = decideProcedure(inputOf({ runs, reverify: reverifyOf(runs, ['s-f']) }));

  assert.equal(result.attribution?.value, 'environment-direct');
  assert.deepEqual(
    result.attribution?.perRun.map((one) => [one.sampleId, one.verdict]),
    [['s-f', 'environment-direct']],
  );
  assert.deepEqual(
    result.attribution?.perRun[0]?.basis,
    [
      'verifier verdict did not reproduce (3 of 5 repeats differed)',
      '0 of 12 scripted replays passed; the replay pass rate is at most 0.2209 (95%, one-sided)',
    ],
  );
  assert.deepEqual(result.decidingSteps, [
    {
      sampleId: 's-f',
      kind: 'verifier',
      actions: [],
      evidence: { kind: 'verifier', repeats: ['pass', 'fail', 'pass', 'fail', 'pass'] },
    },
  ]);
});

test('a Verifier that passed the failing Run’s workspace in a minority of re-checks still decides the Run, and the verdict says which way it is unstable', () => {
  // The Verifier's draw is what made this Outcome vary, so the route holds. But
  // most re-checks confirm the failure, and a lenient Verifier can let wrong
  // work through (review, finding 2). The majority rule the review proposed was
  // not adopted: a Verifier that fails good work and one that passes bad look
  // alike in the re-checks alone, and which one it is turns on whether the work
  // is right, which only the Verifier says. What was false is the sentence
  // "the workspace was not the difference"; that is the report's to put right.
  const runs = [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')];
  const withRepeats = (repeats: readonly Outcome[]): ReverifyEntry[] =>
    reverifyOf(runs).map((one) => (one.sampleId === 's-f' ? { ...one, repeats, unstable: true } : one));
  const lenient = decideProcedure(inputOf({ runs, reverify: withRepeats(['fail', 'pass', 'fail', 'pass', 'fail']) }));
  assert.equal(lenient.attribution?.value, 'environment-direct');
  const caveat =
    "the Verifier passed this Run's final workspace in 2 of 5 re-checks and failed it in 3: most re-checks confirm the failure, " +
    "and a lenient Verifier can let wrong work through, so the work may be the Model's.";
  assert.deepEqual(lenient.attribution?.perRun[0]?.caveats, [caveat]);
  assert.deepEqual(lenient.decidingSteps.map((one) => one.kind), ['verifier']);
  assert.deepEqual(lenient.caveats, [`Run s-f: ${caveat}`, AGENT_CAVEAT]);

  // One passing re-check is unstable all the same, and the verdict is the Verifier route's.
  const barely = decideProcedure(inputOf({ runs, reverify: withRepeats(['fail', 'fail', 'pass', 'fail', 'fail']) }));
  assert.equal(barely.attribution?.value, 'environment-direct');
  assert.match(barely.attribution?.perRun[0]?.caveats[0] ?? '', /in 1 of 5 re-checks and failed it in 4/);

  // Most re-checks passing the workspace is the other direction: nothing of this kind is left open.
  const strict = decideProcedure(inputOf({ runs, reverify: reverifyOf(runs, ['s-f']) }));
  assert.deepEqual(strict.attribution?.perRun[0]?.caveats, []);
});

// ---- steering evidence ------------------------------------------------------

const FETCHED = 'the index holds 7 entries';
const FETCHED_OTHERWISE = 'the index holds 9 entries';

/** A Run that asks the opaque `fetch` tool once, then acts on what it was told (or ends, on null). */
function consultingRun(
  sampleId: string,
  outcome: Outcome,
  answer: string,
  next: NextActionView | null,
  pre: Digest = PRE,
): DiagnosisRun {
  const acts: DiagnosisStep[] =
    next === null
      ? []
      : [step(2, action(next.tool, next.args, { text: 'ok', pre: null, post: null }))];
  return run(sampleId, outcome, step(1, action('fetch', {}, { text: answer, pre })), ...acts);
}

const WROTE_SEVEN: NextActionView = { tool: 'write_file', args: { path: 'out.txt', content: 'seven' } };
const WROTE_NINE: NextActionView = { tool: 'write_file', args: { path: 'out.txt', content: 'nine' } };

/** A failing Run told "7" that wrote "seven", beside passing Runs built to a case. */
function steeringInput(passing: DiagnosisRun[], failing: DiagnosisRun = consultingRun('s-f', 'fail', FETCHED, WROTE_SEVEN)): ProcedureInput {
  return inputOf({
    runs: [...passing, failing],
    probe: { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] },
  });
}

test('steering evidence: the table, as data', () => {
  const cases: readonly { name: string; input: ProcedureInput; verdict: Verdict; why: string }[] = [
    {
      name: 'an Answer split and a Reaction split: the Step is steered',
      input: steeringInput([consultingRun('s-p1', 'pass', FETCHED_OTHERWISE, WROTE_NINE)]),
      verdict: 'environment-indirect',
      why: 'steered',
    },
    {
      name: 'an Answer split without a Reaction split: not steered',
      input: steeringInput([consultingRun('s-p1', 'pass', FETCHED_OTHERWISE, WROTE_SEVEN)]),
      verdict: 'model',
      why: 'no Reaction split',
    },
    {
      name: 'a Reaction split without an Answer split: not steered',
      input: steeringInput([consultingRun('s-p1', 'pass', FETCHED, WROTE_NINE)]),
      verdict: 'model',
      why: 'no Answer split',
    },
    {
      name: 'no passing Run asked the same Request key: no comparison, never a split',
      input: steeringInput([
        consultingRun('s-p1', 'pass', FETCHED_OTHERWISE, WROTE_NINE, '4'.repeat(64)),
      ]),
      verdict: 'model',
      why: 'no comparison',
    },
    {
      name: 'a difference that is only cosmetic is no Answer split',
      // A material key whose failing and passing answers differ only where
      // the canonical form masks: that is no Answer split.
      input: steeringInput(
        [
          consultingRun('s-p1', 'pass', `${FETCHED} at 2026-12-25T10:00:00Z`, WROTE_NINE),
          consultingRun('s-p2', 'pass', `${FETCHED} at 2026-12-25T11:30:00Z`, WROTE_SEVEN),
        ],
        consultingRun('s-f', 'fail', `${FETCHED} at 2026-12-25T09:00:00Z`, WROTE_SEVEN),
      ),
      verdict: 'model',
      why: 'no Answer split',
    },
    {
      name: 'one passing Run doing what the failing Run did next: no Reaction split',
      input: steeringInput([
        consultingRun('s-p1', 'pass', FETCHED_OTHERWISE, WROTE_NINE),
        consultingRun('s-p2', 'pass', FETCHED_OTHERWISE, WROTE_SEVEN),
      ]),
      verdict: 'model',
      why: 'no Reaction split',
    },
  ];
  for (const one of cases) {
    const result = decideProcedure(one.input);
    assert.equal(result.attribution?.perRun[0]?.verdict, one.verdict, one.name);
    // The steered verdict carries its one caveat, and no other verdict carries it.
    assert.equal(result.attribution?.perRun[0]?.caveats.includes(STEERED_CAVEAT), one.why === 'steered', one.name);
    if (one.why === 'steered') {
      assert.deepEqual(result.attribution?.perRun[0]?.caveats, [STEERED_CAVEAT], one.name);
      continue;
    }
    assert.equal(
      result.caveats.some((caveat) => caveat.includes(one.why)),
      true,
      `${one.name}: the caveat names why (${one.why}); got ${JSON.stringify(result.caveats)}`,
    );
    assert.deepEqual(result.decidingSteps.map((entry) => entry.kind), ['none'], one.name);
  }
});

// ---- what counts as a reaction (review of 2026-12-26, findings 1 and 3) --------

/** A Run whose one decision asked the opaque `fetch` and, in the same Step, `write_file`. */
function decidingAtOnce(sampleId: string, outcome: Outcome, answer: string, content: string): DiagnosisRun {
  return run(
    sampleId,
    outcome,
    step(
      1,
      action('fetch', {}, { text: answer }),
      action('write_file', { path: 'out.txt', content }, { text: 'ok', pre: null, post: null }),
    ),
  );
}

/** A Run that asked the opaque `fetch` once and then made one decision with no Action in it. */
function decidingNothingNext(sampleId: string, outcome: Outcome, answer: string, later: Partial<DiagnosisStep>): DiagnosisRun {
  return run(sampleId, outcome, step(1, action('fetch', {}, { text: answer })), { ...step(2), ...later });
}

const ENDED = 'no Reaction split (the Run ended before the Model could react)';
const AT_STEP_LIMIT = 'no Reaction split (the Run stopped at its Step limit before the Model could react)';
const NOT_EXECUTED = "no Reaction split (the Model's next decision could not be executed, so it asked for no Action)";

/** The caveat beside every verdict on a Run whose Verifier could not be re-checked (contracts section 18, amended 2026-12-26). */
const UNRECHECKED_CAVEAT =
  'the Verifier could not be re-checked on this workspace: a verdict that did not reproduce is not ruled out.';

/** Said once per Diagnosis when the Probe holds a material key (independent review, finding 11). */
const MATERIAL_CAVEAT =
  'A key is material when the canonical forms of its answers differ, and that form is a set of masks with known gaps: ' +
  'a bare date, a long numeric id and a difference of case survive them, so two answers can differ materially on one of those alone.';

test('an Action beside the call was requested before the answer existed: it is no reaction, so no Reaction split', () => {
  // The Model asked for the write in the decision that asked the key. The loop
  // had not run the call; nothing about the answer can have changed the write.
  const result = decideProcedure(
    steeringInput(
      [decidingAtOnce('s-p', 'pass', FETCHED_OTHERWISE, 'nine')],
      decidingAtOnce('s-f', 'fail', FETCHED, 'seven'),
    ),
  );
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.deepEqual(result.attribution?.perRun[0]?.caveats, [`Step 1: volatile key fetch (call 1) is semantic, but was not shown to steer: ${ENDED}.`]);
  assert.deepEqual(result.decidingSteps.map((entry) => entry.kind), ['none']);
});

test('the Action of a later Step is the reaction, whatever was asked beside the call', () => {
  // Both Runs asked for the same write beside the call. What each wrote in its
  // next decision is the reaction: the same write beside the call would have
  // made the two look alike.
  const later = (content: string): DiagnosisStep =>
    step(2, action('write_file', { path: 'out.txt', content }, { text: 'ok', pre: null, post: null }));
  const failing = run('s-f', 'fail', decidingAtOnce('s-x', 'fail', FETCHED, 'beside').steps[0]!, later('seven'));
  const passing = run('s-p', 'pass', decidingAtOnce('s-x', 'pass', FETCHED_OTHERWISE, 'beside').steps[0]!, later('nine'));
  const result = decideProcedure(steeringInput([passing], failing));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'environment-indirect');
  const evidence = result.decidingSteps[0]?.evidence;
  assert.ok(evidence?.kind === 'steered');
  assert.deepEqual(evidence.failingNextAction, WROTE_SEVEN);
  // The Deciding step names the Action whose answer differed, not every Action of its Step (review, finding 12).
  assert.deepEqual(result.decidingSteps[0]?.actions, [{ tool: 'fetch', occurrence: 1 }]);
});

test('a Run cut off at its Step limit right after the call never reacted: no Reaction split, and the caveat says so', () => {
  const cutOff: DiagnosisRun = { ...consultingRun('s-f', 'fail', FETCHED, null), stopped: 'step-limit' };
  const result = decideProcedure(steeringInput([consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_NINE)], cutOff));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.deepEqual(result.attribution?.perRun[0]?.caveats, [`Step 1: volatile key fetch (call 1) is semantic, but was not shown to steer: ${AT_STEP_LIMIT}.`]);
});

test('a Run that simply ended after the call did not react either', () => {
  const result = decideProcedure(steeringInput([consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_NINE)], consultingRun('s-f', 'fail', FETCHED, null)));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.deepEqual(result.attribution?.perRun[0]?.caveats, [`Step 1: volatile key fetch (call 1) is semantic, but was not shown to steer: ${ENDED}.`]);
});

test('a reply is a reaction: told the answer, the failing Run answered in words where every passing Run acted', () => {
  const replied = decidingNothingNext('s-f', 'fail', FETCHED, { text: 'The index holds 7 entries; there is nothing to write.' });
  const result = decideProcedure(steeringInput([consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_NINE)], replied));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'environment-indirect');
  const evidence = result.decidingSteps[0]?.evidence;
  assert.ok(evidence?.kind === 'steered');
  assert.deepEqual([evidence.failingNextAction, evidence.failingNoNextAction], [null, 'reply']);
  // The steered verdict's caveat says the Step is observed, not tested; the reply is on the Tape.
  assert.deepEqual(result.attribution?.perRun[0]?.caveats, [STEERED_CAVEAT]);
});

test('a next decision that could not be executed is no reaction: there is no Action the answer could have changed', () => {
  // Stricter than the review proposed. A malformed decision produced no Action, so
  // nothing on the Tape shows a next Action that changed with the answer; the
  // verdict is the Model's, and its caveat says what the next decision was.
  const malformed = decidingNothingNext('s-f', 'fail', FETCHED, { isError: true, observations: ['tool "wrtie_file" is not a tool'] });
  const result = decideProcedure(steeringInput([consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_NINE)], malformed));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.deepEqual(result.attribution?.perRun[0]?.caveats, [
    `Step 1: volatile key fetch (call 1) is semantic, but was not shown to steer: ${NOT_EXECUTED}.`,
  ]);
  assert.deepEqual(result.decidingSteps.map((entry) => entry.kind), ['none']);
});

test('two Runs that both replied asked for the same thing next: no Reaction split', () => {
  const passing = decidingNothingNext('s-p', 'pass', FETCHED_OTHERWISE, { text: 'Nothing to write.' });
  const failing = decidingNothingNext('s-f', 'fail', FETCHED, { text: 'The index holds 7 entries.' });
  const result = decideProcedure(steeringInput([passing], failing));
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  assert.match(result.attribution?.perRun[0]?.caveats.join(' ') ?? '', /no Reaction split \(what the failing Run did next matched a passing Run's\)/);
});

test('what each side did instead of an Action travels with the steered Step', () => {
  // The failing Run replied; one passing Run acted, the other was cut off at its Step limit.
  const replied = decidingNothingNext('s-f', 'fail', FETCHED, { text: 'Nothing to write.' });
  const cutOffPassing: DiagnosisRun = { ...consultingRun('s-p2', 'pass', FETCHED_OTHERWISE, null), stopped: 'step-limit' };
  const result = decideProcedure(
    steeringInput([consultingRun('s-p1', 'pass', FETCHED_OTHERWISE, WROTE_NINE), cutOffPassing], replied),
  );
  const evidence = result.decidingSteps[0]?.evidence;
  assert.ok(evidence?.kind === 'steered');
  assert.deepEqual(evidence.passingNextActions, [
    { sampleId: 's-p1', nextAction: WROTE_NINE },
    { sampleId: 's-p2', nextAction: null, noNextAction: 'step-limit' },
  ]);
});

test('a Verifier that could not be re-checked is named beside every verdict on that Run, not only a Model verdict', () => {
  // First match wins: a Verifier verdict that did not reproduce would outrank a
  // steered key and a passing replay, and for this Run that row was never
  // tested. Until 2026-12-26 only the Model verdict on such a Run said so
  // (review, finding 9).
  const couldNotRecheck = (runs: readonly DiagnosisRun[]): ReverifyEntry[] =>
    reverifyOf(runs).map((one) => (one.sampleId === 's-f' ? { ...one, repeats: [], unstable: false, durationMs: 0 } : one));
  const steeredInput2 = steeringInput([consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_NINE)]);
  const steered = decideProcedure({ ...steeredInput2, reverify: couldNotRecheck(steeredInput2.runs) });
  assert.equal(steered.attribution?.perRun[0]?.verdict, 'environment-indirect');
  assert.deepEqual(steered.attribution?.perRun[0]?.caveats, [UNRECHECKED_CAVEAT, STEERED_CAVEAT]);

  const writing = [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')];
  const byReplay = decideProcedure({
    ...inputOf({ runs: writing, replays: replaysOf(writing, { 's-f': [{ outcome: 'pass' }] }) }),
    reverify: couldNotRecheck(writing),
  });
  assert.equal(byReplay.attribution?.perRun[0]?.verdict, 'environment-direct');
  assert.deepEqual(byReplay.attribution?.perRun[0]?.caveats, [UNRECHECKED_CAVEAT]);
  // The Diagnosis's own list carries each beside its Run, after the experiment's own gap.
  assert.deepEqual(byReplay.caveats, [
    '1 of 2 Runs could not be re-checked: their final workspace could not be restored from what the Verifier left behind.',
    `Run s-f: ${UNRECHECKED_CAVEAT}`,
    AGENT_CAVEAT,
  ]);

  // A Verifier that was re-checked leaves nothing of this kind open, whichever route decided.
  const rechecked = decideProcedure(inputOf({ runs: writing, replays: replaysOf(writing, { 's-f': [{ outcome: 'pass' }] }) }));
  assert.deepEqual(rechecked.attribution?.perRun[0]?.caveats, []);
});

test('what "material" rests on is said once per Diagnosis, whenever the Probe holds a material key', () => {
  // The Probe classes a key by the canonical form of its answers, and that form
  // lets a bare date, a long numeric id and a difference of case through: a
  // tool that prints a request id makes its key semantic, and an Answer split
  // follows. Until 2026-12-26 nothing in a report said so (independent review,
  // finding 11). It is a property of the experiment, not of any Run, so it is
  // said in the Diagnosis's caveats, after the Runs' own, and beside no verdict.
  const passing = consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_NINE);
  const steered = decideProcedure(steeringInput([passing], consultingRun('s-f', 'fail', FETCHED, WROTE_SEVEN)));
  assert.equal(steered.attribution?.perRun[0]?.verdict, 'environment-indirect');
  assert.deepEqual(steered.caveats, [`Run s-f: ${STEERED_CAVEAT}`, MATERIAL_CAVEAT, AGENT_CAVEAT]);
  assert.deepEqual(steered.attribution?.perRun[0]?.caveats, [STEERED_CAVEAT], 'not repeated beside the verdict');

  // A material key that steered nothing: still said, because a Model verdict's "volatile key" rests on the same form.
  const unsteered = decideProcedure(steeringInput([passing], consultingRun('s-f', 'fail', FETCHED, null)));
  assert.equal(unsteered.attribution?.perRun[0]?.verdict, 'model');
  assert.equal(unsteered.caveats.includes(MATERIAL_CAVEAT), true);

  // No material key, or no Probe at all: nothing rests on the form, and nothing is said.
  const writing = [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')];
  const said = (probe: ProcedureInput['probe']): readonly string[] => decideProcedure({ ...inputOf({ runs: writing }), probe }).caveats;
  const limits = [
    "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
    'State outside the sandbox and the time of day are never tested.',
    AGENT_CAVEAT,
  ];
  assert.deepEqual(
    said({ entries: [key({ tool: 'fetch', classification: 'stable' }), key({ tool: 'fetch', classification: 'cosmetic', args: { n: 1 } })], problems: [] }),
    limits,
  );
  assert.deepEqual(said({ entries: [], problems: [] }), limits);
  assert.equal(said(null).includes(MATERIAL_CAVEAT), false);
});

test('a steered Step is the Deciding step, with the Answer split and the Reaction split beside it', () => {
  const result = decideProcedure(
    steeringInput([
      consultingRun('s-p1', 'pass', FETCHED_OTHERWISE, WROTE_NINE),
      consultingRun('s-p2', 'pass', FETCHED, null),
    ]),
  );

  // The second passing Run asked the same key, recorded the same answer and
  // ended: no Answer split of its own, and its next Action (none) differs
  // from the failing Run's like every other passing Run's does.
  assert.deepEqual(
    result.attribution?.perRun[0]?.basis,
    [
      'verifier verdict reproduced (0 of 5 repeats differed)',
      '0 of 12 scripted replays passed; the replay pass rate is at most 0.2209 (95%, one-sided)',
      'material key fetch (call 1) at Step 1 steered: answer split and reaction split',
    ],
  );
  // What the steered verdict carries: its one caveat, and no Detection limit,
  // which is a Model verdict's. The caveat reaches the Diagnosis's own list
  // beside its Run; what "material" rests on follows once; then the method's limits.
  assert.deepEqual(
    [result.attribution?.perRun[0]?.caveats, result.attribution?.perRun[0]?.detectionLimit, result.attribution?.perRun[0]?.trials],
    [[STEERED_CAVEAT], null, null],
  );
  assert.deepEqual(result.caveats, [`Run s-f: ${STEERED_CAVEAT}`, MATERIAL_CAVEAT, AGENT_CAVEAT]);
  const view = (text: string) => ({ text, isError: false, stateDigest: POST_OK });
  assert.deepEqual(result.decidingSteps, [
    {
      sampleId: 's-f',
      kind: 'steered',
      actions: [{ tool: 'fetch', occurrence: 1 }],
      evidence: {
        kind: 'steered',
        step: 1,
        requestKey: keyOf('fetch'),
        classification: 'semantic',
        tool: 'fetch',
        occurrence: 1,
        failingAnswer: view(FETCHED),
        answerSplit: [{ sampleId: 's-p1', answer: view(FETCHED_OTHERWISE) }],
        failingNextAction: WROTE_SEVEN,
        passingNextActions: [
          { sampleId: 's-p1', nextAction: WROTE_NINE },
          { sampleId: 's-p2', nextAction: null, noNextAction: 'ended' },
        ],
      },
    },
  ]);
});

test('what each verdict carries: only Model a Detection limit, Model and Environment (indirect) a caveat, Environment (direct) neither', () => {
  const WROTE_SIX: NextActionView = { tool: 'write_file', args: { path: 'out.txt', content: 'six' } };
  // Three failing Runs beside two passing ones. s-f1 is verifier-unstable.
  // s-f2 was told "7", and wrote what no passing Run wrote: steered. s-f3 was
  // told "7" and wrote "seven", which the second passing Run also wrote after
  // the same answer: no Reaction split, so Model, and its caveat says why.
  const runs = [
    consultingRun('s-p1', 'pass', FETCHED_OTHERWISE, WROTE_NINE),
    writingRun('s-f1', 'fail'),
    consultingRun('s-p2', 'pass', FETCHED, WROTE_SEVEN),
    consultingRun('s-f2', 'fail', FETCHED, WROTE_SIX),
    consultingRun('s-f3', 'fail', FETCHED, WROTE_SEVEN),
  ];
  const result = decideProcedure(
    inputOf({
      runs,
      reverify: reverifyOf(runs, ['s-f1']),
      probe: { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] },
    }),
  );
  assert.equal(result.attribution?.value, 'mixed');
  const noReactionSplit =
    "Step 1: volatile key fetch (call 1) is semantic, but was not shown to steer: " +
    "no Reaction split (what the failing Run did next matched a passing Run's).";
  // Verdict by verdict, in collection order of the failing Runs.
  assert.deepEqual(
    result.attribution?.perRun.map((one) => [one.sampleId, one.verdict, one.caveats, one.detectionLimit === null, one.trials === null]),
    [
      ['s-f1', 'environment-direct', [], true, true],
      ['s-f2', 'environment-indirect', [STEERED_CAVEAT], true, true],
      ['s-f3', 'model', [noReactionSplit], false, false],
    ],
  );
  // The Diagnosis's caveats carry each Run's beside its name, a steered
  // verdict's and a Model verdict's alike, in the Runs' order; then what
  // "material" rests on; then the method's limits, which are said because a
  // Model verdict is present; then the Agent every report names.
  assert.deepEqual(result.caveats, [
    `Run s-f2: ${STEERED_CAVEAT}`,
    `Run s-f3: ${noReactionSplit}`,
    MATERIAL_CAVEAT,
    "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
    'State outside the sandbox and the time of day are never tested.',
    AGENT_CAVEAT,
  ]);
});

test('the verdict table, as data: the first row whose condition holds wins', () => {
  const passing = consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_NINE);
  const steeredFailing = consultingRun('s-f', 'fail', FETCHED, WROTE_SEVEN);
  const plainFailing = writingRun('s-f', 'fail');
  const steeredProbe = { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] };
  // One passing replay, whose fetch Step differs from the Run's: the Deciding step of its route.
  const onePassingReplay = {
    's-f': [{ outcome: 'pass' as const, answers: [{ text: FETCHED_OTHERWISE }] }],
  };
  const over = (runs: readonly DiagnosisRun[], overrides: Partial<ProcedureInput> = {}): ProcedureInput =>
    inputOf({ runs, probe: steeredProbe, ...overrides });
  const unstable = (runs: readonly DiagnosisRun[]): ReverifyEntry[] => reverifyOf(runs, ['s-f']);
  const cases: readonly {
    name: string;
    input: ProcedureInput;
    expected: { verdict: Verdict; kinds: readonly string[] };
  }[] = [
    {
      name: 'row 1, by the Verifier: the Run is verifier-unstable',
      input: over([writingRun('s-p', 'pass'), plainFailing], { reverify: unstable([writingRun('s-p', 'pass'), plainFailing]), probe: { entries: [], problems: [] } }),
      expected: { verdict: 'environment-direct', kinds: ['verifier'] },
    },
    {
      name: 'row 1, by the replays: any of its replays passed',
      input: over([passing, steeredFailing], { replays: replaysOf([passing, steeredFailing], onePassingReplay) }),
      expected: { verdict: 'environment-direct', kinds: ['replay'] },
    },
    {
      name: 'row 1 by both routes: both are reported',
      input: over([passing, steeredFailing], { reverify: unstable([passing, steeredFailing]), replays: replaysOf([passing, steeredFailing], onePassingReplay) }),
      expected: { verdict: 'environment-direct', kinds: ['verifier', 'replay'] },
    },
    {
      name: 'row 2: a material key on its path is steered',
      input: over([passing, steeredFailing]),
      expected: { verdict: 'environment-indirect', kinds: ['steered'] },
    },
    {
      name: 'row 3: otherwise',
      input: over([consultingRun('s-p', 'pass', FETCHED, WROTE_SEVEN), steeredFailing]),
      expected: { verdict: 'model', kinds: ['none'] },
    },
    {
      name: 'first match wins: a steered key does not make a verifier-unstable Run Environment (indirect)',
      input: over([passing, steeredFailing], { reverify: unstable([passing, steeredFailing]) }),
      expected: { verdict: 'environment-direct', kinds: ['verifier'] },
    },
    {
      name: 'first match wins: a steered key does not outrank a passing replay',
      input: over([passing, steeredFailing], { replays: replaysOf([passing, steeredFailing], { 's-f': [{ outcome: 'pass', answers: [{ text: FETCHED_OTHERWISE }] }] }) }),
      expected: { verdict: 'environment-direct', kinds: ['replay'] },
    },
  ];
  for (const one of cases) {
    const result = decideProcedure(one.input);
    assert.deepEqual(
      { verdict: result.attribution?.perRun[0]?.verdict, kinds: result.decidingSteps.map((entry) => entry.kind) },
      one.expected,
      one.name,
    );
  }
});

// ---- what every Model verdict carries ---------------------------------------

/** The Detection limit over `trials` trials, by the contract's own definition (section 16): 1 - q^(1/trials). */
function limitOver(trials: number): { trials: number; at50: number; at95: number } {
  return { trials, at50: 1 - 0.5 ** (1 / trials), at95: 1 - 0.05 ** (1 / trials) };
}

test('a Model verdict carries the caveats the spec lists, each with its reason, and its Detection limit', () => {
  const PING_PRE = '5'.repeat(64);
  const LOOKUP_PRE = '6'.repeat(64);
  const ORACLE_PRE = '7'.repeat(64);
  const failing = run(
    's-f',
    'fail',
    step(1, action('fetch', {}, { text: FETCHED })),
    step(2, action('ping', {}, { text: 'pong at 2026-12-25T10:00:01Z', pre: PING_PRE })),
    step(3, action('lookup', {}, { text: 'nothing found', pre: LOOKUP_PRE })),
  );
  const passing = run('s-p', 'pass', step(1, action('oracle', {}, { text: 'the answer is 42', pre: ORACLE_PRE })));
  const result = decideProcedure(
    inputOf({
      runs: [passing, failing],
      probe: {
        entries: [
          key({ tool: 'fetch', classification: 'semantic', recorded: 12, live: 20 }),
          key({ tool: 'ping', classification: 'cosmetic', pre: PING_PRE, recorded: 3, live: 5 }),
          key({ tool: 'lookup', classification: 'unprobed', pre: LOOKUP_PRE, recorded: 2 }),
          key({
            tool: 'oracle',
            classification: 'intermittent',
            pre: ORACLE_PRE,
            onFailingPaths: false,
            recorded: 4,
            live: 20,
          }),
        ],
        problems: [],
      },
    }),
  );

  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  // 12 replays, plus every answer at the keys on this Run's path: fetch
  // (20 live + 12 recorded), ping (5 + 3), lookup (0 + 2). The oracle key is
  // not on this path.
  const limit = result.attribution?.perRun[0]?.detectionLimit;
  assert.equal(limit?.trials, 54);
  // The count is checkable beside the claim: what it is made of.
  assert.deepEqual(result.attribution?.perRun[0]?.trials, { replays: 12, liveProbes: 25, recordedAnswers: 17 });
  assert.ok(limit !== undefined && limit !== null);
  assert.ok(Math.abs(limit.at50 - limitOver(54).at50) < 1e-12, `at50 ${limit.at50}`);
  assert.ok(Math.abs(limit.at95 - limitOver(54).at95) < 1e-12, `at95 ${limit.at95}`);
  assert.deepEqual(result.detectionLimit, limit, "the one Model verdict's limit is the Diagnosis's");
  assert.deepEqual(
    result.attribution?.perRun[0]?.caveats.map((caveat) => result.caveats.includes(`Run s-f: ${caveat}`)),
    [true, true, true],
    "the Run's caveats are its own, and reach the Diagnosis's list beside its name",
  );
  // In reading order: what the experiments left out, what this verdict does
  // not rule out, what "material" rests on, the method's own limits, and the
  // Agent every report names.
  assert.deepEqual(result.caveats, [
    '1 of 4 Request keys were not probed: at most 30 keys off the failing paths are taken, and a key whose pre-state survives nowhere is skipped. An unprobed key is never reported as stable.',
    "Run s-f: Step 1: volatile key fetch (call 1) is semantic, but was not shown to steer: no comparison (no passing Run asked the same Request key).",
    'Run s-f: Step 2: cosmetic key ping (call 1): its answers differ only in volatile parts, but a language model may still react to variation that carries no information.',
    'Run s-f: Step 3: key lookup (call 1) was not probed: its pre-state could not be reconstructed, so its volatility is unknown.',
    MATERIAL_CAVEAT,
    'Material keys seen only on passing paths, so no failing Run was compared against them: oracle.',
    "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
    'State outside the sandbox and the time of day are never tested.',
    "Results describe FlakeDx's reference Agent (profile a2), not any other agent.",
  ]);
});

test('a Model verdict beside a Verifier that could not be re-checked says what that leaves open', () => {
  const runs = [consultingRun('s-p', 'pass', FETCHED, WROTE_SEVEN), consultingRun('s-f', 'fail', FETCHED, WROTE_SEVEN)];
  // Stage 1a ran, but the failing Run's final workspace could not be restored: no repeats.
  const reverify = reverifyOf(runs).map((one) =>
    one.sampleId === 's-f' ? { ...one, repeats: [], unstable: false } : one,
  );
  const result = decideProcedure(inputOf({ runs, reverify, probe: { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] } }));

  // The verdict stands: the key was not steered, and an untested route is a
  // caveat, as an unprobed key is — not an undecided Run.
  assert.equal(result.attribution?.value, 'model');
  assert.equal(result.attribution?.perRun[0]?.basis[0], 'the Verifier could not be re-checked on this workspace');
  assert.deepEqual(
    result.attribution?.perRun[0]?.caveats,
    [
      'the Verifier could not be re-checked on this workspace: a verdict that did not reproduce is not ruled out.',
      "Step 1: volatile key fetch (call 1) is semantic, but was not shown to steer: no Answer split (no passing Run recorded a materially different answer); no Reaction split (what the failing Run did next matched a passing Run's).",
    ],
  );
});

test('the basis of a Model verdict says when the path holds no Request key at all', () => {
  // A Run that asked only a workspace tool: nothing opaque, so no key exists
  // and nothing was examined for steering. The basis says that, rather than
  // implying keys were looked at and found harmless.
  const noKey = decideProcedure(inputOf({ runs: [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')] }));
  assert.equal(noKey.attribution?.perRun[0]?.verdict, 'model');
  assert.deepEqual(noKey.attribution?.perRun[0]?.basis, [
    'verifier verdict reproduced (0 of 5 repeats differed)',
    '0 of 12 scripted replays passed; the replay pass rate is at most 0.2209 (95%, one-sided)',
    'no Request key on the path: no opaque tool was asked, so no answer could steer the Model',
  ]);

  // Keys on the path, none shown to steer: the row of the verdict table that
  // actually decided, named as such.
  const unsteered = decideProcedure(
    inputOf({
      runs: [consultingRun('s-p', 'pass', FETCHED, WROTE_SEVEN), consultingRun('s-f', 'fail', FETCHED, WROTE_SEVEN)],
      probe: { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] },
    }),
  );
  assert.equal(unsteered.attribution?.perRun[0]?.verdict, 'model');
  assert.equal(unsteered.attribution?.perRun[0]?.basis[2], 'no material key on the path steered the Model');
});

test('the Detection limit counts each execution once: a replay’s answer is not counted again as a recorded answer', () => {
  // The Probe pools every answer the Tapes hold for a key, a replay's among
  // them; each replay is already a trial of its own. Until 2026-12-26 every
  // replay was counted twice, and the limit was more optimistic than the
  // executions warranted (review, finding 7).
  const runs = [consultingRun('s-p', 'pass', FETCHED_OTHERWISE, WROTE_SEVEN), consultingRun('s-f', 'fail', FETCHED, WROTE_SEVEN)];
  const replays = replaysOf(runs);
  const own = (sampleId: string, text: string) => ({ sampleId, step: 1, text, stateDigest: POST_OK, isError: false });
  const pooled = [
    own('s-f', FETCHED),
    own('s-p', FETCHED_OTHERWISE),
    ...replays[0]!.samples.map((one) => ({ sampleId: one.sampleId, step: null, text: FETCHED, stateDigest: POST_OK, isError: false })),
  ];
  const result = decideProcedure(
    inputOf({
      runs,
      replays,
      probe: { entries: [{ ...key({ tool: 'fetch', classification: 'semantic' }), recorded: pooled }], problems: [] },
    }),
  );
  assert.equal(result.attribution?.perRun[0]?.verdict, 'model');
  // 12 replays, 20 live probes, and the 2 recorded answers that were not a replay's.
  assert.deepEqual(result.attribution?.perRun[0]?.trials, { replays: 12, liveProbes: 20, recordedAnswers: 2 });
  const limit = result.attribution?.perRun[0]?.detectionLimit;
  assert.equal(limit?.trials, 34);
  assert.ok(limit !== undefined && limit !== null);
  assert.ok(Math.abs(limit.at50 - limitOver(34).at50) < 1e-12, `at50 ${limit.at50}`);
  assert.ok(Math.abs(limit.at95 - limitOver(34).at95) < 1e-12, `at95 ${limit.at95}`);
});

test('the Detection limit counts a key asked at two Steps once, and the Diagnosis carries the weakest Model verdict\u2019s', () => {
  const twice = run(
    's-f1',
    'fail',
    step(1, action('fetch', {}, { text: FETCHED })),
    step(2, action('fetch', {}, { text: FETCHED })),
  );
  const noKeys = writingRun('s-f2', 'fail');
  const result = decideProcedure(
    inputOf({
      runs: [twice, noKeys],
      probe: { entries: [key({ tool: 'fetch', classification: 'semantic', recorded: 12, live: 20 })], problems: [] },
    }),
  );

  // Two material occurrences, one per Step, each without a comparison.
  assert.deepEqual(
    result.attribution?.perRun[0]?.caveats.map((caveat) => caveat.slice(0, 8)),
    ['Step 1: ', 'Step 2: '],
  );
  assert.deepEqual(
    result.attribution?.perRun.map((one) => one.detectionLimit?.trials),
    [44, 12], // 12 replays + 32 answers at the one key; then 12 replays and no key
  );
  assert.equal(result.detectionLimit?.trials, 12);
  assert.ok(Math.abs((result.detectionLimit?.at95 ?? 0) - limitOver(12).at95) < 1e-12);
});

// ---- the Deciding step of a replay-passing Run -------------------------------

/** A failing Run that builds a report (the build errors) and then writes a summary of it. */
const BUILD_FAILED = 'exit code 1\n--- stderr ---\nbuild failed: the report compiler timed out';
const BUILD_PASSED = 'exit code 0\n--- stdout ---\nquarterly revenue: 42 units';

function buildingRun(sampleId: string, outcome: Outcome, build: string, buildError: boolean): DiagnosisRun {
  return run(
    sampleId,
    outcome,
    step(1, action('build_report', {}, { text: build, isError: buildError, post: buildError ? POST_ERR : POST_OK })),
    step(2, action('write_file', { path: 'notes.txt' }, { text: 'wrote 5 bytes to notes.txt', pre: null, post: null })),
  );
}

const PASSING_BUILD: ReplayAnswer = { text: BUILD_PASSED, isError: false, post: POST_OK };

test('a replay passed: the Deciding step is the earliest Step that differs in every passing replay and in no failing replay', () => {
  const failing = buildingRun('s-f', 'fail', BUILD_FAILED, true);
  const result = decideProcedure(
    inputOf({
      runs: [writingRun('s-p', 'pass'), failing],
      replays: replaysOf([failing], {
        's-f': [
          { outcome: 'pass', answers: [PASSING_BUILD] },
          { outcome: 'pass', answers: [PASSING_BUILD] },
          { outcome: 'fail' },
        ],
      }),
    }),
  );

  assert.equal(result.attribution?.perRun[0]?.verdict, 'environment-direct');
  assert.deepEqual(
    result.attribution?.perRun[0]?.basis,
    ['verifier verdict reproduced (0 of 5 repeats differed)', '2 of 3 scripted replays passed'],
  );
  assert.deepEqual(result.decidingSteps, [
    {
      sampleId: 's-f',
      kind: 'replay',
      actions: [{ tool: 'build_report', occurrence: 1 }],
      evidence: {
        kind: 'replay',
        passingReplays: 2,
        failingReplays: 1,
        steps: [
          {
            step: 1,
            run: [{ text: BUILD_FAILED, isError: true, stateDigest: POST_ERR }],
            replays: [
              { sampleId: 'r-s-f-1', outcome: 'pass', answers: [{ text: BUILD_PASSED, isError: false, stateDigest: POST_OK }] },
              { sampleId: 'r-s-f-2', outcome: 'pass', answers: [{ text: BUILD_PASSED, isError: false, stateDigest: POST_OK }] },
            ],
          },
        ],
      },
    },
  ]);
});

test('a replay passed: the earliest separating Step wins, and a cosmetic difference is none', () => {
  // Step 1 differs only in a duration; Step 2 is where the passing replays part
  // ways with the Run, and the failing replay agrees with the Run.
  const failing = run(
    's-f',
    'fail',
    step(1, action('build_report', {}, { text: 'built in 120 ms' })),
    step(2, action('build_report', {}, { text: BUILD_FAILED, isError: true, post: POST_ERR, pre: '8'.repeat(64) })),
  );
  const result = decideProcedure(
    inputOf({
      runs: [failing, writingRun('s-p', 'pass')],
      replays: replaysOf([failing], {
        's-f': [
          { outcome: 'pass', answers: [{ text: 'built in 95 ms' }, PASSING_BUILD] },
          { outcome: 'pass', answers: [{ text: 'built in 100 ms' }, PASSING_BUILD] },
          { outcome: 'fail', answers: [{ text: 'built in 95 ms' }] },
        ],
      }),
    }),
  );

  assert.deepEqual(result.decidingSteps[0]?.kind, 'replay');
  assert.deepEqual(result.decidingSteps[0]?.actions, [{ tool: 'build_report', occurrence: 2 }]);
  assert.equal(result.decidingSteps[0]?.evidence.kind === 'replay' && result.decidingSteps[0].evidence.steps[0]?.step, 2);
});

test('no Step separates alone: the Deciding step is the separating set', () => {
  // Both replays differ from the Run at Steps 1 and 2, and one of them still
  // failed (its Verifier said no). No Step differs in every passing replay AND
  // in no failing replay, so the set is both Steps. (A byte count would not
  // do for Step 2: the canonical form masks it, as it should.)
  const failing = buildingRun('s-f', 'fail', BUILD_FAILED, true);
  const bothDiffer: readonly ReplayAnswer[] = [PASSING_BUILD, { text: 'the workspace refused: EPERM', isError: true }];
  const result = decideProcedure(
    inputOf({
      runs: [failing, writingRun('s-p', 'pass')],
      replays: replaysOf([failing], {
        's-f': [
          { outcome: 'pass', answers: bothDiffer },
          { outcome: 'fail', answers: bothDiffer },
        ],
      }),
    }),
  );

  const entry = result.decidingSteps[0];
  assert.equal(entry?.kind, 'separating-set');
  assert.deepEqual(entry?.actions, [
    { tool: 'build_report', occurrence: 1 },
    { tool: 'write_file', occurrence: 1 },
  ]);
  assert.ok(entry?.evidence.kind === 'separating-set');
  assert.deepEqual(entry.evidence.passingReplays, 1);
  assert.deepEqual(entry.evidence.failingReplays, 1);
  assert.deepEqual(
    entry.evidence.steps.map((one) => [one.step, one.replays.map((replay) => [replay.sampleId, replay.outcome])]),
    [
      [1, [['r-s-f-1', 'pass'], ['r-s-f-2', 'fail']]],
      [2, [['r-s-f-1', 'pass'], ['r-s-f-2', 'fail']]],
    ],
  );
});

test('a replay that answers every Action as the Run did, yet passed, names no Step', () => {
  // Nothing the tools did differs: the Verifier alone changed its mind.
  const failing = buildingRun('s-f', 'fail', BUILD_FAILED, true);
  const result = decideProcedure(
    inputOf({ runs: [failing], replays: replaysOf([failing], { 's-f': [{ outcome: 'pass' }] }, 1) }),
  );

  assert.equal(result.attribution?.perRun[0]?.verdict, 'environment-direct');
  assert.deepEqual(result.decidingSteps, [
    {
      sampleId: 's-f',
      kind: 'none',
      actions: [],
      evidence: { kind: 'none', route: 'replay', note: '1 of 1 replays passed, but no Step of the Run differs in every passing replay.' },
    },
  ]);
});

test('a Run that is both verifier-unstable and replay-passing reports both routes', () => {
  const runs = [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')];
  const result = decideProcedure(
    inputOf({
      runs,
      reverify: reverifyOf(runs, ['s-f']),
      replays: replaysOf([runs[1]!], { 's-f': [{ outcome: 'pass' }, { outcome: 'pass' }, { outcome: 'fail' }] }, 3),
    }),
  );

  assert.equal(result.attribution?.perRun[0]?.verdict, 'environment-direct');
  assert.deepEqual(
    result.attribution?.perRun[0]?.basis,
    ['verifier verdict did not reproduce (3 of 5 repeats differed)', '2 of 3 scripted replays passed'],
  );
  // The Verifier route names no Step; the replay route found no Step whose
  // difference separates passing from failing (write_file answered alike everywhere).
  assert.deepEqual(
    result.decidingSteps.map((entry) => [entry.kind, entry.actions, entry.evidence]),
    [
      ['verifier', [], { kind: 'verifier', repeats: ['pass', 'fail', 'pass', 'fail', 'pass'] }],
      [
        'none',
        [],
        {
          kind: 'none',
          route: 'replay',
          note: '2 of 3 replays passed, but no Step of the Run differs in every passing replay.',
        },
      ],
    ],
  );
});

// ---- the Attribution for the Task -------------------------------------------

test('the Attribution table: every row, as data', () => {
  const noCounts = { 'environment-direct': 0, 'environment-indirect': 0, model: 0 };
  const steeredProbe = { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] };
  const steered = consultingRun('s-f3', 'fail', FETCHED, WROTE_SEVEN);
  const steeredBy = consultingRun('s-p3', 'pass', FETCHED_OTHERWISE, WROTE_NINE);
  const directByReplay = buildingRun('s-f4', 'fail', BUILD_FAILED, true);
  const replayPassing = replaysOf([directByReplay], { 's-f4': [{ outcome: 'pass' }, { outcome: 'fail' }] }, 2);
  const cases: readonly {
    name: string;
    input: ProcedureInput;
    value: DiagnosisAttribution['value'];
    verdicts: readonly (Verdict | null)[];
    counts: DiagnosisAttribution['counts'];
  }[] = [
    {
      name: 'f = 0: not-flaky',
      input: inputOf({ runs: [writingRun('s-a', 'pass'), writingRun('s-b', 'pass')] }),
      value: 'not-flaky',
      verdicts: [],
      counts: noCounts,
    },
    {
      name: 'every failing Run is verifier-unstable: Environment (direct)',
      input: inputOf({
        runs: [writingRun('s-p', 'pass'), writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')],
        reverify: reverifyOf([writingRun('s-p', 'pass'), writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')], ['s-f1', 's-f2']),
      }),
      value: 'environment-direct',
      verdicts: ['environment-direct', 'environment-direct'],
      counts: { 'environment-direct': 2, 'environment-indirect': 0, model: 0 },
    },
    {
      name: 'every failing Run is steered: Environment (indirect)',
      input: inputOf({ runs: [steeredBy, steered], probe: steeredProbe }),
      value: 'environment-indirect',
      verdicts: ['environment-indirect'],
      counts: { 'environment-direct': 0, 'environment-indirect': 1, model: 0 },
    },
    {
      name: 'no failing Run has an Environment verdict, and some do pass: Model',
      input: inputOf({ runs: [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')] }),
      value: 'model',
      verdicts: ['model'],
      counts: { 'environment-direct': 0, 'environment-indirect': 0, model: 1 },
    },
    {
      name: 'every Run failed and no failing Run has an Environment verdict: systematic',
      input: inputOf({ runs: [writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')] }),
      value: 'systematic',
      verdicts: ['model', 'model'],
      counts: { 'environment-direct': 0, 'environment-indirect': 0, model: 2 },
    },
    {
      name: 'every Run failed, and one Run\u2019s replays passed: not systematic, mixed with the counts',
      input: inputOf({ runs: [directByReplay, writingRun('s-f2', 'fail')], replays: [...replayPassing, ...replaysOf([writingRun('s-f2', 'fail')])] }),
      value: 'mixed',
      verdicts: ['environment-direct', 'model'],
      counts: { 'environment-direct': 1, 'environment-indirect': 0, model: 1 },
    },
    {
      name: 'every Run failed, and one Run is verifier-unstable: not systematic, mixed with the counts',
      input: inputOf({
        runs: [writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')],
        reverify: reverifyOf([writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')], ['s-f1']),
      }),
      value: 'mixed',
      verdicts: ['environment-direct', 'model'],
      counts: { 'environment-direct': 1, 'environment-indirect': 0, model: 1 },
    },
    {
      name: 'every Run failed, and every Run is verifier-unstable: Environment (direct), not systematic',
      input: inputOf({
        runs: [writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')],
        reverify: reverifyOf([writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')], ['s-f1', 's-f2']),
      }),
      value: 'environment-direct',
      verdicts: ['environment-direct', 'environment-direct'],
      counts: { 'environment-direct': 2, 'environment-indirect': 0, model: 0 },
    },
    {
      name: 'failing Runs with different verdicts: mixed, with the counts',
      input: inputOf({
        runs: [steeredBy, steered, directByReplay, writingRun('s-f2', 'fail')],
        replays: [...replaysOf([steered]), ...replayPassing, ...replaysOf([writingRun('s-f2', 'fail')])],
        probe: steeredProbe,
      }),
      value: 'mixed',
      verdicts: ['environment-indirect', 'environment-direct', 'model'],
      counts: { 'environment-direct': 1, 'environment-indirect': 1, model: 1 },
    },
  ];
  for (const one of cases) {
    const result = decideProcedure(one.input);
    assert.equal(result.attribution?.value, one.value, one.name);
    assert.deepEqual(result.attribution?.perRun.map((entry) => entry.verdict), [...one.verdicts], one.name);
    assert.deepEqual(result.attribution?.counts, one.counts, one.name);
    // The per-Run list names the failing Runs, in collection order, and nothing else.
    assert.deepEqual(
      result.attribution?.perRun.map((entry) => entry.sampleId),
      one.input.runs.filter((run) => run.outcome === 'fail').map((run) => run.sampleId),
      one.name,
    );
  }
});

// ---- incomplete Diagnoses, and the caveats of what did not run --------------

const AGENT_CAVEAT = "Results describe FlakeDx's reference Agent (profile a2), not any other agent.";

/** A complete Diagnosis whose ask stopped at `stage`: the stages up to it ran (with nothing found), nothing after it. */
function askedUpTo(runs: readonly DiagnosisRun[], stage: Stage): ProcedureInput {
  const input = inputOf({ runs });
  return {
    ...input,
    reverify: stage === '0' ? null : input.reverify,
    replays: stage === '0' || stage === '1a' ? null : input.replays,
    probe: null,
    config: { ...input.config, maxStage: stage },
    completeness: { complete: true, reachedStage: stage, reason: null },
  };
}

test('incomplete Diagnoses: the Attribution is given only where the evidence is decisive, and the caveats name what did not run', () => {
  const runs = [writingRun('s-p', 'pass'), writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail')];
  const f1Unstable = reverifyOf(runs, ['s-f1']);
  const allStable = reverifyOf(runs);
  const died = { complete: false, reachedStage: '1b' as const, reason: 'stopped by a failure' };
  const cases: readonly {
    name: string;
    input: ProcedureInput;
    value: DiagnosisAttribution['value'] | null;
    verdicts: readonly (Verdict | null)[];
    basis?: readonly string[];
    caveats: readonly string[];
  }[] = [
    {
      name: 'asked for stage 0 only: undetermined, and the reading says flaky',
      input: askedUpTo(runs, '0'),
      value: 'undetermined',
      verdicts: [null, null],
      basis: ['no verdict: stages 1a (Verifier replay), 1b (Scripted replay) and 2 (Probe) did not run'],
      caveats: [
        'Flaky: 2 of 3 Runs failed.',
        'Attribution undetermined: 2 of 2 failing Runs have no verdict (s-f1, s-f2).',
        'Stages 1a (Verifier replay), 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'asked for stage 1a, one Run unstable: that Run is decided, the Task is undetermined',
      input: { ...askedUpTo(runs, '1a'), reverify: f1Unstable },
      value: 'undetermined',
      verdicts: ['environment-direct', null],
      caveats: [
        'Flaky: 2 of 3 Runs failed.',
        'Attribution undetermined: 1 of 2 failing Runs has no verdict (s-f2); s-f1 is environment-direct.',
        'Stages 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'asked for stage 1a, every failing Run unstable: decisive, and still marked',
      input: { ...askedUpTo(runs, '1a'), reverify: reverifyOf(runs, ['s-f1', 's-f2']) },
      value: 'environment-direct',
      verdicts: ['environment-direct', 'environment-direct'],
      caveats: [
        'Stages 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'asked for stage 1b on an all-fail Task, nothing unstable and no passing replay: systematic is not pronounced',
      input: askedUpTo([runs[1]!, runs[2]!], '1b'),
      value: 'undetermined',
      verdicts: [null, null],
      caveats: [
        'All 2 Runs failed.',
        'Attribution undetermined: 2 of 2 failing Runs have no verdict (s-f1, s-f2).',
        'Stage 2 (Probe) did not run: this Diagnosis was not asked to run it.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'stage 1b began but died: its evidence is missing, the earlier finding stands',
      input: { ...askedUpTo(runs, '2'), reverify: f1Unstable, replays: null, completeness: died },
      value: 'undetermined',
      verdicts: ['environment-direct', null],
      caveats: [
        'Flaky: 2 of 3 Runs failed.',
        'Attribution undetermined: 1 of 2 failing Runs has no verdict (s-f2); s-f1 is environment-direct.',
        'Stage 1b (Scripted replay) began but did not complete; none of its evidence is available.',
        'Incomplete: stopped by a failure.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'stage 2 began but died: a stable Verifier and failing replays decide nothing without the Probe',
      input: {
        ...askedUpTo(runs, '2'),
        reverify: allStable,
        replays: replaysOf(runs),
        completeness: { complete: false, reachedStage: '2', reason: 'stopped by a failure' },
      },
      value: 'undetermined',
      verdicts: [null, null],
      basis: ['verifier verdict reproduced (0 of 5 repeats differed)', '0 of 12 scripted replays passed; the replay pass rate is at most 0.2209 (95%, one-sided)', 'no verdict: stage 2 (Probe) did not run'],
      caveats: [
        'Flaky: 2 of 3 Runs failed.',
        'Attribution undetermined: 2 of 2 failing Runs have no verdict (s-f1, s-f2).',
        'Stage 2 (Probe) began but did not complete; none of its evidence is available.',
        'Incomplete: stopped by a failure.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'the budget stopped Stage 0 with a failing Run among the valid ones',
      input: {
        ...askedUpTo(runs.slice(0, 2), '0'),
        completeness: { complete: false, reachedStage: '0', reason: 'budget' },
      },
      value: 'undetermined',
      verdicts: [null],
      caveats: [
        'Flaky: 1 of 2 Runs failed.',
        'Attribution undetermined: 1 of 1 failing Run has no verdict (s-f1).',
        'Stages 1a (Verifier replay), 1b (Scripted replay) and 2 (Probe) did not run: the Diagnosis stopped before them.',
        'Incomplete: the request budget ran out before Stage 0 could finish.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'no valid Run at all: nothing to attribute',
      input: {
        ...askedUpTo([], '0'),
        completeness: { complete: false, reachedStage: '0', reason: 'three consecutive Voids' },
      },
      value: null,
      verdicts: [],
      caveats: [
        'No valid Run completed, so no pass rate or bound is computed.',
        'Incomplete: three consecutive Voids aborted the collection.',
        AGENT_CAVEAT,
      ],
    },
    {
      name: 'the experiments\u2019 own gaps are caveats: a Run not re-checked, keys not probed',
      input: {
        ...inputOf({
          runs: [runs[0]!, runs[1]!],
          reverify: [
            { sampleId: 's-p', originalOutcome: 'pass', repeats: ['pass', 'pass', 'pass', 'pass', 'pass'], unstable: false, durationMs: RECHECK_MS },
            { sampleId: 's-f1', originalOutcome: 'fail', repeats: [], unstable: false, durationMs: 0 },
          ],
          probe: {
            entries: [key({ tool: 'oracle', classification: 'unprobed', onFailingPaths: false })],
            problems: [{ requestKey: keyOf('oracle'), reason: 'the pre-state of tool "oracle" could not be reconstructed' }],
          },
        }),
      },
      value: 'model',
      verdicts: ['model'],
      basis: ['the Verifier could not be re-checked on this workspace', '0 of 12 scripted replays passed; the replay pass rate is at most 0.2209 (95%, one-sided)', 'no Request key on the path: no opaque tool was asked, so no answer could steer the Model'],
      caveats: [
        '1 of 2 Runs could not be re-checked: their final workspace could not be restored from what the Verifier left behind.',
        '1 of 1 Request keys were not probed: at most 30 keys off the failing paths are taken, and a key whose pre-state survives nowhere is skipped. An unprobed key is never reported as stable.',
        'The recorded question to "oracle" could not be probed: the pre-state of tool "oracle" could not be reconstructed.',
        'Run s-f1: the Verifier could not be re-checked on this workspace: a verdict that did not reproduce is not ruled out.',
        "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
        'State outside the sandbox and the time of day are never tested.',
        AGENT_CAVEAT,
      ],
    },
  ];
  for (const one of cases) {
    const result = decideProcedure(one.input);
    assert.equal(result.attribution?.value ?? null, one.value, one.name);
    assert.deepEqual(result.attribution?.perRun.map((entry) => entry.verdict) ?? [], [...one.verdicts], one.name);
    if (one.basis !== undefined) assert.deepEqual(result.attribution?.perRun[0]?.basis, [...one.basis], one.name);
    assert.deepEqual(result.caveats, [...one.caveats], one.name);
    if (one.value === 'undetermined' || one.value === null) {
      assert.deepEqual(
        result.decidingSteps.filter((entry) => entry.kind !== 'verifier'),
        [],
        `${one.name}: an undecided Run has no Deciding step`,
      );
    }
  }
  assert.deepEqual(
    decideProcedure(askedUpTo([writingRun('s-p', 'pass')], '0')).caveats,
    [AGENT_CAVEAT],
    'a not-flaky Diagnosis ran everything it needed',
  );
});

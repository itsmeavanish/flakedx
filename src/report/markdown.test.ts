import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleDiagnosis } from '../diagnose/index.ts';
import { AGENT_PROFILE_VERSION } from '../agent/index.ts';
import type {
  DecidingStepEvidence,
  Diagnosis,
  DiagnosisAttribution,
  DiagnosisDecidingStep,
  DiagnosisRun,
  NoNextAction,
  ReplayFindingEntry,
  Divergence,
  RunVerdict,
  SampleSummary,
  Stage,
} from '../diagnose/index.ts';
import { diagnosisToMarkdown } from './index.ts';

// The Markdown report is generated from the Diagnosis JSON by a pure function
// (contracts section 21): nothing here runs anything. The stage sections are
// fed through `assembleDiagnosis`; the verdicts, Deciding steps and caveats
// are fed as the JSON shapes the procedure writes, because rendering them is
// what this module owes.

const TASK = { id: 'fixture-task', title: 'Fixture task', hash: 'a'.repeat(64) };

function summary(sampleId: string, outcome: 'pass' | 'fail' | null, voidReason: string | null): SampleSummary {
  return {
    sampleId,
    kind: 'run',
    outcome,
    void: voidReason,
    incomplete: false,
    requests: 4,
    tokens: 60,
    durationMs: 100,
    finishedAtMs: 0,
    agentProfileVersion: AGENT_PROFILE_VERSION,
  };
}

function bareRun(sampleId: string, outcome: 'pass' | 'fail'): DiagnosisRun {
  return { sampleId, outcome, verdict: null, steps: [] };
}

/** A Diagnosis built by `assembleDiagnosis` over bare Runs: every stage's finding is the caller's. */
function diagnosisOf(spec: {
  readonly samples: readonly SampleSummary[];
  readonly maxStage?: Stage;
  readonly complete?: boolean;
  readonly reason?: string | null;
  readonly reverify?: Parameters<typeof assembleDiagnosis>[0]['reverify'];
  readonly replays?: readonly ReplayFindingEntry[];
  readonly probe?: Parameters<typeof assembleDiagnosis>[0]['probe'];
  readonly scriptedReplays?: number;
  /** Samples a crash left unfinished; none unless given. */
  readonly discarded?: readonly string[];
}): Diagnosis {
  const { samples } = spec;
  const complete = spec.complete ?? true;
  return assembleDiagnosis({
    diagnosisId: 'd-000000000001',
    task: TASK,
    config: {
      k: samples.filter((sample) => sample.outcome !== null).length,
      maxStage: spec.maxStage ?? '0',
      provider: null,
      model: null,
      maxRequests: null,
      scriptedReplays: spec.scriptedReplays ?? 12,
      probeFailingReps: 3,
      probeOtherReps: 2,
      probeOtherKeys: 30,
    },
    state: { samples: [...samples], discarded: [...(spec.discarded ?? [])], spent: { requests: 9, tokens: 135 } },
    runs: samples
      .filter((sample) => sample.outcome !== null)
      .map((sample) => bareRun(sample.sampleId, sample.outcome ?? 'pass')),
    complete,
    stoppedReason: complete ? null : (spec.reason ?? 'stopped by a failure'),
    reachedStage: spec.maxStage ?? '0',
    reverify: spec.reverify ?? null,
    replays: spec.replays ?? null,
    probe: spec.probe ?? null,
    volatileFields: [],
  });
}

/** What the fixture's five re-checks of a Run took. */
const RECHECK_MS = 100;

/** What one fixture Scripted replay took. */
const REPLAY_MS = 100;

/** Stage 1a's record over the Samples: every verdict reproduces, except the unstable Runs' (one repeat differs). */
function reverifyOf(samples: readonly SampleSummary[], unstable: readonly string[] = []) {
  return samples
    .filter((sample) => sample.outcome !== null)
    .map((sample) => {
      const outcome = sample.outcome ?? 'pass';
      const isUnstable = unstable.includes(sample.sampleId);
      return {
        sampleId: sample.sampleId,
        originalOutcome: outcome,
        repeats: Array.from({ length: 5 }, (_, index) =>
          isUnstable && index === 0 ? (outcome === 'pass' ? ('fail' as const) : ('pass' as const)) : outcome,
        ),
        unstable: isUnstable,
        durationMs: RECHECK_MS,
      };
    });
}

/** Stage 1b's finding over the Samples: bare failing replays per failing Run, unless a Run's outcomes are given. */
function replaysOf(
  samples: readonly SampleSummary[],
  outcomesByRun: Readonly<Record<string, readonly ('pass' | 'fail')[]>> = {},
): ReplayFindingEntry[] {
  return samples
    .filter((sample) => sample.outcome === 'fail')
    .map((sample) => {
      const outcomes = outcomesByRun[sample.sampleId] ?? Array.from({ length: 12 }, () => 'fail' as const);
      return {
        parentSampleId: sample.sampleId,
        mode: 'flat' as const,
        samples: outcomes.map((outcome, index) => ({
          sampleId: `r-${sample.sampleId}-${index + 1}`,
          outcome,
          answers: [],
          cost: { requests: 0, tokens: 0, durationMs: REPLAY_MS },
        })),
        anyPass: outcomes.includes('pass'),
      };
    });
}

test('the all-pass report shows k, counts, the Wilson interval and both exact bounds', () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf({ samples: [summary('s-a', 'pass', null), summary('s-b', 'pass', null), summary('s-v', null, 'length')] }),
  );

  assert.match(markdown, /Not flaky: 0 of 2 Runs failed/);
  assert.match(markdown, /\| k asked \| 2 \|/);
  assert.match(markdown, /\| passes \| 2 \|/);
  assert.match(markdown, /\| fails \| 0 \|/);
  assert.match(markdown, /\| Voids \(replaced\) \| 1 \|/);
  assert.match(markdown, /1\.0000 \(95% Wilson interval 0\.3424 to 1\.0000\)/);
  // Both directions of the unseen Outcome's rate, both exact: with 0 failures
  // in 2, the failure rate is at most 0.7764; the pass rate, at most 1.
  assert.match(markdown, /failure rate is at most 0\.7764/);
  assert.match(markdown, /pass rate is at most 1\.0000/);
  assert.match(markdown, /95% confidence \(one-sided\)/);
  assert.match(markdown, /requests: 9/);
  assert.match(markdown, /tokens: 135/);
  assert.match(markdown, /reference Agent \((profile a2)\)/);
  // No failing Run: no verdict to render.
  assert.doesNotMatch(markdown, /## Verdicts|## Deciding steps/);
});

test('the all-fail report shows the exact bounds in both directions too', () => {
  const markdown = diagnosisToMarkdown(diagnosisOf({ samples: [summary('s-a', 'fail', null), summary('s-b', 'fail', null)] }));

  assert.match(markdown, /All 2 Runs failed/);
  assert.match(markdown, /pass rate is at most 0\.7764/);
  assert.match(markdown, /failure rate is at most 1\.0000/);
  assert.match(markdown, /0\.0000 \(95% Wilson interval 0\.0000 to 0\.6576\)/);
});

test('the flaky report names the Attribution, and why it is undetermined at Stage 0', () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf({ samples: [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)] }),
  );
  assert.match(
    markdown,
    /Flaky: 1 of 3 Runs failed\. Attribution: undetermined — 1 of 1 failing Run has no verdict \(s-b\)\./,
  );
  assert.match(markdown, /## Verdicts\n\nAttribution: undetermined/);
  assert.match(markdown, /- Run s-b — no verdict\n {2}- basis: no verdict: stages 1a \(Verifier replay\), 1b \(Scripted replay\) and 2 \(Probe\) did not run/);
});

test("stage 1a ran and found a flaky Verifier: the report shows the stage, its result and the unstable Runs", () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)];
  const markdown = diagnosisToMarkdown(
    diagnosisOf({ samples, maxStage: '1a', reverify: reverifyOf(samples, ['s-a', 's-b']) }),
  );

  assert.match(markdown, /## Stage 1a — Verifier replay/);
  assert.match(markdown, /- Complete: reached stage 1a/);
  assert.match(markdown, /The Verifier is flaky: 2 of 3 Runs' verdicts did not reproduce over five re-checks each\./);
  assert.match(markdown, /- s-a — original verdict pass/);
  assert.match(markdown, /- s-b — original verdict fail/);
  // The headline carries the finding, and now the verdict it already decides.
  assert.match(
    markdown,
    /Flaky: 1 of 3 Runs failed\. The Verifier is flaky: 2 of 3 verdicts did not reproduce\. Attribution: Environment \(direct\) — 1 of 1 failing Run\./,
  );
  // The fixture's Verifier passed the workspace in one re-check of five: most confirm the failure, and the Step says so.
  assert.match(
    markdown,
    /## Deciding steps\n\n- Run s-b — verifier: no Step\. The Verifier's verdict did not reproduce — it passed the Run's final workspace in 1 of 5 re-checks and failed it in 4 — but most re-checks confirm the failure: a lenient Verifier can let wrong work through, and the failure may be the work's\. Re-checks, in order: pass, fail, fail, fail, fail\./,
  );
  assert.match(markdown, /The failing Runs agree: none has a Deciding step\./);
});

test('a Verifier route says which way the Verifier was unstable: most re-checks accepting the workspace, or most confirming the failure', () => {
  // Until 2026-12-26 both read "The workspace was not the difference; the Verifier was", which only the first supports (review, finding 2).
  const verdictOf = (sampleId: string): RunVerdict => ({
    sampleId,
    verdict: 'environment-direct',
    basis: [],
    detectionLimit: null,
    trials: null,
    caveats: [],
  });
  const over = (repeats: readonly ('pass' | 'fail')[]): string =>
    diagnosisToMarkdown({
      ...decided('environment-direct', [verdictOf('s-f1')], 2),
      decidingSteps: [{ sampleId: 's-f1', kind: 'verifier', actions: [], evidence: { kind: 'verifier', repeats } }],
    });
  assert.match(
    over(['pass', 'pass', 'pass', 'fail', 'fail']),
    /- Run s-f1 — verifier: no Step\. The Verifier passed the Run's final workspace in 3 of 5 re-checks: the workspace was acceptable to it, and its verdict here was the difference\. Re-checks, in order: pass, pass, pass, fail, fail\./,
  );
  assert.match(
    over(['pass', 'fail', 'fail', 'fail', 'fail']),
    /- Run s-f1 — verifier: no Step\. The Verifier's verdict did not reproduce — it passed the Run's final workspace in 1 of 5 re-checks and failed it in 4 — but most re-checks confirm the failure: a lenient Verifier can let wrong work through, and the failure may be the work's\./,
  );
  // An even split, or one differing re-check alone, is never called "the workspace was acceptable".
  assert.doesNotMatch(over(['pass', 'pass', 'fail', 'fail', 'fail']), /the workspace was acceptable to it/);
});

test("stage 1a ran and the Verifier is stable: the report says so and lists nothing", () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf({ samples: [summary('s-a', 'fail', null)], maxStage: '1a', reverify: reverifyOf([summary('s-a', 'fail', null)]) }),
  );

  assert.match(markdown, /## Stage 1a — Verifier replay/);
  assert.match(markdown, /The Verifier is stable: every Run's verdict reproduced over five re-checks from a fresh restore\./);
  assert.match(markdown, /No Run is verifier-unstable\./);
  assert.doesNotMatch(markdown, /original verdict/);
  assert.match(markdown, /All 1 Runs failed\. Not yet called systematic\. Attribution: undetermined — 1 of 1 failing Run has no verdict \(s-a\)\./);
});

test("stage 1b ran: the report shows each failing Run's replay counts, anyPass and the exact bound", () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'fail', null)];
  const markdown = diagnosisToMarkdown(
    diagnosisOf({
      samples,
      maxStage: '1b',
      reverify: reverifyOf(samples),
      replays: replaysOf(samples, { 's-c': Array.from({ length: 12 }, (_, index) => (index < 7 ? 'pass' : 'fail')) }),
    }),
  );

  assert.match(markdown, /## Stage 1b — Scripted replay/);
  assert.match(markdown, /- Complete: reached stage 1b/);
  // The stage 1a section still renders its own finding.
  assert.match(markdown, /## Stage 1a — Verifier replay/);
  assert.match(markdown, /The Verifier is stable/);
  assert.match(markdown, /- Run s-b: 0 of 12 replays passed — the Actions fail on their own; the replay pass rate is at most 0\.2209 \(95%, one-sided\)\./);
  assert.match(markdown, /- Run s-c: 7 of 12 replays passed — the Run's Actions can succeed; the Environment decided its Outcome\./);
  assert.match(
    markdown,
    /Flaky: 2 of 3 Runs failed\. Attribution: undetermined — 1 of 2 failing Runs has no verdict \(s-b\); s-c is environment-direct\./,
  );
});

test('stage 1b with a smaller count prints the bound for that count, not twelve’s', () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf({
      samples: [summary('s-a', 'fail', null)],
      maxStage: '1b',
      reverify: reverifyOf([summary('s-a', 'fail', null)]),
      replays: replaysOf([summary('s-a', 'fail', null)], { 's-a': ['fail', 'fail', 'fail'] }),
      scriptedReplays: 3,
    }),
  );
  // failureBound(0, 3) = 0.6316: three replays can only bound the pass rate that loosely.
  assert.match(markdown, /- Run s-a: 0 of 3 replays passed — the Actions fail on their own; the replay pass rate is at most 0\.6316 \(95%, one-sided\)\./);
  // The all-fail headline does not call the failure systematic before stage 2 ran.
  assert.match(markdown, /All 1 Runs failed\. Not yet called systematic\./);
});

test('a Diagnosis that stopped inside stage 1b records no finding for it', () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf({
      samples: [summary('s-a', 'fail', null)],
      maxStage: '1b',
      complete: false,
      reverify: reverifyOf([summary('s-a', 'fail', null)]),
    }),
  );
  assert.match(markdown, /## Stage 1b — Scripted replay/);
  assert.match(markdown, /Stage 1b began but did not complete; no finding is recorded./);
  assert.doesNotMatch(markdown, /replay pass rate is at most/);
});

test('a Stage 1a that could not re-check every Run says how many it did, and never "stable" or "every Run" over the rest', () => {
  // Until 2026-12-26 a stage that could restore no workspace printed the whole experiment over nothing:
  // "every Run's verdict reproduced over five re-checks" (review, finding 4).
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'pass', null)];
  const unchecked = (ids: readonly string[]) =>
    reverifyOf(samples).map((one) => (ids.includes(one.sampleId) ? { ...one, repeats: [], unstable: false, durationMs: 0 } : one));
  const none = diagnosisToMarkdown(diagnosisOf({ samples, maxStage: '1a', reverify: unchecked(['s-a', 's-b', 's-c']) }));
  assert.match(
    none,
    /## Stage 1a — Verifier replay\n\nNo Run's final workspace could be restored from what the Verifier left behind, so the Verifier was re-checked on none\.\n\nThe Verifier is neither shown stable nor shown flaky: no re-check was made\.\n/,
  );
  assert.doesNotMatch(none, /stable:|every Run/, none);
  const partly = diagnosisToMarkdown(diagnosisOf({ samples, maxStage: '1a', reverify: unchecked(['s-a']) }));
  assert.match(
    partly,
    /## Stage 1a — Verifier replay\n\n2 of 3 Runs' final workspaces were restored and the Verifier ran five more times on each, from a fresh restore and a fresh seed; 1 was beyond restore, so not re-checked\.\n\nEvery re-checked verdict reproduced \(2 of 3 Runs\); the 1 not re-checked is shown neither way\.\n/,
  );
  assert.doesNotMatch(partly, /stable:|every Run/, partly);
  // A stage that re-checked every Run says what it always said.
  const all = diagnosisToMarkdown(diagnosisOf({ samples, maxStage: '1a', reverify: reverifyOf(samples) }));
  assert.match(
    all,
    /## Stage 1a — Verifier replay\n\nEvery Run's final workspace was restored and the Verifier ran five more times, each from a fresh restore and a fresh seed\.\n\nThe Verifier is stable: every Run's verdict reproduced over five re-checks from a fresh restore\.\n\nNo Run is verifier-unstable\.\n/,
  );
});

test('an incomplete report says so and invents no rate', () => {
  const markdown = diagnosisToMarkdown(
    diagnosisOf({ samples: [summary('s-x', null, 'budget')], complete: false, reason: 'budget' }),
  );
  assert.match(markdown, /Incomplete: the request budget ran out/);
  assert.match(markdown, /No valid Run completed/);
  assert.doesNotMatch(markdown, /Wilson interval/);
});

test('why a Diagnosis is incomplete is said once, whoever words the reason', () => {
  // The orchestrator's reason for a failure already says "stopped by"; a report
  // that said it again read "stopped by stopped by a failure" (review, finding 16).
  const stopped = diagnosisOf({
    samples: [summary('s-a', 'fail', null)],
    maxStage: '1b',
    complete: false,
    reason: 'stopped by a failure',
    reverify: reverifyOf([summary('s-a', 'fail', null)]),
  });
  const markdown = diagnosisToMarkdown(stopped);
  assert.match(markdown, /- Incomplete: stopped by a failure at stage 1b/);
  assert.doesNotMatch(markdown, /stopped by stopped by/);
  // A reason that is a bare word still gets the two words before it.
  const bare = diagnosisToMarkdown(diagnosisOf({ samples: [summary('s-x', null, 'budget')], complete: false, reason: 'daily-limit' }));
  assert.match(bare, /- Incomplete: stopped by daily-limit at stage 0/);
});

// ---- the Cost section --------------------------------------------------------

test('the cost says what it counts: the whole, and the same time stage by stage with how many Samples of each', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'fail', null)];
  const markdown = diagnosisToMarkdown(
    diagnosisOf({
      samples,
      maxStage: '2',
      reverify: reverifyOf(samples),
      replays: replaysOf(samples),
      probe: probeFinding(),
    }),
  );
  // Stage 0's three Samples at 100 ms; stage 1a's fifteen re-checks (five of
  // each Run); stage 1b's twenty-four replays at 100 ms; stage 2's three live
  // repetitions, two of one key and one of another, at 100 ms. The whole is
  // their sum, the line shows it, and in whole milliseconds the parts add up
  // to the whole on the page as well as in the JSON.
  assert.ok(
    markdown.includes(
      '## Cost\n\n- requests: 9\n- tokens: 135\n' +
        "- duration: 3400 ms across all Samples: stage 0's 3 Runs (300 ms), stage 1a's 15 Verifier re-checks (300 ms), " +
        "stage 1b's 24 Scripted replays (2400 ms), stage 2's 3 live probes (400 ms)\n",
    ),
    'the duration line',
  );
});

test('Stage 0 alone counts its Runs and its Voids, each by its number', () => {
  // A Void's time is spent like a Run's: the count says both are in it, each by its own number.
  const withVoid = diagnosisToMarkdown(
    diagnosisOf({ samples: [summary('s-a', 'pass', null), summary('s-v', null, 'length')] }),
  );
  assert.ok(withVoid.includes("- duration: 200 ms across all Samples: stage 0's 1 Run and 1 Void (200 ms)\n"));
  const onlyVoids = diagnosisToMarkdown(
    diagnosisOf({ samples: [summary('s-v', null, 'length'), summary('s-w', null, 'transport')] }),
  );
  assert.ok(onlyVoids.includes("- duration: 200 ms across all Samples: stage 0's 2 Voids (200 ms)\n"));
  const alone = diagnosisToMarkdown(diagnosisOf({ samples: [summary('s-a', 'pass', null)] }));
  assert.ok(alone.includes("- duration: 100 ms across all Samples: stage 0's 1 Run (100 ms)\n"));
  // The stage that ran a single Scripted replay of a single failing Run.
  const failing = summary('s-b', 'fail', null);
  const replayed = diagnosisToMarkdown(
    diagnosisOf({
      samples: [failing],
      maxStage: '1b',
      reverify: reverifyOf([failing]),
      replays: replaysOf([failing], { 's-b': ['fail'] }),
      scriptedReplays: 1,
    }),
  );
  assert.ok(
    replayed.includes(
      "- duration: 300 ms across all Samples: stage 0's 1 Run (100 ms), stage 1a's 5 Verifier re-checks (100 ms), " +
        "stage 1b's 1 Scripted replay (100 ms)\n",
    ),
  );
});

test('where Samples cannot be counted the duration does not read as the whole, and the report says what is missing', () => {
  const samples = [summary('s-a', 'pass', null), summary('s-b', 'fail', null), summary('s-c', 'fail', null)];
  // Stage 1b began and died: its replays are on no record, so the duration is
  // over what is recorded, and the line says so rather than "all Samples".
  const died = diagnosisToMarkdown(diagnosisOf({ samples, maxStage: '1b', complete: false, reverify: reverifyOf(samples) }));
  assert.equal(
    sectionOf(died, '## Cost'),
    '## Cost\n\n- requests: 9\n- tokens: 135\n' +
      "- duration: 600 ms across the Samples that are recorded: stage 0's 3 Runs (300 ms), stage 1a's 15 Verifier re-checks (300 ms)\n" +
      '- not in that duration: Stage 1b (Scripted replay) began but did not complete; the replays it made before it stopped are not counted.\n',
  );
  // A Sample a crash left unfinished: its requests are counted, its time is not, and both are said.
  const torn = diagnosisToMarkdown(diagnosisOf({ samples: [summary('s-a', 'pass', null)], discarded: ['s-torn'] }));
  assert.equal(
    sectionOf(torn, '## Cost'),
    '## Cost\n\n- requests: 9\n- tokens: 135\n' +
      "- duration: 100 ms across the Samples that are recorded: stage 0's 1 Run (100 ms)\n" +
      '- not in that duration: 1 Sample of Stage 0 was discarded unfinished: the Model requests it had made are counted, the time it ran for is not.\n',
  );
  for (const markdown of [died, torn]) {
    assert.equal(markdown.includes('across all Samples'), false, 'no line claims every Sample');
  }
});

// ---- the headline, by Attribution -------------------------------------------

/** A complete Diagnosis at stage 2 with one passing and two failing bare Runs, to override the decision of. */
const SAMPLES = [summary('s-p', 'pass', null), summary('s-f1', 'fail', null), summary('s-f2', 'fail', null)];
const DECIDED: Diagnosis = diagnosisOf({
  samples: SAMPLES,
  maxStage: '2',
  reverify: reverifyOf(SAMPLES),
  replays: replaysOf(SAMPLES),
  probe: { entries: [], problems: [] },
});

/** One titled section of the report: from its heading to the next heading. */
function sectionOf(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `${heading} is in the report`);
  const rest = markdown.slice(start + 1);
  const end = rest.indexOf('\n## ', 1);
  return end < 0 ? rest : rest.slice(0, end);
}

function decided(value: DiagnosisAttribution['value'], perRun: readonly RunVerdict[], n: number): Diagnosis {
  const passes = n - perRun.length;
  return {
    ...DECIDED,
    // The Runs the decision is about: one passing, then the failing ones in the per-Run order.
    runs: [
      bareRun('s-p', 'pass'),
      ...perRun.map((one) => ({ ...bareRun(one.sampleId, 'fail'), verdict: one.verdict })),
    ],
    stage0: {
      k: n,
      passes,
      fails: perRun.length,
      voids: 0,
      rate: { proportion: passes / n, lower: 0, upper: 1 },
      failureBound: passes === 0 ? 1 : 0.9,
    },
    attribution: {
      value,
      perRun: [...perRun],
      counts: {
        'environment-direct': perRun.filter((one) => one.verdict === 'environment-direct').length,
        'environment-indirect': perRun.filter((one) => one.verdict === 'environment-indirect').length,
        model: perRun.filter((one) => one.verdict === 'model').length,
      },
    },
  };
}

test('the headline states the Attribution, by the procedure’s table', () => {
  const verdictOf = (sampleId: string, verdict: RunVerdict['verdict']): RunVerdict => ({
    sampleId,
    verdict,
    basis: [],
    detectionLimit: null,
    trials: null,
    caveats: [],
  });
  const cases: readonly { name: string; diagnosis: Diagnosis; headline: RegExp }[] = [
    {
      name: 'not-flaky',
      diagnosis: decided('not-flaky', [], 3),
      headline: /^Not flaky: 0 of 3 Runs failed\. The unseen failure rate is at most 0\.9000 \(95%, one-sided\)\.$/m,
    },
    {
      name: 'Environment (direct), flaky',
      diagnosis: decided('environment-direct', [verdictOf('s-f1', 'environment-direct'), verdictOf('s-f2', 'environment-direct')], 3),
      headline: /^Flaky: 2 of 3 Runs failed\. Attribution: Environment \(direct\) — 2 of 2 failing Runs\.$/m,
    },
    {
      name: 'Environment (indirect), flaky',
      diagnosis: decided('environment-indirect', [verdictOf('s-f1', 'environment-indirect')], 2),
      headline: /^Flaky: 1 of 2 Runs failed\. Attribution: Environment \(indirect\) — 1 of 1 failing Run\.$/m,
    },
    {
      name: 'Model, flaky',
      diagnosis: decided('model', [verdictOf('s-f1', 'model'), verdictOf('s-f2', 'model')], 3),
      headline: /^Flaky: 2 of 3 Runs failed\. Attribution: Model — 2 of 2 failing Runs; nothing in the Environment was shown to differ between passing and failing\.$/m,
    },
    {
      name: 'mixed, with the counts',
      diagnosis: decided(
        'mixed',
        [verdictOf('s-f1', 'environment-direct'), verdictOf('s-f2', 'environment-indirect'), verdictOf('s-f3', 'model')],
        4,
      ),
      headline: /^Flaky: 3 of 4 Runs failed\. Attribution: mixed — 1 Environment \(direct\), 1 Environment \(indirect\), 1 Model\.$/m,
    },
    {
      name: 'systematic',
      diagnosis: decided('systematic', [verdictOf('s-f1', 'model'), verdictOf('s-f2', 'model'), verdictOf('s-f3', 'model')], 3),
      // failureBound(0, 3): every Run failed, so the unseen pass rate is at most this.
      headline: /^All 3 Runs failed\. Systematic: no failing Run has an Environment verdict, and the unseen pass rate is at most 0\.6316 \(95%, one-sided\)\.$/m,
    },
    {
      name: 'all-fail, reclassified flaky by an Environment verdict',
      diagnosis: decided('environment-direct', [verdictOf('s-f1', 'environment-direct'), verdictOf('s-f2', 'environment-direct')], 2),
      headline: /^All 2 Runs failed, but the failure is not systematic: 2 of 2 failing Runs have an Environment verdict\. Attribution: Environment \(direct\) — 2 of 2 failing Runs\.$/m,
    },
    {
      name: 'undetermined, one Run decided',
      diagnosis: decided('undetermined', [verdictOf('s-f1', 'environment-direct'), verdictOf('s-f2', null)], 3),
      headline: /^Flaky: 2 of 3 Runs failed\. Attribution: undetermined — 1 of 2 failing Runs has no verdict \(s-f2\); s-f1 is environment-direct\.$/m,
    },
  ];
  for (const one of cases) {
    const headline = diagnosisToMarkdown(one.diagnosis).split('\n').find((line) => /Runs failed|Not flaky/.test(line));
    assert.match(headline ?? '', one.headline, one.name);
  }
});

// ---- the verdicts ------------------------------------------------------------

/** The one caveat beside an Environment (indirect) verdict (contracts section 18, amended 2026-12-25): the steered Step is observed, not tested. */
const STEERED_CAVEAT =
  'The steered Step is observed on the Tape, not tested: the Answer split and the Reaction split show a different answer ' +
  'and a different next Action together, not that the answer is what changed the Action. A Frozen world, where the Model ' +
  'decides afresh and the Environment answers from the Cassette, is the experiment that would test it, and it does not ' +
  'exist in this version.';

test('every verdict sits beside its basis; a Model verdict beside its Detection limit and caveats too, a steered one beside its caveat', () => {
  const diagnosis = decided('mixed', [
    {
      sampleId: 's-f1',
      verdict: 'environment-direct',
      basis: ['verifier verdict did not reproduce (2 of 5 repeats differed)', '2 of 12 scripted replays passed'],
      detectionLimit: null,
      trials: null,
      caveats: [],
    },
    {
      sampleId: 's-f2',
      verdict: 'environment-indirect',
      basis: [],
      detectionLimit: null,
      trials: null,
      caveats: [STEERED_CAVEAT],
    },
    {
      sampleId: 's-f3',
      verdict: 'model',
      basis: [
        'verifier verdict reproduced (0 of 5 repeats differed)',
        '0 of 12 scripted replays passed; the replay pass rate is at most 0.2209 (95%, one-sided)',
        'no material key on the path steered the Model',
      ],
      // 12 replays + 20 live + 12 recorded = 44 trials.
      detectionLimit: { trials: 44, at50: 1 - 0.5 ** (1 / 44), at95: 1 - 0.05 ** (1 / 44) },
      trials: { replays: 12, liveProbes: 20, recordedAnswers: 12 },
      caveats: ['Step 1: volatile key build_report (call 1) is intermittent, but was not shown to steer: no Reaction split.'],
    },
  ], 4);
  const markdown = diagnosisToMarkdown(diagnosis);

  assert.match(markdown, /## Verdicts\n\nAttribution: mixed — 1 Environment \(direct\), 1 Environment \(indirect\), 1 Model\.\n\nA Model verdict names what varies; it does not assign blame\.\n/);
  assert.match(
    markdown,
    /- Run s-f1 — environment-direct\n {2}- basis: verifier verdict did not reproduce \(2 of 5 repeats differed\)\n {2}- basis: 2 of 12 scripted replays passed\n- Run s-f2 — environment-indirect\n {2}- caveat: The steered Step is observed on the Tape, not tested: [^\n]*\n- Run s-f3 — model\n {2}- basis: verifier verdict reproduced \(0 of 5 repeats differed\)\n {2}- basis: 0 of 12 scripted replays passed; the replay pass rate is at most 0\.2209 \(95%, one-sided\)\n {2}- basis: no material key on the path steered the Model\n/,
  );
  // The steered verdict's caveat is the Diagnosis's own wording, whole.
  assert.ok(markdown.includes(`- Run s-f2 — environment-indirect\n  - caveat: ${STEERED_CAVEAT}\n`));
  // The limit's own line, with what it counts: 1 - q^(1/44), the contract's definition.
  assert.ok(
    markdown.includes(
      `  - Detection limit over 44 trials (12 replays, 20 live probes, 12 recorded answers at the Request keys on this Run's path that were not a replay's): ` +
        `a misbehaviour rate of ${(1 - 0.5 ** (1 / 44)).toFixed(4)} would still be missed half the time; a rate of ` +
        `${(1 - 0.05 ** (1 / 44)).toFixed(4)} would be missed about once in 20 diagnoses.\n` +
        '  - caveat: Step 1: volatile key build_report (call 1) is intermittent, but was not shown to steer: no Reaction split.\n',
    ),
  );
  // Only the Model verdict carries a Detection limit. A caveat sits beside the
  // Model verdict and beside the steered one, and beside neither other verdict.
  assert.equal(/- Run s-f[12] —[^\n]*\n {2}- Detection limit/.test(markdown), false);
  assert.equal(/- Run s-f1 —[^\n]*\n {2}- (Detection limit|caveat)/.test(markdown), false);
  assert.equal((markdown.match(/ {2}- caveat: /g) ?? []).length, 2);
  // With a Model verdict present, Stage 0's own Detection limit yields to it.
  assert.doesNotMatch(sectionOf(markdown, '## Stage 0 — Runs'), /Detection limit/);
});

test('a Run the stages could not decide says so, with the basis it has and what is missing', () => {
  const markdown = diagnosisToMarkdown(
    decided('undetermined', [
      { sampleId: 's-f1', verdict: null, basis: ['verifier verdict reproduced (0 of 5 repeats differed)', 'no verdict: stage 2 (Probe) did not run'], detectionLimit: null, trials: null, caveats: [] },
    ], 2),
  );
  assert.match(
    markdown,
    /- Run s-f1 — no verdict\n {2}- basis: verifier verdict reproduced \(0 of 5 repeats differed\)\n {2}- basis: no verdict: stage 2 \(Probe\) did not run\n/,
  );
  assert.doesNotMatch(markdown, /A Model verdict names what varies/);
});

// ---- the Deciding steps ------------------------------------------------------

const BUILD_FAILED = 'exit code 1\n--- stderr ---\nbuild failed: the report compiler timed out';
const BUILD_PASSED = 'exit code 0\n--- stdout ---\nquarterly revenue: 42 units';
const POST_ERR = '3'.repeat(64);
const POST_OK = '2'.repeat(64);
const answer = (text: string, isError = false, stateDigest: string | null = POST_OK) => ({ text, isError, stateDigest });

test('each failing Run’s Deciding steps are listed with their evidence, and the report says whether the Runs agree', () => {
  const evidence: Record<string, DecidingStepEvidence> = {
    verifier: { kind: 'verifier', repeats: ['pass', 'fail', 'fail', 'fail', 'fail'] },
    replay: {
      kind: 'replay',
      passingReplays: 2,
      failingReplays: 1,
      steps: [
        {
          step: 1,
          run: [answer(BUILD_FAILED, true, POST_ERR)],
          replays: [
            { sampleId: 'r-s-f2-1', outcome: 'pass', answers: [answer(BUILD_PASSED)] },
            { sampleId: 'r-s-f2-2', outcome: 'pass', answers: [answer(BUILD_PASSED)] },
          ],
        },
      ],
    },
    steered: {
      kind: 'steered',
      step: 2,
      requestKey: 'b'.repeat(64),
      classification: 'semantic',
      tool: 'fetch',
      occurrence: 2,
      failingAnswer: answer('the index holds 7 entries'),
      answerSplit: [{ sampleId: 's-p1', answer: answer('the index holds 9 entries') }],
      failingNextAction: { tool: 'write_file', args: { path: 'out.txt', content: 'seven' } },
      passingNextActions: [
        { sampleId: 's-p1', nextAction: { tool: 'write_file', args: { path: 'out.txt', content: 'nine' } } },
        { sampleId: 's-p2', nextAction: null },
      ],
    },
    set: {
      kind: 'separating-set',
      passingReplays: 1,
      failingReplays: 1,
      steps: [
        {
          step: 1,
          run: [answer(BUILD_FAILED, true, POST_ERR)],
          replays: [{ sampleId: 'r-s-f4-1', outcome: 'fail', answers: [answer(BUILD_PASSED)] }],
        },
        {
          step: 2,
          run: [answer('wrote 5 bytes to notes.txt')],
          replays: [{ sampleId: 'r-s-f4-1', outcome: 'fail', answers: [answer('the workspace refused: EPERM', true)] }],
        },
      ],
    },
    none: { kind: 'none', route: 'model' as const, note: 'None found in this tier.' },
    replayNone: { kind: 'none', route: 'replay' as const, note: '2 of 3 replays passed, but no Step of the Run differs in every passing replay.' },
  };
  const steps: readonly DiagnosisDecidingStep[] = [
    { sampleId: 's-f1', kind: 'verifier', actions: [], evidence: evidence['verifier']! },
    { sampleId: 's-f1', kind: 'none', actions: [], evidence: evidence['replayNone']! },
    { sampleId: 's-f2', kind: 'replay', actions: [{ tool: 'build_report', occurrence: 1 }], evidence: evidence['replay']! },
    { sampleId: 's-f3', kind: 'steered', actions: [{ tool: 'fetch', occurrence: 2 }], evidence: evidence['steered']! },
    {
      sampleId: 's-f4',
      kind: 'separating-set',
      actions: [
        { tool: 'build_report', occurrence: 1 },
        { tool: 'write_file', occurrence: 1 },
      ],
      evidence: evidence['set']!,
    },
    { sampleId: 's-f5', kind: 'none', actions: [], evidence: evidence['none']! },
  ];
  const base = decided('mixed', [
    { sampleId: 's-f1', verdict: 'environment-direct', basis: [], detectionLimit: null, trials: null, caveats: [] },
    { sampleId: 's-f2', verdict: 'environment-direct', basis: [], detectionLimit: null, trials: null, caveats: [] },
    { sampleId: 's-f3', verdict: 'environment-indirect', basis: [], detectionLimit: null, trials: null, caveats: [] },
    { sampleId: 's-f4', verdict: 'environment-direct', basis: [], detectionLimit: null, trials: null, caveats: [] },
    { sampleId: 's-f5', verdict: 'model', basis: [], detectionLimit: null, trials: null, caveats: [] },
  ], 6);
  const markdown = diagnosisToMarkdown({ ...base, decidingSteps: steps });

  // The Verifier route, and the replay route that found no Step.
  assert.match(
    markdown,
    /## Deciding steps\n\n- Run s-f1 — verifier: no Step\. The Verifier's verdict did not reproduce — it passed the Run's final workspace in 1 of 5 re-checks and failed it in 4 — but most re-checks confirm the failure: a lenient Verifier can let wrong work through, and the failure may be the work's\. Re-checks, in order: pass, fail, fail, fail, fail\.\n- Run s-f1 — replay: no Step\. 2 of 3 replays passed, but no Step of the Run differs in every passing replay\.\n/,
  );
  // A Step by tool name and occurrence, with the failing answer beside a passing one.
  assert.match(markdown, /- Run s-f2 — replay: Step 1 — build_report \(call 1\)\. The Step differs from the Run in every passing replay and in no failing replay \(2 passing, 1 failing\)\.\n/);
  assert.ok(
    markdown.includes(
      `  The failing Run's answer:\n\`\`\`text\n${BUILD_FAILED}\n\`\`\`\n  A passing replay's answer (r-s-f2-1):\n\`\`\`text\n${BUILD_PASSED}\n\`\`\`\n`,
    ),
    'the failing observation beside the passing one, each fenced',
  );
  // The steered Step: the Answer split and the Reaction split beside it, each
  // half named as such, the failing Run's side first in both. A reader looking
  // for either split finds it by name, not by guessing which lines are which.
  assert.ok(
    markdown.includes(
      '- Run s-f3 — steered: Step 2 — fetch (call 2). An Answer split and a Reaction split both sit here.\n' +
        "  Answer split — the failing Run's answer:\n```text\nthe index holds 7 entries\n```\n" +
        "  Answer split — a passing Run's answer to the same Request key (s-p1):\n```text\nthe index holds 9 entries\n```\n" +
        '  Reaction split — what the failing Run did next: `write_file`, args:\n```json\n{\n  "path": "out.txt",\n  "content": "seven"\n}\n```\n' +
        '  Reaction split — what passing Run s-p1 did next: `write_file`, args:\n```json\n{\n  "path": "out.txt",\n  "content": "nine"\n}\n```\n' +
        '  Reaction split — what passing Run s-p2 did next: nothing — the Run ended.\n',
    ),
    'the Answer split (the failing answer beside a passing one) and the Reaction split (what each Run did next), each named',
  );
  // No other line claims either name: the words sit beside the steered Step alone.
  assert.equal((markdown.match(/Answer split/g) ?? []).length, 3, 'the Answer split is named for the failing Run and the one passing Run in it');
  assert.equal((markdown.match(/Reaction split/g) ?? []).length, 4, 'the Reaction split is named for the failing Run and both passing Runs');
  // The separating set names every Step in it.
  assert.match(
    markdown,
    /- Run s-f4 — separating set: Step 1 — build_report \(call 1\); Step 2 — write_file \(call 1\)\. No single Step differs from the Run in every passing replay and in no failing replay \(1 passing, 1 failing\)\./,
  );
  // In the set, the replay that differs is itself a failing one, and is named so.
  assert.match(
    markdown,
    /A failing replay's answer \(r-s-f4-1\):\n```text\nexit code 0\n--- stdout ---\nquarterly revenue: 42 units\n```/,
  );
  assert.match(markdown, /- Run s-f5 — none\. None found in this tier\./);
  // And the report says the Runs disagree, naming what each names.
  assert.match(
    markdown,
    /The failing Runs disagree on the Deciding step: Run s-f1 names none; Run s-f2 names build_report \(call 1\); Run s-f3 names fetch \(call 2\); Run s-f4 names build_report \(call 1\), write_file \(call 1\); Run s-f5 names none\./,
  );
});

test('when the failing Runs name the same Deciding step, or none, the report says they agree', () => {
  const verdictOf = (sampleId: string): NonNullable<Diagnosis['attribution']>['perRun'][number] => ({
    sampleId,
    verdict: 'environment-direct',
    basis: [],
    detectionLimit: null,
    trials: null,
    caveats: [],
  });
  const replay: DecidingStepEvidence = {
    kind: 'replay',
    passingReplays: 3,
    failingReplays: 0,
    steps: [{ step: 1, run: [answer(BUILD_FAILED, true, POST_ERR)], replays: [] }],
  };
  const agree = diagnosisToMarkdown({
    ...decided('environment-direct', [verdictOf('s-f1'), verdictOf('s-f2')], 3),
    decidingSteps: [
      { sampleId: 's-f1', kind: 'replay', actions: [{ tool: 'build_report', occurrence: 1 }], evidence: replay },
      { sampleId: 's-f2', kind: 'replay', actions: [{ tool: 'build_report', occurrence: 1 }], evidence: replay },
    ],
  });
  assert.match(agree, /The failing Runs agree on the Deciding step: build_report \(call 1\)\./);
  assert.doesNotMatch(agree, /disagree/);

  // A Run with no verdict has no Deciding step and takes no side.
  const none = diagnosisToMarkdown({
    ...decided('undetermined', [verdictOf('s-f1'), { ...verdictOf('s-f2'), verdict: null }], 3),
    decidingSteps: [
      { sampleId: 's-f1', kind: 'none', actions: [], evidence: { kind: 'none', route: 'model', note: 'None found in this tier.' } },
    ],
  });
  assert.match(none, /The failing Runs agree: none has a Deciding step\. \(Run s-f2 has no verdict yet\.\)/);
});

test('with two undecided Runs, the sentence that names them has its verb plural', () => {
  // "Run s-f2, Run s-f3 has no verdict yet" was the sentence until 2026-12-26 (review, finding 18).
  const verdictOf = (sampleId: string, verdict: 'model' | null): NonNullable<Diagnosis['attribution']>['perRun'][number] => ({
    sampleId,
    verdict,
    basis: [],
    detectionLimit: null,
    trials: null,
    caveats: [],
  });
  const pending = diagnosisToMarkdown({
    ...decided('undetermined', [verdictOf('s-f1', 'model'), verdictOf('s-f2', null), verdictOf('s-f3', null)], 4),
    decidingSteps: [
      { sampleId: 's-f1', kind: 'none', actions: [], evidence: { kind: 'none', route: 'model', note: 'None found in this tier.' } },
    ],
  });
  assert.match(pending, /The failing Runs agree: none has a Deciding step\. \(Run s-f2, Run s-f3 have no verdict yet\.\)/);
});

test('what a Run did instead of a next Action is said, and a Diagnosis from before still reads as it did', () => {
  // Until 2026-12-26 a null next Action always read "the Run ended". The reason travels with the steered Step now; a file from before has none.
  const view = (text: string) => ({ text, isError: false, stateDigest: null });
  const verdictOfSteered = (sampleId: string): RunVerdict => ({
    sampleId,
    verdict: 'environment-indirect',
    basis: [],
    detectionLimit: null,
    trials: null,
    caveats: [],
  });
  const steered = (failing: NoNextAction | undefined, passing: NoNextAction | undefined): string =>
    diagnosisToMarkdown({
      ...decided('environment-indirect', [verdictOfSteered('s-f')], 2),
      decidingSteps: [
        {
          sampleId: 's-f',
          kind: 'steered',
          actions: [{ tool: 'fetch', occurrence: 1 }],
          evidence: {
            kind: 'steered',
            step: 1,
            requestKey: 'k'.repeat(64),
            classification: 'semantic',
            tool: 'fetch',
            occurrence: 1,
            failingAnswer: view('the index holds 7 entries'),
            answerSplit: [{ sampleId: 's-p', answer: view('the index holds 9 entries') }],
            failingNextAction: null,
            ...(failing === undefined ? {} : { failingNoNextAction: failing }),
            passingNextActions: [{ sampleId: 's-p', nextAction: null, ...(passing === undefined ? {} : { noNextAction: passing }) }],
          },
        },
      ],
    });
  const replied = steered('reply', 'step-limit');
  assert.ok(replied.includes('  Reaction split — what the failing Run did next: nothing — it replied with no tool call.\n'), replied);
  assert.ok(replied.includes('  Reaction split — what passing Run s-p did next: nothing — the Run stopped at its Step limit.\n'));
  const notExecuted = steered('reply', 'malformed');
  assert.ok(notExecuted.includes('  Reaction split — what passing Run s-p did next: nothing — its next decision could not be executed.\n'));
  // No reason recorded: a Diagnosis written before the reason existed.
  const before = steered('reply', undefined);
  assert.ok(before.includes('  Reaction split — what the failing Run did next: nothing — it replied with no tool call.\n'));
  assert.ok(before.includes('  Reaction split — what passing Run s-p did next: nothing — the Run ended.\n'));
});

test('a Model verdict says where the Run first differs from every passing Run, and fences the words it quotes', () => {
  // Live on 2026-12-25: the Model computed the right total and said it instead
  // of writing the file. "Model" on its own would not have shown that.
  const verdictOf = (
    sampleId: string,
    divergence: Divergence | null,
  ): NonNullable<Diagnosis['attribution']>['perRun'][number] => ({
    sampleId,
    verdict: 'model',
    basis: ['no material key on the path steered the Model'],
    detectionLimit: null,
    trials: null,
    caveats: [],
    divergence,
  });
  const said = {
    kind: 'reply',
    step: 4,
    run: 'replied with no tool call',
    text: 'The order total is **93.84**.',
    passing: ['write_file({"content":"93.84","path":"total.txt"})'],
    comparedWith: 4,
  } as const;
  const markdown = diagnosisToMarkdown(decided('model', [verdictOf('s-f1', said)], 5));
  assert.match(
    markdown,
    / {2}- where it differed: at Step 4 this Run replied with no tool call, where every passing Run that reached it did otherwise \(4 passing Runs\)/,
  );
  // The Run's own words and the passing Runs' tool calls are both the Model's
  // text: they sit in one fence.
  assert.match(
    markdown,
    /```text\nthis Run: {5}replied with no tool call — "The order total is \*\*93\.84\*\*\."\npassing Runs: write_file\(\{"content":"93\.84","path":"total\.txt"\}\)\n```/,
  );
  assert.match(
    markdown,
    /Read from the Tapes: the earliest Step at which the Run differs from every passing Run that reached it\. A difference, not a demonstrated cause\./,
  );

  // Nowhere to point is said, not left silent.
  const nowhere = diagnosisToMarkdown(
    decided('model', [verdictOf('s-f1', { kind: 'none', step: null, run: '', text: null, passing: [], comparedWith: 4 })], 5),
  );
  assert.match(nowhere, / {2}- where it differed: nowhere\. No Step separates this Run from every passing Run \(4 passing Runs compared\)\./);
  // A verdict that is not Model carries none, and prints none.
  const environment = diagnosisToMarkdown(
    decided('environment-direct', [{ ...verdictOf('s-f1', null), verdict: 'environment-direct' }], 5),
  );
  assert.doesNotMatch(environment, /where it differed/);
});

test('every piece of Model and tool text sits in a fence that holds it', () => {
  const hostile = ['before', '```', '`````', 'a line of backticks: ````', 'after'].join('\n');
  const run: DiagnosisRun = {
    sampleId: 's-a',
    outcome: 'pass',
    verdict: null,
    steps: [
      {
        step: 1,
        actions: [
          {
            name: 'run_tests',
            args: { command: 'x' },
            occurrence: 1,
            text: hostile,
            isError: false,
            preStateDigest: null,
            postStateDigest: null,
          },
        ],
        observations: [hostile],
        isError: false,
      },
    ],
  };
  const base = diagnosisOf({ samples: [summary('s-a', 'pass', null)] });
  const markdown = diagnosisToMarkdown({ ...base, runs: [run] });

  // The observation's text is fenced with a longer fence than any run inside it.
  assert.ok(markdown.includes('`````text\n' + hostile + '\n`````'));
  // And the args are fenced JSON.
  assert.match(markdown, /```json[\s\S]*?"command": "x"[\s\S]*?```/);
  assert.match(markdown, /### Run s-a — pass/);
  assert.match(markdown, /run_tests \(call 1\)/);
});

// ---- Stage 2: the Probe section ---------------------------------------------

/** The Stage 2 finding the fixtures below share: one intermittent key on the
 *  failing paths (with a recorded error and a live success) and one stable
 *  key off them. */
function probeFinding(): NonNullable<Parameters<typeof assembleDiagnosis>[0]['probe']> {
  return {
    entries: [
      {
        requestKey: 'b'.repeat(64),
        questionKey: 'c'.repeat(64),
        tool: 'build_report',
        args: {},
        onFailingPaths: true,
        recorded: [
          {
            sampleId: 's-a',
            step: 1,
            text: 'exit code 1\n--- stderr ---\nbuild failed: the report compiler timed out',
            stateDigest: 'e'.repeat(64),
            isError: true,
          },
        ],
        live: [
          {
            text: 'exit code 0\n--- stdout ---\nquarterly revenue: 42 units',
            stateDigest: 'f'.repeat(64),
            isError: false,
          },
          {
            text: 'exit code 0\n--- stdout ---\nquarterly revenue: 42 units',
            stateDigest: 'f'.repeat(64),
            isError: false,
          },
        ],
        classification: 'intermittent',
        durationMs: 300,
      },
      {
        requestKey: 'd'.repeat(64),
        questionKey: '1'.repeat(64),
        tool: 'fetch_index',
        args: {},
        onFailingPaths: false,
        recorded: [
          { sampleId: 's-b', step: 1, text: 'the index has 7 entries', stateDigest: 'e'.repeat(64), isError: false },
        ],
        live: [{ text: 'the index has 7 entries', stateDigest: 'e'.repeat(64), isError: false }],
        classification: 'stable',
        durationMs: 100,
      },
    ],
    problems: [],
  };
}

/** A Diagnosis whose Stage 2 ran, over the given finding. */
function diagnosisOf2(
  probe: Parameters<typeof assembleDiagnosis>[0]['probe'],
  complete = true,
): Diagnosis {
  const samples = [summary('s-a', 'fail', null), summary('s-b', 'pass', null), summary('s-c', 'fail', null)];
  return diagnosisOf({
    samples,
    maxStage: '2',
    complete,
    reverify: reverifyOf(samples),
    replays: replaysOf(samples, { 's-a': Array.from({ length: 3 }, (_, index) => (index === 0 ? 'pass' : 'fail')) }),
    probe,
    scriptedReplays: 3,
  });
}

test('the stage 2 section shows the class counts, the material evidence and the detection limit', () => {
  const diagnosis = diagnosisOf2(probeFinding());
  const probe = diagnosis.probe;
  assert.ok(probe !== null, 'the summary is derived from the finding');
  assert.equal(probe.keys, 2);
  assert.deepEqual(probe.byClass, { stable: 1, cosmetic: 0, semantic: 0, intermittent: 1, unprobed: 0 });
  assert.deepEqual(probe.materialOnFailingPaths, ['b'.repeat(64)]);
  // The limit is over the live repetitions that ran: the key on the failing
  // path got 2, though the ask was 3. Until 2026-12-26 the report printed the
  // ask (review, finding 8). detectionLimit(2) from the definition: 1 - 0.5^(1/2) and 1 - 0.05^(1/2).
  assert.ok(probe.detectionLimit !== null);
  assert.equal(probe.detectionLimit.trials, 2);
  assert.ok(Math.abs(probe.detectionLimit.at50 - (1 - 0.5 ** (1 / 2))) < 1e-12);
  assert.ok(Math.abs(probe.detectionLimit.at95 - (1 - 0.05 ** (1 / 2))) < 1e-12);

  const markdown = diagnosisToMarkdown(diagnosis);
  assert.match(markdown, /## Stage 2 — Probe/);
  assert.match(markdown, /pooled with every answer the Tapes already held/);
  assert.match(markdown, /Of 2 Request key\(s\): 1 stable, 0 cosmetic, 0 semantic, 1 intermittent, 0 unprobed\./);
  assert.match(markdown, /Material key\(s\) on failing paths: 1\./);
  assert.match(markdown, /- `build_report` — intermittent\. The pooled answers that differ:/);
  // The recorded error answer and the live success answer, each fenced with its
  // state digest named, the way the claim is shown beside its evidence.
  assert.match(markdown, /a recorded answer, an error \(state eeeeeeee\):/);
  assert.match(markdown, /a live answer \(state ffffffff\):/);
  assert.ok(markdown.includes('exit code 1\n--- stderr ---\nbuild failed: the report compiler timed out'));
  assert.match(markdown, /Detection limit over 2 live repetitions per failing-path key: a misbehaviour rate of 0\.2929 would still be missed half the time; a rate of 0\.7764 would be missed about once in 20 diagnoses\./);
  // Nothing was unprobed: no never-stable line.
  assert.doesNotMatch(markdown, /never reported as stable/);
  // The stable key off the failing paths is not shown as evidence.
  assert.doesNotMatch(markdown, /fetch_index/);
});

test('unprobed keys are counted and never called stable, and the section says which questions were asked again', () => {
  const finding = probeFinding();
  // The key off the failing paths, not probed: the one on it was asked twice,
  // and the limit stays over those two.
  const entries = [...finding.entries];
  entries[1] = { ...entries[1]!, live: [], classification: 'unprobed' };
  const diagnosis = diagnosisOf2({ entries, problems: [] });
  const markdown = diagnosisToMarkdown(diagnosis);
  const section = sectionOf(markdown, '## Stage 2 — Probe');
  assert.match(markdown, /Of 2 Request key\(s\): 0 stable, 0 cosmetic, 0 semantic, 1 intermittent, 1 unprobed\./);
  assert.match(markdown, /1 key\(s\) were not probed; an unprobed key is never reported as stable\./);
  assert.ok(
    section.includes(
      '\n1 of 2 recorded questions to opaque tools were asked of the Environment again — the pre-state restored, the tool executed live, ' +
        'a fresh restore and a fresh draw seed each time — and the answers pooled with every answer the Tapes already held; 1 was not probed.\n',
    ),
  );
  assert.match(section, /Detection limit over 2 live repetitions per failing-path key/);

  // The key on the failing paths, not probed: no live repetition ran there, so
  // there is no limit to print over one (review, finding 8).
  const unprobedOnPath = [...finding.entries];
  unprobedOnPath[0] = { ...unprobedOnPath[0]!, live: [], classification: 'unprobed' };
  const none = diagnosisOf2({ entries: unprobedOnPath, problems: [] });
  assert.equal(none.probe?.detectionLimit, null);
  const section2 = sectionOf(diagnosisToMarkdown(none), '## Stage 2 — Probe');
  assert.equal(section2.includes('Detection limit over'), false);
  assert.match(section2, /No material key sat on a failing path\./);
});

test('a Stage 2 that asked no question again says so, and prints no limit over repetitions that did not run', () => {
  // Until 2026-12-26 the section opened with "every recorded question … was
  // asked again" and carried a limit from the configuration, whether or not
  // anything was (review, finding 8).
  const unprobedAll = diagnosisOf2({
    entries: probeFinding().entries.map((entry) => ({ ...entry, live: [], classification: 'unprobed' as const })),
    problems: [],
  });
  assert.equal(unprobedAll.probe?.detectionLimit, null);
  const section = sectionOf(diagnosisToMarkdown(unprobedAll), '## Stage 2 — Probe');
  assert.ok(section.includes('\nNo recorded question to an opaque tool was asked of the Environment again: all 2 Request keys were not probed, and nothing was executed live.\n'));
  assert.equal(section.includes('Detection limit over'), false);
  assert.equal(section.includes('asked of the Environment again —'), false, 'nothing is described as executed live');

  // One key, not probed.
  const [only] = probeFinding().entries;
  const single = diagnosisOf2({ entries: [{ ...only!, live: [], classification: 'unprobed' }], problems: [] });
  assert.ok(diagnosisToMarkdown(single).includes('all 1 Request key was not probed, and nothing was executed live.'));
});

test('a Probe with no question to ask says so, and claims no live repetition', () => {
  // A Task whose only tools are workspace tools: nothing opaque was ever
  // asked, so the stage restored nothing and executed nothing. The section must
  // say that, not describe an experiment that did not happen.
  const markdown = diagnosisToMarkdown(diagnosisOf2({ entries: [], problems: [] }));
  const section = sectionOf(markdown, '## Stage 2 — Probe');
  assert.match(section, /## Stage 2 — Probe\n\nNo opaque tool was asked in any Run or replay, so there was no question to put to the Environment again\. Nothing was probed\.\n\nOf 0 Request key\(s\): 0 stable, 0 cosmetic, 0 semantic, 0 intermittent, 0 unprobed\.\n\nNo material key sat on a failing path\.\n/);
  // No live repetition ran, so no limit is printed over them.
  assert.doesNotMatch(section, /live repetitions per failing-path key/);
  assert.doesNotMatch(section, /executed live/);
});

test('a Diagnosis that stopped inside stage 2 records no finding for it', () => {
  const markdown = diagnosisToMarkdown(diagnosisOf2(null, false));
  assert.match(markdown, /## Stage 2 — Probe/);
  assert.match(markdown, /Stage 2 began but did not complete; no finding is recorded./);
  // Stage 1b finished before it: its finding still stands.
  assert.match(markdown, /1 of 3 replays passed — the Run's Actions can succeed/);
});

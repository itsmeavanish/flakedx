// Procedure level and report level:
//   E.  The Detection-limit sentence: what it says against what at95 means (E2: a bound
//       printed to four places can fall below itself).
//   H.  An Environment (indirect) verdict on a Run whose Verifier could not be re-checked.
//   L.  The divergence's sentence for a malformed Step when a passing Run replied there.
//   N.  A Deciding step names every Action of its Step, not the one whose answer differed.
//   O.  A failing replay that differs from the Run in another way than the passing replays do.
//   P.  A numeric id or a bare date makes a key semantic; no caveat says so.
//   Q.  An aborted Diagnosis reads "stopped by stopped by a failure"; the Tapes legend.
import { detectionLimit, failureBound } from '../../../src/stats/index.ts';
import { decideProcedure } from '../../../src/diagnose/index.ts';
import { detectionLimitText } from '../../../src/report/wording.ts';
import { classifyKey } from '../../../src/experiments/index.ts';
import { action, grep, html, inputOf, key, malformed, markdown, reply, run, show, step, writingRun } from './kit.ts';

// ---- E --------------------------------------------------------------------------------------
for (const n of [12, 20]) {
  const limit = { trials: n, ...detectionLimit(n) };
  const missed = (rate: number): number => Math.pow(1 - rate, n);
  show(`E: Detection limit over ${n} trials`, {
    'the sentence, from the real detectionLimitText': detectionLimitText(limit, ''),
    'the docstring above it (wording.ts:197)': 'the one missed half the time, and the one missed in 19 of 20',
    'P(missed) at the first rate, over n trials': missed(limit.at50).toFixed(4),
    'P(missed) at the second rate, over n trials': missed(limit.at95).toFixed(4),
    'so the second rate is missed in 1 of 20 and FOUND in': `${(1 - missed(limit.at95)).toFixed(2)} of diagnoses`,
    'what the HTML page says of the same number (html-limits.ts)': 'below <at95>, about once in 20',
  });
}
{
  // The sentence as it reaches a report, beside a Model verdict.
  const runs = [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')];
  const md = markdown(inputOf({ runs }));
  const page = html(inputOf({ runs }));
  show('E: Markdown report of a Model verdict', grep(md, /Detection limit/));
  show('E: the same page says, in its Detection limit section and What this does not show', grep(page.replace(/<[^>]+>/g, ''), /once in 20|19 of 20/).map((one) => one.trim()));
}
{
  // The bound printed to four places is sometimes rounded DOWN, below the bound it names.
  const exact = failureBound(0, 12);
  show('E2: failureBound(0, 12)', { exact, printed: exact.toFixed(4), 'printed below the exact bound': Number(exact.toFixed(4)) < exact, 'P(0 passes in 12 | rate = printed)': Math.pow(1 - Number(exact.toFixed(4)), 12).toFixed(6) });
}

// ---- H --------------------------------------------------------------------------------------
{
  const FETCHED = 'the index holds 7 entries';
  const OTHER = 'the index holds 9 entries';
  const failing = run('s-f', 'fail', [step(1, action('fetch', {}, { text: FETCHED })), step(2, action('write_file', { path: 'out.txt', content: 'seven' }, { text: 'ok', pre: null, post: null }))]);
  const passing = run('s-p', 'pass', [step(1, action('fetch', {}, { text: OTHER })), step(2, action('write_file', { path: 'out.txt', content: 'nine' }, { text: 'ok', pre: null, post: null }))]);
  const probe = { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] };
  const base = inputOf({ runs: [passing, failing], probe });
  const unRecheckable = { ...base, reverify: base.reverify!.map((one) => (one.sampleId === 's-f' ? { ...one, repeats: [], unstable: false, durationMs: 0 } : one)) };
  const steered = { ...unRecheckable, runs: [passing, failing] };
  const asSteered = decideProcedure(steered);
  const notSteered = decideProcedure({ ...unRecheckable, runs: [passing, run('s-f', 'fail', [step(1, action('fetch', {}, { text: FETCHED })), step(2, action('write_file', { path: 'out.txt', content: 'nine' }, { text: 'ok', pre: null, post: null }))])] });
  show('H: the failing Run\'s Verifier could not be re-checked, and the Run is steered', { verdict: asSteered.attribution?.perRun[0]?.verdict, 'that verdict\'s caveats': asSteered.attribution?.perRun[0]?.caveats.map((one) => one.slice(0, 60)) });
  show('H: the same Run, not steered (Model verdict)', { verdict: notSteered.attribution?.perRun[0]?.verdict, 'that verdict\'s caveats': notSteered.attribution?.perRun[0]?.caveats.map((one) => one.slice(0, 90)) });
}

// ---- L --------------------------------------------------------------------------------------
{
  // F: Step 1 acts as the passing Runs do; Step 2 is a malformed decision; Step 3 acts again.
  // P1 replied at its Step 2 (its last); P2 acted at its Step 2.
  const first = step(1, action('read_file', { path: 'rates.txt' }, { text: 'a', pre: null, post: null }));
  const failing = run('s-f', 'fail', [first, malformed(2, 'malformed decision: action 1 (write_file): "path" is required'), step(3, action('write_file', { path: 't.txt', content: '1' }, { text: 'ok', pre: null, post: null }))]);
  const replied = run('s-p1', 'pass', [first, reply(2, 'Nothing to do.')]);
  const acted = run('s-p2', 'pass', [first, step(2, action('write_file', { path: 't.txt', content: '2' }, { text: 'ok', pre: null, post: null }))]);
  const input = inputOf({ runs: [replied, acted, failing] });
  const result = decideProcedure(input);
  const md = markdown(input);
  show('L: the divergence', result.attribution?.perRun[0]?.divergence);
  show('L: Markdown', grep(md, /where it differed|replied with no tool call|could not be executed/));
  show('L: did passing Run s-p1 "go on" after its Step 2?', replied.steps.length > 2);
}

// ---- N --------------------------------------------------------------------------------------
{
  // Step 2 holds two Actions; only the second (run_tests) answers differently in the passing replay.
  const failing = run('s-f', 'fail', [
    step(1, action('read_file', { path: 'a.txt' }, { text: 'a', pre: null, post: null })),
    step(2, action('read_file', { path: 'b.txt' }, { text: 'b', pre: null, post: null }), action('run_tests', {}, { text: 'exit code 1: build failed', isError: true, post: '3'.repeat(64) })),
  ]);
  const input = inputOf({
    runs: [failing],
    replays: [
      {
        parentSampleId: 's-f',
        mode: 'flat',
        anyPass: true,
        samples: [
          { sampleId: 'r-1', outcome: 'pass', cost: { requests: 0, tokens: 0, durationMs: 1 }, answers: failing.steps.flatMap((one) => one.actions).map((parent, index) => (index === 2 ? { ...parent, text: 'exit code 0: 3 tests passed', isError: false, postStateDigest: '2'.repeat(64) } : parent)) },
          { sampleId: 'r-2', outcome: 'fail', cost: { requests: 0, tokens: 0, durationMs: 1 }, answers: failing.steps.flatMap((one) => one.actions) },
        ],
      },
    ],
  });
  const result = decideProcedure(input);
  const md = markdown(input);
  show('N: the Deciding step names', result.decidingSteps[0]?.actions);
  show('N: Markdown', grep(md, /— replay:/));
}

// ---- O --------------------------------------------------------------------------------------
{
  // Run: run_tests errors (timeout). Passing replay: run_tests succeeds. Failing replay:
  // run_tests errors too, with another message.
  const failing = run('s-f', 'fail', [step(1, action('run_tests', {}, { text: 'exit code 1: timed out', isError: true, post: '3'.repeat(64) }))]);
  const ok = { text: 'exit code 0: ok', isError: false, post: '2'.repeat(64) };
  const other = { text: 'exit code 1: EPERM', isError: true, post: '3'.repeat(64) };
  const input = inputOf({
    runs: [failing],
    replays: [{ parentSampleId: 's-f', mode: 'flat', anyPass: true, samples: [
      { sampleId: 'r-1', outcome: 'pass', cost: { requests: 0, tokens: 0, durationMs: 1 }, answers: [{ ...failing.steps[0]!.actions[0]!, ...ok }] },
      { sampleId: 'r-2', outcome: 'fail', cost: { requests: 0, tokens: 0, durationMs: 1 }, answers: [{ ...failing.steps[0]!.actions[0]!, ...other }] },
    ] }],
  });
  const result = decideProcedure(input);
  const md = markdown(input);
  show('O: kind of the Deciding step', { kind: result.decidingSteps[0]?.kind, actions: result.decidingSteps[0]?.actions });
  show('O: Markdown', grep(md, /— (replay|separating set):|No single Step/));
}

// ---- P --------------------------------------------------------------------------------------
{
  // The Probe classifies with canonicalForm. A tool that prints a purely numeric request id
  // is "semantic" to it, although the difference carries no information a reader can use.
  const pairs: [string, string][] = [
    ['request 48213376 accepted: 3 rows written', 'request 91750421 accepted: 3 rows written'],
    ['snapshot of 2026-12-25 is ready', 'snapshot of 2026-12-26 is ready'],
  ];
  for (const [failingAnswer, passingAnswer] of pairs) {
    const post = '2'.repeat(64);
    const classification = classifyKey([{ sampleId: 's-f', step: 1, text: failingAnswer, stateDigest: post, isError: false }, { sampleId: 's-p', step: 1, text: passingAnswer, stateDigest: post, isError: false }], Array.from({ length: 20 }, () => ({ text: passingAnswer, stateDigest: post, isError: false })), []);
    const failing = run('s-f', 'fail', [step(1, action('deploy', {}, { text: failingAnswer })), step(2, action('write_file', { path: 'o', content: 'x' }, { text: 'ok', pre: null, post: null }))]);
    const passing = run('s-p', 'pass', [step(1, action('deploy', {}, { text: passingAnswer })), step(2, action('write_file', { path: 'o', content: 'y' }, { text: 'ok', pre: null, post: null }))]);
    const result = decideProcedure(inputOf({ runs: [passing, failing], probe: { entries: [key({ tool: 'deploy', classification })], problems: [] } }));
    show('P: two answers that differ only in a number the reader cannot use', { failingAnswer, passingAnswer, 'classifyKey says': classification, 'the verdict that follows': result.attribution?.perRun[0]?.verdict, basis: result.attribution?.perRun[0]?.basis[2] });
  }
}

// ---- Q --------------------------------------------------------------------------------------
{
  // The orchestrator's abort path writes the reason 'stopped by a failure' (diagnose/index.ts).
  const runs = [writingRun('s-p', 'pass'), writingRun('s-f', 'fail')];
  const input = inputOf({ runs, completeness: { complete: false, reachedStage: '1b', reason: 'stopped by a failure' } });
  const md = markdown(input);
  const page = html(input).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  show('Q: an aborted Diagnosis', {
    markdown: grep(md, /^- Incomplete/),
    html: (page.match(/Incomplete: stopped by[^.]*\./g) ?? []).concat(page.match(/This Diagnosis stopped by[^,]*,/) ?? []),
    'tapes legend (HTML)': (page.match(/Tapes, the full record[^.]*\./) ?? [])[0],
    'where the replay Tapes really are': 'experiments/replays/<parent>/<n>/ (assemble.ts: tapes = samples..., then the replays)',
  });
}

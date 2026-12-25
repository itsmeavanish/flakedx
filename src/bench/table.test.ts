import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_LABEL,
  LIVE_NOTE,
  SIMULATION_LABEL,
  scoreMarkdown,
  scoreTable,
  type BenchReplicate,
  type BenchResult,
} from './index.ts';

// The score table `bench report` prints, from result files alone. What is
// checked here: the label and the plain statement are in both renderings;
// every number lands on the line it belongs to; no replicate is dropped; and
// no percentage is ever printed without the n it was computed over and its
// Wilson interval. The counts come from the four synthetic files of the
// scoring tests, and the literals are the Wilson formula worked by hand with
// z = 1.9599639845 and z^2 = 3.8414588207.

const STEP = { tool: 'build_report', occurrence: 1 } as const;
const LOOKUP = { tool: 'lookup_code', occurrence: 1 } as const;
const CONFIG = {
  k: 10, maxStage: '2', provider: null, model: null, maxRequests: null,
  scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30,
} as const;

/** A replicate record; scored and correct unless told otherwise. */
function aReplicate(overrides: Partial<BenchReplicate> = {}): BenchReplicate {
  return {
    diagnosisId: 'd-000000000001',
    attribution: 'environment-direct',
    expected: 'environment-direct',
    correct: true,
    decidingExpected: STEP,
    decidingActual: STEP,
    decidingRank: 1,
    cost: { requests: 20, tokens: 300, durationMs: 1000 },
    complete: true,
    stopped: null,
    decidingNamed: true,
    voids: 0,
    ...overrides,
  };
}

function aResult(
  taskId: string,
  expected: BenchReplicate['expected'],
  decidingStep: BenchReplicate['decidingExpected'],
  replicates: readonly BenchReplicate[],
): BenchResult {
  return {
    schemaVersion: 1,
    taskId,
    taskHash: taskId.padEnd(64, '0'),
    mode: 'offline',
    provider: null,
    model: null,
    flakedxVersion: '0.1.0',
    label: SIMULATION_LABEL,
    note: 'note',
    config: CONFIG,
    replicates: replicates.map((one) => ({ ...one, expected, decidingExpected: decidingStep })),
    scored: { attributionCorrect: 0, attributionTotal: 0, decidingCorrect: 0, decidingTotal: 0 },
  };
}

/** Four synthetic Tasks: 10 replicates, 8 scored, 2 not scored; 4 correct; every kind of Deciding-step outcome once at least. */
function fourFiles(): BenchResult[] {
  return [
    aResult('alpha', 'environment-direct', STEP, [
      aReplicate({ diagnosisId: 'r1', voids: 1 }),
      aReplicate({ diagnosisId: 'r2' }),
      aReplicate({ diagnosisId: 'r3', attribution: 'not-flaky', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false }),
    ]),
    aResult('beta', 'model', null, [
      aReplicate({ diagnosisId: 'r4', attribution: 'model', decidingActual: null, decidingRank: null, decidingNamed: false, cost: { requests: 30, tokens: 450, durationMs: 2000 } }),
      aReplicate({ diagnosisId: 'r5', attribution: 'systematic', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false, cost: { requests: 30, tokens: 450, durationMs: 2000 } }),
      aReplicate({ diagnosisId: 'r6', attribution: 'undetermined', correct: null, decidingActual: null, decidingRank: null, decidingNamed: false, complete: false, stopped: 'budget', cost: { requests: 4, tokens: 60, durationMs: 500 } }),
    ]),
    aResult('gamma', 'environment-indirect', LOOKUP, [
      aReplicate({ diagnosisId: 'r7', attribution: 'environment-indirect', decidingActual: LOOKUP, cost: { requests: 40, tokens: 600, durationMs: 3000 } }),
      aReplicate({ diagnosisId: 'r8', attribution: 'model', correct: false, decidingActual: null, decidingNamed: true, cost: { requests: 40, tokens: 600, durationMs: 3000 } }),
    ]),
    aResult('delta', 'model', null, [
      aReplicate({ diagnosisId: 'r10', attribution: 'environment-direct', correct: false, decidingActual: { tool: 'run_tests', occurrence: 1 }, decidingRank: null, decidingNamed: true, cost: { requests: 50, tokens: 750, durationMs: 4000 } }),
      aReplicate({ diagnosisId: 'r11', attribution: null, correct: null, decidingActual: null, decidingRank: null, decidingNamed: false, complete: false, stopped: 'three consecutive Voids', cost: { requests: 3, tokens: 45, durationMs: 200 } }),
    ]),
  ];
}

/**
 * Every proportion the table prints has one of these shapes: a count, the n
 * it was computed over (and at most one word naming what is counted), the
 * percentage and its Wilson interval; or a count over nothing with the words
 * "no proportion". Anything else carrying a percent sign fails.
 */
const PROPORTION =
  /\d+ of \d+(?: \w+)? \(\d+\.\d\d%; 95% Wilson \d+\.\d\d% to \d+\.\d\d%\)|\d+ \(\d+\.\d\d% of \d+; 95% Wilson \d+\.\d\d% to \d+\.\d\d%\)|\d+ of \d+(?: \w+)? \(no proportion\)/g;

function assertEveryPercentHasItsN(text: string): void {
  const left = text.replace(PROPORTION, '').replaceAll('Confidence is 95% throughout', '');
  assert.equal(left.includes('%'), false, `a percentage printed without its n and its interval:\n${left}`);
}

/** Lines with runs of spaces collapsed, so alignment is not what is tested. */
function squashed(text: string): string[] {
  return text.split('\n').map((line) => line.trim().replace(/\s+/g, ' ')).filter((line) => line !== '');
}

test('the table says what it is, in the first lines, in the words the ticket requires', () => {
  const lines = squashed(scoreTable(fourFiles()));
  assert.equal(lines[0], 'FlakeDx offline benchmark: score table');
  assert.equal(lines[1], `What this is: ${SIMULATION_LABEL}.`);
  assert.equal(
    lines[2],
    "It measures the procedure against each Task's stated model of behaviour: the Policy Model its author wrote. " +
      'It is NOT an accuracy on real Models.',
  );
  assert.ok(lines.includes('Confidence is 95% throughout (Wilson score intervals). Every proportion is printed with its n; where n is 0, none is printed.'));
  // What one replicate was, from the files' own config.
  assert.ok(lines.includes(
    'Each replicate is one Diagnosis at k = 10, max-stage 2 (12 scripted replays per failing Run; 20 and 5 Probe repetitions; ' +
      '30 other keys at most), with no request cap.',
  ));
});

test('per Task: every Task, what it expects, its replicates, its correct proportion with n and interval, its Deciding step and its cost', () => {
  const lines = squashed(scoreTable(fourFiles()));
  assert.ok(lines.includes('Per Task (4 Tasks; 10 replicates, 8 scored, 2 not scored)'));
  // alpha: r1, r2 correct, r3 not-flaky. 2 of 3 = 66.67%; Wilson by hand:
  //   denominator = 1 + z^2/3 = 2.2804862736
  //   centre      = (2/3 + z^2/6) / denominator = (0.6666667 + 0.6402431) / 2.2804862736 = 1.3069098 / 2.2804862736 = 0.5730841
  //   half        = z / denominator * sqrt((2/3)(1/3)/3 + z^2/36) = 0.8594480 * sqrt(0.0740741 + 0.1067072)
  //               = 0.8594480 * sqrt(0.1807813) = 0.8594480 * 0.4251843 = 0.3654246
  //   interval    = 0.2076595 to 0.9385087   (20.77% to 93.85%)
  const alpha = lines.slice(lines.indexOf('alpha'), lines.indexOf('beta'));
  assert.deepEqual(alpha, [
    'alpha',
    'expects: environment-direct; Deciding step: build_report (call 1)',
    'replicates: 3 (3 scored, 0 not scored)',
    'Attribution correct: 2 of 3 scored (66.67%; 95% Wilson 20.77% to 93.85%)',
    'Deciding step, of 3 scored: 2 both name a step (2 agree); 1 a step expected and none named; 0 none expected and one named; 0 neither',
    // 20 + 20 + 20 requests; 300 x 3 tokens; 1000 ms x 3; r1 replaced one Void.
    'Cost: 60 Model requests, 900 tokens, 3.0 s across Samples; 1 Voids replaced',
  ]);
  // beta: one of two scored is correct; the third stopped by the budget and is still listed.
  const beta = lines.slice(lines.indexOf('beta'), lines.indexOf('gamma'));
  assert.deepEqual(beta, [
    'beta',
    'expects: model; Deciding step: none',
    'replicates: 3 (2 scored, 1 not scored)',
    // 1 of 2 = 50.00%; Wilson by hand:
    //   denominator = 1 + z^2/2 = 2.9207294103
    //   centre      = (0.5 + z^2/4) / denominator = (0.5 + 0.9603647) / 2.9207294103 = 1.4603647 / 2.9207294103 = 0.5
    //   half        = z / denominator * sqrt(0.25/2 + z^2/16) = 0.6710529 * sqrt(0.125 + 0.2400912)
    //               = 0.6710529 * sqrt(0.3650912) = 0.6710529 * 0.6042294 = 0.4054688
    //   interval    = 0.0945312 to 0.9054688   (9.45% to 90.55%)
    'Attribution correct: 1 of 2 scored (50.00%; 95% Wilson 9.45% to 90.55%)',
    'Deciding step, of 2 scored: 0 both name a step (0 agree); 0 a step expected and none named; 0 none expected and one named; 2 neither',
    // 30 + 30 + 4 requests: the stopped replicate's requests are spent too.
    'Cost: 64 Model requests, 960 tokens, 4.5 s across Samples; 0 Voids replaced',
  ]);
  // delta: a step named where none was expected shows as one; the aborted replicate is not dropped.
  const delta = lines.slice(lines.indexOf('delta'), lines.indexOf('Confusion matrix: Attribution, scored replicates only (rows: expected; columns: actual)'));
  assert.deepEqual(delta, [
    'delta',
    'expects: model; Deciding step: none',
    'replicates: 2 (1 scored, 1 not scored)',
    'Attribution correct: 0 of 1 scored (0.00%; 95% Wilson 0.00% to 79.35%)',
    'Deciding step, of 1 scored: 0 both name a step (0 agree); 0 a step expected and none named; 1 none expected and one named; 0 neither',
    'Cost: 53 Model requests, 795 tokens, 4.2 s across Samples; 0 Voids replaced',
  ]);
});

test('the confusion matrix: rows expected, columns actual, counts in the cells, the correct proportion of each row and of all', () => {
  const lines = squashed(scoreTable(fourFiles()));
  const start = lines.indexOf('Confusion matrix: Attribution, scored replicates only (rows: expected; columns: actual)');
  const end = lines.indexOf('Deciding step, scored replicates only (8)');
  assert.ok(start >= 0 && end > start);
  const matrix = lines.slice(start, end);
  assert.equal(matrix[1], 'expected \\ actual not-flaky systematic environment-direct environment-indirect model correct (of the row)');
  // The cells, counted by hand in the scoring tests:
  //   environment-direct row: r3 | - | r1, r2 | - | -      = 1 0 2 0 0; correct 2 of 3
  //   environment-indirect row: - | - | - | r7 | r8      = 0 0 0 1 1; correct 1 of 2
  //   model row: - | r5 | r10 | - | r4                   = 0 1 1 0 1; correct 1 of 3
  //   all:                                      1 1 3 1 2; correct 4 of 8
  assert.equal(matrix[2], 'environment-direct 1 0 2 0 0 2 of 3 scored (66.67%; 95% Wilson 20.77% to 93.85%)');
  assert.equal(matrix[3], 'environment-indirect 0 0 0 1 1 1 of 2 scored (50.00%; 95% Wilson 9.45% to 90.55%)');
  assert.equal(matrix[4], 'model 0 1 1 0 1 1 of 3 scored (33.33%; 95% Wilson 6.15% to 79.23%)');
  // 4 of 8 = 50.00%; Wilson by hand:
  //   denominator = 1 + z^2/8 = 1.4801823526
  //   centre      = (0.5 + z^2/16) / denominator = 0.5   (exact at one half)
  //   half        = z / denominator * sqrt(0.25/8 + z^2/256) = 1.3241368 * sqrt(0.03125 + 0.0150057)
  //               = 1.3241368 * sqrt(0.0462557) = 1.3241368 * 0.2150713 = 0.2847839
  //   interval    = 0.2152161 to 0.7847839   (21.52% to 78.48%)
  assert.equal(matrix[5], 'all 1 1 3 1 2 4 of 8 scored (50.00%; 95% Wilson 21.52% to 78.48%)');
  // Every cell off the diagonal, each as a share of its row: nothing is smoothed away.
  assert.deepEqual(matrix.slice(6), [
    'Off the diagonal (as a share of its row):',
    'expected environment-direct, read as not-flaky: 1 of 3 (33.33%; 95% Wilson 6.15% to 79.23%)',
    'expected environment-indirect, read as model: 1 of 2 (50.00%; 95% Wilson 9.45% to 90.55%)',
    'expected model, read as systematic: 1 of 3 (33.33%; 95% Wilson 6.15% to 79.23%)',
    'expected model, read as environment-direct: 1 of 3 (33.33%; 95% Wilson 6.15% to 79.23%)',
  ]);
});

test('the Deciding step: agreement over exactly the replicates where both sides name a step, and how many that is', () => {
  const lines = squashed(scoreTable(fourFiles()));
  const start = lines.indexOf('Deciding step, scored replicates only (8)');
  const end = lines.indexOf('Cost (every replicate listed, scored or not)');
  assert.ok(start >= 0 && end > start);
  // Over the 8 scored replicates: both name a step in r1, r2, r7, r8 = 4; agreeing r1, r2, r7 = 3.
  // 4 of 8: 50.00%, Wilson 21.52% to 78.48% (worked above). 3 of 4 = 75.00%; Wilson by hand:
  //   denominator = 1 + z^2/4 = 1.9603647052
  //   centre      = (0.75 + z^2/8) / denominator = (0.75 + 0.4801824) / 1.9603647052 = 1.2301824 / 1.9603647052 = 0.6275273
  //   half        = z / denominator * sqrt(0.75*0.25/4 + z^2/64) = 0.9997955 * sqrt(0.046875 + 0.0600229)
  //               = 0.9997955 * sqrt(0.1068979) = 0.9997955 * 0.3269524 = 0.3268857
  //   interval    = 0.3006416 to 0.9544130   (30.06% to 95.44%)
  // 1 of 8 = 12.50%; Wilson: denominator 1.4801823526,
  //   centre = (0.125 + z^2/16) / denominator = 0.3650912 / 1.4801823526 = 0.2466514,
  //   half   = 1.3241368 * sqrt(0.125*0.875/8 + z^2/256) = 1.3241368 * sqrt(0.0136719 + 0.0150057)
  //          = 1.3241368 * sqrt(0.0286776) = 1.3241368 * 0.1693431 = 0.2242224
  //   interval 0.0224290 to 0.4708738   (2.24% to 47.09%)
  // 2 of 8 = 25.00%; Wilson 7.15% to 59.07% by the same arithmetic.
  assert.deepEqual(lines.slice(start, end), [
    'Deciding step, scored replicates only (8)',
    'Both sides name a Deciding step: 4 (50.00% of 8; 95% Wilson 21.52% to 78.48%); of those, 3 of 4 agree (75.00%; 95% Wilson 30.06% to 95.44%)',
    'of those 4, 1 name steps but no single one (the failing Runs disagree, or a Step names several Actions)',
    'A step was expected and none was named: 1 (12.50% of 8; 95% Wilson 2.24% to 47.09%)',
    'None was expected and one was named: 1 (12.50% of 8; 95% Wilson 2.24% to 47.09%)',
    'None was expected and none was named: 2 (25.00% of 8; 95% Wilson 7.15% to 59.07%)',
  ]);
});

test('cost and the replicates that did not complete are stated, and nothing is dropped', () => {
  const lines = squashed(scoreTable(fourFiles()));
  // 257 requests, 3855 tokens, 17700 ms: summed by hand in the scoring tests, the two unscored replicates included.
  assert.deepEqual(
    lines.slice(lines.indexOf('Cost (every replicate listed, scored or not)'), lines.indexOf('Not scored: 2 of 10 replicates (20.00%; 95% Wilson 5.67% to 50.98%)')),
    [
      'Cost (every replicate listed, scored or not)',
      'Model requests: 257; tokens: 3855; time: 17.7 s across Samples; Voids replaced: 1',
      "Offline, every request is a call on the Task's Policy Model: nothing was sent to a provider, and nothing was spent.",
    ],
  );
  // 2 of 10 not scored = 20.00%; Wilson by hand:
  //   denominator = 1 + z^2/10 = 1.3841458821
  //   centre      = (0.2 + z^2/20) / denominator = (0.2 + 0.1920729) / 1.3841458821 = 0.3920729 / 1.3841458821 = 0.2832597
  //   half        = z / denominator * sqrt(0.2*0.8/10 + z^2/400) = 1.4160076 * sqrt(0.016 + 0.0096036)
  //               = 1.4160076 * sqrt(0.0256036) = 1.4160076 * 0.1600114 = 0.2265786
  //   interval    = 0.0566811 to 0.5098383   (5.67% to 50.98%)
  const notScored = lines.indexOf('Not scored: 2 of 10 replicates (20.00%; 95% Wilson 5.67% to 50.98%)');
  assert.ok(notScored >= 0);
  assert.deepEqual(lines.slice(notScored), [
    'Not scored: 2 of 10 replicates (20.00%; 95% Wilson 5.67% to 50.98%)',
    'budget: 1',
    'three consecutive Voids: 1',
  ]);
});

test('no percentage is printed without its n and its interval, in the table or in the Markdown', () => {
  assertEveryPercentHasItsN(scoreTable(fourFiles()));
  assertEveryPercentHasItsN(scoreMarkdown(fourFiles()));
});

test('the Markdown carries the label and the statement, each Task as a row, and the same numbers', () => {
  const markdown = scoreMarkdown(fourFiles());
  assert.ok(markdown.startsWith('# FlakeDx offline benchmark: score table\n\n'));
  assert.ok(markdown.includes(`**What this is: ${SIMULATION_LABEL}.**`));
  assert.ok(markdown.includes("**It is NOT an accuracy on real Models.**"));
  assert.ok(markdown.includes("It measures the procedure against each Task's stated model of behaviour: the Policy Model its author wrote."));
  for (const task of ['alpha', 'beta', 'gamma', 'delta']) {
    assert.ok(markdown.includes(`\n| ${task} | `), `${task} is a row`);
  }
  assert.ok(markdown.includes('| alpha | environment-direct | build_report (call 1) | 3 | 3 | 2 of 3 scored (66.67%; 95% Wilson 20.77% to 93.85%) | 2 | 2 | 1 | 0 | 0 | 60 | 900 | 3.0 s |'));
  assert.ok(markdown.includes('| beta | model | none | 3 | 2 | 1 of 2 scored (50.00%; 95% Wilson 9.45% to 90.55%) | 0 | 0 | 0 | 0 | 2 | 64 | 960 | 4.5 s |'));
  assert.ok(markdown.includes('| environment-direct | 1 | 0 | 2 | 0 | 0 | 2 of 3 scored (66.67%; 95% Wilson 20.77% to 93.85%) |'));
  assert.ok(markdown.includes('| All | 1 | 1 | 3 | 1 | 2 | 4 of 8 scored (50.00%; 95% Wilson 21.52% to 78.48%) |'));
  assert.ok(markdown.includes('- expected model, read as systematic: 1 of 3 (33.33%; 95% Wilson 6.15% to 79.23%)'));
  assert.ok(markdown.includes(
    '- Both sides name a Deciding step: 4 (50.00% of 8; 95% Wilson 21.52% to 78.48%); of those, 3 of 4 agree (75.00%; 95% Wilson 30.06% to 95.44%)',
  ));
  assert.ok(markdown.includes('- Model requests: 257'));
  assert.ok(markdown.includes('- budget: 1'));
  // Every section is a heading, in the order a reader needs them.
  const headings = markdown.split('\n').filter((line) => line.startsWith('## '));
  assert.deepEqual(headings, ['## Per Task', '## Confusion matrix: Attribution', '## Deciding step', '## Cost', '## Not scored']);
});

test('a table over nothing prints no percentage and says so; a file whose replicates all agree prints no misclassification', () => {
  const empty = scoreTable([]);
  // The confidence level is the only percent sign allowed over nothing: no proportion, no interval.
  assert.equal(empty.includes('95% Wilson'), false, 'no proportion over nothing');
  assertEveryPercentHasItsN(empty);
  assert.ok(squashed(empty).includes('Per Task (0 Tasks; 0 replicates, 0 scored, 0 not scored)'));
  assert.equal(squashed(empty).includes('Attribution correct: 0 of 0 scored (no proportion)'), false, 'no Task, so no Task line');

  const clean = aResult('solo', 'model', null, [
    aReplicate({ diagnosisId: 'r1', attribution: 'model', decidingActual: null, decidingRank: null, decidingNamed: false }),
  ]);
  const lines = squashed(scoreTable([clean]));
  assert.ok(lines.includes('Attribution correct: 1 of 1 scored (100.00%; 95% Wilson 20.65% to 100.00%)'));
  assert.ok(lines.includes('Off the diagonal (as a share of its row): none'));
  assert.ok(lines.includes('Not scored: 0 of 1 replicate'));
  // The Deciding step is reported over both sides naming a step: here that is 0 of 0, and no percentage is invented for it.
  assert.ok(lines.some((line) => line.startsWith('Both sides name a Deciding step: 0 (0.00% of 1; 95% Wilson 0.00% to 79.35%); of those, 0 of 0 agree (no proportion)')));
  assertEveryPercentHasItsN(scoreTable([clean]));
});

test('when a replicate’s time leaves out Samples that ran, each Cost line says so beside the time', () => {
  // Ticket 27: a Diagnosis whose duration is not the whole says so, and never
  // says "all Samples". The benchmark's table inherits the same obligation.
  const files = fourFiles().map((file, index) =>
    index === 0
      ? {
          ...file,
          replicates: file.replicates.map((one, at) =>
            at === 0 ? { ...one, cost: { ...one.cost, timeIncomplete: true as const } } : one,
          ),
        }
      : file,
  );
  const lines = squashed(scoreTable(files));
  const note = ', of which at least one replicate’s time leaves out Samples that ran';
  // The per-Task line of the first file, and the pooled line: both carry it; the sums are unchanged.
  assert.ok(
    lines.some((line) => /^Cost: \d+ Model requests, \d+ tokens, [\d.]+ s across Samples, of which/.test(line)),
    lines.join('\n'),
  );
  assert.ok(
    lines.includes(`Model requests: 257; tokens: 3855; time: 17.7 s across Samples${note}; Voids replaced: 1`),
    lines.join('\n'),
  );
  assert.ok(scoreMarkdown(files).includes(note));
  // And with every replicate's time whole, nothing says otherwise.
  assert.equal(scoreTable(fourFiles()).includes('leaves out Samples that ran'), false);
});

/** A live result file of one Task, as `bench live` writes it: the same replicates under the live label, the Model named. */
function aLiveFile(): BenchResult {
  return {
    ...aResult('control-live-a', 'model', null, [aReplicate({ diagnosisId: 'd-000000000001', attribution: 'model' })]),
    mode: 'live',
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    label: LIVE_LABEL,
    note: LIVE_NOTE,
    config: { ...CONFIG, k: 8, provider: 'groq', model: 'openai/gpt-oss-20b', maxRequests: 60 },
  };
}

const LIVE_COST =
  'Live, every request went to the provider each result file names: the requests and the tokens listed were spent on it.';

test('a live result is tabled as live: its own title, label and sentence, the Model named, and the offline words nowhere', () => {
  const live = aLiveFile();
  const lines = squashed(scoreTable([live]));
  assert.equal(lines[0], 'FlakeDx live benchmark: score table');
  assert.equal(lines[1], `What this is: ${LIVE_LABEL}.`);
  assert.equal(lines[2], LIVE_NOTE);
  // What one replicate was, and against whom.
  assert.ok(lines.includes(
    'Each replicate is one Diagnosis against groq/openai/gpt-oss-20b at k = 8, max-stage 2 (12 scripted replays per failing Run; ' +
      '20 and 5 Probe repetitions; 30 other keys at most), with a cap of 60 requests.',
  ));
  assert.ok(lines.includes(LIVE_COST));
  assert.ok(lines.includes('control-live-a'));
  // The offline words are not there to be read past.
  assert.equal(lines.join('\n').includes(SIMULATION_LABEL), false);
  assert.equal(lines.join('\n').includes('NOT an accuracy on real Models'), false);
  assert.equal(lines.join('\n').includes('nothing was sent to a provider'), false);
  // The same table as Markdown.
  const markdown = scoreMarkdown([live]);
  assert.ok(markdown.startsWith(`# FlakeDx live benchmark: score table\n\n**What this is: ${LIVE_LABEL}.**\n\n${LIVE_NOTE}\n`));
  assert.ok(markdown.includes('against groq/openai/gpt-oss-20b at k = 8'));
  assert.equal(markdown.includes(SIMULATION_LABEL), false);
  // No model named: the provider's default is said to be that.
  const unnamed: BenchResult = { ...live, model: null, config: { ...live.config, model: null } };
  assert.ok(
    squashed(scoreTable([unnamed])).some((line) => line.startsWith('Each replicate is one Diagnosis against groq (its default model) at k = 8')),
  );
});

test('files of both kinds in one table are named as that, whichever way round they come', () => {
  // `bench report` refuses to pool them; a caller of the function itself is told what it is looking at.
  const offline = aResult('alpha', 'environment-direct', STEP, [aReplicate()]);
  for (const results of [[offline, aLiveFile()], [aLiveFile(), offline]]) {
    const lines = squashed(scoreTable(results));
    assert.equal(lines[0], 'FlakeDx benchmark: score table');
    assert.equal(lines[1], 'What this is: a mix of offline and live result files.');
    assert.ok(lines[2]?.includes('Score them apart.'), lines.join('\n'));
  }
});

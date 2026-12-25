import type { DiagnoseConfig } from '../diagnose/index.ts';
import type { Attribution, TaskDecidingStep } from '../task/index.ts';
import type { BenchCost } from './types.ts';
import {
  aggregateResults,
  proportion,
  type ConfusionMatrix,
  type Proportion,
  type Tally,
} from './score.ts';
import { LIVE_LABEL, LIVE_NOTE, SIMULATION_LABEL, type BenchResult } from './types.ts';

/**
 * The score table of `bench report` (contracts section 22): a pure function
 * of result files and nothing else. Two renderings of one aggregate: the text
 * a terminal prints, and the same table as Markdown for the write-up.
 *
 * Three rules hold in both. The label and the plain statement sit at the
 * top, saying which kind of result these are: so no reader takes a
 * simulation for live-model accuracy, or a few live Diagnoses for more than
 * they are. Every proportion carries the n it was computed over and its
 * Wilson interval, and where n is 0 none is printed at all. And no replicate
 * is dropped: the ones that did not complete are counted, with their
 * reasons, beside the scored.
 */

/** The sentence that says what the offline result measures, and what it is not. */
const STATEMENT =
  "It measures the procedure against each Task's stated model of behaviour: the Policy Model its author wrote. " +
  'It is NOT an accuracy on real Models.';

const STATEMENT_MARKDOWN =
  "It measures the procedure against each Task's stated model of behaviour: the Policy Model its author wrote. " +
  '**It is NOT an accuracy on real Models.**';

const LIVE_COST =
  'Live, every request went to the provider each result file names: the requests and the tokens listed were spent on it.';

/** For result files of both kinds in one table. `bench report` refuses to pool them, so this guards the function's own callers. */
const MIXED_LABEL = 'a mix of offline and live result files';
const MIXED_STATEMENT =
  'Offline files measure the procedure against a Policy Model and live files against a real Model; pooled here, their totals are neither. Score them apart.';

const CONFIDENCE =
  'Confidence is 95% throughout (Wilson score intervals). Every proportion is printed with its n; ' +
  'where n is 0, none is printed.';

const OFFLINE_COST =
  "Offline, every request is a call on the Task's Policy Model: nothing was sent to a provider, and nothing was spent.";

const NO_SINGLE =
  '(the failing Runs disagree, or a Step names several Actions)';

/** The score table as plain text, one line at a time. */
export function scoreTable(results: readonly BenchResult[]): string {
  const { tasks, matrix, all } = aggregateResults(results);
  const { title, label, statement, cost } = heading(results);
  const lines: string[] = [
    title,
    `What this is: ${label}.`,
    statement,
    CONFIDENCE,
    ...askLines(results),
    '',
    `Per Task (${count(results.length, 'Task')}; ${count(all.replicates, 'replicate')}, ${all.scored} scored, ${all.notScored} not scored)`,
  ];
  for (const [index, result] of results.entries()) {
    const tally = tasks[index]!;
    const { deciding } = tally;
    lines.push(
      `  ${result.taskId}`,
      `    expects: ${expects(result)}`,
      `    replicates: ${tally.replicates} (${tally.scored} scored, ${tally.notScored} not scored)`,
      `    Attribution correct: ${share(tally.correct, 'scored')}`,
      `    Deciding step, of ${tally.scored} scored: ${decidingCounts(deciding)}`,
      `    Cost: ${tally.cost.requests} Model requests, ${tally.cost.tokens} tokens, ${timeOf(tally.cost)}; ` +
        `${tally.voids} Voids replaced`,
    );
  }

  lines.push('', 'Confusion matrix: Attribution, scored replicates only (rows: expected; columns: actual)');
  const header = ['expected \\ actual', ...matrix.actual, 'correct (of the row)'];
  const rows = matrix.expected.map((row, index) => {
    const cells = matrix.counts[index]!;
    return [row, ...cells.map(String), share(proportion(correctOf(cells, row, matrix), rowTotal(cells)), 'scored')] as string[];
  });
  const columnTotals = matrix.actual.map((_column, column) =>
    matrix.counts.reduce((total, cells) => total + (cells[column] ?? 0), 0),
  );
  const allRow = ['all', ...columnTotals.map(String), share(all.correct, 'scored')];
  lines.push(...aligned([header, ...rows, allRow]).map((line) => `  ${line}`));
  const offDiagonal = matrix.expected.flatMap((row, rowIndex) =>
    matrix.actual.flatMap((column, columnIndex) =>
      column !== row && (matrix.counts[rowIndex]?.[columnIndex] ?? 0) > 0
        ? [
            `expected ${row}, read as ${column}: ` +
              share(proportion(matrix.counts[rowIndex]![columnIndex]!, rowTotal(matrix.counts[rowIndex]!)), ''),
          ]
        : []),
  );
  if (offDiagonal.length === 0) {
    lines.push('  Off the diagonal (as a share of its row): none');
  } else {
    lines.push('  Off the diagonal (as a share of its row):', ...offDiagonal.map((line) => `    ${line}`));
  }

  lines.push('', `Deciding step, scored replicates only (${all.scored})`);
  const { deciding } = all;
  lines.push(
    `  Both sides name a Deciding step: ${deciding.bothName} (${shareOf(deciding.bothName, all.scored)}); ` +
      `of those, ${share(all.decidingAgreement, 'agree')}`,
  );
  if (deciding.bothName > 0) {
    lines.push(
      `    of those ${deciding.bothName}, ${deciding.noSingle} name steps but no single one ${NO_SINGLE}`,
    );
  }
  lines.push(
    `  A step was expected and none was named: ${deciding.expectedOnly} (${shareOf(deciding.expectedOnly, all.scored)})`,
    `  None was expected and one was named: ${deciding.actualOnly} (${shareOf(deciding.actualOnly, all.scored)})`,
    `  None was expected and none was named: ${deciding.neither} (${shareOf(deciding.neither, all.scored)})`,
  );

  lines.push(
    '',
    'Cost (every replicate listed, scored or not)',
    `  Model requests: ${all.cost.requests}; tokens: ${all.cost.tokens}; time: ${timeOf(all.cost)}; ` +
      `Voids replaced: ${all.voids}`,
    `  ${cost}`,
    '',
  );
  lines.push(...notScoredLines(all));
  return `${lines.join('\n')}\n`;
}

/** The same score table as Markdown, for the write-up. */
export function scoreMarkdown(results: readonly BenchResult[]): string {
  const { tasks, matrix, all } = aggregateResults(results);
  const { title, label, markdownStatement, cost } = heading(results);
  const lines: string[] = [
    `# ${title}`,
    '',
    `**What this is: ${label}.**`,
    '',
    markdownStatement,
    '',
    CONFIDENCE,
    '',
    ...askLines(results),
    '',
    '## Per Task',
    '',
    `${count(results.length, 'Task')}; ${count(all.replicates, 'replicate')}, ${all.scored} scored, ${all.notScored} not scored.`,
    '',
  ];
  const taskHeader = [
    'Task', 'Expects', 'Deciding step expected', 'Replicates', 'Scored', 'Attribution correct',
    'Both name a step', 'Agree', 'Step expected, none named', 'None expected, one named', 'Neither',
    'Model requests', 'Tokens', 'Time',
  ];
  const taskRows = results.map((result, index) => {
    const tally = tasks[index]!;
    const { deciding } = tally;
    return [
      result.taskId,
      expectedOf(result),
      stepOrNone(result.replicates[0]?.decidingExpected ?? null),
      String(tally.replicates),
      String(tally.scored),
      share(tally.correct, 'scored'),
      String(deciding.bothName),
      String(deciding.bothNameAgree),
      String(deciding.expectedOnly),
      String(deciding.actualOnly),
      String(deciding.neither),
      String(tally.cost.requests),
      String(tally.cost.tokens),
      seconds(tally.cost.durationMs),
    ];
  });
  lines.push(...markdownTable(taskHeader, taskRows), '');

  lines.push('## Confusion matrix: Attribution', '', 'Scored replicates only. Rows: expected; columns: actual.', '');
  const matrixRows = matrix.expected.map((row, index) => {
    const cells = matrix.counts[index]!;
    return [row, ...cells.map(String), share(proportion(correctOf(cells, row, matrix), rowTotal(cells)), 'scored')];
  });
  const allRow = [
    'All',
    ...matrix.actual.map((_column, column) =>
      String(matrix.counts.reduce((total, cells) => total + (cells[column] ?? 0), 0)),
    ),
    share(all.correct, 'scored'),
  ];
  lines.push(
    ...markdownTable(['expected \\ actual', ...matrix.actual, 'Correct (of the row)'], [...matrixRows, allRow]),
    '',
  );
  const offDiagonal = matrix.expected.flatMap((row, rowIndex) =>
    matrix.actual.flatMap((column, columnIndex) =>
      column !== row && (matrix.counts[rowIndex]?.[columnIndex] ?? 0) > 0
        ? [
            `- expected ${row}, read as ${column}: ` +
              share(proportion(matrix.counts[rowIndex]![columnIndex]!, rowTotal(matrix.counts[rowIndex]!)), ''),
          ]
        : []),
  );
  lines.push('Off the diagonal, as a share of its row:', '', ...(offDiagonal.length > 0 ? offDiagonal : ['None.']), '');

  const { deciding } = all;
  lines.push(
    '## Deciding step',
    '',
    `Scored replicates only (${all.scored}).`,
    '',
    `- Both sides name a Deciding step: ${deciding.bothName} (${shareOf(deciding.bothName, all.scored)}); ` +
      `of those, ${share(all.decidingAgreement, 'agree')}`,
    ...(deciding.bothName > 0
      ? [`  - of those ${deciding.bothName}, ${deciding.noSingle} name steps but no single one ${NO_SINGLE}`]
      : []),
    `- A step was expected and none was named: ${deciding.expectedOnly} (${shareOf(deciding.expectedOnly, all.scored)})`,
    `- None was expected and one was named: ${deciding.actualOnly} (${shareOf(deciding.actualOnly, all.scored)})`,
    `- None was expected and none was named: ${deciding.neither} (${shareOf(deciding.neither, all.scored)})`,
    '',
    '## Cost',
    '',
    'Every replicate listed, scored or not.',
    '',
    `- Model requests: ${all.cost.requests}`,
    `- tokens: ${all.cost.tokens}`,
    `- time: ${timeOf(all.cost)}`,
    `- Voids replaced: ${all.voids}`,
    '',
    cost,
    '',
    '## Not scored',
    '',
    ...markdownList(notScoredLines(all)),
    '',
  );
  return lines.join('\n');
}

// ---- the pieces ----------------------------------------------------------------

/**
 * What the table says it is, by the mode of its result files. Every file of
 * one kind gets that kind's words; files of both kinds are named as that,
 * since their pooled totals measure nothing in particular.
 */
interface Heading {
  readonly title: string;
  readonly label: string;
  readonly statement: string;
  /** The same statement as Markdown, the sentence not to be read past set in bold. */
  readonly markdownStatement: string;
  readonly cost: string;
}

function heading(results: readonly BenchResult[]): Heading {
  const anyLive = results.some((one) => one.mode === 'live');
  const anyOffline = results.some((one) => one.mode === 'offline');
  if (anyLive && anyOffline) {
    return {
      title: 'FlakeDx benchmark: score table',
      label: MIXED_LABEL,
      statement: MIXED_STATEMENT,
      markdownStatement: MIXED_STATEMENT,
      cost: `${OFFLINE_COST} ${LIVE_COST}`,
    };
  }
  if (anyLive) {
    return {
      title: 'FlakeDx live benchmark: score table',
      label: LIVE_LABEL,
      statement: LIVE_NOTE,
      markdownStatement: LIVE_NOTE,
      cost: LIVE_COST,
    };
  }
  return {
    title: 'FlakeDx offline benchmark: score table',
    label: SIMULATION_LABEL,
    statement: STATEMENT,
    markdownStatement: STATEMENT_MARKDOWN,
    cost: OFFLINE_COST,
  };
}

/** What one replicate was, from the files' own ask: one line when they share it, a note when they do not. */
function askLines(results: readonly BenchResult[]): string[] {
  const first = results[0];
  if (first === undefined) return [];
  const same = results.every(
    (one) => JSON.stringify(one.config) === JSON.stringify(first.config) && one.mode === first.mode,
  );
  if (!same) {
    return ["The result files were recorded under different asks; each file's own config says what its replicates ran."];
  }
  const config = first.config;
  const cap = config.maxRequests === null ? 'with no request cap' : `with a cap of ${config.maxRequests} requests`;
  // Offline, a replicate runs on the Task's own Policy Model and there is no Model to name.
  const model = first.mode === 'live' ? against(config) : '';
  return ['Each replicate is one Diagnosis ' + model + 'at ' + askText(config) + `, ${cap}.`];
}

/** `against <provider>/<model> `, or the provider alone when the file asked for its default model. */
function against(config: DiagnoseConfig): string {
  const provider = config.provider ?? '';
  return config.model === null ? `against ${provider} (its default model) ` : `against ${provider}/${config.model} `;
}

function askText(config: DiagnoseConfig): string {
  return (
    `k = ${config.k}, max-stage ${config.maxStage} (${config.scriptedReplays} scripted replays per failing Run; ` +
    `${config.probeFailingReps} and ${config.probeOtherReps} Probe repetitions; ` +
    `${config.probeOtherKeys} other keys at most)`
  );
}

function expects(result: BenchResult): string {
  const one = result.replicates[0];
  if (one === undefined) return 'nothing: the file holds no replicate';
  return `${one.expected}; Deciding step: ${stepOrNone(one.decidingExpected)}`;
}

function expectedOf(result: BenchResult): string {
  return result.replicates[0]?.expected ?? '(no replicate)';
}

function stepOrNone(step: TaskDecidingStep | null): string {
  return step === null ? 'none' : `${step.tool} (call ${step.occurrence})`;
}

function decidingCounts(deciding: Tally['deciding']): string {
  return (
    `${deciding.bothName} both name a step (${deciding.bothNameAgree} agree); ` +
    `${deciding.expectedOnly} a step expected and none named; ` +
    `${deciding.actualOnly} none expected and one named; ` +
    `${deciding.neither} neither`
  );
}

function rowTotal(cells: readonly number[]): number {
  return cells.reduce((total, one) => total + one, 0);
}

/**
 * A row's correct count: the cell on the diagonal. That is the column whose
 * value is the row's own, which is not the row's index, the columns being the
 * actual values present and the rows the expected ones.
 */
function correctOf(cells: readonly number[], row: Attribution, matrix: ConfusionMatrix): number {
  return cells[matrix.actual.indexOf(row)] ?? 0;
}

/** `k of n <what> (p%; 95% Wilson lo to hi)`, or `k of n <what> (no proportion)` when there is nothing to divide by. */
function share(p: Proportion, what: string): string {
  const head = what === '' ? `${p.k} of ${p.n}` : `${p.k} of ${p.n} ${what}`;
  if (p.n === 0) return `${head} (no proportion)`;
  return `${head} (${percent(p.proportion)}; 95% Wilson ${percent(p.interval?.lower)} to ${percent(p.interval?.upper)})`;
}

/** `(p% of n; 95% Wilson lo to hi)` to follow a count, or `(no proportion)` over nothing. */
function shareOf(k: number, n: number): string {
  const p = proportion(k, n);
  if (p.n === 0) return 'no proportion';
  return `${percent(p.proportion)} of ${p.n}; 95% Wilson ${percent(p.interval?.lower)} to ${percent(p.interval?.upper)}`;
}

function percent(value: number | null | undefined): string {
  return value === null || value === undefined ? '(no proportion)' : `${(value * 100).toFixed(2)}%`;
}

/** The summed time in words, saying when at least one replicate's leaves out Samples that ran (ticket 27). */
function timeOf(cost: BenchCost): string {
  return `${seconds(cost.durationMs)} across Samples${
    cost.timeIncomplete === true ? ', of which at least one replicate’s time leaves out Samples that ran' : ''
  }`;
}

function seconds(durationMs: number): string {
  return `${(durationMs / 1000).toFixed(1)} s`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function notScoredLines(all: Tally): string[] {
  // Always "0 of n", never a bare count: a zero is a proportion over n too.
  const noun = all.replicates === 1 ? 'replicate' : 'replicates';
  if (all.notScored === 0) return [`Not scored: 0 of ${all.replicates} ${noun}`];
  return [
    `Not scored: ${share(proportion(all.notScored, all.replicates), noun)}`,
    ...all.stopped.map((one) => `${one.reason}: ${one.count}`),
  ];
}

function markdownList(lines: readonly string[]): string[] {
  return lines.map((line) => `- ${line}`);
}

/** Pads every column of every row to the widest cell in its column; the first column is left-aligned, the rest too. */
function aligned(rows: readonly (readonly string[])[]): string[] {
  const width = (column: number): number => Math.max(...rows.map((row) => (row[column] ?? '').length));
  return rows.map((row) => row.map((cell, column) => cell.padEnd(width(column))).join('  ').trimEnd());
}

function markdownTable(header: readonly string[], rows: readonly (readonly string[])[]): string[] {
  const cell = (text: string): string => text.replaceAll('|', '\\|');
  const line = (cells: readonly string[]): string => `| ${cells.map(cell).join(' | ')} |`;
  return [
    line(header),
    `| ${header.map(() => '---').join(' | ')} |`,
    ...rows.map(line),
  ];
}

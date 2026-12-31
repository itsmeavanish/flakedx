import type { Diagnosis, DiagnosisAction, DiagnosisRun, DiagnosisStep } from '../diagnose/index.ts';
import { escapeText } from './escape.ts';
import { attr, outcome, pre, runAnchor, stepAnchor } from './html-parts.ts';

/**
 * Every Run as a timeline (contracts section 21): one `<details>` per Step,
 * which folds and unfolds without scripting. The summary names the Step and
 * its Actions; the body shows that Step's own Model message, each Action's
 * arguments and the Observation that answered it. The conversation the Model
 * was shown is on the Run's Tape, not here, so the page stays small.
 */

/** Every Run in collection order, each a timeline of its Steps; then where each Sample's Tape is. */
export function runsSection(diagnosis: Diagnosis): string {
  if (diagnosis.runs.length === 0) return '<p>No valid Run was recorded.</p>';
  return [
    "<p class=\"legend\">Each Run as a timeline: one entry per Step, folded. Open a Step for what the Model said there, what it asked of each Action, and what each Action was answered. The conversation the Model was shown is on the Run's Tape, not on this page.</p>",
    ...diagnosis.runs.map((run, index) => runArticle(run, index)),
    tapesLine(diagnosis.tapes),
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * Where the full record of each Sample is: its Tape, named by Sample, so a
 * reader can go from a Step to everything the Model was shown. The two kinds
 * live in two places (contracts section 17): a Run or a Void under
 * `samples/`, a Scripted replay under `experiments/replays/<Run>/<n>/`.
 */
function tapesLine(tapes: readonly string[]): string {
  if (tapes.length === 0) return '';
  return (
    '<p class="legend">Tapes, the full record of every Sample. Each Run and each Void is one directory under ' +
    '<code>samples/</code>; each Scripted replay is under <code>experiments/replays/&lt;Run&gt;/&lt;n&gt;/</code>, ' +
    `beside the Run it replays. Stage 0's Samples in collection order, then the replays: ${tapes
      .map((sampleId) => `<code>${escapeText(sampleId)}</code>`)
      .join(', ')}</p>`
  );
}

/** One Run, by its place among the Diagnosis's Runs: its heading, then one folded block per Step. */
function runArticle(run: DiagnosisRun, index: number): string {
  // How the loop ended is said only when it was cut short (contracts section
  // 18, `stopped`); a Run that ended with the Model's reply needs no word. An
  // external Agent that exited before it said it was finished says that too
  // (contracts section 24.4), as does a Run with calls nothing was recorded of
  // (contracts section 24.9).
  const stopped =
    run.stopped === 'step-limit'
      ? ', stopped at its Step limit'
      : run.stopped === 'agent-crashed'
        ? ', stopped by its own exception'
        : '';
  const undeclared = run.undeclaredCalls ?? 0;
  const notRecorded = undeclared === 0 ? '' : `, ${undeclared} tool call${undeclared === 1 ? '' : 's'} not recorded`;
  const verdict = run.verdict === null ? '' : `, verdict: ${escapeText(run.verdict)}`;
  return [
    `<article class="run"${attr('id', runAnchor(index))}>`,
    `  <h3>Run ${index + 1} — ${escapeText(run.sampleId)} — ${outcome(run.outcome)}${stopped}${notRecorded}${verdict}</h3>`,
    '  <ol class="timeline">',
    ...run.steps.map((step) => `    <li>${stepDetails(step, index)}</li>`),
    '  </ol>',
    '</article>',
  ].join('\n');
}

/** One Step: folded, with its number and its Actions in the summary, and its own message, arguments and Observations inside. */
function stepDetails(step: DiagnosisStep, runIndex: number): string {
  const actions = step.actions.length === 0 ? 'no Action' : step.actions.map(namedAction).join(', ');
  const summary = `Step ${step.step} — ${actions}${step.isError ? ', an error returned' : ''}`;
  return [
    `<details${attr('id', stepAnchor(runIndex, step.step))}>`,
    // The Model's message as hover text: the one place Model text enters an
    // attribute value, escaped for that place.
    `  <summary${typeof step.message === 'string' ? attr('title', step.message) : ''}>${escapeText(summary)}</summary>`,
    '  <div class="step">',
    messageBlock(step.message),
    ...step.actions.map((action, index) => actionBlock(action, index)),
    ...unansweredErrors(step),
    '  </div>',
    '</details>',
  ].join('\n');
}

function namedAction(action: { readonly name: string; readonly occurrence: number }): string {
  return `${action.name} (call ${action.occurrence})`;
}

/** The Model's own words for this Step; when there are none, or the Diagnosis predates keeping them, it says which. */
function messageBlock(message: string | null | undefined): string {
  const body =
    typeof message === 'string'
      ? pre(message)
      : `  <p class="legend">${escapeText(message === null ? 'The Model sent no text with this decision.' : "This Diagnosis was written before each Step kept the Model's message; the Run's Tape holds it.")}</p>`;
  return `    <h4>What the Model said</h4>\n    ${body}`;
}

/** One Action: its tool and call, its arguments as JSON, and the Observation that answered it. */
function actionBlock(action: DiagnosisAction, index: number): string {
  return [
    `    <h4>Action ${index + 1} — ${escapeText(namedAction(action))}</h4>`,
    '    <p class="legend">Arguments</p>',
    `    ${pre(JSON.stringify(action.args, null, 2) ?? String(action.args))}`,
    `    <p class="legend">Observation${action.isError ? ', an error' : ''}</p>`,
    `    ${pre(action.text)}`,
  ].join('\n');
}

/**
 * An error Observation that answered no Action — a malformed decision's — is
 * the Step's own too. Such an error comes with no executed Action, so the
 * Observations beyond the Actions are exactly those.
 */
function unansweredErrors(step: DiagnosisStep): string[] {
  return step.observations.slice(step.actions.length).map((text) =>
    [
      "    <h4>An error returned on no Action: a malformed decision's error</h4>",
      `    ${pre(text)}`,
    ].join('\n'),
  );
}

import type {
  AnswerView,
  Diagnosis,
  DiagnosisDecidingStep,
  DiagnosisRun,
  NextActionView,
  RunVerdict,
  StepSeparation,
} from '../diagnose/index.ts';
import { escapeText } from './escape.ts';
import { attr, outcome, pre, shortened } from './html-parts.ts';
import {
  agreementText,
  attributionText,
  detectionLimitText,
  hasModelVerdict,
  named,
  stepsWithActions,
  trialsInWords,
} from './wording.ts';

/**
 * The procedure's decision (spec section J) on the page: every verdict
 * beside the experiment results that produced it, and each failing Run's
 * Deciding step beside the evidence for it — always the failing side first
 * and the passing side beside it.
 */

// ---- the verdicts ------------------------------------------------------------

/** One row per failing Run, its verdict beside its basis. Nothing to present when no Run has a verdict. */
export function verdictsSection(diagnosis: Diagnosis): string {
  const attribution = diagnosis.attribution;
  if (attribution === null || attribution.perRun.length === 0) return '';
  return [
    `<p>Attribution: ${escapeText(attributionText(diagnosis))}.</p>`,
    hasModelVerdict(diagnosis) ? '<p>A Model verdict names what varies; it does not assign blame.</p>' : '',
    `<table class="verdicts">
  <thead>
    <tr>
      <th scope="col">Run</th>
      <th scope="col">Verdict</th>
      <th scope="col">Basis: the experiment results that produced it</th>
    </tr>
  </thead>
  <tbody>
${attribution.perRun.map(verdictRow).join('\n')}
  </tbody>
</table>`,
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** One failing Run's verdict: the word, then each basis in the order the procedure wrote it. */
function verdictRow(one: RunVerdict): string {
  return [
    '    <tr>',
    `      <th scope="row">${escapeText(one.sampleId)}</th>`,
    `      <td><strong>${escapeText(one.verdict ?? 'no verdict')}</strong></td>`,
    '      <td>',
    basisList(one.basis),
    // Only a Model verdict carries a Detection limit and caveats (spec
    // section J: "What every Model verdict carries").
    one.detectionLimit === null ? '' : `        <p>${escapeText(detectionLimitText(one.detectionLimit, trialsInWords(one.trials)))}</p>`,
    one.caveats.length === 0 ? '' : `        <p>What this verdict does not rule out:</p>${caveatList(one.caveats)}`,
    '      </td>',
    '    </tr>',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** The experiment results behind a claim, as a numbered list. */
function basisList(basis: readonly string[]): string {
  return `        <ol class="basis">\n${basis.map((line) => `          <li>${escapeText(line)}</li>`).join('\n')}\n        </ol>`;
}

function caveatList(caveats: readonly string[]): string {
  return `        <ul class="caveats">\n${caveats.map((caveat) => `          <li>${escapeText(caveat)}</li>`).join('\n')}\n        </ul>`;
}

// ---- the Deciding steps ------------------------------------------------------

/** Each failing Run's Deciding steps with their evidence, then whether the failing Runs agree. Nothing to present when there is none. */
export function decidingStepsSection(diagnosis: Diagnosis): string {
  if (diagnosis.decidingSteps.length === 0) return '';
  return [
    ...diagnosis.decidingSteps.map((entry) => decidingArticle(entry, diagnosis.runs)),
    `<p><strong>${escapeText(agreementText(diagnosis))}</strong></p>`,
  ].join('\n');
}

/** Where a Run's own Step sits on the page, so a Deciding step can link into its timeline; null when the Run is not on the page. */
function stepLink(runs: readonly DiagnosisRun[], sampleId: string, step: number, label: string): string {
  const index = runs.findIndex((run) => run.sampleId === sampleId);
  if (index < 0) return escapeText(label);
  return `<a${attr('href', `#run-${index + 1}-step-${step}`)}>${escapeText(label)}</a>`;
}

function decidingArticle(entry: DiagnosisDecidingStep, runs: readonly DiagnosisRun[]): string {
  return [
    '<article class="deciding">',
    ...articleBody(entry, runs).map((line) => `  ${line}`),
    '</article>',
  ].join('\n');
}

function articleBody(entry: DiagnosisDecidingStep, runs: readonly DiagnosisRun[]): string[] {
  const evidence = entry.evidence;
  switch (evidence.kind) {
    case 'verifier': {
      const run = runs.find((one) => one.sampleId === entry.sampleId);
      return [
        `<h3>${escapeText(`${runLabel(entry)}verifier: no Step. The workspace was not the difference; the Verifier was: its verdict did not reproduce.`)}</h3>`,
        '<p>The verdict the Run was given, and what each re-check from a fresh restore said:</p>',
        '<table class="rechecks">',
        '  <tr>',
        '    <th scope="row">Given at the end of the Run</th>',
        `    <td>${run === undefined ? 'unknown' : outcome(run.outcome)}</td>`,
        '  </tr>',
        '  <tr>',
        '    <th scope="row">The re-checks, each from a fresh restore</th>',
        `    <td>${evidence.repeats.map(outcome).join(' ')}</td>`,
        '  </tr>',
        '</table>',
      ];
    }
    case 'none':
      // A replay passed but no Step separates (the replay route of Environment
      // (direct)), or a Model verdict, which names none in this tier.
      return [
        `<h3>${escapeText(`${runLabel(entry)}${evidence.route === 'replay' ? 'replay: no Step' : 'none'}`)}</h3>`,
        `<p>${escapeText(evidence.note)}</p>`,
      ];
    case 'replay':
    case 'separating-set': {
      const separating = evidence.kind === 'separating-set';
      const namedSteps = stepsWithActions(
        entry,
        evidence.steps.map((one) => ({ step: one.step, count: one.run.length })),
      )
        .map(({ step, actions }) => stepLink(runs, entry.sampleId, step, `Step ${step} — ${named(actions)}`))
        .join('; ');
      return [
        `<h3>${escapeText(runLabel(entry))}${separating ? 'separating set' : 'replay'}: ${namedSteps}.</h3>`,
        `<p>${escapeText(separating ? 'No single Step differs' : 'The Step differs')} from the Run in every passing replay and in no failing replay (${evidence.passingReplays} passing, ${evidence.failingReplays} failing).</p>`,
        ...evidence.steps.flatMap((one) =>
          [
            evidence.steps.length > 1 ? `<h4>Step ${one.step}</h4>` : '',
            comparison([
              { heading: "The failing Run's answer", answers: one.run },
              ...sideOf(one),
            ]),
            // One replay is shown beside the Run, as the Markdown shows one;
            // the reader is told when more of them differ.
            one.replays.length > 1 ? `  <p class="legend">${escapeText(`One replay is shown beside the Run, a passing one where any differs; ${one.replays.length} replays' answers differ from the Run's here.`)}</p>` : '',
          ].filter((line) => line !== ''),
        ),
      ];
    }
    case 'steered':
      return [
        `<h3>${escapeText(runLabel(entry))}steered: ${stepLink(runs, entry.sampleId, evidence.step, `Step ${evidence.step} — ${named([{ tool: evidence.tool, occurrence: evidence.occurrence }])}`)}. An Answer split and a Reaction split both sit here.</h3>`,
        `<p>Request key <code>${escapeText(evidence.requestKey)}</code>, classified ${escapeText(evidence.classification)}.</p>`,
        '<h4>The Answer split: the same question, answered differently</h4>',
        comparison([
          { heading: "The failing Run's answer", answers: [evidence.failingAnswer] },
          ...evidence.answerSplit.map((one) => ({
            heading: `A passing Run's answer to the same Request key (${one.sampleId})`,
            answers: [one.answer],
          })),
        ]),
        '<h4>The Reaction split: what each Run did next</h4>',
        comparison([
          {
            heading: 'What the failing Run did next',
            answers: [],
            html: nextActionBlock(evidence.failingNextAction),
          },
          ...evidence.passingNextActions.map((one) => ({
            heading: `What passing Run ${one.sampleId} did next`,
            answers: [],
            html: nextActionBlock(one.nextAction),
          })),
        ]),
      ];
  }
}

/** "Run s-f2 — ": the Run a Deciding step belongs to. */
function runLabel(entry: DiagnosisDecidingStep): string {
  return `Run ${entry.sampleId} — `;
}

/** The replay shown beside the failing Run in a separating Step: a passing one if any differs, else the first that does. */
function sideOf(step: StepSeparation): { heading: string; answers: readonly AnswerView[] }[] {
  const replay = step.replays.find((one) => one.outcome === 'pass') ?? step.replays[0];
  if (replay === undefined) return [];
  return [
    {
      heading: `A ${replay.outcome === 'pass' ? 'passing' : 'failing'} replay's answer (${replay.sampleId})`,
      answers: replay.answers,
    },
  ];
}

/** A side-by-side block: the first side on the left, the others beside it. Each answer is a block of its own, with the state it was given in. */
function comparison(sides: readonly { readonly heading: string; readonly answers: readonly AnswerView[]; readonly html?: string }[]): string {
  const columns = sides.map((side) =>
    [
      '  <div>',
      `    <h4>${escapeText(side.heading)}</h4>`,
      ...side.answers.flatMap((answer) => [
        answer.stateDigest === null
          ? ''
          : `    <p class="legend">${escapeText('in state ')}${shortened(answer.stateDigest.slice(0, 8), answer.stateDigest)}</p>`,
        `    ${pre(answer.text)}`,
      ]),
      ...(side.html === undefined ? [] : [side.html]),
      '  </div>',
    ]
      .filter((line) => line !== '')
      .join('\n'),
  );
  // One side alone: the Run's answer, with no replay's beside it to compare.
  const alone = sides.length === 1 ? "  <p class=\"legend\">No replay's answer is recorded beside it.</p>" : '';
  return ['<div class="split">', ...columns, alone, '</div>'].filter((line) => line !== '').join('\n');
}

/** What a Run did next: the tool and its arguments, or that the Run ended. */
function nextActionBlock(next: NextActionView | null): string {
  if (next === null) return '    <p>nothing — the Run ended.</p>';
  return [
    `    <p class="legend"><code>${escapeText(next.tool)}</code>, arguments:</p>`,
    `    ${pre(JSON.stringify(next.args, null, 2) ?? String(next.args))}`,
  ].join('\n');
}

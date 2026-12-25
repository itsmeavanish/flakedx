import type { Diagnosis, RunVerdict } from '../diagnose/index.ts';
import { escapeText } from './escape.ts';
import { attributionText, detectionLimitText, hasModelVerdict, trialsInWords } from './wording.ts';

/**
 * The procedure's decision (spec section J) on the page: every verdict
 * beside the experiment results that produced it, and each failing Run's
 * Deciding step beside the evidence for it.
 */

/** The Verdicts: one row per failing Run, its verdict beside its basis. Nothing to present when no Run has a verdict. */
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
    `      <td>`,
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

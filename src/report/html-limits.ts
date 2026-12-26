import type { Diagnosis } from '../diagnose/index.ts';
import { escapeText } from './escape.ts';
import { stat, statsTable } from './html-parts.ts';
import { costText, fixed, hasModelVerdict, incompleteBecause, stageAtLeast, trialsNamed } from './wording.ts';

/**
 * What the Diagnosis does not claim: the caveats with their reasons, the
 * Detection limit in words, what the whole thing cost, and — drawn from those
 * — a short list of what the page does not show.
 */

// ---- the caveats -------------------------------------------------------------

/** Every caveat the procedure recorded, each with its reason set off from its claim. */
export function caveatsSection(diagnosis: Diagnosis): string {
  if (diagnosis.caveats.length === 0) return '<p>No caveat is recorded.</p>';
  return `<ul class="caveats">\n${diagnosis.caveats.map(caveatItem).join('\n')}\n</ul>`;
}

/** A caveat as the procedure writes it, "claim: reason". The claim is emphasised and the reason follows; the caveat's own words are never changed. */
function caveatItem(caveat: string): string {
  const colon = caveat.indexOf(': ');
  if (colon < 0) return `  <li>${escapeText(caveat)}</li>`;
  return `  <li><strong>${escapeText(caveat.slice(0, colon))}</strong>: ${escapeText(caveat.slice(colon + 2))}</li>`;
}

// ---- the Detection limit -----------------------------------------------------

/** The Detection limit in words, and a row for every limit the Diagnosis carries with what its trials count. */
export function detectionLimitSection(diagnosis: Diagnosis): string {
  const modelVerdicts = diagnosis.attribution?.perRun.filter((one) => one.detectionLimit !== null) ?? [];
  const rows: string[] = [];
  for (const one of modelVerdicts) {
    rows.push(limitRow(`Run ${one.sampleId}'s Model verdict`, one.detectionLimit!, trialsNamed(one.trials) ?? 'trials not itemised'));
  }
  // The Probe's limit, only when a key on a failing path was probed at all.
  if (diagnosis.probe !== null && diagnosis.probe.detectionLimit !== null) {
    rows.push(limitRow('The Probe, per Request key on a failing path', diagnosis.probe.detectionLimit, 'live repetitions'));
  }
  // With a Model verdict present, Stage 0's own limit yields to it.
  if (modelVerdicts.length === 0 && diagnosis.detectionLimit !== null) {
    rows.push(limitRow('Stage 0', diagnosis.detectionLimit, 'valid Runs'));
  }
  if (diagnosis.detectionLimit === null || rows.length === 0) {
    return '<p>No Detection limit: no valid Run completed.</p>';
  }
  const limit = diagnosis.detectionLimit;
  return [
    '<p>The Detection limit is the smallest rate of Environment misbehaviour that a given number of repetitions would still have caught. Anything below it could be going on, and a Diagnosis with this few repetitions would look the same.</p>',
    limitTable(rows),
    `<p><strong>Read it as:</strong> at a rate below ${fixed(limit.at50)}, a Diagnosis like this one sees nothing about half the time; below ${fixed(limit.at95)}, about once in 20.</p>`,
    hasModelVerdict(diagnosis) ? '<p>A Model verdict names what varies; it does not assign blame. Its limit is what keeps that honest.</p>' : '',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

function limitTable(rows: readonly string[]): string {
  return statsTable(
    [
      '  <thead>',
      '  <tr>',
      '    <th scope="col">Over what</th>',
      '    <th scope="col">Trials</th>',
      '    <th scope="col">What the trials are</th>',
      '    <th scope="col">Missed about half the time below</th>',
      '    <th scope="col">Missed about once in 20 below</th>',
      '  </tr>',
      '</thead>',
      `  <tbody>\n${rows.join('\n')}\n  </tbody>`,
    ],
    'limits',
  );
}

function limitRow(overWhat: string, limit: { readonly trials: number; readonly at50: number; readonly at95: number }, what: string): string {
  return [
    '    <tr>',
    `      <th scope="row">${escapeText(overWhat)}</th>`,
    `      <td>${limit.trials}</td>`,
    `      <td>${escapeText(what)}</td>`,
    `      <td>${fixed(limit.at50)}</td>`,
    `      <td>${fixed(limit.at95)}</td>`,
    '    </tr>',
  ].join('\n');
}

// ---- the cost ----------------------------------------------------------------

/**
 * What the Diagnosis cost: requests, tokens and time, in the words the Markdown report says
 * (`costText`). Nothing after Stage 0 costs a request. Each Sample that ran
 * and is not in the duration gets a row of its own, so the page never reads
 * as the whole while one is missing.
 */
export function costSection(diagnosis: Diagnosis): string {
  const cost = costText(diagnosis);
  return statsTable([
    stat('requests', String(cost.requests)),
    stat('tokens', String(cost.tokens)),
    stat('duration', cost.duration),
    ...cost.uncounted.map((sentence) => stat('not in that duration', sentence)),
  ]);
}

// ---- what this does not show -------------------------------------------------

/** A short list of what the page does not show, drawn from the caveats, the Detection limit and the stages that did not run. */
export function notShownSection(diagnosis: Diagnosis): string {
  const items: string[] = [];
  if (hasModelVerdict(diagnosis)) {
    items.push('Why the Model varied. A Model verdict names what varies; it does not assign blame.');
  }
  const limit = diagnosis.detectionLimit;
  if (limit !== null) {
    const over = hasModelVerdict(diagnosis) ? `Over ${limit.trials} trials` : `Stage 0, over ${limit.trials} valid Runs`;
    items.push(
      `Environment misbehaviour below the Detection limit. ${over}, a rate below ${fixed(limit.at50)} would be missed about half the time, ` +
        `and below ${fixed(limit.at95)} about once in 20.`,
    );
  }
  const notRun = stagesNotRun(diagnosis);
  if (notRun !== null) items.push(`The stages that did not run. ${notRun}`);
  items.push(
    "The conversation the Model was shown at each Step. This page shows each Step's own message and Observations; " +
      "the history is on the Run's Tape.",
  );
  items.push(...diagnosis.caveats);
  return `<ul class="not-shown">\n${items.map((item) => `  <li>${escapeText(item)}</li>`).join('\n')}\n</ul>`;
}

/** The stages after Stage 0 that left no finding, in the procedure's own words for them; null when they all ran. */
const LATER_STAGES = [
  ['1a', '1a (Verifier replay)'],
  ['1b', '1b (Scripted replay)'],
  ['2', '2 (Probe)'],
] as const;

/** Why the stages after Stage 0 that left no finding did, in a sentence; null when every one of them ran to the end. */
function stagesNotRun(diagnosis: Diagnosis): string | null {
  const { completeness, stage0, request } = diagnosis;
  const reached = completeness.reachedStage;
  const missing = LATER_STAGES.filter(
    ([stage]) => !(stageAtLeast(reached, stage) && (completeness.complete || reached !== stage)),
  ).map(([, name]) => name);
  if (missing.length === 0) return null;
  let said: string;
  if (!completeness.complete) {
    said = `This Diagnosis ${incompleteBecause(completeness.reason)} at stage ${reached}, so the findings of ${stageList(missing)} are not here.`;
  } else if (stage0.fails === 0) {
    said = `${stageList(missing, 'Stage', 'Stages')} did not run. No Run failed, so there was nothing to attribute.`;
  } else {
    said = `${stageList(missing, 'Stage', 'Stages')} did not run. This Diagnosis was not asked for them (max-stage ${request.config.maxStage}).`;
  }
  return said;
}

/** Stage names in a sentence: "stage 1b (Scripted replay)", "stages 1a (Verifier replay) and 2 (Probe)". */
function stageList(names: readonly string[], singular: string = 'stage', plural: string = 'stages'): string {
  const noun = names.length === 1 ? singular : plural;
  return `${noun} ${names.length <= 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}`;
}

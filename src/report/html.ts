import { failureBound, type Rate } from '../stats/index.ts';
import type { Diagnosis } from '../diagnose/index.ts';
import { escapeAttribute, escapeText } from './escape.ts';
import { agreementText, attributionText, fixed, headlineText, modelName } from './wording.ts';

/**
 * The HTML report (contracts section 21): one file, rendered on the server
 * side from the Diagnosis JSON by a pure function. It has no JavaScript and
 * fetches nothing, so it is safe to open whatever a Model or a tool printed:
 * every piece of Model or tool text passes through `escapeText` on its way
 * into a text node or `escapeAttribute` on its way into an attribute value,
 * and the page's own policy header forbids a script even if one ever got
 * through. Steps are `<details>` elements, which fold without scripting.
 */

/** A section of the page: where it sits in the contents, and its body; a section with nothing to show is left out. */
interface Section {
  readonly id: string;
  readonly title: string;
  readonly html: string;
}

/** Renders the whole Diagnosis as one HTML document. */
export function diagnosisToHtml(diagnosis: Diagnosis): string {
  const sections = sectionsOf(diagnosis);
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // Nothing on this page is a resource and nothing is executable: the page
    // says so itself, so a browser enforces it whatever a mistake lets through.
    `<meta http-equiv="Content-Security-Policy"${attr('content', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")}>`,
    `<title>${escapeText(`FlakeDx Diagnosis ${diagnosis.diagnosisId} — ${diagnosis.task.title}`)}</title>`,
    '<style>',
    STYLE,
    '</style>',
    '</head>',
    '<body>',
    header(diagnosis, sections),
    '<main>',
    ...sections.map((section) => `<section${attr('id', section.id)}>\n<h2>${escapeText(section.title)}</h2>\n${section.html}</section>`),
    '</main>',
    footer(),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/** An attribute as the page writes every one: double-quoted, its value escaped for that place. */
function attr(name: string, value: string): string {
  return ` ${name}="${escapeAttribute(value)}"`;
}

/** The sections in the order the report reads, each left out when it has nothing to show. */
function sectionsOf(diagnosis: Diagnosis): Section[] {
  return [
    { id: 'headline', title: 'Headline', html: headlineSection(diagnosis) },
    { id: 'stages', title: 'Experiments', html: '' },
    { id: 'verdicts', title: 'Verdicts', html: '' },
    { id: 'deciding-steps', title: 'Deciding steps', html: '' },
    { id: 'runs', title: 'Runs', html: '' },
    { id: 'caveats', title: 'Caveats', html: '' },
    { id: 'detection-limit', title: 'Detection limit', html: '' },
    { id: 'cost', title: 'Cost', html: '' },
    { id: 'not-shown', title: 'What this does not show', html: '' },
  ];
}

// ---- the headline ------------------------------------------------------------

/** The headline: the reading, the pass rate with its interval, the Attribution, and whether the failing Runs agree. */
function headlineSection(diagnosis: Diagnosis): string {
  const { stage0, completeness } = diagnosis;
  const n = stage0.passes + stage0.fails;
  const rows: string[] = [];
  if (n > 0) {
    rows.push(statHtml('Pass rate', rateFigure(stage0.rate, `${stage0.passes} of ${n} valid Runs passed`)));
    // The exact upper bound on the unseen Outcome's rate, in both directions.
    rows.push(
      stat(
        'Exact bounds',
        `With 95% confidence (one-sided), the unseen failure rate is at most ${fixed(stage0.failureBound)} ` +
          `and the unseen pass rate is at most ${fixed(failureBound(stage0.passes, n))}.`,
      ),
    );
  }
  if (diagnosis.attribution !== null) rows.push(stat('Attribution', `${attributionText(diagnosis)}.`));
  rows.push(
    stat('Deciding steps', stage0.fails === 0 ? 'No Run failed, so there is none.' : agreementText(diagnosis)),
  );
  return [
    `<p class="lead">${escapeText(headlineText(diagnosis))}</p>`,
    completeness.complete
      ? ''
      : `<p class="notice">${escapeText(`Incomplete: stopped by ${completeness.reason ?? 'the unknown'} at stage ${completeness.reachedStage}. What follows is only what was established.`)}</p>`,
    statsTable(rows),
  ].filter((line) => line !== '').join('\n');
}

/**
 * One named figure of the headline, its value as plain text — so a sentence
 * that quotes a Run's id or a tool's name is escaped on its way in. A value
 * that is markup of the page's own making goes through `statHtml`.
 */
function stat(label: string, value: string): string {
  return statHtml(label, escapeText(value));
}

/** One named figure whose value is already markup: only the page's own bars and figures, never raw Model or tool text. */
function statHtml(label: string, html: string): string {
  return [
    '  <tr>',
    `    <th scope="row">${escapeText(label)}</th>`,
    `    <td>${html}</td>`,
    '  </tr>',
  ].join('\n');
}

/** A table of named figures, one row each. */
function statsTable(rows: readonly string[]): string {
  return `<table class="stats">\n${rows.join('\n')}\n</table>`;
}

/** A rate with its interval: the bar first, then the numbers in text, since the bar only repeats what they say. */
function rateFigure(value: Rate | null, note: string): string {
  if (value === null) return escapeText('— (no valid Run)');
  const words = `${fixed(value.proportion)} (95% Wilson interval ${fixed(value.lower)} to ${fixed(value.upper)})`;
  const text =
    `<strong>${escapeText(words)}</strong>` +
    (note === '' ? '' : ` <span class="legend">${escapeText(note)}</span>`);
  return rateBar(value, words) + text;
}

/**
 * A rate drawn on a 0-to-1 track: the 95% interval as a band and the rate
 * itself as a tick. Server-rendered SVG with no script; the numbers it shows
 * are always in the text beside it.
 */
function rateBar(value: Rate, words: string): string {
  const at = (proportion: number): string => (Math.min(1, Math.max(0, proportion)) * 100).toFixed(2);
  const left = Math.max(0, Math.min(1, value.lower));
  const width = Math.max(0.6, (Math.min(1, Math.max(0, value.upper)) - left) * 100);
  const tick = Math.min(99, Math.max(0, Math.min(1, value.proportion) * 100 - 0.5));
  return (
    `<svg class="rate" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">` +
    `<title>${escapeText(words)}</title>` +
    `<rect class="track" x="0" y="4" width="100" height="2"></rect>` +
    `<rect class="interval" x="${at(left)}" y="2" width="${width.toFixed(2)}" height="6" rx="1"></rect>` +
    `<rect class="point" x="${tick.toFixed(2)}" y="0" width="1" height="10"></rect>` +
    '</svg>'
  );
}

function header(diagnosis: Diagnosis, sections: readonly Section[]): string {
  const { completeness, request } = diagnosis;
  const asked = `Asked for: k = ${request.config.k}, max-stage ${request.config.maxStage}, model: ${modelName(diagnosis)}`;
  const status = completeness.complete
    ? `Complete: reached stage ${completeness.reachedStage}`
    : `Incomplete: stopped by ${completeness.reason ?? 'the unknown'} at stage ${completeness.reachedStage}`;
  return [
    '<header>',
    `<h1>${escapeText(`FlakeDx Diagnosis ${diagnosis.diagnosisId}`)}</h1>`,
    '<ul class="byline">',
    `<li>Task: ${escapeText(`${diagnosis.task.id} — ${diagnosis.task.title}`)} (hash <code>${escapeText(diagnosis.task.hash)}</code>)</li>`,
    `<li>${escapeText(asked)}</li>`,
    `<li>${escapeText(status)}</li>`,
    '</ul>',
    '<nav aria-label="Contents">',
    '<p class="legend">Contents</p>',
    `<ol>${sections.map((section) => `<li><a${attr('href', `#${section.id}`)}>${escapeText(section.title)}</a></li>`).join('')}</ol>`,
    '</nav>',
    '</header>',
  ].join('\n');
}

function footer(): string {
  return [
    '<footer>',
    '<p>This page was generated by FlakeDx from <code>diagnosis.json</code>. It contains no JavaScript and loads nothing, so it is safe to open as a file: every piece of Model or tool text on it is shown as text. Steps fold and unfold without scripting.</p>',
    '</footer>',
  ].join('\n');
}

/**
 * The page's whole style, in one block: a system font stack, a maximum
 * width, bordered tables, blocks that wrap or scroll, and pass and fail in
 * colour with the word always beside the colour.
 */
const STYLE = `
:root { --ink: #1b1f24; --muted: #5a6470; --line: #c8cdd3; --soft: #f3f5f7; --pass: #0f6b2d; --fail: #a8121a; --accent: #1d5fbf; }
html { font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; line-height: 1.5; }
body { margin: 0 auto; padding: 0 1.25rem 3rem; max-width: 72rem; color: var(--ink); background: #fff; }
header { border-bottom: 3px solid var(--ink); padding: 0.6rem 0 0.8rem; }
h1 { font-size: 1.7rem; margin: 0.3rem 0; }
h2 { font-size: 1.3rem; margin: 2rem 0 0.6rem; padding-bottom: 0.25rem; border-bottom: 2px solid var(--line); }
h3 { font-size: 1.05rem; margin: 1.4rem 0 0.4rem; }
h4 { font-size: 1rem; margin: 0.9rem 0 0.3rem; }
p { margin: 0.5rem 0; }
.lead { font-size: 1.15rem; }
.byline { color: var(--muted); margin: 0.3rem 0; padding: 0; list-style: none; }
.byline li { margin: 0.15rem 0; }
nav { margin: 1rem 0; padding: 0.4rem 1rem 0.6rem; background: var(--soft); border: 1px solid var(--line); border-radius: 4px; }
nav .legend { margin: 0.3rem 0; }
nav ol { margin: 0; padding-left: 1.4rem; columns: 3 14rem; column-gap: 2rem; }
nav li { margin: 0.15rem 0; break-inside: avoid; }
a { color: var(--accent); }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; font-size: 0.9em; background: var(--soft); padding: 0 0.25em; border-radius: 3px; overflow-wrap: anywhere; }
pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; font-size: 0.85rem; line-height: 1.4; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 26rem; overflow: auto; margin: 0.35rem 0; padding: 0.5rem 0.7rem; background: var(--soft); border: 1px solid var(--line); border-radius: 4px; }
table { border-collapse: collapse; width: 100%; margin: 0.6rem 0; font-size: 0.95rem; }
th, td { border: 1px solid var(--line); padding: 0.35rem 0.6rem; text-align: left; vertical-align: top; }
thead th { background: var(--soft); }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.pass { color: var(--pass); font-weight: 600; }
.fail { color: var(--fail); font-weight: 600; }
.notice { border-left: 4px solid var(--fail); background: #fdf3f3; padding: 0.5rem 0.9rem; }
.legend { color: var(--muted); font-size: 0.9rem; }
svg.rate { width: 9rem; height: 0.65rem; vertical-align: middle; margin-right: 0.5rem; }
svg.rate .track { fill: #dfe3e8; }
svg.rate .interval { fill: #9db9e6; }
svg.rate .point { fill: #16345e; }
details { border: 1px solid var(--line); border-radius: 4px; margin: 0.35rem 0; padding: 0.3rem 0.7rem 0.5rem; }
summary { cursor: pointer; font-weight: 600; margin: -0.3rem -0.7rem 0; padding: 0.35rem 0.7rem; }
details[open] > summary { border-bottom: 1px solid var(--line); margin-bottom: 0.5rem; }
.split { display: grid; grid-template-columns: 1fr 1fr; gap: 0.8rem; margin: 0.5rem 0; }
.split > div { min-width: 0; }
.split h4 { margin-top: 0; }
footer { margin-top: 2.5rem; padding-top: 0.8rem; border-top: 1px solid var(--line); color: var(--muted); font-size: 0.9rem; }
@media (max-width: 48rem) { .split { grid-template-columns: 1fr; } nav ol { columns: 1; } }
@media print { body { max-width: none; padding: 0; } nav { display: none; } pre { max-height: none; overflow: visible; } a { color: inherit; } }
`.trim();

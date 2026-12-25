import type { Rate } from '../stats/index.ts';
import type { Diagnosis } from '../diagnose/index.ts';
import { escapeAttribute, escapeText } from './escape.ts';
import { fixed } from './wording.ts';

/**
 * The building blocks every section of the HTML report is laid out with.
 *
 * One rule runs through them. A block that takes plain text escapes it, so
 * nothing a Model or a tool printed can arrive as markup; a block that takes
 * markup is named for it (`statHtml`) or builds the markup itself from
 * numbers (`rateFigure`), and never interpolates raw text. Every attribute
 * goes through `attr`.
 */

/** An attribute as the page writes every one: double-quoted, its value escaped for that place. */
export function attr(name: string, value: string): string {
  return ` ${name}="${escapeAttribute(value)}"`;
}

/**
 * The in-page anchors, by a Run's place among the Diagnosis's Runs: its
 * article, and each Step's folded block inside it. Built here and nowhere
 * else, so a link into a Step and the Step it names cannot disagree.
 */
export function runAnchor(index: number): string {
  return `run-${index + 1}`;
}

export function stepAnchor(index: number, step: number): string {
  return `${runAnchor(index)}-step-${step}`;
}

/** An Outcome as the page always shows it: the word itself, coloured. Never the colour without the word. The word is escaped like any other, even though the procedure only ever writes "pass" or "fail": a record read back from disk is not the procedure. */
export function outcome(value: Diagnosis['runs'][number]['outcome']): string {
  return `<span${attr('class', value)}>${escapeText(value)}</span>`;
}

/**
 * A block of Model or tool text exactly as it came: fenced-style, wrapping or
 * scrolling, never interpreted. Nothing is added on either side of the text,
 * and a text that begins with a line break gets one extra, because a parser
 * drops the first line break after a `<pre>` tag.
 */
export function pre(text: string): string {
  const guard = /^[\r\n]/.test(text) ? '\n' : '';
  return `<pre>${guard}${escapeText(text)}</pre>`;
}

/** A named figure of a table, its value as plain text. */
export function stat(label: string, value: string): string {
  return statHtml(label, escapeText(value));
}

/** A named figure whose value is already markup: only the page's own bars and figures, never raw Model or tool text. */
export function statHtml(label: string, html: string): string {
  return [
    '  <tr>',
    `    <th scope="row">${escapeText(label)}</th>`,
    `    <td>${html}</td>`,
    '  </tr>',
  ].join('\n');
}

/** A bordered table of named figures, one row each. */
export function statsTable(rows: readonly string[], className: string = 'stats'): string {
  return `<table${attr('class', className)}>\n${rows.join('\n')}\n</table>`;
}

/** A count with its noun, plural only when there are several: "1 Run", "2 Runs". */
export function count(n: number, singular: string, plural: string = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

/** A rate with its interval: the bar first, then the numbers in text, since the bar only repeats what they say. */
export function rateFigure(value: Rate | null, note: string): string {
  if (value === null) return NO_RATE;
  const words = `${fixed(value.proportion)} (95% Wilson interval ${fixed(value.lower)} to ${fixed(value.upper)})`;
  const text = `<strong>${escapeText(words)}</strong>` + (note === '' ? '' : ` <span class="legend">${escapeText(note)}</span>`);
  return rateBar(value) + text;
}

/** Where a rate would go and there is none. */
export const NO_RATE = '<span class="legend">—</span>';

/** A rate drawn on a 0-to-1 track: the 95% interval as a band and the rate itself as a tick. Server-rendered SVG with no script; it carries no label, because the numbers are always in the text beside it. */
function rateBar(value: Rate): string {
  const clamp = (proportion: number): number => Math.min(1, Math.max(0, proportion));
  const left = clamp(value.lower);
  const width = Math.max(0.6, (clamp(value.upper) - left) * 100);
  const tick = Math.min(99, clamp(value.proportion) * 100 - 0.5);
  return (
    `<svg class="rate" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">` +
    '<rect class="track" x="0" y="4" width="100" height="2"></rect>' +
    `<rect class="interval" x="${(left * 100).toFixed(2)}" y="2" width="${width.toFixed(2)}" height="6" rx="1"></rect>` +
    `<rect class="point" x="${tick.toFixed(2)}" y="0" width="1" height="10"></rect>` +
    '</svg>'
  );
}

/**
 * Counts drawn as one stacked bar, a segment per part in the order given. It
 * shows how a whole divides, so it is a chart of counts and not a rate: the
 * counts themselves are in the text beside it, each with its part's name.
 */
export function countBar(parts: readonly { readonly count: number; readonly className: string }[], legend: string): string {
  const total = parts.reduce((sum, part) => sum + part.count, 0);
  if (total === 0) return NO_RATE;
  let x = 0;
  const segments = parts
    .filter((part) => part.count > 0)
    .map((part) => {
      const width = (part.count / total) * 100;
      const rect = `<rect${attr('class', part.className)} x="${x.toFixed(2)}" y="0" width="${width.toFixed(2)}" height="8"></rect>`;
      x += width;
      return rect;
    });
  return (
    `<svg class="counts" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true">${segments.join('')}</svg>` +
    `<span class="legend">${escapeText(legend)}</span>`
  );
}

/** A short label that stands for something longer: the short form shown, the whole of it in the hover text. */
export function shortened(shown: string, whole: string): string {
  return `<span${attr('title', whole)}>${escapeText(shown)}</span>`;
}

/**
 * One recorded answer to an opaque question, as evidence shows it: where it
 * came from, whether it erred, the state it left, and the text itself. The
 * indent pads the markup's lines only — never a line of the answer's own text.
 */
export function answerBlock(
  answer: {
    readonly text: string;
    readonly stateDigest: string | null;
    readonly isError: boolean;
    readonly origin?: string;
  },
  indent: string = '',
): string {
  const where = answer.stateDigest === null ? '' : ` (state ${shortened(answer.stateDigest.slice(0, 8), answer.stateDigest)})`;
  return [
    `${indent}<div>`,
    `${indent}  <h4>${escapeText(`a ${answer.origin ?? 'recorded'} answer${answer.isError ? ', an error' : ''}`)}${where}</h4>`,
    `${indent}  ${pre(answer.text)}`,
    `${indent}</div>`,
  ].join('\n');
}

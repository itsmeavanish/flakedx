/**
 * The report module's public surface (contracts section 21): the Diagnosis
 * rendered as Markdown and as HTML from its JSON, by pure functions — tested
 * without running anything. The JSON report is the Diagnosis itself
 * (`diagnosis.json`, written by the diagnose module, which owns persistence);
 * the diagnose module also lays down the two files this module renders. The
 * two escapers are public because they are the one rule every renderer of
 * Model or tool text must share.
 */

export { diagnosisToMarkdown } from './markdown.ts';
export { diagnosisToHtml } from './html.ts';
export { escapeAttribute, escapeText } from './escape.ts';

/** The Markdown report's file name, beside `diagnosis.json`. */
export const REPORT_FILE = 'report.md';

/** The HTML report's file name, beside the Markdown one. */
export const HTML_REPORT_FILE = 'report.html';

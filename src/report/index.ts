/**
 * The report module's public surface (contracts section 21): the Diagnosis
 * rendered as Markdown from its JSON, by a pure function — tested without
 * running anything. The JSON report is the Diagnosis itself (`diagnosis.json`,
 * written by the diagnose module, which owns persistence); the diagnose module
 * also lays down the Markdown file this module renders. The HTML report is
 * ticket 14.
 */

export { diagnosisToMarkdown } from './markdown.ts';

/** The Markdown report's file name, beside `diagnosis.json`. */
export const REPORT_FILE = 'report.md';

export { escapeAttribute, escapeText } from './escape.ts';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '../core/index.ts';
import type { Diagnosis, DiagnosisRun, RunVerdict } from '../diagnose/index.ts';
import { diagnosisToHtml } from './index.ts';

// The HTML report (contracts section 21) is generated from the Diagnosis JSON
// by a pure function: nothing here runs anything. A Diagnosis is fed in as the
// JSON shapes the procedure writes, because laying it out is what this module
// owes; the seeded Tasks' Diagnoses and the committed live evidence are
// rendered in seeded.test.ts and at the end of this file.

const HASH = 'a'.repeat(64);

/** The failing answer and a passing one to the same opaque question. */
const BUILD_FAILED = 'exit code 1\n--- stderr ---\nbuild failed: the report compiler timed out';
const BUILD_PASSED = 'exit code 0\n--- stdout ---\nquarterly revenue: 42 units';

const answer = (text: string, isError = false, stateDigest: string | null = null) => ({ text, isError, stateDigest });

const action = (name: string, occurrence: number, text: string, args: JsonValue = {}, isError = false) => ({
  name,
  args,
  occurrence,
  text,
  isError,
  preStateDigest: null,
  postStateDigest: null,
});

const verdictOf = (sampleId: string, verdict: RunVerdict['verdict'] = 'environment-direct'): RunVerdict => ({
  sampleId,
  verdict,
  basis: [],
  detectionLimit: null,
  trials: null,
  caveats: [],
});

/** One Run per Outcome, each with two Steps: an Action answered, then a final answer. */
function runOf(sampleId: string, outcome: 'pass' | 'fail', buildText: string, buildError: boolean): DiagnosisRun {
  return {
    sampleId,
    outcome,
    verdict: outcome === 'fail' ? 'environment-direct' : null,
    steps: [
      {
        step: 1,
        message: 'Building the report.',
        actions: [action('build_report', 1, buildText, {}, buildError)],
        observations: [buildText],
        isError: buildError,
      },
      {
        step: 2,
        message: buildError ? 'The build failed. Giving up.' : 'The report is built.',
        actions: [],
        observations: [],
        isError: false,
      },
    ],
  };
}

/**
 * A complete Diagnosis at stage 2 of a Task flaky for the Environment's sake:
 * four Runs, one failing; its build errored in the Run and passed in 7 of its
 * 12 replays. The numbers are the ones the contracts publish reference values
 * for, so what the page prints can be checked against them.
 */
const BASE: Diagnosis = {
  schemaVersion: 1,
  diagnosisId: 'd-000000000001',
  task: { id: 'fixture-task', title: 'Fixture task', hash: HASH },
  request: {
    config: {
      k: 4,
      maxStage: '2',
      provider: null,
      model: null,
      maxRequests: null,
      scriptedReplays: 12,
      probeFailingReps: 20,
      probeOtherReps: 5,
      probeOtherKeys: 30,
    },
  },
  completeness: { complete: true, reachedStage: '2', reason: null },
  stage0: {
    k: 4,
    passes: 3,
    fails: 1,
    voids: 1,
    rate: { proportion: 0.75, lower: 0.3009, upper: 0.9544 },
    failureBound: 0.6576,
  },
  reverify: { flakyVerifier: true, unstableRuns: ['s-p1', 's-f1'] },
  replays: {
    count: 12,
    entries: [{ parentSampleId: 's-f1', passes: 7, anyPass: true }],
  },
  probe: {
    keys: 3,
    byClass: { stable: 1, cosmetic: 1, semantic: 0, intermittent: 1, unprobed: 0 },
    materialOnFailingPaths: ['b'.repeat(64)],
    material: [
      {
        requestKey: 'b'.repeat(64),
        tool: 'build_report',
        classification: 'intermittent',
        answers: [
          { text: BUILD_FAILED, stateDigest: 'e'.repeat(64), isError: true, origin: 'recorded' },
          { text: BUILD_PASSED, stateDigest: 'f'.repeat(64), isError: false, origin: 'live' },
        ],
      },
    ],
    detectionLimit: { trials: 20, at50: 0.0340636710751544, at95: 0.13910834066826516 },
  },
  runs: [runOf('s-p1', 'pass', BUILD_PASSED, false), runOf('s-f1', 'fail', BUILD_FAILED, true)],
  attribution: {
    value: 'environment-direct',
    perRun: [verdictOf('s-f1')],
    counts: { 'environment-direct': 1, 'environment-indirect': 0, model: 0 },
  },
  decidingSteps: [
    {
      sampleId: 's-f1',
      kind: 'replay',
      actions: [{ tool: 'build_report', occurrence: 1 }],
      evidence: {
        kind: 'replay',
        passingReplays: 7,
        failingReplays: 5,
        steps: [
          {
            step: 1,
            run: [answer(BUILD_FAILED, true, 'e'.repeat(64))],
            replays: [{ sampleId: 'r-s-f1-1', outcome: 'pass', answers: [answer(BUILD_PASSED, false, 'f'.repeat(64))] }],
          },
        ],
      },
    },
  ],
  caveats: ['Timing is untested: the replays ran back to back.'],
  detectionLimit: { trials: 4, at50: 0.15874, at95: 0.52707 },
  cost: { requests: 8, tokens: 900, durationMs: 12_500 },
  tapes: ['s-p1', 's-f1'],
};

/** What a reader sees: the bars and the style gone, the markup stripped, block ends turned into line breaks, and the page's own entities decoded. */
function textOf(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/<\/(?:p|li|h[1-4]|dt|dd|th|td|tr|summary|div|section|article|pre)>|<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n+/g, '\n')
    .replace(/&(amp|lt|gt|quot|#39|#96|#61);/g, (whole, name: string) =>
      ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#96': '`', '#61': '=' })[name] ?? whole,
    );
}

/** One titled section of the page: from its heading to the next section's. */
function sectionOf(html: string, id: string): string {
  const start = html.indexOf(`<section id="${id}">`);
  assert.ok(start >= 0, `section "${id}" is on the page`);
  const rest = html.slice(start);
  const end = rest.indexOf('<section id="', 1);
  return end < 0 ? rest.slice(0, rest.indexOf('</main>')) : rest.slice(0, end);
}

const SECTION_IDS = ['headline', 'stages', 'verdicts', 'deciding-steps', 'runs', 'caveats', 'detection-limit', 'cost', 'not-shown'];

// ---- one file that needs nothing else ---------------------------------------

/** Every tag the page may use; anything else in the markup is something a tool printed. */
const ALLOWED_TAGS = new Set([
  'html', 'head', 'meta', 'title', 'style', 'body', 'header', 'h1', 'h2', 'h3', 'h4', 'p', 'nav', 'ol', 'ul', 'li', 'a',
  'main', 'section', 'article', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'dl', 'dt', 'dd', 'details', 'summary',
  'pre', 'code', 'span', 'div', 'svg', 'rect', 'strong', 'footer',
]);

/** Every attribute the page may set, none of them an event handler and none of them a resource. */
const ALLOWED_ATTRIBUTES = new Set([
  'lang', 'charset', 'http-equiv', 'name', 'content', 'id', 'class', 'href', 'title', 'scope', 'colspan', 'open', 'viewBox',
  'preserveAspectRatio', 'x', 'y', 'width', 'height', 'rx', 'aria-hidden', 'aria-label', 'role',
]);

const VOID_TAGS = new Set(['meta']);

interface Tag {
  readonly name: string;
  readonly closing: boolean;
  readonly attributes: ReadonlyMap<string, string>;
}

/**
 * Reads every tag with a strict grammar — a name, then double-quoted
 * attributes, then `>` — and checks that nothing else in the page so much as
 * holds an angle bracket. A tag a tool printed would either break the grammar
 * or be left over; a quote that escaped an attribute value would break it too.
 */
function tagsOf(html: string): Tag[] {
  const tags: Tag[] = [];
  const grammar = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z-]+="[^"]*")*)\s*>/g;
  const rest = html
    .replace(/<!DOCTYPE html>/, '')
    .replace(/<style>[\s\S]*?<\/style>/, '')
    .replace(grammar, (whole, slash: string, name: string, attributeText: string) => {
      const attributes = new Map<string, string>();
      for (const match of attributeText.matchAll(/\s([a-zA-Z-]+)="([^"]*)"/g)) attributes.set(match[1]!, match[2]!);
      tags.push({ name: name.toLowerCase(), closing: slash === '/', attributes });
      return '';
    });
  assert.equal(/[<>]/.test(rest), false, 'every angle bracket on the page belongs to a tag the generator wrote');
  return tags;
}

test('the report is one HTML file that needs nothing but itself: no script, no external asset, one style block', () => {
  const html = diagnosisToHtml(BASE);
  const tags = tagsOf(html);

  assert.match(html, /^<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">/);
  assert.ok(html.endsWith('</html>\n'), 'the document is closed');
  // No script element, by the raw text and by the page's own structure, and a
  // policy header that forbids one even if a mistake ever let it through.
  assert.equal(/<\/?script/i.test(html), false);
  assert.equal(tags.some((tag) => tag.name === 'script' || tag.name === 'noscript' || tag.name === 'iframe'), false);
  // The policy header, as a browser reads it after decoding the attribute.
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
  assert.match(policy.replace(/&#39;/g, "'"), /^default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'$/);
  // One style block, inline; nothing is fetched: no src, no link, no url().
  assert.equal(html.match(/<style>/g)?.length, 1);
  assert.equal(html.match(/<\/style>/g)?.length, 1);
  assert.equal(tags.some((tag) => tag.name === 'link' || tag.name === 'img' || tag.name === 'base'), false);
  assert.equal(tags.some((tag) => tag.attributes.has('src')), false, 'nothing on the page has a src');
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  assert.equal(/@import|url\(/i.test(style), false, 'the style block fetches nothing');
  // Every href is an in-page link.
  for (const tag of tags) {
    const href = tag.attributes.get('href');
    if (href !== undefined) assert.match(href, /^#[a-z0-9-]+$/, 'links stay inside the page');
  }
  // Every tag and attribute is one the generator may write.
  for (const tag of tags) {
    assert.ok(ALLOWED_TAGS.has(tag.name), `<${tag.name}> is a tag the page uses`);
    for (const name of tag.attributes.keys()) {
      assert.ok(ALLOWED_ATTRIBUTES.has(name), `${name} on <${tag.name}> is an attribute the page sets`);
    }
  }
  // And the markup is balanced: every tag that opens closes, in order.
  const open: string[] = [];
  for (const tag of tags) {
    if (VOID_TAGS.has(tag.name)) continue;
    if (tag.closing) assert.equal(open.pop(), tag.name, `</${tag.name}> closes what opened`);
    else open.push(tag.name);
  }
  assert.deepEqual(open, []);
});

// ---- the heading and the contents -------------------------------------------

test('every section sits under one heading, and a table of contents links to each in page order', () => {
  const html = diagnosisToHtml(BASE);
  const text = textOf(html);

  assert.match(html, /<header>\s*<h1>FlakeDx Diagnosis d-000000000001<\/h1>/);
  assert.match(html, /<title>FlakeDx Diagnosis d-000000000001/);
  // The byline: the Task, what was asked, and whether it finished.
  assert.match(text, /Task: fixture-task — Fixture task/);
  assert.ok(text.includes(HASH), 'the Task hash, in full');
  assert.match(text, /Asked for: k = 4, max-stage 2, model: the Task policy Model/);
  assert.match(text, /Complete: reached stage 2/);
  assert.match(text, /no JavaScript/i);

  // The contents name every section, each linking to the one section of that id.
  const contents = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
  const linked = [...contents.matchAll(/<a href="#([a-z0-9-]+)">/g)].map((match) => match[1]);
  assert.deepEqual(linked, SECTION_IDS);
  for (const id of SECTION_IDS) assert.equal(html.split(`id="${id}"`).length - 1, 1, `one element has id "${id}"`);
  // And the sections come in the order the contents lists them.
  const at = SECTION_IDS.map((id) => html.indexOf(`<section id="${id}">`));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.equal(html.indexOf('<nav'), html.lastIndexOf('<nav'), 'one table of contents');
  // Each section has one heading of its own.
  for (const id of SECTION_IDS) assert.match(sectionOf(html, id), new RegExp(`^<section id="${id}">\\s*<h2>`));
});

// ---- the headline ------------------------------------------------------------

/** A Diagnosis with the top-level fields replaced; nested shapes are the caller's to build. */
function diagnosisOf(override: Partial<Diagnosis>): Diagnosis {
  return { ...BASE, ...override };
}

/** The diagnosis `BASE` would be with none of its Runs failing: Stage 0 alone, nothing to attribute. */
const NOT_FLAKY: Diagnosis = diagnosisOf({
  completeness: { complete: true, reachedStage: '0', reason: null },
  stage0: { k: 2, passes: 2, fails: 0, voids: 0, rate: { proportion: 1, lower: 0.3424, upper: 1 }, failureBound: 0.7764 },
  reverify: { flakyVerifier: false, unstableRuns: [] },
  replays: null,
  probe: null,
  runs: [runOf('s-p1', 'pass', BUILD_PASSED, false), runOf('s-p2', 'pass', BUILD_PASSED, false)],
  attribution: { value: 'not-flaky', perRun: [], counts: { 'environment-direct': 0, 'environment-indirect': 0, model: 0 } },
  decidingSteps: [],
  detectionLimit: { trials: 2, at50: 0.2929, at95: 0.7764 },
});

test('the headline shows the reading, the pass rate with its interval, the Attribution and whether the failing Runs agree', () => {
  const html = diagnosisToHtml(BASE);
  const section = sectionOf(html, 'headline');
  const text = textOf(section);

  // The sentence both reports say, first.
  assert.ok(
    text.includes(
      'Flaky: 1 of 4 Runs failed. The Verifier is flaky: 2 of 4 verdicts did not reproduce. Attribution: Environment (direct) — 1 of 1 failing Run.',
    ),
  );
  // The rate beside its interval, in text: the bar only repeats what the text says.
  assert.match(text, /Pass rate[\s\S]*0\.7500[\s\S]*95% Wilson interval 0\.3009 to 0\.9544/);
  assert.match(section, /<svg class="rate"[^>]*aria-hidden="true"/);
  // The exact bounds in both directions, as Stage 0 states them: 3 passes in
  // 4 bound the unseen pass rate at 0.95^(1/4).
  assert.match(
    text,
    /With 95% confidence \(one-sided\), the unseen failure rate is at most 0\.6576 and the unseen pass rate is at most 0\.9873\./,
  );
  assert.match(text, /Attribution\nEnvironment \(direct\) — 1 of 1 failing Run\./);
  assert.match(text, /Deciding steps\nThe failing Runs agree on the Deciding step: build_report \(call 1\)\./);
  // Complete: nothing to warn about.
  assert.equal(section.includes('Incomplete'), false);
});

test('a Diagnosis that is not flaky says so, with the bound on what it did not see', () => {
  const text = textOf(sectionOf(diagnosisToHtml(NOT_FLAKY), 'headline'));
  assert.ok(text.includes('Not flaky: 0 of 2 Runs failed. The unseen failure rate is at most 0.7764 (95%, one-sided).'));
  assert.match(text, /Attribution\nnot-flaky/);
  assert.match(text, /Deciding steps\nNo Run failed, so there is none\./);
});

test('an incomplete Diagnosis says so at the top, with why and where it stopped', () => {
  const html = diagnosisToHtml(diagnosisOf({ completeness: { complete: false, reachedStage: '1a', reason: 'budget' } }));
  const section = sectionOf(html, 'headline');
  assert.match(section, /<p class="notice">Incomplete: stopped by budget at stage 1a\. What follows is only what was established\.<\/p>/);
});

test('a Diagnosis with no valid Run shows no rate at all', () => {
  const html = diagnosisToHtml(
    diagnosisOf({
      completeness: { complete: false, reachedStage: '0', reason: 'budget' },
      stage0: { k: 3, passes: 0, fails: 0, voids: 0, rate: null, failureBound: null },
      reverify: { flakyVerifier: false, unstableRuns: [] },
      replays: null,
      probe: null,
      runs: [],
      attribution: null,
      decidingSteps: [],
      detectionLimit: null,
      tapes: [],
    }),
  );
  const section = sectionOf(html, 'headline');
  const text = textOf(section);
  assert.match(text, /No valid Run completed\./);
  assert.equal(/Wilson interval|one-sided|<svg/.test(section), false, 'no rate, no bound, no bar');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rate } from '../stats/index.ts';
import type { JsonValue } from '../core/index.ts';
import type {
  DecidingStepEvidence,
  Diagnosis,
  DiagnosisDecidingStep,
  DiagnosisRun,
  Divergence,
  NoNextAction,
  RunVerdict,
} from '../diagnose/index.ts';
import { diagnosisToHtml, diagnosisToMarkdown, escapeAttribute } from './index.ts';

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
    rate: { proportion: 0.75, lower: 0.3006, upper: 0.9544 },
    failureBound: 0.7514,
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
  // detectionLimit(4) by the contract's definition: 1 - 0.5^(1/4) and 1 - 0.05^(1/4).
  detectionLimit: { trials: 4, at50: 1 - 0.5 ** (1 / 4), at95: 1 - 0.05 ** (1 / 4) },
  cost: {
    requests: 8,
    tokens: 900,
    durationMs: 12_500,
    durationByStage: [
      { stage: '0', samples: 4, durationMs: 9_500 },
      { stage: '1a', samples: 10, durationMs: 1_500 },
      { stage: '1b', samples: 12, durationMs: 1_500 },
    ],
    uncounted: [],
  },
  tapes: ['s-p1', 's-f1'],
};

/** What a reader sees: the bars and the style gone, the whitespace between tags gone, the markup stripped with a line break at each block's end, and the page's own entities decoded. */
function textOf(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/g, '')
    .replace(/<svg[\s\S]*?<\/svg>/g, '')
    .replace(/>\s+</g, '><')
    .replace(/<\/(?:p|li|h[1-4]|dt|dd|th|td|tr|summary|div|section|article|pre)>|<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n+/g, '\n')
    .replace(/&(amp|lt|gt|quot|#39|#96|#61);/g, (whole, name: string) =>
      ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#96': '`', '#61': '=' })[name] ?? whole,
    );
}

/** Each side-by-side block in a section, from its opening tag to its matching close. */
function splitsOf(html: string): string[] {
  const at = html.indexOf('<div class="split">');
  if (at < 0) return [];
  let depth = 0;
  let end = html.length;
  for (let index = at; index < html.length; index++) {
    if (html.startsWith('<div', index)) depth += 1;
    else if (html.startsWith('</div>', index)) {
      depth -= 1;
      if (depth === 0) {
        end = index + '</div>'.length;
        break;
      }
    }
  }
  return [html.slice(at, end), ...splitsOf(html.slice(end))];
}

/** One titled section of the page: from its heading to the next section's. */
function sectionOf(html: string, id: string): string {
  const start = html.indexOf(`<section id="${id}">`);
  assert.ok(start >= 0, `section "${id}" is on the page`);
  const rest = html.slice(start);
  const end = rest.indexOf('<section id="', 1);
  return end < 0 ? rest.slice(0, rest.indexOf('</main>')) : rest.slice(0, end);
}

/** The sections a Diagnosis with failing Runs has, in page order: the order contracts section 21 gives them. */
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
  const stray = rest.search(/[<>]/);
  assert.equal(
    stray >= 0,
    false,
    stray < 0
      ? ''
      : `every angle bracket on the page belongs to a tag the generator wrote; one does not: ${JSON.stringify(rest.slice(Math.max(0, stray - 160), stray + 60))}`,
  );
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
  assert.match(text, /Pass rate[\s\S]*0\.7500[\s\S]*95% Wilson interval 0\.3006 to 0\.9544/);
  assert.match(section, /<svg class="rate"[^>]*aria-hidden="true"/);
  // The exact bounds in both directions, as Stage 0 states them: 3 passes in
  // 4 bound the unseen pass rate at 0.95^(1/4); 1 failure in 4, at 0.7514.
  assert.match(
    text,
    /With 95% confidence \(one-sided\), the unseen failure rate is at most 0\.7514 and the unseen pass rate is at most 0\.9873\./,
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

  // The orchestrator's reason for a failure already says "stopped by": said once, in the byline, the notice and the list of what is not shown (review, finding 16).
  const failed = diagnosisToHtml(diagnosisOf({ completeness: { complete: false, reachedStage: '1a', reason: 'stopped by a failure' } }));
  assert.match(sectionOf(failed, 'headline'), /Incomplete: stopped by a failure at stage 1a\. What follows/);
  assert.equal(failed.includes('stopped by stopped by'), false);
  assert.match(failed, /This Diagnosis stopped by a failure at stage 1a, so the findings of/);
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

// ---- the stage table ---------------------------------------------------------

/** Every row of the first table in a section, as the reader sees each. */
function rowsOf(section: string): string[] {
  return [...section.matchAll(/<tr>\s*<th scope="row">([\s\S]*?)<\/tr>/g)].map((match) => textOf(match[0]!).trim());
}

/** Two failing Runs, each replayed twelve times: one whose Actions can pass, one whose cannot. */
const TWO_FAILING: Diagnosis = diagnosisOf({
  stage0: { k: 4, passes: 2, fails: 2, voids: 0, rate: { proportion: 0.5, lower: 0.15, upper: 0.85 }, failureBound: 0.9024 },
  runs: [
    runOf('s-p1', 'pass', BUILD_PASSED, false),
    runOf('s-p2', 'pass', BUILD_PASSED, false),
    runOf('s-f1', 'fail', BUILD_FAILED, true),
    runOf('s-f2', 'fail', BUILD_FAILED, true),
  ],
  replays: {
    count: 12,
    entries: [
      { parentSampleId: 's-f1', passes: 7, anyPass: true },
      { parentSampleId: 's-f2', passes: 0, anyPass: false },
    ],
  },
  attribution: {
    value: 'environment-direct',
    perRun: [verdictOf('s-f1'), verdictOf('s-f2')],
    counts: { 'environment-direct': 2, 'environment-indirect': 0, model: 0 },
  },
});

test('the stage table lists every experiment with its counts, its rate beside its interval, and what it shows', () => {
  const section = sectionOf(diagnosisToHtml(TWO_FAILING), 'stages');
  const rows = rowsOf(section);

  // One row per experiment, a failing Run's replays each their own.
  assert.deepEqual(
    rows.map((row) => row.split('\n')[0]),
    ['Stage 0 — Runs', 'Stage 1a — Verifier replay', 'Stage 1b — Scripted replay', 'Stage 1b — Scripted replay', 'Stage 2 — Probe'],
  );
  const [runs, reverify, replayOf, replayOf2, probe] = rows as [string, string, string, string, string];

  // Stage 0: the counts, and the pass rate with the interval the Diagnosis carries.
  assert.match(runs, /2 of 4 valid Runs passed; 2 failed; 0 Voids replaced/);
  assert.match(runs, /0\.5000 \(95% Wilson interval 0\.1500 to 0\.8500\)/);
  // failureBound(2, 4) both ways: two failures bound the failure rate, two passes the pass rate.
  assert.match(runs, /unseen failure rate is at most 0\.9024 and the unseen pass rate is at most 0\.9024\./);

  // Stage 1a: how many verdicts moved, as a share with its own interval, and
  // which Runs they were. rate(2, 4) is the stats module's, itself checked
  // against published values; what is pinned here is that the page carries it.
  assert.match(reverify, /4 Runs, five re-checks each from a fresh restore/);
  assert.match(reverify, /2 of 4 verdicts did not reproduce/);
  const share = rate(2, 4);
  assert.ok(
    reverify.includes(`${share.proportion.toFixed(4)} (95% Wilson interval ${share.lower.toFixed(4)} to ${share.upper.toFixed(4)})`),
    'the unstable share carries its Wilson interval',
  );
  assert.match(reverify, /The Verifier is flaky: 2 of 4 Runs' verdicts did not reproduce over five re-checks each\./);

  // The evidence the row points at: which Runs, under the table, each with
  // the verdict it was given — the word, coloured.
  const text = textOf(section);
  assert.match(section, /<p>Unstable Runs: s-p1 — original verdict <span class="pass">pass<\/span>; s-f1 — original verdict <span class="fail">fail<\/span>\.<\/p>/);
  assert.match(text, /Unstable Runs: s-p1 — original verdict pass; s-f1 — original verdict fail\./);

  // Stage 1b: each failing Run's replays, with the rate and its interval.
  assert.match(replayOf, /Run s-f1/);
  assert.match(replayOf, /7 of 12 replays passed/);
  const seven = rate(7, 12);
  assert.ok(
    replayOf.includes(`${seven.proportion.toFixed(4)} (95% Wilson interval ${seven.lower.toFixed(4)} to ${seven.upper.toFixed(4)})`),
    "a Run whose replays sometimes pass carries its interval",
  );
  assert.match(replayOf, /the Run's Actions can succeed; the Environment decided its Outcome\./);
  // A Run none of whose replays passed: nothing was seen, so the page prints
  // the bound instead — failureBound(0, 12), a value the contracts publish.
  assert.match(replayOf2, /Run s-f2/);
  assert.match(replayOf2, /0 of 12 replays passed/);
  assert.match(replayOf2, /the Actions fail on their own; the replay pass rate is at most 0\.2209 \(95%, one-sided\)\./);

  // Stage 2: the keys by class, counted; and its own Detection limit.
  assert.match(probe, /3 Request keys: 1 stable, 1 cosmetic, 0 semantic, 1 intermittent, 0 unprobed/);
  assert.match(probe, /1 material key on failing paths/);
  assert.match(
    probe,
    /Detection limit over 20 live repetitions per failing-path key: a misbehaviour rate of 0\.0341 would still be missed half the time; a rate of 0\.1391 would be missed about once in 20 diagnoses\./,
  );

  // The evidence the Probe's row points at: each material key with the pooled
  // answers that differ, side by side, each as the text it is.
  assert.match(text, /Material key on a failing path: build_report — intermittent/);
  assert.match(text, /a recorded answer, an error \(state eeeeeeee\)/);
  // The answer exactly as the tool printed it: no line of it is padded or altered.
  assert.ok(section.includes(`<pre>${BUILD_FAILED}</pre>`), 'the failing answer, as text');
  assert.match(text, /a live answer \(state ffffffff\)/);
  assert.ok(text.includes(BUILD_PASSED), 'the passing answer, as text');
  assert.ok(section.includes(`title="${'e'.repeat(64)}"`), 'the whole state digest is in the hover text');
  assert.match(section, /<div class="split">\s*<div>[\s\S]*<div>/, 'the answers sit side by side');
});

test('every rate on the page is drawn with its interval, and every bar has its numbers in text', () => {
  const html = diagnosisToHtml(TWO_FAILING);
  const bars = html.match(/<svg class="rate"/g)?.length ?? 0;
  assert.ok(bars >= 4, 'the rates are drawn');
  // As many labelled intervals as bars, and each bar is followed by its
  // numbers in the same cell: nobody has to read a colour or a width.
  assert.equal(html.match(/\(95% Wilson interval \d\.\d{4} to \d\.\d{4}\)/g)?.length, bars);
  for (const cell of html.match(/<td>[\s\S]*?<\/td>/g) ?? []) {
    if (!cell.includes('class="rate"')) continue;
    assert.match(textOf(cell), /^\d\.\d{4} \(95% Wilson interval \d\.\d{4} to \d\.\d{4}\)/, 'the numbers follow the bar');
  }
});

test('a stage that did not run has its row and says why; one that stopped says so and shows no finding', () => {
  // Not flaky: nothing to attribute, so no later stage was needed.
  const notFlaky = rowsOf(sectionOf(diagnosisToHtml(NOT_FLAKY), 'stages'));
  assert.match(notFlaky[1]!, /Not run: no Run failed, so there was nothing to attribute\./);
  assert.match(notFlaky[2]!, /Not run: no Run failed, so there was nothing to attribute\./);
  assert.match(notFlaky[3]!, /Not run: no Run failed, so there was nothing to attribute\./);
  // No rate is printed for a stage that did not run: only Stage 0's row has one.
  assert.equal(notFlaky.slice(1).join('\n').includes('95% Wilson'), false);

  // Asked for Stage 0 only, with a failing Run: the rest were not asked for.
  const stage0Only = rowsOf(sectionOf(diagnosisToHtml(diagnosisOf({ request: { config: { ...BASE.request.config, maxStage: '0' } }, completeness: { complete: true, reachedStage: '0', reason: null }, replays: null, probe: null })), 'stages'));
  assert.match(stage0Only[1]!, /Not run: not asked for \(max-stage 0\)\./);

  // Stopped by the budget inside Stage 1a: that stage began and did not finish.
  const stopped = rowsOf(
    sectionOf(
      diagnosisToHtml(
        diagnosisOf({
          request: { config: { ...BASE.request.config, maxStage: '2' } },
          completeness: { complete: false, reachedStage: '1a', reason: 'budget' },
          replays: null,
          probe: null,
        }),
      ),
      'stages',
    ),
  );
  assert.match(stopped[1]!, /Began but did not complete; no finding is recorded\./);
  assert.equal(stopped[1]!.includes('verdicts did not reproduce'), false, 'no finding is invented for a stage that stopped');
  assert.match(stopped[2]!, /Not run: the Diagnosis stopped at stage 1a\./);
  assert.match(stopped[3]!, /Not run: the Diagnosis stopped at stage 1a\./);
});

test('a Stage 1a that could not re-check every Run says how many it did; one that re-checked none shows no rate and no finding', () => {
  // Until 2026-12-26 the row said "4 Runs, five re-checks each" and "0 of 4
  // verdicts did not reproduce" whatever could be restored (review, finding 4).
  const rowFor = (reverify: Diagnosis['reverify']): string =>
    rowsOf(sectionOf(diagnosisToHtml({ ...TWO_FAILING, reverify }), 'stages'))[1]!;

  // Three of four: what ran says so, the finding is over the three, and the fourth is named.
  const partly = rowFor({ flakyVerifier: false, unstableRuns: [], notRechecked: ['s-p2'] });
  assert.match(partly, /3 of 4 Runs re-checked, each from a fresh restore and a fresh draw seed; 1 Run could not be restored/);
  assert.match(partly, /0 of 4 verdicts did not reproduce/);
  assert.match(partly, /Every re-checked verdict reproduced \(3 of 4 Runs\); the 1 not re-checked is shown neither way\./);
  assert.equal(partly.includes('is stable'), false, 'the Verifier is not called stable over a Run it did not re-check');

  // None: nothing was measured, so no rate is drawn, and the Verifier is shown neither way.
  const none = rowFor({ flakyVerifier: null, unstableRuns: [], notRechecked: ['s-p1', 's-p2', 's-f1', 's-f2'] });
  assert.match(none, /No Run's final workspace could be restored from what the Verifier left behind, so the Verifier was re-checked on none/);
  assert.match(none, /no re-check was made/);
  assert.match(none, /The Verifier is neither shown stable nor shown flaky: no re-check was made\./);
  assert.equal(none.includes('Wilson interval'), false, 'no rate is printed over nothing');
});

test('a Stage 2 that asked some questions again says how many; with no key on a failing path asked, no limit is shown', () => {
  // Until 2026-12-26 the row said every recorded question was asked again, and carried a limit, whether or not any was (review, finding 8).
  const rowFor = (unprobed: number): string =>
    rowsOf(
      sectionOf(
        diagnosisToHtml({
          ...BASE,
          probe: {
            ...BASE.probe!,
            byClass: { stable: 0, cosmetic: 0, semantic: 0, intermittent: 0, unprobed },
            material: [],
            materialOnFailingPaths: [],
            detectionLimit: null,
          },
        }),
        'stages',
      ),
    )[3]!;

  const partly = rowFor(1);
  assert.match(partly, /2 of 3 recorded questions to opaque tools were asked of the Environment again — the pre-state restored/);
  assert.match(partly, /; 1 was not probed/);
  assert.equal(partly.includes('Detection limit'), false, 'no limit over a Probe that found none to print');

  const none = rowFor(3);
  assert.match(none, /No recorded question to an opaque tool was asked of the Environment again: all 3 Request keys were not probed, and nothing was executed live/);
  assert.match(none, /3 keys were not probed; an unprobed key is never reported as stable\./);
});

// ---- the verdicts ------------------------------------------------------------

/** The Model verdict's bases and limit, as the procedure writes them at its default twelve replays. */
const MODEL_BASIS = [
  'verifier verdict reproduced (0 of 5 repeats differed)',
  '0 of 12 scripted replays passed; the replay pass rate is at most 0.2209 (95%, one-sided)',
  'no Request key on the path: no opaque tool was asked, so no answer could steer the Model',
];
const MODEL_CAVEAT = 'Step 1: volatile key build_report (call 1) is intermittent, but was not shown to steer: no Reaction split.';

/** A mixed Attribution: one failing Run by each route, so every kind of verdict is on the page. */
const MIXED: Diagnosis = diagnosisOf({
  runs: [
    runOf('s-p1', 'pass', BUILD_PASSED, false),
    runOf('s-f1', 'fail', BUILD_FAILED, true),
    runOf('s-f2', 'fail', BUILD_FAILED, true),
    runOf('s-f3', 'fail', BUILD_FAILED, true),
  ],
  attribution: {
    value: 'mixed',
    perRun: [
      {
        ...verdictOf('s-f1', 'environment-direct'),
        basis: ['verifier verdict did not reproduce (2 of 5 repeats differed)', '2 of 12 scripted replays passed'],
      },
      {
        ...verdictOf('s-f2', 'environment-indirect'),
        basis: ['a material key on the path steered the Model: build_report (call 1) is intermittent'],
      },
      {
        ...verdictOf('s-f3', 'model'),
        basis: [...MODEL_BASIS],
        // detectionLimit(12): 1 - 0.5^(1/12) and 1 - 0.05^(1/12).
        detectionLimit: { trials: 12, at50: 1 - 0.5 ** (1 / 12), at95: 1 - 0.05 ** (1 / 12) },
        trials: { replays: 12, liveProbes: 0, recordedAnswers: 0 },
        caveats: [MODEL_CAVEAT],
      },
    ],
    counts: { 'environment-direct': 1, 'environment-indirect': 1, model: 1 },
  },
  // The Diagnosis's limit is its weakest Model verdict's, as the procedure writes it.
  detectionLimit: { trials: 12, at50: 1 - 0.5 ** (1 / 12), at95: 1 - 0.05 ** (1 / 12) },
});

test('every verdict sits beside its basis; a Model verdict beside its Detection limit and its caveats too', () => {
  const html = diagnosisToHtml(MIXED);
  const section = sectionOf(html, 'verdicts');
  const text = textOf(section);

  assert.match(text, /Verdicts\nAttribution: mixed — 1 Environment \(direct\), 1 Environment \(indirect\), 1 Model\.\n/);
  assert.match(text, /A Model verdict names what varies; it does not assign blame\./);

  // One row per failing Run, in collection order, each with its own basis.
  const rows = rowsOf(section);
  assert.equal(rows.length, 3);
  assert.match(rows[0]!, /^s-f1\nenvironment-direct\nverifier verdict did not reproduce \(2 of 5 repeats differed\)\n2 of 12 scripted replays passed$/);
  assert.match(
    rows[1]!,
    /^s-f2\nenvironment-indirect\na material key on the path steered the Model: build_report \(call 1\) is intermittent$/,
  );
  assert.match(
    rows[2]!,
    new RegExp(
      `^s-f3\\nmodel\\n${MODEL_BASIS.map((basis) => `${basis.replace(/[.()]/g, '\\$&')}\\n`).join('')}` +
        'Detection limit over 12 trials \\(12 replays, 0 live probes, 0 recorded answers at the Request keys on this Run\'s path that were not a replay\'s\\): ' +
        'a misbehaviour rate of 0\\.0561 would still be missed half the time; a rate of 0\\.2209 would be missed about once in 20 diagnoses\\.\\n' +
        `What this verdict does not rule out:\\n${MODEL_CAVEAT.replace(/[.()]/g, '\\$&')}$`,
    ),
  );
  // Only the Model verdict carries a limit or a caveat.
  assert.equal(/Detection limit|rule out/.test(rows[0]!), false);
  assert.equal(/Detection limit|rule out/.test(rows[1]!), false);
  assert.equal(section.match(/Detection limit over/g)?.length, 1);
  // The basis is a list, in the order the procedure wrote it.
  assert.match(section, /<ol class="basis">\s*<li>verifier verdict did not reproduce \(2 of 5 repeats differed\)<\/li>\s*<li>2 of 12 scripted replays passed<\/li>\s*<\/ol>/);
});

// ---- where a Model verdict's Run first differs --------------------------------

/**
 * Where a Model verdict's Run first differs from every passing Run (ticket 26,
 * contracts section 18), one of each kind as the diagnose module writes it.
 * The passing descriptions are what a passing Run did at that Step.
 */
const DIVERGENCES = {
  reply: { kind: 'reply', step: 2, run: 'replied with no tool call', text: 'The report is built.', passing: ['build_report({})'], comparedWith: 1 },
  action: { kind: 'action', step: 1, run: 'build_report({"target":"index"})', text: null, passing: ['build_report({})'], comparedWith: 1 },
  malformed: {
    kind: 'malformed',
    step: 1,
    run: 'a decision that could not be executed',
    text: 'no tool is named "build_rport"',
    passing: ['build_report({})'],
    comparedWith: 1,
  },
  'step-limit': { kind: 'step-limit', step: 3, run: 'the Run had reached its Step limit and stopped', text: null, passing: ['build_report({})'], comparedWith: 1 },
  'none, passing Runs compared': { kind: 'none', step: null, run: '', text: null, passing: [], comparedWith: 1 },
  'none, nothing to compare with': { kind: 'none', step: null, run: '', text: null, passing: [], comparedWith: 0 },
} as const satisfies Record<string, Divergence>;

/** What each divergence comes to in a sentence, after "Where it differed: ". */
const WHERE_IT_DIFFERED = {
  reply: 'at Step 2 this Run replied with no tool call, where every passing Run that reached it did otherwise (1 passing Run).',
  action: 'at Step 1 this Run took a different Action from every passing Run that reached it (1 passing Run).',
  // "Did otherwise": a passing Run that reached the Step may have replied there, not gone on (review, finding 13).
  malformed: 'at Step 1 this Run made a decision that could not be executed, where every passing Run that reached it did otherwise (1 passing Run).',
  'step-limit': 'after Step 2 this Run reached its Step limit and stopped, where every passing Run went on (1 passing Run).',
  'none, passing Runs compared': 'nowhere. No Step separates this Run from every passing Run (1 passing Run compared).',
  'none, nothing to compare with': 'nowhere. There was no passing Run to compare with.',
} as const;

/** MIXED with its Model verdict's divergence replaced. */
function withDivergence(divergence: Divergence | null): Diagnosis {
  assert.ok(MIXED.attribution !== null);
  return {
    ...MIXED,
    attribution: {
      ...MIXED.attribution,
      perRun: MIXED.attribution.perRun.map((one) => (one.verdict === 'model' ? { ...one, divergence } : one)),
    },
  };
}

/** What the page says after the sentence: where it is read from, and what it is. */
const READ_FROM_THE_TAPES =
  'Read from the Tapes: the earliest Step at which the Run differs from every passing Run that reached it. A difference, not a demonstrated cause.';

test('a Model verdict says where its Run first differs from every passing Run, in the sentence the Markdown report says it', () => {
  for (const [name, divergence] of Object.entries(DIVERGENCES)) {
    const diagnosis = withDivergence(divergence);
    const html = diagnosisToHtml(diagnosis);
    const rows = rowsOf(sectionOf(html, 'verdicts'));
    const said = WHERE_IT_DIFFERED[name as keyof typeof WHERE_IT_DIFFERED];
    // After its basis, its limit and its caveats: nowhere else on the page.
    assert.ok(rows[2]!.includes(`What this verdict does not rule out:\n${MODEL_CAVEAT}\nWhere it differed: ${said}`), `${name}: ${rows[2]}`);
    assert.equal(textOf(html).split('Where it differed:').length - 1, 1, 'said once, beside the Model verdict');
    // The other verdicts say nothing of it.
    assert.equal(/Where it differed/.test(rows[0]! + rows[1]!), false);
    assert.ok(rows[2]!.endsWith(`\n${READ_FROM_THE_TAPES}`), `${name}: it says where it is read from, and that it is a difference`);
    // And the Markdown of the same Diagnosis says the same thing.
    assert.ok(diagnosisToMarkdown(diagnosis).includes(`  - where it differed: ${said}`), `${name}: the Markdown says it too`);
    tagsOf(html);
  }
  // A Diagnosis written before divergences were kept, or one with none beside the verdict: nothing is said.
  for (const diagnosis of [MIXED, withDivergence(null)]) {
    assert.equal(/Where it differed/.test(diagnosisToHtml(diagnosis)), false);
  }
});

test('the Step it names is a link into the Run\u2019s own timeline, where it is; where the Run differs nowhere nothing is linked', () => {
  // s-f3 is the fourth Run on the page.
  assert.ok(sectionOf(diagnosisToHtml(withDivergence(DIVERGENCES.reply)), 'verdicts').includes('<strong>Where it differed:</strong> at <a href="#run-4-step-2">Step 2</a> this Run replied'));
  // A Run stopped at its Step limit differs after its last Step, which is the Step the link names.
  assert.ok(sectionOf(diagnosisToHtml(withDivergence(DIVERGENCES['step-limit'])), 'verdicts').includes('after <a href="#run-4-step-2">Step 2</a> this Run reached'));
  assert.equal(sectionOf(diagnosisToHtml(withDivergence(DIVERGENCES['none, nothing to compare with'])), 'verdicts').includes('<a href="#run-4-step-'), false);
});

test('where it differs, the Run\u2019s own words or Actions sit beside what the passing Runs did there, each as it was recorded', () => {
  const sides = (divergence: Divergence): string[] =>
    splitsOf(sectionOf(diagnosisToHtml(withDivergence(divergence)), 'verdicts')).map((split) => textOf(split).trim());
  // A reply: what the Run did, and its own words in quotes, as the Markdown shows them on one line.
  assert.deepEqual(sides(DIVERGENCES.reply), ['This Run\nreplied with no tool call — "The report is built."\nThe passing Run compared\nbuild_report({})']);
  // An Action that differs carries no words of its own: the Action, with its arguments, alone.
  assert.deepEqual(sides(DIVERGENCES.action), ['This Run\nbuild_report({"target":"index"})\nThe passing Run compared\nbuild_report({})']);
  // A decision that could not run: what it was, and the error it produced.
  assert.deepEqual(sides(DIVERGENCES.malformed), [
    'This Run\na decision that could not be executed — "no tool is named "build_rport""\nThe passing Run compared\nbuild_report({})',
  ]);
  // Each passing description once, as listed.
  assert.deepEqual(
    sides({ ...DIVERGENCES.action, passing: ['build_report({})', 'write_file({})'], comparedWith: 2 }),
    ['This Run\nbuild_report({"target":"index"})\nThe passing Runs compared\nbuild_report({})\nwrite_file({})'],
  );
  // Where the Run differs nowhere, there is nothing to set beside anything.
  assert.deepEqual(sides(DIVERGENCES['none, passing Runs compared']), []);
  assert.deepEqual(sides(DIVERGENCES['none, nothing to compare with']), []);
  // A divergence that lists nothing for the passing Runs, which the procedure
  // never writes but its shape allows: that side says so, and is not left empty.
  assert.deepEqual(sides({ ...DIVERGENCES.action, passing: [], comparedWith: 0 }), [
    'This Run\nbuild_report({"target":"index"})\nThe passing Runs compared\nNothing is recorded for them.',
  ]);
});

test('whatever a Model said or a tool took where a Run differs, it arrives on the page as text', () => {
  // Only the kinds that show something: where the Run differs nowhere its
  // `run` and `text` are empty in a real Diagnosis, and the page shows none.
  for (const divergence of Object.values(DIVERGENCES).filter((one) => one.kind !== 'none')) {
    const strings: string[] = [];
    const hostile = hostileCopy(JSON.parse(JSON.stringify(withDivergence(divergence))), '', strings) as Diagnosis;
    const ofTheDivergence = strings.filter((made) => made.startsWith('attribution.perRun.2.divergence.'));
    // Its run, its text where it has one, and each passing description.
    assert.equal(ofTheDivergence.length, 1 + (divergence.text === null ? 0 : 1) + divergence.passing.length, `${divergence.kind}: each string of the divergence is hostile`);
    const html = diagnosisToHtml(hostile);
    const missing = ofTheDivergence.filter((made) => !textOf(html).includes(made));
    assert.deepEqual(missing, [], `${divergence.kind}: each hostile string of the divergence is on the page as text`);
    assert.equal(/<\/?script/i.test(html), false);
    tagsOf(html);
  }
});

test('a Run the stages could not decide shows no verdict, with the basis it has and what is missing', () => {
  const undecided: Diagnosis = diagnosisOf({
    attribution: {
      value: 'undetermined',
      perRun: [
        {
          ...verdictOf('s-f1', 'model'),
          verdict: null,
          basis: ['verifier verdict reproduced (0 of 5 repeats differed)', 'no verdict: stage 2 (Probe) did not run'],
        },
      ],
      counts: { 'environment-direct': 0, 'environment-indirect': 0, model: 0 },
    },
  });
  const section = sectionOf(diagnosisToHtml(undecided), 'verdicts');
  const [row] = rowsOf(section);
  assert.match(row!, /^s-f1\nno verdict\n/);
  assert.ok(row!.endsWith('no verdict: stage 2 (Probe) did not run'));
  assert.equal(section.includes('Detection limit'), false, 'no verdict, so no limit beside it');
});

test('a Diagnosis with no verdict to present has no Verdicts section, and the contents do not list it', () => {
  const html = diagnosisToHtml(NOT_FLAKY);
  assert.equal(html.includes('id="verdicts"'), false);
  assert.equal(html.includes('href="#verdicts"'), false);
});

// ---- the Runs, as timelines --------------------------------------------------

/** The blocks of a section that fold: one per `<details>`, from its tag to its close. */
function foldedOf(section: string): string[] {
  return [...section.matchAll(/<details [\s\S]*?<\/details>/g)].map((match) => match[0]!);
}

test('a Run that stopped at its Step limit says so in its heading; one that ended with the Model\u2019s reply, or one from a Diagnosis written before it was recorded, says nothing of it', () => {
  const atLimit: DiagnosisRun = { ...runOf('s-f2', 'fail', BUILD_FAILED, true), verdict: 'model', stopped: 'step-limit' };
  const replied: DiagnosisRun = { ...runOf('s-f3', 'fail', BUILD_FAILED, true), stopped: 'final' };
  const section = sectionOf(diagnosisToHtml(diagnosisOf({ runs: [runOf('s-p1', 'pass', BUILD_PASSED, false), atLimit, replied] })), 'runs');

  // How the loop ended comes between what the Run was given and what was made of it.
  assert.match(section, /<article class="run" id="run-2">\s*<h3>Run 2 — s-f2 — <span class="fail">fail<\/span>, stopped at its Step limit, verdict: model<\/h3>/);
  assert.match(section, /<article class="run" id="run-3">\s*<h3>Run 3 — s-f3 — <span class="fail">fail<\/span>, verdict: environment-direct<\/h3>/);
  assert.equal(textOf(section).split('stopped at its Step limit').length - 1, 1);
});

test('each Run is a timeline of folded Steps: the Step number and its Actions in the summary, folded until opened', () => {
  const html = diagnosisToHtml(BASE);
  const section = sectionOf(html, 'runs');
  const text = textOf(section);

  // One Run after another, each named, with its Outcome as the coloured word.
  assert.match(section, /<article class="run" id="run-1">\s*<h3>Run 1 — s-p1 — <span class="pass">pass<\/span><\/h3>/);
  assert.match(section, /<article class="run" id="run-2">\s*<h3>Run 2 — s-f1 — <span class="fail">fail<\/span>, verdict: environment-direct<\/h3>/);
  assert.match(text, /Each Run as a timeline/);
  // The page keeps no history, so it says where each Sample's full record is — and where each kind lives: a replay's Tape is not under samples/ (review, finding 17).
  assert.match(section, /<p class="legend">Tapes, the full record of every Sample\. Each Run and each Void is one directory under <code>samples\/<\/code>; each Scripted replay is under <code>experiments\/replays\/&lt;Run&gt;\/&lt;n&gt;\/<\/code>, beside the Run it replays\. Stage 0's Samples in collection order, then the replays: <code>s-p1<\/code>, <code>s-f1<\/code><\/p>/);

  // One folded block per Step: two Runs of two Steps. None starts open, and
  // nothing folds that is not a Step.
  const folded = foldedOf(section);
  assert.equal(folded.length, 4);
  assert.equal(section.match(/<details/g)?.length, 4);
  for (const block of folded) assert.doesNotMatch(block, /^<details[^>]*\sopen[\s>]/, 'a Step starts folded');
  assert.deepEqual(
    folded.map((block) => textOf(block.match(/<summary[\s\S]*?<\/summary>/)?.[0] ?? '').trim()),
    ['Step 1 — build_report (call 1)', 'Step 2 — no Action', 'Step 1 — build_report (call 1), an error returned', 'Step 2 — no Action'],
  );
  // Each Step can be linked to from elsewhere on the page.
  assert.deepEqual(folded.map((block) => /<details id="([^"]+)"/.exec(block)?.[1]), ['run-1-step-1', 'run-1-step-2', 'run-2-step-1', 'run-2-step-2']);
});

test('an opened Step shows that Step\u2019s own Model message, each Action\u2019s arguments and its Observation, and nothing of any other Step', () => {
  const section = sectionOf(diagnosisToHtml(BASE), 'runs');
  const [p1s1, p1s2, f1s1, f1s2] = foldedOf(section) as [string, string, string, string];

  // The Model's own words for the Step, as a block of text.
  assert.match(p1s1, /<pre>Building the report\.<\/pre>/);
  assert.match(f1s2, /<pre>The build failed\. Giving up\.<\/pre>/);
  assert.match(p1s2, /<pre>The report is built\.<\/pre>/);
  // The summary carries the same message as hover text: Model text in an
  // attribute value, escaped for that place.
  assert.match(p1s1, /<summary title="Building the report\.">/);

  // Each Action: its tool and call, its arguments as JSON, the Observation that answered it.
  assert.match(f1s1, /<h4>Action 1 — build_report \(call 1\)<\/h4>/);
  assert.match(f1s1, /<pre>\{\}<\/pre>/);
  assert.ok(f1s1.includes(`<pre>${BUILD_FAILED}</pre>`), 'the Observation, exactly as the tool printed it');
  assert.ok(p1s1.includes(`<pre>${BUILD_PASSED}</pre>`));
  assert.match(textOf(f1s1), /Observation, an error\n/, 'an error Observation is named as one');

  // Only that Step's own: a Step shows neither another Step's message nor
  // its Observations, and never the history the Model was shown.
  assert.equal(f1s1.includes('Giving up'), false, "Step 1 does not show Step 2's message");
  assert.equal(f1s1.includes('The report is built'), false);
  assert.equal(f1s2.includes(BUILD_FAILED), false, "Step 2 does not show Step 1's Observation");
  assert.equal(p1s2.includes(BUILD_PASSED), false);
  assert.equal(f1s2.includes('Writing total'), false);
  // A Step whose Model asked for nothing shows the message alone.
  assert.equal((f1s2.match(/<pre>/g) ?? []).length, 1, 'a final answer has one block: its message');
});

test('a Step whose Model sent no text, or one from a Diagnosis written before messages were kept, says which', () => {
  const run: DiagnosisRun = {
    ...runOf('s-q', 'pass', BUILD_PASSED, false),
    steps: [
      { step: 1, message: null, actions: [], observations: [], isError: false },
      { step: 2, actions: [], observations: [], isError: false },
    ],
  };
  const html = diagnosisToHtml(diagnosisOf({ runs: [run] }));
  const [silent, unkept] = foldedOf(sectionOf(html, 'runs')) as [string, string];
  assert.match(silent, /The Model sent no text with this decision\./);
  assert.match(unkept, /This Diagnosis was written before each Step kept the Model's message; the Run's Tape holds it\./);
  assert.equal(/<summary[^>]* title=/.test(silent), false, 'no message, so no hover text');
  assert.equal(/<summary[^>]* title=/.test(unkept), false);
});

test('an error returned on no Action, a malformed decision\u2019s, is shown as the Step\u2019s own Observation', () => {
  const run: DiagnosisRun = {
    sampleId: 's-m',
    outcome: 'fail',
    verdict: 'model',
    steps: [
      {
        step: 1,
        message: 'Calling a tool that does not exist.',
        actions: [],
        observations: ['malformed decision: action 1 (frobnicate): unknown tool "frobnicate"'],
        isError: true,
      },
    ],
  };
  const html = diagnosisToHtml(diagnosisOf({ runs: [run] }));
  const [step] = foldedOf(sectionOf(html, 'runs'));
  assert.match(textOf(step!), /An error returned on no Action: a malformed decision's error/);
  // In a text node a quote needs no escaping, so the Observation reads exactly as printed.
  assert.ok(step!.includes('<pre>malformed decision: action 1 (frobnicate): unknown tool "frobnicate"</pre>'));
});

test('a block of Model or tool text that starts with a line break keeps it', () => {
  const run: DiagnosisRun = {
    sampleId: 's-n',
    outcome: 'pass',
    verdict: null,
    steps: [{ step: 1, message: '\nstarts with a blank line', actions: [], observations: [], isError: false }],
  };
  const html = diagnosisToHtml(diagnosisOf({ runs: [run] }));
  // A parser drops one line break after the tag, so the page writes two.
  assert.ok(html.includes('<pre>\n\nstarts with a blank line</pre>'));
});

test('every in-page link leads somewhere: each href has an element of that id', () => {
  const html = diagnosisToHtml(BASE);
  const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]!));
  const hrefs = [...html.matchAll(/ href="#([^"]+)"/g)].map((match) => match[1]!);
  assert.ok(hrefs.length > 0);
  for (const href of hrefs) assert.ok(ids.has(href), `#${href} is on the page`);
});

// ---- the Deciding steps ------------------------------------------------------

const POST_ERR = '3'.repeat(64);
const POST_OK = '2'.repeat(64);

/** Each kind of evidence the procedure records, by the kind name: the shapes of contracts section 18. */
const EVIDENCE = {
  verifier: { kind: 'verifier', repeats: ['pass', 'fail', 'fail', 'fail', 'fail'] } as DecidingStepEvidence,
  replay: {
    kind: 'replay',
    passingReplays: 2,
    failingReplays: 1,
    steps: [
      {
        step: 1,
        run: [answer(BUILD_FAILED, true, POST_ERR)],
        replays: [
          { sampleId: 'r-s-f2-1', outcome: 'pass', answers: [answer(BUILD_PASSED, false, POST_OK)] },
          { sampleId: 'r-s-f2-2', outcome: 'pass', answers: [answer(BUILD_PASSED, false, POST_OK)] },
        ],
      },
    ],
  } as DecidingStepEvidence,
  steered: {
    kind: 'steered',
    step: 2,
    requestKey: 'b'.repeat(64),
    classification: 'semantic',
    tool: 'fetch',
    occurrence: 2,
    failingAnswer: answer('the index holds 7 entries'),
    answerSplit: [{ sampleId: 's-p1', answer: answer('the index holds 9 entries') }],
    failingNextAction: { tool: 'write_file', args: { path: 'out.txt', content: 'seven' } },
    passingNextActions: [
      { sampleId: 's-p1', nextAction: { tool: 'write_file', args: { path: 'out.txt', content: 'nine' } } },
      { sampleId: 's-p2', nextAction: null },
    ],
  } as DecidingStepEvidence,
  set: {
    kind: 'separating-set',
    passingReplays: 1,
    failingReplays: 1,
    steps: [
      {
        step: 1,
        run: [answer(BUILD_FAILED, true, POST_ERR)],
        replays: [{ sampleId: 'r-s-f4-1', outcome: 'fail', answers: [answer(BUILD_PASSED)] }],
      },
      {
        step: 2,
        run: [answer('wrote 5 bytes to notes.txt')],
        replays: [{ sampleId: 'r-s-f4-1', outcome: 'fail', answers: [answer('the workspace refused: EPERM', true)] }],
      },
    ],
  } as DecidingStepEvidence,
  none: { kind: 'none', route: 'model', note: 'None found in this tier.' } as DecidingStepEvidence,
  replayNone: {
    kind: 'none',
    route: 'replay',
    note: '2 of 3 replays passed, but no Step of the Run differs in every passing replay.',
  } as DecidingStepEvidence,
};

const DECIDING: readonly DiagnosisDecidingStep[] = [
  { sampleId: 's-f1', kind: 'verifier', actions: [], evidence: EVIDENCE.verifier },
  { sampleId: 's-f1', kind: 'none', actions: [], evidence: EVIDENCE.replayNone },
  { sampleId: 's-f2', kind: 'replay', actions: [{ tool: 'build_report', occurrence: 1 }], evidence: EVIDENCE.replay },
  { sampleId: 's-f3', kind: 'steered', actions: [{ tool: 'fetch', occurrence: 2 }], evidence: EVIDENCE.steered },
  {
    sampleId: 's-f4',
    kind: 'separating-set',
    actions: [
      { tool: 'build_report', occurrence: 1 },
      { tool: 'write_file', occurrence: 1 },
    ],
    evidence: EVIDENCE.set,
  },
  { sampleId: 's-f5', kind: 'none', actions: [], evidence: EVIDENCE.none },
];

/** Six Runs — one passing, five failing, the fifth with three Steps — and a Deciding step of every kind. */
const THREE_STEPS: DiagnosisRun = {
  ...runOf('s-f5', 'fail', BUILD_FAILED, true),
  steps: [
    ...runOf('s-f5', 'fail', BUILD_FAILED, true).steps,
    { step: 3, message: 'Fetching.', actions: [], observations: [], isError: false },
  ],
};
const EVERY_ROUTE: Diagnosis = diagnosisOf({
  runs: [
    runOf('s-p1', 'pass', BUILD_PASSED, false),
    runOf('s-f1', 'fail', BUILD_FAILED, true),
    runOf('s-f2', 'fail', BUILD_FAILED, true),
    runOf('s-f3', 'fail', BUILD_FAILED, true),
    runOf('s-f4', 'fail', BUILD_FAILED, true),
    THREE_STEPS,
  ],
  decidingSteps: DECIDING,
});

/** One Deciding step's block: from its article to the next one's. */
function decidingBlocks(section: string): string[] {
  return [...section.matchAll(/<article class="deciding">[\s\S]*?<\/article>/g)].map((match) => match[0]!);
}

test('a Deciding step by the replay route shows the failing Run\u2019s Observation beside a passing replay\u2019s', () => {
  const html = diagnosisToHtml(EVERY_ROUTE);
  const block = decidingBlocks(sectionOf(html, 'deciding-steps'))[2]!;
  const text = textOf(block);

  assert.match(
    text,
    /Run s-f2 — replay: Step 1 — build_report \(call 1\)\.\nThe Step differs from the Run in every passing replay and in no failing replay \(2 passing, 1 failing\)\./,
  );
  // The failing answer first, the passing one beside it: two sides of one
  // comparison, in one block laid out side by side, each as the text it is.
  assert.match(block, /<h4>The failing Run's answer<\/h4>/);
  assert.ok(block.includes(`<pre>${BUILD_FAILED}</pre>`));
  assert.ok(block.indexOf('<h4>The failing Run\'s answer</h4>') < block.indexOf('<h4>A passing replay\'s answer (r-s-f2-1)</h4>'));
  assert.ok(block.includes(`<pre>${BUILD_PASSED}</pre>`));
  assert.equal((block.match(/<div class="split">/g) ?? []).length, 1, 'the two answers are one comparison, side by side');
  // The Step links into the Run's own timeline: Run s-f2 is the third Run.
  assert.match(block, /<a href="#run-3-step-1">Step 1 — build_report \(call 1\)<\/a>/);
  assert.match(sectionOf(html, 'runs'), /<details id="run-3-step-1">/);
});

test('a Deciding step by the Verifier shows the verdict the Run was given beside what the re-checks said', () => {
  const block = decidingBlocks(sectionOf(diagnosisToHtml(EVERY_ROUTE), 'deciding-steps'))[0]!;
  const text = textOf(block);
  // This fixture's Verifier passed the workspace in one re-check of five: most
  // confirm the failure, and the Step says so rather than asserting the
  // workspace was not the difference (review, finding 2).
  assert.match(
    text,
    /Run s-f1 — verifier: no Step\. The Verifier's verdict did not reproduce — it passed the Run's final workspace in 1 of 5 re-checks and failed it in 4 — but most re-checks confirm the failure: a lenient Verifier can let wrong work through, and the failure may be the work's\./,
  );
  // The Run's own verdict, then each re-check: the words, coloured, so the
  // Run's "fail" sits beside the re-checks that said "pass".
  assert.match(block, /<th scope="row">Given at the end of the Run<\/th>\s*<td><span class="fail">fail<\/span><\/td>/);
  assert.match(
    block,
    /<th scope="row">The re-checks, each from a fresh restore<\/th>\s*<td>(<span class="pass">pass<\/span>\s*)?(<span class="fail">fail<\/span>\s*){4}<\/td>/,
  );
});

test('a steered Step shows the Answer split and the Reaction split, failing beside passing each time', () => {
  const block = decidingBlocks(sectionOf(diagnosisToHtml(EVERY_ROUTE), 'deciding-steps'))[3]!;
  const text = textOf(block);
  assert.match(block, /<h3>Run s-f3 — steered: <a href="#run-4-step-2">Step 2 — fetch \(call 2\)<\/a>\. An Answer split and a Reaction split both sit here\.<\/h3>/);
  assert.ok(text.includes('b'.repeat(64)), 'the Request key, in full');
  assert.match(text, /classified semantic/);

  // The Answer split: the failing Run's answer, then each passing Run's to the same question.
  const splits = splitsOf(block);
  const [answerSplit, reactionSplit] = splits;
  assert.equal(splits.length, 2, 'two comparisons: the answers, then the reactions');
  assert.match(textOf(answerSplit!), /The failing Run's answer\nthe index holds 7 entries\nA passing Run's answer to the same Request key \(s-p1\)\nthe index holds 9 entries/);
  // The Reaction split: what the failing Run did next, then what each passing Run did.
  assert.match(
    textOf(reactionSplit!),
    /What the failing Run did next\nwrite_file, arguments:\n\{\n {2}"path": "out.txt",\n {2}"content": "seven"\n\}\nWhat passing Run s-p1 did next\nwrite_file, arguments:\n\{\n {2}"path": "out.txt",\n {2}"content": "nine"\n\}\nWhat passing Run s-p2 did next\nnothing — the Run ended\./,
  );
});

test('what each Run did instead of a next Action is said in words; a Diagnosis from before reads as it was written', () => {
  // Until 2026-12-26 a null next Action always read "the Run ended". The reason travels with the steered Step now; a file from before has none.
  const steered = EVERY_ROUTE.decidingSteps[3]!;
  assert.ok(steered.evidence.kind === 'steered');
  const withReactions = (failing: NoNextAction | undefined, passing: NoNextAction | undefined): Diagnosis => ({
    ...EVERY_ROUTE,
    decidingSteps: EVERY_ROUTE.decidingSteps.map((entry, index) =>
      index !== 3
        ? entry
        : {
            ...entry,
            evidence: {
              ...steered.evidence,
              failingNextAction: null,
              ...(failing === undefined ? {} : { failingNoNextAction: failing }),
              passingNextActions: [{ sampleId: 's-p1', nextAction: null, ...(passing === undefined ? {} : { noNextAction: passing }) }],
            },
          },
    ),
  });
  const reactions = (failing: NoNextAction | undefined, passing: NoNextAction | undefined): string =>
    textOf(splitsOf(decidingBlocks(sectionOf(diagnosisToHtml(withReactions(failing, passing)), 'deciding-steps'))[3]!)[1]!);
  assert.match(
    reactions('reply', 'step-limit'),
    /What the failing Run did next\nnothing — it replied with no tool call\.\nWhat passing Run s-p1 did next\nnothing — the Run stopped at its Step limit\./,
  );
  assert.match(
    reactions('reply', 'malformed'),
    /What the failing Run did next\nnothing — it replied with no tool call\.\nWhat passing Run s-p1 did next\nnothing — its next decision could not be executed\./,
  );
  // No reason recorded: a Diagnosis written before the reason existed.
  assert.match(reactions('reply', undefined), /What passing Run s-p1 did next\nnothing — the Run ended\./);
});

test('a separating set names every Step in it, each with the failing answer beside a replay\u2019s, a failing replay named so', () => {
  const block = decidingBlocks(sectionOf(diagnosisToHtml(EVERY_ROUTE), 'deciding-steps'))[4]!;
  const text = textOf(block);
  assert.match(
    text,
    /Run s-f4 — separating set: Step 1 — build_report \(call 1\); Step 2 — write_file \(call 1\)\.\nNo single Step differs from the Run in every passing replay and in no failing replay \(1 passing, 1 failing\)\./,
  );
  assert.match(block, /<a href="#run-5-step-1">Step 1 — build_report \(call 1\)<\/a>; <a href="#run-5-step-2">Step 2 — write_file \(call 1\)<\/a>/);
  // In the set the replay that differs is itself a failing one, and is named so.
  assert.match(text, /A failing replay's answer \(r-s-f4-1\)\nexit code 0\n--- stdout ---\nquarterly revenue: 42 units/);
  assert.match(text, /A failing replay's answer \(r-s-f4-1\)\nthe workspace refused: EPERM/);
  assert.equal((block.match(/<div class="split">/g) ?? []).length, 2, 'one comparison per Step in the set');
});

test('a Run with no Deciding step says so, on each route, and the page says whether the failing Runs agree', () => {
  const section = sectionOf(diagnosisToHtml(EVERY_ROUTE), 'deciding-steps');
  const text = textOf(section);
  assert.match(text, /Run s-f5 — none\nNone found in this tier\./);
  assert.match(text, /Run s-f1 — replay: no Step\n2 of 3 replays passed, but no Step of the Run differs in every passing replay\./);
  assert.match(
    text,
    /The failing Runs disagree on the Deciding step: Run s-f1 names none; Run s-f2 names build_report \(call 1\); Run s-f3 names fetch \(call 2\); Run s-f4 names build_report \(call 1\), write_file \(call 1\); Run s-f5 names none\./,
  );
  // Six entries, one per verdict route of each failing Run, in the order recorded.
  assert.equal(decidingBlocks(section).length, 6);
});

test('where both differ, a passing replay is the one shown beside the failing Run; where none is recorded, the failing answer stands alone and says so', () => {
  const replay = EVIDENCE.replay as Extract<DecidingStepEvidence, { kind: 'replay' | 'separating-set' }>;
  const both: DecidingStepEvidence = {
    ...replay,
    steps: [
      {
        step: 1,
        run: [answer(BUILD_FAILED, true, POST_ERR)],
        replays: [
          { sampleId: 'r-fail', outcome: 'fail', answers: [answer('still failed')] },
          { sampleId: 'r-pass', outcome: 'pass', answers: [answer(BUILD_PASSED)] },
        ],
      },
    ],
  };
  const alone: DecidingStepEvidence = {
    ...replay,
    passingReplays: 3,
    failingReplays: 0,
    steps: [{ step: 1, run: [answer(BUILD_FAILED, true, POST_ERR)], replays: [] }],
  };
  const html = diagnosisToHtml(
    diagnosisOf({
      runs: [runOf('s-p1', 'pass', BUILD_PASSED, false), runOf('s-f1', 'fail', BUILD_FAILED, true), runOf('s-f2', 'fail', BUILD_FAILED, true)],
      decidingSteps: [
        { sampleId: 's-f1', kind: 'replay', actions: [{ tool: 'build_report', occurrence: 1 }], evidence: both },
        { sampleId: 's-f2', kind: 'replay', actions: [{ tool: 'build_report', occurrence: 1 }], evidence: alone },
      ],
    }),
  );
  const [first, second] = decidingBlocks(sectionOf(html, 'deciding-steps')) as [string, string];
  // A passing replay is preferred beside the failing Run, whichever was recorded first.
  assert.match(first, /<h4>A passing replay's answer \(r-pass\)<\/h4>/);
  assert.equal(first.includes('still failed'), false, 'one replay is shown beside the Run, as in the Markdown');
  assert.match(second, /<h4>The failing Run's answer<\/h4>/);
  assert.equal(/<h4>A (passing|failing) replay/.test(second), false, 'no replay is named when none is recorded');
  assert.match(textOf(second), /No replay's answer is recorded beside it\./);
});

test('a Diagnosis with no Deciding step to present has no such section, and the contents do not list it', () => {
  const html = diagnosisToHtml(NOT_FLAKY);
  assert.equal(html.includes('id="deciding-steps"'), false);
  assert.equal(html.includes('href="#deciding-steps"'), false);
});

// ---- the caveats, the Detection limit, the cost, what is not shown ------------

test('every caveat is on the page, each with its reason set off from its claim', () => {
  const section = sectionOf(
    diagnosisToHtml({
      ...MIXED,
      caveats: ['Timing is untested: the replays ran back to back.', 'A caveat with no colon in it at all', 'Run s-f3: Step 1 is intermittent, but was not shown to steer'],
    }),
    'caveats',
  );
  const items = [...section.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => textOf(match[1]!));
  assert.deepEqual(items, [
    'Timing is untested: the replays ran back to back.',
    'A caveat with no colon in it at all',
    'Run s-f3: Step 1 is intermittent, but was not shown to steer',
  ]);
  // The claim is emphasised and the reason follows it; the caveat's own words are unchanged.
  assert.match(section, /<li><strong>Timing is untested<\/strong>: the replays ran back to back\.<\/li>/);
  assert.match(section, /<li>A caveat with no colon in it at all<\/li>/);
});

test('the Detection limit is in words, and every limit the Diagnosis carries is there with what it counts', () => {
  const section = sectionOf(diagnosisToHtml(MIXED), 'detection-limit');
  const rows = rowsOf(section);
  const text = textOf(section);

  // What a Detection limit is, and how to read the two rates.
  assert.match(text, /the smallest rate of Environment misbehaviour that a given number of repetitions would still have caught/i);
  assert.match(text, /Read it as: at a rate below 0\.0561, a Diagnosis like this one sees nothing about half the time; below 0\.2209, about once in 20\./);

  // A row per limit: each Model verdict's, with what its trials count; the
  // Probe's, over the live repetitions per failing-path key. detectionLimit(12)
  // and detectionLimit(20) are the contracts' reference values.
  assert.deepEqual(
    rows.map((row) => row.replace(/\n/g, ' | ')),
    [
      "Run s-f3's Model verdict | 12 | 12 replays, 0 live probes, 0 recorded answers at the Request keys on this Run's path that were not a replay's | 0.0561 | 0.2209",
      'The Probe, per Request key on a failing path | 20 | live repetitions | 0.0341 | 0.1391',
    ],
  );
  // With a Model verdict present, Stage 0's own limit yields to it, as in the Markdown.
  assert.equal(section.includes('Stage 0'), false);
  assert.match(section, /A Model verdict names what varies; it does not assign blame\./);
});

test('with no Model verdict, Stage 0\u2019s Detection limit is the one shown; with no Probe there is none of its own', () => {
  const section = sectionOf(diagnosisToHtml(NOT_FLAKY), 'detection-limit');
  const rows = rowsOf(section);
  // detectionLimit(2): 1 - 0.5^(1/2) and 1 - 0.05^(1/2).
  assert.deepEqual(
    rows.map((row) => row.replace(/\n/g, ' | ')),
    ['Stage 0 | 2 | valid Runs | 0.2929 | 0.7764'],
  );
  assert.equal(section.includes('The Probe'), false);

  // A Probe that asked nothing on a failing path has no limit to print: it takes no row (review, finding 8).
  const unprobed = sectionOf(diagnosisToHtml({ ...MIXED, probe: { ...BASE.probe!, detectionLimit: null } }), 'detection-limit');
  assert.equal(unprobed.includes('The Probe'), false);
  assert.match(unprobed, /Run s-f3's Model verdict/);
});

test('a Diagnosis with no valid Run has no Detection limit and says so', () => {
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
  assert.match(textOf(sectionOf(html, 'detection-limit')), /No Detection limit: no valid Run completed\./);
  assert.equal(html.includes('<svg class="rate"'), false);
});

test('the cost is shown in requests, tokens and time', () => {
  const section = sectionOf(diagnosisToHtml(BASE), 'cost');
  assert.deepEqual(
    rowsOf(section).map((row) => row.replace(/\n/g, ' | ')),
    [
      'requests | 8',
      'tokens | 900',
      "duration | 12500 ms across all Samples: stage 0's 4 Runs (9500 ms), stage 1a's 10 Verifier re-checks (1500 ms), " +
        "stage 1b's 12 Scripted replays (1500 ms)",
    ],
  );

  // A Sample that ran and is not in the duration gets a row of its own, and
  // the line stops saying "all Samples" (ticket 27).
  const leftOut = JSON.parse(JSON.stringify(BASE)) as Record<string, unknown>;
  const cost = leftOut['cost'] as Record<string, unknown>;
  cost['uncounted'] = ['Stage 2 began and did not complete; its probes are not in that time.'];
  const rows = rowsOf(sectionOf(diagnosisToHtml(leftOut as unknown as Diagnosis), 'cost')).map((row) => row.split('\n').join(' | '));
  assert.match(String(rows[2]), /^duration \| 12500 ms across the Samples that are recorded: /);
  assert.deepEqual(rows.slice(3), [
    'not in that duration | Stage 2 began and did not complete; its probes are not in that time.',
  ]);

  // A Diagnosis recorded before the cost covered every stage is rendered as
  // what it is, and its line says so instead of claiming the whole.
  const before = JSON.parse(JSON.stringify(BASE)) as Record<string, unknown>;
  const oldCost = before['cost'] as Record<string, unknown>;
  delete oldCost['durationByStage'];
  delete oldCost['uncounted'];
  const oldRows = rowsOf(sectionOf(diagnosisToHtml(before as unknown as Diagnosis), 'cost')).map((row) => row.split('\n').join(' | '));
  assert.equal(
    oldRows[2],
    "duration | 12500 ms across Stage 0's Samples (recorded before the cost covered every stage)",
  );
  assert.equal(oldRows.length, 3);
});

test('"What this does not show" is drawn from the caveats and the limits, and says where the rest is', () => {
  const section = sectionOf(
    diagnosisToHtml({
      ...MIXED,
      completeness: { complete: false, reachedStage: '1b', reason: 'budget' },
      caveats: ['Timing is untested: the replays ran back to back.'],
    }),
    'not-shown',
  );
  const items = [...section.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => textOf(match[1]!));
  assert.deepEqual(items, [
    'Why the Model varied. A Model verdict names what varies; it does not assign blame.',
    "Environment misbehaviour below the Detection limit. Over 12 trials, a rate below 0.0561 would be missed about half the time, and below 0.2209 about once in 20.",
    'The stages that did not run. This Diagnosis stopped by budget at stage 1b, so the findings of stages 1b (Scripted replay) and 2 (Probe) are not here.',
    "The conversation the Model was shown at each Step. This page shows each Step's own message and Observations; the history is on the Run's Tape.",
    'Timing is untested: the replays ran back to back.',
  ]);
  // All nine sections, in the order contracts section 21 gives them, on every page that has them all.
  const contents = diagnosisToHtml(MIXED).match(/<nav[\s\S]*?<\/nav>/)?.[0] ?? '';
  assert.deepEqual(
    [...contents.matchAll(/<a href="#([a-z0-9-]+)">/g)].map((match) => match[1]),
    SECTION_IDS,
  );
});

test('with no Model verdict, "What this does not show" claims no Model to blame and no limit of a verdict', () => {
  const section = sectionOf(diagnosisToHtml(NOT_FLAKY), 'not-shown');
  const text = textOf(section);
  assert.equal(text.includes('assign blame'), false);
  assert.match(text, /Stage 0, over 2 valid Runs/);
  assert.match(
    text,
    /Stages 1a \(Verifier replay\), 1b \(Scripted replay\) and 2 \(Probe\) did not run\. No Run failed, so there was nothing to attribute\./,
  );
});

test('a Diagnosis with nothing to caveat says so rather than showing an empty list', () => {
  const section = sectionOf(diagnosisToHtml(diagnosisOf({ caveats: [] })), 'caveats');
  assert.match(textOf(section), /No caveat is recorded\./);
  assert.equal(section.includes('<ul'), false);
});

// ---- hostile text, end to end ------------------------------------------------

/** The three payloads the ticket names, in the places a Model or a tool puts text. */
test('a </details> tag, a quote inside an attribute value, and an angle-bracket payload all render as text', () => {
  const quote = `He said "hi" & left \`onload=1\``;
  const run: DiagnosisRun = {
    sampleId: 's-x',
    outcome: 'fail',
    verdict: 'model',
    steps: [
      {
        step: 1,
        message: quote,
        actions: [
          {
            ...action('write_file', 1, '</details><script>alert(1)</script>', {
              path: 'out.txt',
              content: '" onmouseover="alert(1)"</details>',
            }),
          },
        ],
        observations: ['</details><script>alert(1)</script>'],
        isError: false,
      },
    ],
  };
  const html = diagnosisToHtml(diagnosisOf({ runs: [run] }));
  const section = sectionOf(html, 'runs');
  const [step] = foldedOf(section);

  assert.ok(step!.includes('<pre>&lt;/details&gt;&lt;script&gt;alert(1)&lt;/script&gt;</pre>'), 'the closing tag a tool printed is text');
  assert.equal(html.split('</details>').length - 1, 2, 'the Probe\u2019s evidence and this one Step, and no more');
  assert.equal(/<\/?script/i.test(html), false);
  // The quote is escaped inside the attribute and left alone in the text
  // node, and in both places the reader sees the same words.
  assert.ok(section.includes(`title="He said &quot;hi&quot; &amp; left &#96;onload&#61;1&#96;"`), 'escaped in the attribute');
  assert.ok(section.includes(`<pre>He said "hi" &amp; left \`onload=1\`</pre>`), 'escaped only where needed in the text');
  assert.ok(textOf(section).includes(`What the Model said\n${quote}`), 'the reader sees the same words in both');
  // The arguments hold a value built to break out of an attribute. Inside a
  // text node it keeps JSON's own escaping of the quotes, and nothing more.
  assert.ok(
    step!.includes('<pre>{\n  "path": "out.txt",\n  "content": "\\" onmouseover=\\"alert(1)\\"&lt;/details&gt;"\n}</pre>'),
    'the arguments as JSON text, its tags escaped',
  );
  tagsOf(html);
});

/** The keys whose strings are the procedure's own vocabulary, never a Model's or a tool's: they keep their values. */
const VOCABULARY = new Set(['kind', 'route', 'outcome', 'verdict', 'value', 'classification', 'origin', 'reachedStage', 'maxStage']);

/** A copy of a Diagnosis in which every other string — everything a Model, a tool or a crafted file could say — is hostile, each tagged with where it came from; `strings` collects them as they are made. */
function hostileCopy(value: unknown, path: string, strings: string[]): unknown {
  if (typeof value === 'string') {
    const made = `${path}</details><script>alert(1)</script>" onmouseover="alert(1)" \` onload=alert(1) & <b>=</b> <!--`;
    strings.push(made);
    return made;
  }
  if (Array.isArray(value)) return value.map((item, index) => hostileCopy(item, `${path}.${index}`, strings));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = VOCABULARY.has(key) ? item : hostileCopy(item, path === '' ? key : `${path}.${key}`, strings);
    }
    return out;
  }
  return value;
}

test('whatever a Model or a tool printed, the page is still only the page: every string arrives as text', () => {
  const strings: string[] = [];
  const hostile = hostileCopy(JSON.parse(JSON.stringify(EVERY_ROUTE)), '', strings) as Diagnosis;
  assert.ok(strings.length > 60, `every free-text string is hostile: ${strings.length} of them`);

  const html = diagnosisToHtml(hostile);
  // The page is still made only of the tags and attributes the generator writes.
  tagsOf(html);
  assert.equal(/<\/?script/i.test(html), false);
  assert.equal(html.includes('<b>'), false, 'no element a tool named is on the page');
  assert.equal(html.includes('<!--'), false, 'no comment a tool opened is on the page');

  // And every one of those strings reaches the reader as the text it is: in
  // the text of the page, or in the one attribute that carries it in full.
  // The fields below are the page's to skip or to show in another form, each
  // for a stated reason; anything else that is missing is a bug.
  const deliberatelyNotVerbatim: readonly { readonly pattern: RegExp; readonly why: string }[] = [
    { pattern: /^probe\.materialOnFailingPaths\.\d+$/, why: 'the list repeats the keys of the material entries, which are shown' },
    { pattern: /^runs\.\d+\.steps\.\d+\.observations\.\d+$/, why: "a Step's observations repeat its Actions' own answers, shown from the Actions" },
    { pattern: /^decidingSteps\.\d+\.evidence\.steps\.\d+\.replays\.[1-9]\d*/, why: 'one replay is shown beside the Run, and the page says how many differ' },
    { pattern: /^decidingSteps\.3\.actions\.\d+\.tool$/, why: 'a steered Step is named from its evidence, which repeats the entry\u2019s own Action' },
    { pattern: /\.args\.[^.]+$/, why: 'arguments are shown as JSON, which escapes a quote in its own way' },
  ];
  const text = textOf(html);
  const missing = strings.filter((made) => {
    const where = made.split('</details>')[0]!;
    if (deliberatelyNotVerbatim.some(({ pattern }) => pattern.test(where))) return false;
    return !text.includes(made) && !html.includes(`title="${escapeAttribute(made)}"`);
  });
  assert.deepEqual(missing, [], 'each hostile string is on the page as text');
  // The skips are real, not an empty allowance: each pattern matched something.
  for (const { pattern, why } of deliberatelyNotVerbatim) {
    assert.ok(strings.some((made) => pattern.test(made.split('</details>')[0]!)), `${pattern} matched a string: ${why}`);
  }
});

test('a provider, a model and a reason for stopping that a file names arrive on the page as text', () => {
  // These three are null in the fixture, so the test above never makes them
  // hostile. They come from the command line or from a Diagnosis file, and a
  // file can say anything.
  const payload = '</details><script>alert(1)</script>" onmouseover="alert(1)" & <b>=</b>';
  const said = {
    provider: `groq${payload}`,
    model: `openai/model${payload}`,
    reason: `a failure${payload}`,
  };
  // A JSON copy, typed as what it is: a mutable record a file could hold.
  const hostile = JSON.parse(JSON.stringify(EVERY_ROUTE)) as {
    completeness: { complete: boolean; reachedStage: string; reason: string };
    request: { config: { provider: string; model: string } };
  };
  hostile.completeness = { complete: false, reachedStage: '1a', reason: said.reason };
  hostile.request.config.provider = said.provider;
  hostile.request.config.model = said.model;

  const html = diagnosisToHtml(hostile as unknown as Diagnosis);

  // The page is still made only of the generator's own tags.
  tagsOf(html);
  assert.equal(/<\/?script/i.test(html), false);
  assert.equal(html.includes('<b>'), false, 'no element a file named is on the page');
  // And each of the three reaches the reader as the text it is: the provider
  // and the model in the byline, the reason in the byline and in the sentence
  // about the stages that did not run.
  const text = textOf(html);
  for (const [field, value] of Object.entries(said)) {
    assert.ok(text.includes(value), `${field} is on the page as text`);
  }
  assert.ok(text.includes(`${said.provider}/${said.model}`), 'the byline names the provider and the model as given');
  assert.ok(text.split(said.reason).length - 1 >= 2, 'the reason is said where it stopped and where the stages did not run');
});

// ---- the committed live evidence ---------------------------------------------

test('the committed live Diagnosis renders: its headline, every verdict beside its basis, and it says its Steps kept no Model message', () => {
  // A real Model's Diagnosis (gpt-oss-20b on Groq, 2026-12-25), committed as
  // recorded. It was written before each Step kept the Model's message.
  const directory = new URL('../../docs/evidence/live-2026-12-25-flaky-verifier-a/', import.meta.url);
  const diagnosis = JSON.parse(readFileSync(new URL('diagnosis.json', directory), 'utf8')) as Diagnosis;
  const html = diagnosisToHtml(diagnosis);
  const text = textOf(html);
  const markdown = readFileSync(new URL('report.md', directory), 'utf8');

  // The headline, the very sentence the Markdown report committed beside it says.
  const headline = 'Flaky: 3 of 8 Runs failed. The Verifier is flaky: 6 of 8 verdicts did not reproduce. Attribution: Environment (direct) — 3 of 3 failing Runs.';
  assert.ok(text.includes(headline), 'the headline is on the page');
  assert.ok(markdown.includes(headline), 'and it is what the committed Markdown says');

  // Every verdict beside its basis: in the Verdicts, and on the Run's own timeline.
  assert.ok(diagnosis.attribution !== null);
  assert.deepEqual(
    rowsOf(sectionOf(html, 'verdicts')).map((row) => row.split('\n').slice(0, 2).join(' — ')),
    diagnosis.attribution.perRun.map((one) => `${one.sampleId} — ${one.verdict}`),
  );
  for (const one of diagnosis.attribution.perRun) {
    for (const basis of one.basis) assert.ok(text.includes(basis), basis);
    const run = diagnosis.runs.find((entry) => entry.sampleId === one.sampleId);
    assert.ok(run !== undefined);
    assert.ok(
      sectionOf(html, 'runs').includes(`— <span class="${run.outcome}">${run.outcome}</span>, verdict: ${one.verdict}</h3>`),
      `Run ${one.sampleId}'s timeline header names its verdict`,
    );
  }

  // The Verifier was the difference, for every failing Run: this Verifier fails
  // good work, so most re-checks passed each workspace, and each Deciding step
  // says so in those words. Nothing warns about a lenient Verifier.
  assert.equal(text.split("verifier: no Step. The Verifier passed the Run's final workspace in ").length - 1, 3);
  assert.equal(text.includes('a lenient Verifier'), false);
  assert.match(text, /The failing Runs agree: none has a Deciding step\./);

  // The cost as it was recorded: before ticket 27, so Stage 0's time alone,
  // and the page says so rather than calling it the whole. The page is still
  // only the page.
  assert.match(
    text,
    /requests\n16\ntokens\n4501\nduration\n91319 ms across Stage 0's Samples \(recorded before the cost covered every stage\)/,
  );
  const steps = diagnosis.runs.reduce((sum, run) => sum + run.steps.length, 0);
  assert.equal(html.split('This Diagnosis was written before each Step kept the Model').length - 1, steps, 'each Step says its message was not kept');
  tagsOf(html);
});

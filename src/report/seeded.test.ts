import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { runDiagnose, type Diagnosis, type DiagnosisRun } from '../diagnose/index.ts';
import { diagnosisToHtml, diagnosisToMarkdown, escapeText } from './index.ts';

type T = import('node:test').TestContext;

// The HTML report over the three seeded Tasks' own Diagnoses (spec section
// "Testing Decisions", end to end): every stage runs for real against each
// Task's Policy Model at a fixed seed, and the page is read back for what
// that Task's manifest declares the Diagnosis to be. The seeds are the ones
// `src/diagnose/verdicts.test.ts` names; nothing here is tuned to land.

/** Real time that flows through the injected services (children are real). */
function realTimeServices(seed: number): Services {
  const time = createVirtualTime();
  return {
    clock: time.clock,
    rng: createRng(seed),
    sleeper: {
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            time.clock.advance(ms);
            resolve();
          }, ms);
        }),
    },
  };
}

function makeOutDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-report-seeded-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Makes "needs no network" a checked claim: any attempt to open a socket fails the test, naming it. */
function forbidSockets(t: T): void {
  const prototype = net.Socket.prototype as { connect: unknown };
  const original = prototype.connect;
  const attempts: string[] = [];
  prototype.connect = function (this: unknown, ...args: unknown[]): never {
    const attempt = args.map((arg) => (typeof arg === 'object' && arg !== null ? '{…}' : String(arg))).join(', ');
    attempts.push(attempt);
    throw new Error(`a test that needs no network tried to open a socket: connect(${attempt})`);
  };
  t.after(() => {
    prototype.connect = original;
    assert.deepEqual(attempts, [], 'no socket was opened');
  });
}

/** Runs a seeded Task at services seed 1, with its replay and Probe counts shrunk the way the spec lets a test do, to a complete Diagnosis. */
async function diagnoseSeeded(t: T, task: string, k: number): Promise<Diagnosis> {
  forbidSockets(t);
  const outcome = await runDiagnose({
    taskDir: fileURLToPath(new URL(`../../tasks/${task}`, import.meta.url)),
    outDir: makeOutDir(t),
    k,
    scriptedReplays: 3,
    probeFailingReps: 3,
    services: realTimeServices(1),
  });
  assert.equal(outcome.exitCode, 0);
  assert.deepEqual(outcome.diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  return outcome.diagnosis;
}

// ---- reading the page, the way a reader does ---------------------------------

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

/** One titled section of the page: from its heading to the next section's. */
function sectionOf(html: string, id: string): string {
  const start = html.indexOf(`<section id="${id}">`);
  assert.ok(start >= 0, `section "${id}" is on the page`);
  const rest = html.slice(start);
  const end = rest.indexOf('<section id="', 1);
  return end < 0 ? rest.slice(0, rest.indexOf('</main>')) : rest.slice(0, end);
}

/** One Run's folded Step, by the Run's place on the page and the Step's number. */
function stepOf(html: string, runs: readonly DiagnosisRun[], run: DiagnosisRun, step: number): string {
  const id = `run-${runs.indexOf(run) + 1}-step-${step}`;
  const start = html.indexOf(`<details id="${id}">`);
  assert.ok(start >= 0, `Step ${step} of Run ${run.sampleId} is on the page`);
  return html.slice(start, html.indexOf('</details>', start));
}

/** Every tag the page may use. */
const ALLOWED_TAGS = new Set([
  'html', 'head', 'meta', 'title', 'style', 'body', 'header', 'h1', 'h2', 'h3', 'h4', 'p', 'nav', 'ol', 'ul', 'li', 'a',
  'main', 'section', 'article', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'dl', 'dt', 'dd', 'details', 'summary',
  'pre', 'code', 'span', 'div', 'svg', 'rect', 'strong', 'footer',
]);

/** The page is made only of tags and attributes the generator writes, balanced, with every link leading somewhere. */
function assertWellFormed(html: string): void {
  const tags: { name: string; closing: boolean; attributes: [string, string][] }[] = [];
  const grammar = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z-]+="[^"]*")*)\s*>/g;
  const rest = html
    .replace(/<!DOCTYPE html>/, '')
    .replace(/<style>[\s\S]*?<\/style>/, '')
    .replace(grammar, (_whole, slash: string, name: string, attributeText: string) => {
      tags.push({
        name: name.toLowerCase(),
        closing: slash === '/',
        attributes: [...attributeText.matchAll(/\s([a-zA-Z-]+)="([^"]*)"/g)].map((match) => [match[1]!, match[2]!] as [string, string]),
      });
      return '';
    });
  const stray = rest.search(/[<>]/);
  assert.equal(
    stray >= 0,
    false,
    stray < 0 ? '' : `an angle bracket on the page is not the generator's: ${JSON.stringify(rest.slice(Math.max(0, stray - 120), stray + 40))}`,
  );
  const ids = new Set(tags.flatMap((tag) => tag.attributes.filter(([name]) => name === 'id').map(([, value]) => value)));
  for (const tag of tags) {
    assert.ok(ALLOWED_TAGS.has(tag.name), `<${tag.name}> is a tag the page uses`);
    for (const [name, value] of tag.attributes) {
      assert.equal(/^on/i.test(name), false, `${name} is not an attribute the page sets`);
      assert.equal(name === 'src', false, 'nothing on the page has a src');
      if (name === 'href') {
        assert.ok(value.startsWith('#') && ids.has(value.slice(1)), `${value} leads somewhere on the page`);
      }
    }
  }
  const open: string[] = [];
  for (const tag of tags) {
    if (tag.name === 'meta') continue;
    if (tag.closing) assert.equal(open.pop(), tag.name, `</${tag.name}> closes what opened`);
    else open.push(tag.name);
  }
  assert.deepEqual(open, []);
}

// ---- the three seeded Tasks --------------------------------------------------

test('flaky-verifier-a: a Verifier that does not reproduce, shown beside each Run\u2019s verdict and timeline', async (t) => {
  const diagnosis = await diagnoseSeeded(t, 'flaky-verifier-a', 4);
  const html = diagnosisToHtml(diagnosis);
  const text = textOf(html);
  const { runs } = diagnosis;

  // The pinned draw: 3 of 4 passed; the failing Run's verdict did not reproduce.
  assert.deepEqual([diagnosis.stage0.passes, diagnosis.stage0.fails], [3, 1]);
  const unstable = diagnosis.reverify.unstableRuns.length;
  assert.ok(
    text.includes(
      `Flaky: 1 of 4 Runs failed. The Verifier is flaky: ${unstable} of 4 verdicts did not reproduce. Attribution: Environment (direct) — 1 of 1 failing Run.`,
    ),
    'the headline',
  );
  assert.equal(text.includes('A Model verdict names what varies'), false, 'no Model verdict, so nothing to disclaim');

  // The Verifier was the difference: the failing Run's given verdict beside
  // its re-checks, with their real outcomes. This Verifier fails good work, so
  // most re-checks passed the workspace, and the Deciding step says so in
  // those words (a Verifier whose re-checks mostly confirm the failure reads
  // differently, with a warning about wrong work).
  const failing = runs.find((run) => run.outcome === 'fail');
  assert.ok(failing !== undefined);
  const verifier = diagnosis.decidingSteps.find((entry) => entry.kind === 'verifier');
  assert.ok(verifier?.evidence.kind === 'verifier');
  const passed = verifier.evidence.repeats.filter((one) => one === 'pass').length;
  assert.ok(passed >= 3, `most re-checks passed the Run's workspace (${passed} of 5)`);
  assert.ok(
    text.includes(
      `Run ${failing.sampleId} — verifier: no Step. The Verifier passed the Run's final workspace in ${passed} of 5 re-checks: ` +
        'the workspace was acceptable to it, and its verdict here was the difference.',
    ),
  );
  assert.equal(text.includes('a lenient Verifier'), false, 'nothing about a lenient Verifier: most re-checks accepted the workspace');
  assert.ok(
    sectionOf(html, 'deciding-steps').includes(
      `<th scope="row">Given at the end of the Run</th>\n      <td><span class="fail">fail</span></td>`,
    ),
  );
  assert.ok(
    sectionOf(html, 'deciding-steps').includes(
      `<td>${verifier.evidence.repeats.map((one) => `<span class="${one}">${one}</span>`).join(' ')}</td>`,
    ),
  );
  assert.match(text, /The failing Runs agree: none has a Deciding step\./);

  // Each Run's timeline, with what the Model really said at each Step and
  // what the tool really answered: read from the Diagnosis, shown as it is.
  for (const run of runs) {
    const step1 = stepOf(html, runs, run, 1);
    assert.ok(step1.includes(`<pre>${run.steps[0]?.message}</pre>`), `Run ${run.sampleId}: the Model's own words at Step 1`);
    assert.ok(step1.includes(`<pre>${run.steps[0]?.actions[0]?.text}</pre>`), `Run ${run.sampleId}: the Observation as the tool printed it`);
    const step2 = stepOf(html, runs, run, 2);
    assert.ok(step2.includes(`<pre>${run.steps[1]?.message}</pre>`), `Run ${run.sampleId}: the Model's own words at Step 2`);
  }
  assert.match(text, /No opaque tool was asked in any Run or replay, so there was no question to put to the Environment again\. Nothing was probed\./);
  assertWellFormed(html);
});

test('intermittent-tool-a: the failing build beside a passing one, as the Deciding step of each failing Run', async (t) => {
  const diagnosis = await diagnoseSeeded(t, 'intermittent-tool-a', 6);
  const html = diagnosisToHtml(diagnosis);
  const text = textOf(html);
  const { runs } = diagnosis;

  // The pinned draw: 4 of 6 passed, 2 failed; every failing Run is Environment (direct) by the replay.
  assert.deepEqual([diagnosis.stage0.passes, diagnosis.stage0.fails], [4, 2]);
  assert.ok(
    text.includes('Flaky: 2 of 6 Runs failed. Attribution: Environment (direct) — 2 of 2 failing Runs.'),
    'the headline: a stable Verifier adds no sentence of its own',
  );
  for (const run of runs.filter((one) => one.outcome === 'fail')) {
    // The claim, linking into the Run's own timeline…
    const entry = diagnosis.decidingSteps.find((one) => one.sampleId === run.sampleId);
    assert.ok(entry?.evidence.kind === 'replay');
    assert.ok(
      html.includes(
        `<h3>Run ${run.sampleId} — replay: <a href="#run-${runs.indexOf(run) + 1}-step-1">Step 1 — build_report (call 1)</a>.</h3>`,
      ),
    );
    assert.ok(stepOf(html, runs, run, 1).includes('<summary title="Building the report.">Step 1 — build_report (call 1), an error returned</summary>'));
    // …and the evidence beside it: this Run's own failing answer, then a
    // passing replay's to the same command, each exactly as the tool printed
    // it — a build that fails says why on stderr; one that passes writes the
    // report and prints nothing.
    const failingAnswer = run.steps[0]?.actions[0]?.text ?? '';
    assert.match(failingAnswer, /exit code 1\n--- stdout ---\n\n--- stderr ---\nbuild failed: the report compiler timed out/);
    const passingAnswer =
      entry.evidence.steps[0]?.replays.find((replay) => replay.outcome === 'pass')?.answers[0]?.text ?? '';
    assert.match(passingAnswer, /^exit code 0\n--- stdout ---\n\n--- stderr ---\n$/);
    const deciding = sectionOf(html, 'deciding-steps');
    const article = deciding.slice(deciding.indexOf(`<h3>Run ${run.sampleId} — replay:`));
    const atFailing = article.indexOf(`<pre>${failingAnswer}</pre>`);
    const atPassing = article.indexOf(`<pre>${passingAnswer}</pre>`);
    assert.ok(0 <= atFailing && atFailing < atPassing, 'failing first, passing beside it');
    assert.ok(article.slice(0, atPassing).includes("<h4>The failing Run's answer</h4>"));
    assert.ok(article.slice(atFailing, atPassing).includes("A passing replay's answer ("));
  }
  // The Model gave up in a failing Run and finished happily in a passing one: its own words, either way.
  assert.ok(html.includes('<pre>The build failed. Giving up.</pre>'));
  assert.ok(html.includes('<pre>The report is built.</pre>'));
  assert.match(text, /The failing Runs agree on the Deciding step: build_report \(call 1\)\./);
  assert.match(text, /Material key on a failing path: build_report — intermittent/);
  for (const one of diagnosis.attribution?.perRun ?? []) {
    for (const basis of one.basis) assert.ok(text.includes(basis), basis);
  }
  assertWellFormed(html);
});

test('model-stochastic-a: the control is Model, with its Detection limit and every caveat, no Deciding step, and where each Run differed', async (t) => {
  const diagnosis = await diagnoseSeeded(t, 'model-stochastic-a', 6);
  const html = diagnosisToHtml(diagnosis);
  const text = textOf(html);
  const { runs } = diagnosis;

  // The pinned draw: fail, pass, fail, pass, pass, pass.
  assert.deepEqual(
    runs.map((run) => run.outcome),
    ['fail', 'pass', 'fail', 'pass', 'pass', 'pass'],
  );
  assert.ok(
    text.includes(
      'Flaky: 2 of 6 Runs failed. Attribution: Model — 2 of 2 failing Runs; nothing in the Environment was shown to differ between passing and failing.',
    ),
  );
  assert.match(text, /A Model verdict names what varies; it does not assign blame\./);
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.ok(text.includes(`Run ${one.sampleId} — none\nNone found in this tier.`), `Run ${one.sampleId} has no Deciding step, and says so`);
    for (const basis of one.basis) assert.ok(text.includes(basis), basis);
    assert.ok(one.detectionLimit !== null);
    // The limit with what its trials are: the three replays, and nothing else.
    assert.ok(
      text.includes(
        `Run ${one.sampleId}'s Model verdict\n${one.detectionLimit.trials}\n3 replays, 0 live probes, 0 recorded answers at the Request keys on this Run's path that were not a replay's\n` +
          `${one.detectionLimit.at50.toFixed(4)}\n${one.detectionLimit.at95.toFixed(4)}`,
      ),
      `Run ${one.sampleId}: its Detection limit`,
    );
    // Where the Run first differs from every passing Run (ticket 26): the
    // write at Step 2, whose content is the wrong total. The Deciding step
    // says none; the verdict says this, its Step linked into the timeline.
    assert.ok(one.divergence != null, `Run ${one.sampleId}: a Model verdict carries where its Run differed`);
    assert.equal(one.divergence.kind, 'action');
    assert.equal(one.divergence.step, 2);
    const verdicts = sectionOf(html, 'verdicts');
    const place = runs.findIndex((run) => run.sampleId === one.sampleId) + 1;
    const sentence = `at Step 2 this Run took a different Action from every passing Run that reached it (${one.divergence.comparedWith} passing Runs).`;
    assert.ok(
      verdicts.includes(`<strong>Where it differed:</strong> at <a href="#run-${place}-step-2">Step 2</a> ${sentence.slice('at Step 2 '.length)}`),
      `Run ${one.sampleId}: where it differed, its Step a link into its own timeline`,
    );
    // The Run's Action beside the passing Runs', each as it was recorded.
    assert.ok(verdicts.includes(`<pre>${escapeText(one.divergence.run)}</pre>`), `Run ${one.sampleId}: what it did there`);
    for (const words of one.divergence.passing) assert.ok(verdicts.includes(`<pre>${escapeText(words)}</pre>`), `what the passing Runs did there: ${words}`);
    // And the Markdown report of the same Diagnosis says the same thing.
    assert.ok(diagnosisToMarkdown(diagnosis).includes(`  - where it differed: ${sentence}`), 'the Markdown says it too');
  }
  for (const caveat of diagnosis.caveats) {
    assert.ok(textOf(sectionOf(html, 'caveats')).includes(caveat), caveat);
    assert.ok(textOf(sectionOf(html, 'not-shown')).includes(caveat), `${caveat} is among what the page does not show`);
  }
  // Three Steps a Run: two reads asked together, a write, a final answer. Each
  // summary names every Action by tool and call, and hovers the Model's words.
  for (const run of runs) {
    const total = run.outcome === 'fail' ? '120' : '210';
    assert.ok(stepOf(html, runs, run, 1).includes('<summary title="Reading the rate table and the order.">Step 1 — read_file (call 1), read_file (call 2)</summary>'));
    assert.ok(stepOf(html, runs, run, 2).includes('<summary title="Writing total.txt.">Step 2 — write_file (call 1)</summary>'));
    assert.ok(stepOf(html, runs, run, 3).includes(`<summary title="The total is ${total}.">Step 3 — no Action</summary>`));
    // What the tools answered, as they answered it: the same two files in every Run.
    assert.ok(stepOf(html, runs, run, 1).includes(`<pre>${run.steps[0]?.actions[0]?.text}</pre>`));
  }
  assertWellFormed(html);
});

import { failureBound, rate } from '../stats/index.ts';
import type { Diagnosis } from '../diagnose/index.ts';
import { escapeText } from './escape.ts';
import { answerBlock, count, countBar, NO_RATE, outcome, rateFigure, statsTable } from './html-parts.ts';
import { fixed, probeAskedSaid, probeLimitText, reverifySaid, stageAtLeast } from './wording.ts';

/**
 * The stage table (contracts section 21): every experiment with its counts,
 * its rate beside its interval, and what it shows. A stage that did not run
 * keeps its row and says why, so the table never goes quiet about a stage.
 * The evidence a row points at — which verdicts moved, which answers
 * differed — follows the table.
 */

/** What each stage was asked, counted and found: one row per experiment, in stage order. */
export function stagesSection(diagnosis: Diagnosis): string {
  const rows = [
    stage0Row(diagnosis),
    stage1aRow(diagnosis),
    ...stage1bRows(diagnosis),
    stage2Row(diagnosis),
  ];
  const head = [
    '  <thead>',
    '  <tr>',
    '    <th scope="col">Stage</th>',
    '    <th scope="col">What ran</th>',
    '    <th scope="col">Counts</th>',
    '    <th scope="col">Rate, with its 95% Wilson interval</th>',
    '    <th scope="col">What it shows</th>',
    '  </tr>',
    '</thead>',
  ].join('\n');
  return [
    statsTable([head, `  <tbody>\n${rows.join('\n')}\n  </tbody>`], 'stages'),
    ...unstableRunsLine(diagnosis),
    ...probeEvidence(diagnosis),
  ].join('\n');
}

/** The columns of one experiment's row: plain text, except `rate`, which is markup of the page's own making. */
interface StageRow {
  readonly stage: string;
  readonly ran: string;
  readonly counts: string;
  readonly rate: string;
  readonly shows: string;
}

function stageRow(row: StageRow): string {
  return [
    '    <tr>',
    `      <th scope="row">${escapeText(row.stage)}</th>`,
    `      <td>${escapeText(row.ran)}</td>`,
    `      <td>${escapeText(row.counts)}</td>`,
    `      <td>${row.rate}</td>`,
    `      <td>${escapeText(row.shows)}</td>`,
    '    </tr>',
  ].join('\n');
}

/** A stage with no finding to show: it did not run, or it stopped before it finished. */
function stageAbsent(stage: string, reason: string): string {
  return `    <tr>
      <th scope="row">${escapeText(stage)}</th>
      <td colspan="4">${escapeText(reason)}</td>
    </tr>`;
}

const STOPPED_INSIDE = 'Began but did not complete; no finding is recorded.';
const RAN_UNRECORDED = 'Ran, but no finding is recorded for it.';

/** Why a stage did not run: the Diagnosis stopped, nothing needed it, or it was not asked for. */
function notRunReason(diagnosis: Diagnosis): string {
  const { completeness, stage0, request } = diagnosis;
  if (!completeness.complete) return `Not run: the Diagnosis stopped at stage ${completeness.reachedStage}.`;
  if (stage0.fails === 0) return 'Not run: no Run failed, so there was nothing to attribute.';
  return `Not run: not asked for (max-stage ${request.config.maxStage}).`;
}

/** A row for a stage that has no finding: absent, stopped inside, or (for a record that should not occur) run and unrecorded. */
function stageWithoutFinding(diagnosis: Diagnosis, stage: string, ran: boolean): string {
  if (!ran) return stageAbsent(stage, notRunReason(diagnosis));
  return stageAbsent(stage, diagnosis.completeness.complete ? RAN_UNRECORDED : STOPPED_INSIDE);
}

function stage0Row(diagnosis: Diagnosis): string {
  const { stage0 } = diagnosis;
  const n = stage0.passes + stage0.fails;
  if (n === 0) {
    return stageRow({
      stage: 'Stage 0 — Runs',
      ran: `${count(stage0.k, 'Run')} asked for`,
      counts: 'No valid Run completed',
      rate: NO_RATE,
      shows: 'Nothing was measured.',
    });
  }
  return stageRow({
    stage: 'Stage 0 — Runs',
    ran: `${count(stage0.k, 'Run')} asked for, each in a freshly prepared Environment`,
    counts: `${stage0.passes} of ${n} valid Runs passed; ${stage0.fails} failed; ${count(stage0.voids, 'Void', 'Voids')} replaced`,
    rate: rateFigure(stage0.rate, 'pass rate'),
    shows:
      `With 95% confidence (one-sided), the unseen failure rate is at most ${fixed(stage0.failureBound)} ` +
      `and the unseen pass rate is at most ${fixed(failureBound(stage0.passes, n))}.`,
  });
}

/** Stage 1a's count of re-checks, in the words every report uses for it (spec section H: five, from a fresh restore each). */
const RECHECKS = 'five re-checks';

function stage1aRow(diagnosis: Diagnosis): string {
  const stage = 'Stage 1a — Verifier replay';
  if (!stageAtLeast(diagnosis.completeness.reachedStage, '1a') || !stage1aFinished(diagnosis)) {
    return stageWithoutFinding(diagnosis, stage, stageAtLeast(diagnosis.completeness.reachedStage, '1a'));
  }
  const n = diagnosis.stage0.passes + diagnosis.stage0.fails;
  if (n === 0) return stageAbsent(stage, 'No valid Run whose final workspace could be restored.');
  const unstable = diagnosis.reverify.unstableRuns.length;
  // Never "every Run" or "stable" while a Run was not re-checked (review, finding 4).
  const rechecked = n - (diagnosis.reverify.notRechecked?.length ?? 0);
  return stageRow({
    stage,
    ran:
      rechecked === n
        ? `Each Run's final workspace restored and the Verifier run again: ${count(n, 'Run')}, ${RECHECKS} each from a fresh restore and a fresh draw seed`
        : rechecked === 0
          ? "No Run's final workspace could be restored from what the Verifier left behind, so the Verifier was re-checked on none"
          : `${rechecked} of ${n} Runs re-checked, each from a fresh restore and a fresh draw seed; ${count(n - rechecked, 'Run')} could not be restored`,
    counts: rechecked === 0 ? 'no re-check was made' : `${unstable} of ${n} verdicts did not reproduce`,
    rate: rateFigure(rechecked === 0 ? null : rate(unstable, n), 'unstable verdicts'),
    shows: reverifySaid(diagnosis.reverify, n).finding,
  });
}

/** Whether Stage 1a ran to the end: it did unless the Diagnosis stopped inside it. */
function stage1aFinished(diagnosis: Diagnosis): boolean {
  return diagnosis.completeness.complete || diagnosis.completeness.reachedStage !== '1a';
}

/** Which Runs' verdicts did not reproduce, with the verdict each was given. */
function unstableRunsLine(diagnosis: Diagnosis): string[] {
  if (!stage1aFinished(diagnosis) || !diagnosis.reverify.flakyVerifier) return [];
  const runs = diagnosis.reverify.unstableRuns.map((sampleId) => {
    const run = diagnosis.runs.find((entry) => entry.sampleId === sampleId);
    return `${escapeText(sampleId)} — original verdict ${run === undefined ? 'unknown' : outcome(run.outcome)}`;
  });
  return [`<p>Unstable Runs: ${runs.join('; ')}.</p>`];
}

function stage1bRows(diagnosis: Diagnosis): string[] {
  const stage = 'Stage 1b — Scripted replay';
  const replays = diagnosis.replays;
  if (replays === null) {
    return [stageWithoutFinding(diagnosis, stage, stageAtLeast(diagnosis.completeness.reachedStage, '1b'))];
  }
  const { count: repeats } = replays;
  return replays.entries.map((entry) => {
    // A Run whose Actions were not re-issued has no replay to count, and says why (contracts section 24.7).
    if (entry.replayed === false) {
      return stageRow({
        stage,
        ran: `Run ${entry.parentSampleId}: its recorded Actions were not re-issued`,
        counts: 'not replayed',
        rate: '—',
        shows: `${entry.reason ?? 'no reason is recorded'}; the replay route to Environment (direct) is untested for this Run.`,
      });
    }
    const { passes } = entry;
    let shows: string;
    if (passes === 0) {
      // No replay passed: the exact upper bound on the pass rate this many
      // replays could have missed (0 passes, one-sided).
      shows = `the Actions fail on their own; the replay pass rate is at most ${fixed(failureBound(0, repeats))} (95%, one-sided).`;
    } else if (passes === repeats) {
      shows = `the Run's Actions can succeed every time; the replay fail rate is at most ${fixed(failureBound(0, repeats))} (95%, one-sided).`;
    } else {
      shows = "the Run's Actions can succeed; the Environment decided its Outcome.";
    }
    return stageRow({
      stage,
      ran: `Run ${entry.parentSampleId}: its recorded Actions re-issued in order, ${repeats} times, on a fresh sandbox with a fresh draw seed; the Environment live, no Model`,
      counts: `${passes} of ${repeats} replays passed`,
      rate: rateFigure(rate(passes, repeats), 'replay pass rate'),
      shows,
    });
  });
}

/** The Probe's classes, in the order every report lists them. */
const PROBE_CLASSES = ['stable', 'cosmetic', 'semantic', 'intermittent', 'unprobed'] as const;

function stage2Row(diagnosis: Diagnosis): string {
  const stage = 'Stage 2 — Probe';
  const probe = diagnosis.probe;
  if (probe === null) {
    return stageWithoutFinding(diagnosis, stage, stageAtLeast(diagnosis.completeness.reachedStage, '2'));
  }
  const byClass = probe.byClass;
  const nothingToAsk = probe.keys === 0;
  const material = probe.material.length;
  return stageRow({
    stage,
    ran: nothingToAsk
      ? 'No opaque tool was asked in any Run or replay, so there was no question to put to the Environment again. Nothing was probed.'
      : probeAskedSaid(probe),
    counts: `${count(probe.keys, 'Request key')}: ${PROBE_CLASSES.map((name) => `${byClass[name]} ${name}`).join(', ')}; ${count(material, 'material key')} on failing paths`,
    rate: countBar(PROBE_CLASSES.map((name) => ({ count: byClass[name], className: name })), 'keys by class, in the order listed: a chart of counts, not a rate'),
    // The limit is over the live repetitions that ran, and is shown only when some did.
    shows:
      (probe.detectionLimit === null ? '' : `${probeLimitText(probe.detectionLimit)} `) +
      (material === 0 ? 'No material key sat on a failing path.' : 'Their pooled answers, the ones that differ, are shown below.') +
      (byClass.unprobed > 0 ? ` ${count(byClass.unprobed, 'key was', 'keys were')} not probed; an unprobed key is never reported as stable.` : ''),
  });
}

/** The Probe's evidence: each material key on a failing path with the pooled answers that differ, side by side. */
function probeEvidence(diagnosis: Diagnosis): string[] {
  const probe = diagnosis.probe;
  if (probe === null) return [];
  return probe.material.map((key) =>
    [
      '<details class="evidence">',
      `  <summary>${escapeText(`Material key on a failing path: ${key.tool} — ${key.classification}`)}</summary>`,
      `  <p class="legend">The pooled answers that differ, each distinct one once, recorded before live. Request key <code>${escapeText(key.requestKey)}</code>.</p>`,
      `  <div class="split">`,
      key.answers.map((answer) => answerBlock(answer, '    ')).join('\n'),
      '  </div>',
      '</details>',
    ].join('\n'),
  );
}

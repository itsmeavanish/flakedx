import { failureBound } from '../stats/index.ts';
import type { Diagnosis } from '../diagnose/types.ts';

/**
 * The Markdown report (contracts section 21): generated from the Diagnosis
 * JSON by a pure function, so it is tested without running anything. Every
 * piece of Model or tool text sits in a fenced block whose fence is longer
 * than any run of backticks inside the text.
 */

/** The procedure's stage order, for "is this stage at least that one". */
const STAGE_ORDER = ['0', '1a', '1b', '2'] as const;

/** Whether `reached` is at least `wanted` in the procedure's order. */
function stageAtLeast(
  reached: Diagnosis['completeness']['reachedStage'],
  wanted: '1a' | '1b' | '2',
): boolean {
  return STAGE_ORDER.indexOf(reached) >= STAGE_ORDER.indexOf(wanted);
}

/** Renders the whole Diagnosis as Markdown. */
export function diagnosisToMarkdown(diagnosis: Diagnosis): string {
  const { stage0, completeness } = diagnosis;
  const n = stage0.passes + stage0.fails;
  const lines: string[] = [];

  lines.push(`# FlakeDx Diagnosis ${diagnosis.diagnosisId}`, '');
  lines.push(...headline(diagnosis), '');
  lines.push(
    `- Task: ${diagnosis.task.id} — ${diagnosis.task.title} (hash \`${diagnosis.task.hash}\`)`,
    `- Asked for: k = ${diagnosis.request.config.k}, max-stage ${diagnosis.request.config.maxStage}, ` +
      `model: ${modelName(diagnosis)}`,
    completeness.complete
      ? `- Complete: reached stage ${completeness.reachedStage}`
      : `- Incomplete: stopped by ${completeness.reason ?? 'the unknown'} at stage ${completeness.reachedStage}`,
    '',
  );

  lines.push('## Stage 0 — Runs', '');
  lines.push('| measure | value |', '| --- | --- |');
  lines.push(`| k asked | ${stage0.k} |`);
  lines.push(`| valid Runs | ${n} |`);
  lines.push(`| passes | ${stage0.passes} |`);
  lines.push(`| fails | ${stage0.fails} |`);
  lines.push(`| Voids (replaced) | ${stage0.voids} |`);
  lines.push(`| pass rate | ${rateText(stage0.rate?.proportion, stage0.rate)} |`);
  lines.push('');
  if (n > 0) {
    // The exact upper bound on the unseen Outcome's rate, in both directions.
    lines.push(
      `With 95% confidence (one-sided), the unseen failure rate is at most ` +
        `${fixed(stage0.failureBound)} and the unseen pass rate is at most ` +
        `${fixed(failureBound(stage0.passes, n))}.`,
      '',
    );
    const limit = diagnosis.detectionLimit;
    if (limit !== null) {
      lines.push(
        `Detection limit over ${limit.trials} trials: a misbehaviour rate of ${fixed(limit.at50)} ` +
          `would still be missed half the time, ${fixed(limit.at95)} in 19 of 20 diagnoses.`,
        '',
      );
    }
  }

  lines.push(...stage1a(diagnosis, n), '');
  lines.push(...stage1b(diagnosis), '');
  lines.push(...stage2(diagnosis), '');

  lines.push('## Cost', '');
  lines.push(
    `- requests: ${diagnosis.cost.requests}`,
    `- tokens: ${diagnosis.cost.tokens}`,
    `- duration: ${(diagnosis.cost.durationMs / 1000).toFixed(1)} s across all Samples`,
    '',
  );

  lines.push('## Caveats', '');
  for (const caveat of diagnosis.caveats) lines.push(`- ${caveat}`);
  lines.push('');

  if (diagnosis.runs.length > 0) {
    lines.push('## Runs', '');
    for (const run of diagnosis.runs) {
      lines.push(`### Run ${run.sampleId} — ${run.outcome}`, '');
      for (const step of run.steps) {
        lines.push(`Step ${step.step}${step.isError ? ' (an Observation erred)' : ''}`);
        step.actions.forEach((action, index) => {
          lines.push(`- action ${index + 1}: ${action.name} (call ${action.occurrence}), args:`);
          lines.push(fence(JSON.stringify(action.args, null, 2), 'json'));
        });
        step.observations.forEach((observation, index) => {
          lines.push(`- observation ${index + 1}:`);
          lines.push(fence(observation, 'text'));
        });
      }
      lines.push('');
    }
  }

  return `${lines.join('\n')}\n`;
}

function headline(diagnosis: Diagnosis): string[] {
  const { stage0 } = diagnosis;
  const n = stage0.passes + stage0.fails;
  if (n === 0) return ['No valid Run completed.'];
  if (stage0.fails === 0) {
    return [
      `Not flaky: 0 of ${n} Runs failed. The unseen failure rate is at most ${fixed(stage0.failureBound)} (95%, one-sided).`,
    ];
  }
  const flakyVerifierLine =
    stageAtLeast(diagnosis.completeness.reachedStage, '1a') && diagnosis.reverify.flakyVerifier
      ? ` The Verifier is flaky: ${diagnosis.reverify.unstableRuns.length} of ${n} verdicts did not reproduce.`
      : '';
  if (stage0.fails === n) {
    // Whichever stage this Diagnosis has not run yet is the one that could
    // still prove the failures systematic.
    const next = STAGE_ORDER[STAGE_ORDER.indexOf(diagnosis.completeness.reachedStage) + 1];
    return [`All ${n} Runs failed. Not yet called systematic: stages ${next} and above can prove otherwise.${flakyVerifierLine}`];
  }
  return [`Flaky: ${stage0.fails} of ${n} Runs failed.${flakyVerifierLine}`];
}

/** The Stage 1a section, when the Diagnosis reached Stage 1a. */
function stage1a(diagnosis: Diagnosis, n: number): string[] {
  if (!stageAtLeast(diagnosis.completeness.reachedStage, '1a')) return [];
  const lines = ['## Stage 1a — Verifier replay', ''];
  if (!diagnosis.completeness.complete && diagnosis.completeness.reachedStage === '1a') {
    // The Diagnosis stopped inside this stage: no finding. (When it stopped
    // inside a later stage, this one finished and its finding stands.)
    lines.push('Stage 1a began but did not complete; no finding is recorded.', '');
    return lines;
  }
  lines.push(
    "Every Run's final workspace was restored and the Verifier ran five more times, " +
      'each from a fresh restore and a fresh seed.',
    '',
  );
  if (diagnosis.reverify.flakyVerifier) {
    const unstable = diagnosis.reverify.unstableRuns.length;
    lines.push(`The Verifier is flaky: ${unstable} of ${n} Runs' verdicts did not reproduce over five re-checks each.`, '');
    lines.push('Unstable Runs:');
    for (const sampleId of diagnosis.reverify.unstableRuns) {
      const run = diagnosis.runs.find((entry) => entry.sampleId === sampleId);
      lines.push(run === undefined ? `- ${sampleId}` : `- ${sampleId} — original verdict ${run.outcome}`);
    }
    lines.push('');
    return lines;
  }
  lines.push(
    "The Verifier is stable: every Run's verdict reproduced over five re-checks from a fresh restore.",
    '',
    'No Run is verifier-unstable.',
    '',
  );
  return lines;
}

/** The Stage 1b section, when the Diagnosis reached Stage 1b. */
function stage1b(diagnosis: Diagnosis): string[] {
  if (!stageAtLeast(diagnosis.completeness.reachedStage, '1b')) return [];
  const lines = ['## Stage 1b — Scripted replay', ''];
  if ((!diagnosis.completeness.complete && diagnosis.completeness.reachedStage === '1b') || diagnosis.replays === null) {
    // The stage itself stopped before finishing: no finding. (When a LATER
    // stage stopped the Diagnosis, this one finished and its finding stands.)
    lines.push('Stage 1b began but did not complete; no finding is recorded.', '');
    return lines;
  }
  const { count, entries } = diagnosis.replays;
  lines.push(
    "Each failing Run's recorded Actions were re-issued in order on a fresh sandbox with a fresh draw seed, " +
      `${count} times, with the Environment live and no Model involved.`,
    '',
  );
  for (const entry of entries) {
    if (entry.anyPass) {
      lines.push(
        `- Run ${entry.parentSampleId}: ${entry.passes} of ${count} replays passed — the Run's Actions ` +
          'can succeed; the Environment decided its Outcome.',
      );
    } else {
      // No replay passed: the exact upper bound on the pass rate this count of
      // replays could have missed (0 passes in `count`, one-sided, exact).
      lines.push(
        `- Run ${entry.parentSampleId}: ${entry.passes} of ${count} replays passed — the Actions fail on ` +
          `their own; the replay pass rate is at most ${fixed(failureBound(0, count))} (95%, one-sided).`,
      );
    }
  }
  lines.push('');
  return lines;
}

/** The Stage 2 section, when the Diagnosis reached Stage 2. */
function stage2(diagnosis: Diagnosis): string[] {
  if (!stageAtLeast(diagnosis.completeness.reachedStage, '2')) return [];
  const lines = ['## Stage 2 — Probe', ''];
  if (diagnosis.probe === null) {
    lines.push(
      !diagnosis.completeness.complete && diagnosis.completeness.reachedStage === '2'
        ? 'Stage 2 began but did not complete; no finding is recorded.'
        : 'Stage 2 ran, but no finding is recorded for it.',
      '',
    );
    return lines;
  }
  const probe = diagnosis.probe;
  lines.push(
    'Every recorded question to an opaque tool was asked of the Environment again — the pre-state ' +
      'restored, the tool executed live, a fresh restore and a fresh draw seed each time — and the ' +
      'answers were pooled with every answer the Tapes already held.',
    '',
  );
  const byClass = probe.byClass;
  lines.push(
    `Of ${probe.keys} Request key(s): ${byClass.stable} stable, ${byClass.cosmetic} cosmetic, ` +
      `${byClass.semantic} semantic, ${byClass.intermittent} intermittent, ${byClass.unprobed} unprobed.`,
    '',
  );
  if (probe.material.length > 0) {
    lines.push(`Material key(s) on failing paths: ${probe.material.length}.`, '');
    for (const key of probe.material) {
      lines.push(
        `- \`${key.tool}\` — ${key.classification}. The pooled answers that differ:`,
      );
      for (const answer of key.answers) {
        lines.push(
          `  - a ${answer.origin} answer${answer.isError ? ', an error' : ''} ` +
            `(state ${answer.stateDigest.slice(0, 8)}):`,
        );
        lines.push(fence(answer.text, 'text'));
      }
      lines.push('');
    }
  } else {
    lines.push('No material key sat on a failing path.', '');
  }
  const limit = probe.detectionLimit;
  lines.push(
    `Detection limit over ${limit.trials} live repetitions per failing-path key: a misbehaviour rate of ` +
      `${fixed(limit.at50)} would still be missed half the time, ${fixed(limit.at95)} in 19 of 20 diagnoses.`,
    '',
  );
  if (byClass.unprobed > 0) {
    lines.push(
      `${byClass.unprobed} key(s) were not probed; an unprobed key is never reported as stable.`,
      '',
    );
  }
  return lines;
}

function modelName(diagnosis: Diagnosis): string {
  const { provider, model } = diagnosis.request.config;
  if (provider === null) return 'the Task policy Model';
  return model === null ? `${provider} (preset default)` : `${provider}/${model}`;
}

function rateText(proportion: number | undefined, interval: { lower: number; upper: number } | null): string {
  if (proportion === undefined || interval === null) return '— (no valid Run)';
  return `${fixed(proportion)} (95% Wilson interval ${fixed(interval.lower)} to ${fixed(interval.upper)})`;
}

function fixed(value: number | null): string {
  return value === null ? '—' : value.toFixed(4);
}

/** A fenced block whose fence cannot occur inside the text it guards. */
function fence(text: string, language: string): string {
  let longest = 0;
  let run = 0;
  for (const char of text) {
    if (char === '`') {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  const marker = '`'.repeat(Math.max(3, longest + 1));
  return `${marker}${language}\n${text}\n${marker}`;
}

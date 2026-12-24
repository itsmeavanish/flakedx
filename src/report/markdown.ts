import { failureBound } from '../stats/index.ts';
import type { Diagnosis } from '../diagnose/types.ts';

/**
 * The Markdown report (contracts section 21): generated from the Diagnosis
 * JSON by a pure function, so it is tested without running anything. Every
 * piece of Model or tool text sits in a fenced block whose fence is longer
 * than any run of backticks inside the text.
 */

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
    diagnosis.completeness.reachedStage === '1a' && diagnosis.reverify.flakyVerifier
      ? ` The Verifier is flaky: ${diagnosis.reverify.unstableRuns.length} of ${n} verdicts did not reproduce.`
      : '';
  if (stage0.fails === n) {
    // Whichever stage this Diagnosis has not run yet is the one that could
    // still prove the failures systematic.
    const next = diagnosis.completeness.reachedStage === '1a' ? '1b' : '1a';
    return [`All ${n} Runs failed. Not yet called systematic: stages ${next} and above can prove otherwise.${flakyVerifierLine}`];
  }
  return [`Flaky: ${stage0.fails} of ${n} Runs failed.${flakyVerifierLine}`];
}

/** The Stage 1a section, when the Diagnosis reached Stage 1a. */
function stage1a(diagnosis: Diagnosis, n: number): string[] {
  if (diagnosis.completeness.reachedStage !== '1a') return [];
  const lines = ['## Stage 1a — Verifier replay', ''];
  if (!diagnosis.completeness.complete) {
    // The stage was reached but the Diagnosis stopped inside it: no finding.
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

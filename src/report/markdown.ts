import { failureBound } from '../stats/index.ts';
// Types only: diagnose renders nothing itself, and writes the report this
// produces, so report must not depend on it at run time.
import type {
  AnswerView,
  Diagnosis,
  DiagnosisDecidingStep,
  Divergence,
  NextActionView,
  StepSeparation,
} from '../diagnose/index.ts';
import {
  agreementText,
  attributionText,
  detectionLimitText,
  fixed,
  hasModelVerdict,
  headlineText,
  modelName,
  named,
  probeLimitText,
  rateText,
  stageAtLeast,
  stepsWithActions,
  trialsInWords,
} from './wording.ts';

/**
 * The Markdown report (contracts section 21): generated from the Diagnosis
 * JSON by a pure function, so it is tested without running anything. Every
 * piece of Model or tool text sits in a fenced block whose fence is longer
 * than any run of backticks inside the text. What it says about the Diagnosis
 * is `wording.ts`'s, shared with the HTML report.
 */

/** Renders the whole Diagnosis as Markdown. */
export function diagnosisToMarkdown(diagnosis: Diagnosis): string {
  const { stage0, completeness } = diagnosis;
  const n = stage0.passes + stage0.fails;
  const lines: string[] = [];

  lines.push(`# FlakeDx Diagnosis ${diagnosis.diagnosisId}`, '');
  lines.push(headlineText(diagnosis), '');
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
    // The Diagnosis's Detection limit is Stage 0's own only while no Model
    // verdict carries one; then it belongs beside that verdict, below.
    if (diagnosis.detectionLimit !== null && !hasModelVerdict(diagnosis)) {
      lines.push(detectionLimitText(diagnosis.detectionLimit, ''), '');
    }
  }

  addSection(lines, stage1a(diagnosis, n));
  addSection(lines, stage1b(diagnosis));
  addSection(lines, stage2(diagnosis));
  addSection(lines, verdicts(diagnosis));
  addSection(lines, decidingSteps(diagnosis));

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

/** Appends a section's lines and the blank line that ends it; a section with nothing to say adds nothing. */
function addSection(lines: string[], section: readonly string[]): void {
  if (section.length > 0) lines.push(...section, '');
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
  // With no Request key the stage had nothing to ask: it restored nothing and
  // executed nothing, so the section says that instead of describing an
  // experiment that did not happen, and prints no limit over live repetitions
  // that never ran.
  const nothingToAsk = probe.keys === 0;
  lines.push(
    nothingToAsk
      ? 'No opaque tool was asked in any Run or replay, so there was no question to put to the ' +
          'Environment again. Nothing was probed.'
      : 'Every recorded question to an opaque tool was asked of the Environment again — the pre-state ' +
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
  if (!nothingToAsk) {
    lines.push(probeLimitText(probe.detectionLimit), '');
  }
  if (byClass.unprobed > 0) {
    lines.push(
      `${byClass.unprobed} key(s) were not probed; an unprobed key is never reported as stable.`,
      '',
    );
  }
  return lines;
}

// ---- the procedure's decision -----------------------------------------------

/**
 * Each verdict beside its basis; a Model verdict beside its Detection limit
 * and its caveats too (spec section J: "What every Model verdict carries").
 */
function verdicts(diagnosis: Diagnosis): string[] {
  const attribution = diagnosis.attribution;
  if (attribution === null || attribution.perRun.length === 0) return [];
  const lines = ['## Verdicts', '', `Attribution: ${attributionText(diagnosis)}.`, ''];
  if (hasModelVerdict(diagnosis)) {
    lines.push('A Model verdict names what varies; it does not assign blame.', '');
  }
  for (const one of attribution.perRun) {
    lines.push(`- Run ${one.sampleId} — ${one.verdict ?? 'no verdict'}`);
    for (const basis of one.basis) lines.push(`  - basis: ${basis}`);
    if (one.detectionLimit !== null) {
      lines.push(`  - ${detectionLimitText(one.detectionLimit, trialsInWords(one.trials))}`);
    }
    for (const caveat of one.caveats) lines.push(`  - caveat: ${caveat}`);
    // What the Model did differently: the one thing an Environment verdict has
    // that this one lacks (ticket 26). Absent in Diagnoses recorded before it.
    if (one.verdict === 'model' && one.divergence != null) lines.push(...divergenceLines(one.divergence));
  }
  return lines;
}

/**
 * Where a Model verdict's Run first differs from every passing Run. The Run's
 * own words and the passing Runs' tool calls are both the Model's text, so
 * they sit in one fence; the sentences around it are the report's own.
 */
function divergenceLines(divergence: Divergence): string[] {
  const many = `${divergence.comparedWith} passing Run${divergence.comparedWith === 1 ? '' : 's'}`;
  const step = divergence.step ?? 0;
  const lead =
    divergence.kind === 'none'
      ? divergence.comparedWith === 0
        ? 'nowhere. There was no passing Run to compare with.'
        : `nowhere. No Step separates this Run from every passing Run (${many} compared).`
      : divergence.kind === 'step-limit'
        ? `after Step ${step - 1} this Run reached its Step limit and stopped, where every passing Run went on (${many}).`
        : divergence.kind === 'action'
          ? `at Step ${step} this Run took a different Action from every passing Run that reached it (${many}).`
          : divergence.kind === 'malformed'
            ? `at Step ${step} this Run made ${divergence.run}, where every passing Run that reached it went on (${many}).`
            : `at Step ${step} this Run ${divergence.run}, where every passing Run that reached it did otherwise (${many}).`;
  const lines = [`  - where it differed: ${lead}`];
  if (divergence.kind === 'none') return lines;
  const label = 'passing Runs: ';
  const own = divergence.text === null ? divergence.run : `${divergence.run} — "${divergence.text}"`;
  const shown = [
    ...(divergence.kind === 'step-limit' ? [] : [`this Run:     ${own}`]),
    ...divergence.passing.map((words, index) => `${index === 0 ? label : ' '.repeat(label.length)}${words}`),
  ];
  lines.push(fence(shown.join('\n'), 'text'));
  lines.push(
    'Read from the Tapes: the earliest Step at which the Run differs from every passing Run that reached it. ' +
      'A difference, not a demonstrated cause.',
    '',
  );
  return lines;
}

/** The Deciding steps of every failing Run that has a verdict, and whether the Runs agree (spec section J). */
function decidingSteps(diagnosis: Diagnosis): string[] {
  if (diagnosis.decidingSteps.length === 0) return [];
  const lines = ['## Deciding steps', ''];
  for (const entry of diagnosis.decidingSteps) lines.push(...decidingStepLines(entry));
  return [...lines, '', agreementText(diagnosis)];
}

function decidingStepLines(entry: DiagnosisDecidingStep): string[] {
  const evidence = entry.evidence;
  switch (evidence.kind) {
    case 'verifier':
      return [
        `- Run ${entry.sampleId} — verifier: no Step. The workspace was not the difference; the Verifier was: ` +
          `its verdict did not reproduce (${evidence.repeats.join(', ')}).`,
      ];
    case 'none':
      // A replay passed but no Step separates (the replay route of Environment
      // (direct)), or a Model verdict, which names none in this tier.
      return evidence.route === 'replay'
        ? [`- Run ${entry.sampleId} — replay: no Step. ${evidence.note}`]
        : [`- Run ${entry.sampleId} — none. ${evidence.note}`];
    case 'replay':
      return [
        `- Run ${entry.sampleId} — replay: ${namedSteps(entry, evidence.steps)}. ` +
          'The Step differs from the Run in every passing replay and in no failing replay ' +
          `(${evidence.passingReplays} passing, ${evidence.failingReplays} failing).`,
        ...separationLines(evidence.steps),
      ];
    case 'separating-set':
      return [
        `- Run ${entry.sampleId} — separating set: ${namedSteps(entry, evidence.steps)}. ` +
          'No single Step differs from the Run in every passing replay and in no failing replay ' +
          `(${evidence.passingReplays} passing, ${evidence.failingReplays} failing).`,
        ...separationLines(evidence.steps),
      ];
    case 'steered':
      // Each half is named as the split it is. The verdict's basis says both
      // sit here; a reader looking for either should find it by name, not by
      // guessing which lines are the answers and which the next Actions.
      return [
        `- Run ${entry.sampleId} — steered: Step ${evidence.step} — ${evidence.tool} (call ${evidence.occurrence}). ` +
          'An Answer split and a Reaction split both sit here.',
        ...answerLines("Answer split — the failing Run's answer", [evidence.failingAnswer]),
        ...evidence.answerSplit.flatMap((one) =>
          answerLines(`Answer split — a passing Run's answer to the same Request key (${one.sampleId})`, [one.answer]),
        ),
        `  Reaction split — what the failing Run did next:${nextActionText(evidence.failingNextAction)}`,
        ...evidence.passingNextActions.map(
          (one) => `  Reaction split — what passing Run ${one.sampleId} did next:${nextActionText(one.nextAction)}`,
        ),
      ];
  }
}

/** The Steps an entry names, each with its own Actions: "Step 1 — build_report (call 1); Step 2 — write_file (call 1)". */
function namedSteps(entry: DiagnosisDecidingStep, steps: readonly StepSeparation[]): string {
  return stepsWithActions(
    entry,
    steps.map((one) => ({ step: one.step, count: one.run.length })),
  )
    .map(({ step, actions }) => `Step ${step} — ${named(actions)}`)
    .join('; ');
}

/** A separating Step's evidence: the failing Run's answer(s), then one replay's that differ. */
function separationLines(steps: readonly StepSeparation[]): string[] {
  return steps.flatMap((one) => [
    ...answerLines("The failing Run's answer", one.run),
    ...one.replays.slice(0, 1).flatMap((replay) =>
      answerLines(`A ${replay.outcome === 'pass' ? 'passing' : 'failing'} replay's answer (${replay.sampleId})`, replay.answers),
    ),
  ]);
}

/** One side's answers, each in its own fence, under a heading. */
function answerLines(heading: string, answers: readonly AnswerView[]): string[] {
  return answers.flatMap((answer) => [`  ${heading}:`, fence(answer.text, 'text')]);
}

/** An Action a Model took next: its tool and fenced arguments, or that the Run ended. */
function nextActionText(next: NextActionView | null): string {
  if (next === null) return ' nothing — the Run ended.';
  return ` \`${next.tool}\`, args:\n${fence(JSON.stringify(next.args, null, 2), 'json')}`;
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

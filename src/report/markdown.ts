import { failureBound } from '../stats/index.ts';
// Types only: diagnose renders nothing itself, and writes the report this
// produces, so report must not depend on it at run time.
import type {
  AnswerView,
  Diagnosis,
  DiagnosisDecidingStep,
  Divergence,
  NextActionView,
  NoNextAction,
  StepSeparation,
} from '../diagnose/index.ts';
import {
  DIVERGENCE_NOTE,
  agreementText,
  attributionText,
  costText,
  detectionLimitText,
  divergenceOwn,
  divergenceSaid,
  fixed,
  hasModelVerdict,
  headlineText,
  incompleteBecause,
  modelName,
  named,
  noNextActionText,
  probeAskedSaid,
  probeLimitText,
  rateText,
  reverifySaid,
  stageAtLeast,
  stepsWithActions,
  trialsInWords,
  verifierStepSaid,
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
      : `- Incomplete: ${incompleteBecause(completeness.reason)} at stage ${completeness.reachedStage}`,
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

  lines.push(...costLines(diagnosis));

  lines.push('## Caveats', '');
  for (const caveat of diagnosis.caveats) lines.push(`- ${caveat}`);
  lines.push('');

  if (diagnosis.runs.length > 0) {
    lines.push('## Runs', '');
    for (const run of diagnosis.runs) {
      // How a Run was cut short is said in its heading: at its Step limit, or —
      // an external Agent — by the Agent's own exception (contracts section
      // 24.4). So are the calls nothing was recorded of (contracts section 24.9).
      const stopped =
        run.stopped === 'step-limit'
          ? ', stopped at its Step limit'
          : run.stopped === 'agent-crashed'
            ? ', stopped by its own exception'
            : '';
      const undeclared = run.undeclaredCalls ?? 0;
      const notRecorded =
        undeclared === 0 ? '' : `, ${undeclared} tool call${undeclared === 1 ? '' : 's'} to undeclared tools, not recorded`;
      lines.push(`### Run ${run.sampleId} — ${run.outcome}${stopped}${notRecorded}`, '');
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

/** The Cost section: what was spent, and the duration with exactly what it counts (`costText`). */
function costLines(diagnosis: Diagnosis): string[] {
  const cost = costText(diagnosis);
  return [
    '## Cost',
    '',
    `- requests: ${cost.requests}`,
    `- tokens: ${cost.tokens}`,
    `- duration: ${cost.duration}`,
    ...cost.uncounted.map((sentence) => `- not in that duration: ${sentence}`),
    '',
  ];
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
  // What was re-checked and what it showed, in words that never say "every
  // Run" or "stable" while a Run was not re-checked.
  const notRechecked = diagnosis.reverify.notRechecked?.length ?? 0;
  const said = reverifySaid(diagnosis.reverify, n);
  lines.push(said.whatRan, '');
  if (diagnosis.reverify.flakyVerifier) {
    lines.push(said.finding, '');
    lines.push('Unstable Runs:');
    for (const sampleId of diagnosis.reverify.unstableRuns) {
      const run = diagnosis.runs.find((entry) => entry.sampleId === sampleId);
      lines.push(run === undefined ? `- ${sampleId}` : `- ${sampleId} — original verdict ${run.outcome}`);
    }
    lines.push('');
    return lines;
  }
  lines.push(said.finding, '');
  // Only a stage that re-checked every Run can say no Run is unstable.
  if (notRechecked === 0) lines.push('No Run is verifier-unstable.', '');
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
    // A Run whose Actions were not re-issued has no replay to count, and says why (contracts section 24.7).
    if (entry.replayed === false) {
      lines.push(
        `- Run ${entry.parentSampleId}: not replayed — ${entry.reason ?? 'no reason is recorded'}; the replay route to ` +
          'Environment (direct) is untested for this Run.',
      );
    } else if (entry.anyPass) {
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
  // experiment that did not happen. Otherwise the opening sentence is written
  // from the counts: every key was asked again, or some, with the rest named.
  const nothingToAsk = probe.keys === 0;
  lines.push(
    nothingToAsk
      ? 'No opaque tool was asked in any Run or replay, so there was no question to put to the ' +
          'Environment again. Nothing was probed.'
      : `${probeAskedSaid(probe)}.`,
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
  // The limit is over the live repetitions that ran, and is printed only when some did.
  if (probe.detectionLimit !== null) {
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
 * and its caveats too (spec section J: "What every Model verdict carries"),
 * and an Environment (indirect) verdict beside the one caveat it carries,
 * that its steered Step is observed on the Tape and not tested.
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
 * they sit in one fence; the sentences around it are the report's own, said
 * by `wording.ts` so that the HTML report says the same.
 */
function divergenceLines(divergence: Divergence): string[] {
  const { before, step, after } = divergenceSaid(divergence);
  const lines = [`  - where it differed: ${before}${step}${after}`];
  if (divergence.kind === 'none') return lines;
  const label = 'passing Runs: ';
  const shown = [
    ...(divergence.kind === 'step-limit' ? [] : [`this Run:     ${divergenceOwn(divergence)}`]),
    ...divergence.passing.map((words, index) => `${index === 0 ? label : ' '.repeat(label.length)}${words}`),
  ];
  lines.push(fence(shown.join('\n'), 'text'));
  lines.push(DIVERGENCE_NOTE, '');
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
        `- Run ${entry.sampleId} — ${verifierStepSaid(evidence.repeats)} Re-checks, in order: ${evidence.repeats.join(', ') || 'none'}.`,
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
        `  Reaction split — what the failing Run did next:${nextActionText(evidence.failingNextAction, evidence.failingNoNextAction)}`,
        ...evidence.passingNextActions.map(
          (one) => `  Reaction split — what passing Run ${one.sampleId} did next:${nextActionText(one.nextAction, one.noNextAction)}`,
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

/** What a Run did next: its tool and fenced arguments, or — with no Action — what it did instead. */
function nextActionText(next: NextActionView | null, instead: NoNextAction | undefined): string {
  if (next === null) return ` ${noNextActionText(instead)}.`;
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

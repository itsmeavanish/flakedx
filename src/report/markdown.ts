import { failureBound } from '../stats/index.ts';
// Types only: diagnose renders nothing itself, and writes the report this
// produces, so report must not depend on it at run time.
import type {
  AnswerView,
  DecidingAction,
  Diagnosis,
  DiagnosisAttribution,
  DiagnosisDecidingStep,
  Divergence,
  NextActionView,
  StepSeparation,
} from '../diagnose/index.ts';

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

function headline(diagnosis: Diagnosis): string[] {
  const { stage0 } = diagnosis;
  const n = stage0.passes + stage0.fails;
  if (n === 0) return ['No valid Run completed.'];
  if (stage0.fails === 0) {
    return [
      `Not flaky: 0 of ${n} Runs failed. The unseen failure rate is at most ${fixed(stage0.failureBound)} (95%, one-sided).`,
    ];
  }
  const f = stage0.fails;
  const attribution = diagnosis.attribution;
  const flakyVerifierLine =
    stageAtLeast(diagnosis.completeness.reachedStage, '1a') && diagnosis.reverify.flakyVerifier
      ? ` The Verifier is flaky: ${diagnosis.reverify.unstableRuns.length} of ${n} verdicts did not reproduce.`
      : '';
  if (f === n) {
    // Every Run failed. The Attribution says whether that is a systematic
    // failure or a flaky one every draw of Stage 0 happened to lose.
    const value = attribution?.value ?? 'undetermined';
    if (value === 'systematic') {
      return [
        `All ${n} Runs failed. Systematic: no failing Run has an Environment verdict, and the unseen pass rate ` +
          `is at most ${fixed(failureBound(stage0.passes, n))} (95%, one-sided).${flakyVerifierLine}`,
      ];
    }
    const decided = environmentVerdicts(attribution);
    const reading =
      value === 'undetermined'
        ? `All ${n} Runs failed. Not yet called systematic.`
        : `All ${n} Runs failed, but the failure is not systematic: ${decided} of ${f} failing Runs ` +
          'have an Environment verdict.';
    return [`${reading}${flakyVerifierLine} Attribution: ${attributionText(diagnosis)}.`];
  }
  return [
    `Flaky: ${f} of ${n} Runs failed.${flakyVerifierLine} Attribution: ${attributionText(diagnosis)}.`,
  ];
}

function environmentVerdicts(attribution: DiagnosisAttribution | null): number {
  if (attribution === null) return 0;
  return attribution.counts['environment-direct'] + attribution.counts['environment-indirect'];
}

/** The Attribution in words: its value, and how the failing Runs divide. */
function attributionText(diagnosis: Diagnosis): string {
  const f = diagnosis.stage0.fails;
  const failing = `of ${f} failing Run${f === 1 ? '' : 's'}`;
  const attribution = diagnosis.attribution;
  if (attribution === null) return `undetermined — ${f === 1 ? '1 failing Run has' : `all ${f} failing Runs have`} no verdict`;
  const { value, counts, perRun } = attribution;
  switch (value) {
    case 'not-flaky':
      return 'not-flaky';
    case 'environment-direct':
      return `Environment (direct) — ${counts['environment-direct']} ${failing}`;
    case 'environment-indirect':
      return `Environment (indirect) — ${counts['environment-indirect']} ${failing}`;
    case 'model':
      return (
        `Model — ${counts.model} ${failing}; ` +
        'nothing in the Environment was shown to differ between passing and failing'
      );
    case 'mixed':
      return (
        `mixed — ${counts['environment-direct']} Environment (direct), ` +
        `${counts['environment-indirect']} Environment (indirect), ${counts.model} Model`
      );
    case 'systematic':
      return 'systematic';
    case 'undetermined': {
      const undecided = perRun.filter((one) => one.verdict === null);
      const settled = perRun.filter((one) => one.verdict !== null);
      const decided = settled.map((one) => `${one.sampleId} is ${one.verdict}`).join('; ');
      return (
        `undetermined — ${undecided.length} ${failing} ${undecided.length === 1 ? 'has' : 'have'} no verdict` +
        ` (${undecided.map((one) => one.sampleId).join(', ')})` +
        (settled.length > 0 ? `; ${decided}` : '')
      );
    }
  }
}

function hasModelVerdict(diagnosis: Diagnosis): boolean {
  return diagnosis.attribution?.perRun.some((one) => one.verdict === 'model') === true;
}

/**
 * The Cost section. The duration line says exactly what it counts: the whole,
 * and the same time stage by stage with how many Samples of each. It is in
 * whole milliseconds, as the Diagnosis holds it, so the parts add up to the
 * whole on the page. While any Sample ran that is not in it, the line does
 * not say "all Samples", and each thing left out is said in words beneath it.
 */
function costLines(diagnosis: Diagnosis): string[] {
  const { cost } = diagnosis;
  const parts = cost.durationByStage.map(
    (one) => `stage ${one.stage}'s ${stageSamples(one, diagnosis)} (${milliseconds(one.durationMs)})`,
  );
  const scope = cost.uncounted.length === 0 ? 'across all Samples' : 'across the Samples that are recorded';
  return [
    '## Cost',
    '',
    `- requests: ${cost.requests}`,
    `- tokens: ${cost.tokens}`,
    `- duration: ${milliseconds(cost.durationMs)} ${scope}${parts.length > 0 ? `: ${parts.join(', ')}` : ''}`,
    ...cost.uncounted.map((sentence) => `- not in that duration: ${sentence}`),
    '',
  ];
}

/** A stage's Samples by their number and kind: "10 Runs", "1 Run and 1 Void", "50 Verifier re-checks", "12 Scripted replays", "20 live probes". */
function stageSamples(one: Diagnosis['cost']['durationByStage'][number], diagnosis: Diagnosis): string {
  const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;
  switch (one.stage) {
    case '0': {
      // Stage 0's Samples are its valid Runs and its Voids, a budget Void included.
      const runs = diagnosis.stage0.passes + diagnosis.stage0.fails;
      const voids = one.samples - runs;
      return voids === 0 ? plural(runs, 'Run') : runs === 0 ? plural(voids, 'Void') : `${plural(runs, 'Run')} and ${plural(voids, 'Void')}`;
    }
    case '1a':
      return plural(one.samples, 'Verifier re-check');
    case '1b':
      return plural(one.samples, 'Scripted replay');
    case '2':
      return plural(one.samples, 'live probe');
  }
}

/** A duration in whole milliseconds, as the Diagnosis holds it: no rounding, so the parts of the cost line add up to its whole. */
function milliseconds(durationMs: number): string {
  return `${durationMs} ms`;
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
    const limit = probe.detectionLimit;
    lines.push(
      `Detection limit over ${limit.trials} live repetitions per failing-path key: a misbehaviour rate of ` +
        `${fixed(limit.at50)} would still be missed half the time, ${fixed(limit.at95)} in 19 of 20 diagnoses.`,
      '',
    );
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
      const trials = one.trials;
      const madeOf =
        trials === null
          ? ''
          : ` (${trials.replays} replays, ${trials.liveProbes} live probes, ` +
            `${trials.recordedAnswers} recorded answers at the Request keys on this Run's path)`;
      lines.push(`  - ${detectionLimitText(one.detectionLimit, madeOf)}`);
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

/** The Detection limit over a number of trials, as one sentence. */
function detectionLimitText(
  limit: { readonly trials: number; readonly at50: number; readonly at95: number },
  trialsInWords: string,
): string {
  return (
    `Detection limit over ${limit.trials} trials${trialsInWords}: a misbehaviour rate of ${fixed(limit.at50)} ` +
    `would still be missed half the time, ${fixed(limit.at95)} in 19 of 20 diagnoses.`
  );
}

/** The Deciding steps of every failing Run that has a verdict, and whether the Runs agree (spec section J). */
function decidingSteps(diagnosis: Diagnosis): string[] {
  if (diagnosis.decidingSteps.length === 0) return [];
  const lines = ['## Deciding steps', ''];
  for (const entry of diagnosis.decidingSteps) lines.push(...decidingStepLines(entry));
  return [...lines, ...agreementLines(diagnosis)];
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
        `- Run ${entry.sampleId} — replay: ${namedSteps(entry, evidence.steps.map((one) => [one.step, one.run.length] as const))}. ` +
          'The Step differs from the Run in every passing replay and in no failing replay ' +
          `(${evidence.passingReplays} passing, ${evidence.failingReplays} failing).`,
        ...separationLines(evidence.steps),
      ];
    case 'separating-set':
      return [
        `- Run ${entry.sampleId} — separating set: ${namedSteps(entry, evidence.steps.map((one) => [one.step, one.run.length] as const))}. ` +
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
function namedSteps(
  entry: DiagnosisDecidingStep,
  steps: readonly (readonly [number, number])[],
): string {
  let cursor = 0;
  return steps
    .map(([step, count]) => {
      const actions = entry.actions.slice(cursor, cursor + count);
      cursor += count;
      return `Step ${step} — ${named(actions)}`;
    })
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

function named(actions: readonly DecidingAction[]): string {
  return actions.map((action) => `${action.tool} (call ${action.occurrence})`).join(', ');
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

/**
 * Whether the failing Runs agree on their Deciding steps. A local twin of the
 * diagnose module's `decidingStepsSummary`: this module's dependency on
 * `diagnose` is type-only (ticket 07), and `diagnose` imports this one to
 * write the report. To be lifted when a third needs it.
 */
function agreementLines(diagnosis: Diagnosis): string[] {
  const failing = diagnosis.runs.filter((run) => run.outcome === 'fail').map((run) => run.sampleId);
  const decided = failing.filter((sampleId) => diagnosis.decidingSteps.some((entry) => entry.sampleId === sampleId));
  const perRun = decided.map((sampleId) => ({
    sampleId,
    actions: diagnosis.decidingSteps.find((entry) => entry.sampleId === sampleId && entry.actions.length > 0)?.actions ?? [],
  }));
  const withSteps = perRun.filter((one) => one.actions.length > 0);
  const pending = failing.filter((sampleId) => !decided.includes(sampleId));
  const pendingText =
    pending.length === 0 ? '' : ` (${pending.map((sampleId) => `Run ${sampleId}`).join(', ')} has no verdict yet.)`;
  const agree = perRun.every((one) => sameActions(one.actions, perRun[0]?.actions ?? []));
  if (agree) {
    return [
      '',
      withSteps.length > 0
        ? `The failing Runs agree on the Deciding step: ${named(withSteps[0]!.actions)}.${pendingText}`
        : `The failing Runs agree: none has a Deciding step.${pendingText}`,
    ];
  }
  return [
    '',
    'The failing Runs disagree on the Deciding step: ' +
      perRun.map((one) => `Run ${one.sampleId} names ${one.actions.length > 0 ? named(one.actions) : 'none'}`).join('; ') +
      '.',
  ];
}

function sameActions(a: readonly DecidingAction[], b: readonly DecidingAction[]): boolean {
  return (
    a.length === b.length &&
    a.every((action, index) => {
      const other = b[index];
      return other !== undefined && other.tool === action.tool && other.occurrence === action.occurrence;
    })
  );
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

// End to end: the two steering fixtures, each through the real `runDiagnose`.
//   same-step-steering : the lookup and the write are requested in ONE Model decision.
//   step-limit-steering: the failing Run is cut off by the Step limit right after the lookup.
// Neither Model ever sees the registry's answer before the Action the procedure calls its
// "reaction"; in the second it never takes an Action after the answer at all.
import type { Diagnosis } from '../../../src/diagnose/index.ts';
import { decisionOf, diagnose, grep, plain, show } from './e2e.ts';

function firstFailing(diagnosis: Diagnosis) {
  const failing = diagnosis.runs.find((one) => one.outcome === 'fail');
  const steered = diagnosis.decidingSteps.find((one) => one.sampleId === failing?.sampleId && one.evidence.kind === 'steered');
  if (failing === undefined || steered === undefined || steered.evidence.kind !== 'steered') return null;
  const evidence = steered.evidence;
  return {
    run: `${failing.sampleId} (${failing.stopped}): ${failing.steps.map((one) => (one.actions.length > 0 ? `[${one.actions.map((a) => a.name).join(', ')}]` : one.isError ? 'MALFORMED' : 'reply')).join(' > ')}`,
    'what the Model requested at the steered Step, in one decision': failing.steps[0]?.actions.map((one) => `${one.name}(${JSON.stringify(one.args)})`),
    answerTheRunGot: evidence.failingAnswer.text,
    aPassingAnswer: evidence.answerSplit[0]?.answer.text,
    whatTheReportCallsTheReaction: evidence.failingNextAction,
    whatPassingRunsDidNext: [...new Set(evidence.passingNextActions.map((one) => JSON.stringify(one.nextAction)))],
  };
}

for (const name of ['same-step-steering', 'step-limit-steering']) {
  const { diagnosis, markdown, html } = await diagnose(name, { seed: 1, k: 10 });
  const failing = diagnosis.runs.filter((one) => one.outcome === 'fail');
  show(`${name}: the Diagnosis`, {
    stage0: `${diagnosis.stage0.passes} passed, ${diagnosis.stage0.fails} failed; Verifier unstable on ${diagnosis.reverify.unstableRuns.length} Runs; replays passed ${JSON.stringify(diagnosis.replays?.entries.map((one) => one.passes))}`,
    headline: grep(markdown, /^Not flaky|^Flaky|^All \d+ Runs/)[0],
    verdicts: diagnosis.attribution?.perRun.map((one) => one.verdict),
    'every failing Run stopped': [...new Set(failing.map((one) => one.stopped))],
    'every failing Run looked like': [...new Set(failing.map((one) => one.steps.map((s) => (s.actions.length > 0 ? s.actions.map((a) => a.name).join('+') : s.isError ? 'MALFORMED' : 'reply')).join(' > ')))],
  });
  show(`${name}: the first failing Run's Deciding step`, firstFailing(diagnosis));
  show(`${name}: Markdown, that Run's lines`, grep(markdown, new RegExp(`^(- Run ${failing[0]?.sampleId} — steered|  Reaction split — what the failing Run)`)));
  const words = plain(html);
  const at = words.indexOf(`Run ${failing[0]?.sampleId} — steered`);
  show(`${name}: HTML, that Run's Deciding step (tags stripped)`, words.slice(at, at + 330));
  show(`${name}: HTML, that Run's heading in its timeline`, grep(html, new RegExp(`<h3>Run \\d+ — ${failing[0]?.sampleId}`)).map((line) => plain(line))[0]);
}

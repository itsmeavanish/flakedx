// End to end, the Detection limit and the Probe's sentence:
//   F. stable-tool-model: what a Model verdict's `trials` counts when the path holds one key.
//   G. skipped-tests  : a key only passing paths asked, with no other key probed.
import fs from 'node:fs';
import path from 'node:path';
import { detectionLimit } from '../../../src/stats/index.ts';
import { diagnose, grep, plain, show } from './e2e.ts';

// ---- F --------------------------------------------------------------------------------------
{
  const ran = await diagnose('stable-tool-model', { seed: 1, k: 10, keep: true });
  const { diagnosis, markdown, html } = ran;
  const model = diagnosis.attribution?.perRun.find((one) => one.verdict === 'model');
  if (model === undefined || model.trials === null) throw new Error('no Model verdict on this draw; try another seed');
  const probe = JSON.parse(fs.readFileSync(path.join(ran.dir!, 'experiments', 'probe.json'), 'utf8')) as {
    requestKey: string;
    tool: string;
    onFailingPaths: boolean;
    recorded: { sampleId: string; step: number | null }[];
    live: unknown[];
    classification: string;
  }[];
  const runIds = new Set(diagnosis.runs.map((one) => one.sampleId));
  const replayIds = new Set(diagnosis.tapes.filter((one) => !runIds.has(one)));
  const failingRun = diagnosis.runs.find((one) => one.sampleId === model.sampleId)!;
  const key = probe.find((one) => one.onFailingPaths)!;
  const origin = (sampleId: string): string =>
    sampleId === failingRun.sampleId ? 'the failing Run itself' : replayIds.has(sampleId) ? 'a Scripted replay' : 'a passing Run';
  const counts: Record<string, number> = {};
  for (const answer of key.recorded) counts[origin(answer.sampleId)] = (counts[origin(answer.sampleId)] ?? 0) + 1;
  const executions = key.recorded.length + key.live.length;
  show('F stable-tool-model: the verdict under study', {
    Run: `${model.sampleId} (${model.verdict})`,
    'trials as recorded': model.trials,
    'Detection limit as reported': model.detectionLimit,
    'the one key on its path': `${key.tool}, ${key.classification}, on failing paths: ${key.onFailingPaths}`,
    'its recorded answers come from': counts,
    'its live answers': key.live.length,
    'distinct executions that observed the key': `${key.recorded.length} recorded + ${key.live.length} live = ${executions}`,
    'trials the report counts': `${model.trials.replays} replays + ${model.trials.liveProbes} live + ${model.trials.recordedAnswers} recorded = ${model.trials.replays + model.trials.liveProbes + model.trials.recordedAnswers}`,
    'the limit over the executions there actually were': detectionLimit(executions),
  });
  show('F: Markdown, the sentence beside that verdict', grep(markdown, /Detection limit over/));
  const words = plain(html);
  const at = words.indexOf(`Run ${model.sampleId}'s Model verdict`);
  show('F: HTML, the Detection limit table row (tags stripped)', words.slice(at, at + 300));
  fs.rmSync(ran.dir!, { recursive: true, force: true });
}

// ---- G --------------------------------------------------------------------------------------
{
  const { diagnosis, markdown, html } = await diagnose('skipped-tests', { seed: 1, k: 10, probeOtherKeys: 0 });
  show('G skipped-tests (asked to probe no key off the failing paths)', {
    'probe.keys': diagnosis.probe?.keys,
    byClass: diagnosis.probe?.byClass,
    'key on failing paths?': 'no: every failing Run skipped run_tests',
  });
  show('G: Markdown, Stage 2 section', markdown.slice(markdown.indexOf('## Stage 2'), markdown.indexOf('## Verdicts')));
  const words = plain(html);
  const at = words.indexOf('Stage 2 — Probe');
  show('G: HTML, the Stage 2 row (tags stripped)', words.slice(at, at + 620));
}

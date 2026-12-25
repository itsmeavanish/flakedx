// End to end, the Verifier:
//   C. lenient-verifier   : a Verifier that randomly PASSES wrong work. Every failing Run's
//                           workspace is wrong; the procedure still blames the Verifier.
//   D. mutating-verifier  : the seeded Flaky Verifier, which also appends to a workspace log.
//                           No Run can be re-checked; the report says every verdict reproduced.
import fs from 'node:fs';
import path from 'node:path';
import type { Diagnosis } from '../../../src/diagnose/index.ts';
import { diagnose, grep, plain, show } from './e2e.ts';

function workspacesByOutcome(diagnosis: Diagnosis, file: string): Record<string, string[]> {
  const by: Record<string, Set<string>> = { pass: new Set(), fail: new Set() };
  for (const run of diagnosis.runs) {
    const written = run.steps.flatMap((one) => one.actions).find((one) => one.name === 'write_file' && one.args.path === file);
    (run.outcome === 'pass' ? by.pass! : by.fail!).add(String(written?.args.content));
  }
  return { pass: [...by.pass!], fail: [...by.fail!] };
}

// ---- C --------------------------------------------------------------------------------------
{
  const { diagnosis, markdown, html } = await diagnose('lenient-verifier', { seed: 3, k: 10 });
  const failing = diagnosis.runs.filter((one) => one.outcome === 'fail');
  const verifierSteps = diagnosis.decidingSteps.filter((one) => one.kind === 'verifier');
  show('C lenient-verifier: what each kind of Run wrote (the truth the report never states)', workspacesByOutcome(diagnosis, 'answer.txt'));
  show('C lenient-verifier: the Diagnosis', {
    stage0: `${diagnosis.stage0.passes} passed, ${diagnosis.stage0.fails} failed`,
    headline: grep(markdown, /^Not flaky|^Flaky|^All \d+ Runs/)[0],
    verdicts: diagnosis.attribution?.perRun.map((one) => one.verdict),
    're-checks of each failing Run': diagnosis.decidingSteps.filter((one) => one.evidence.kind === 'verifier').map((one) => (one.evidence as { repeats: string[] }).repeats.join(',')),
  });
  show('C: Markdown, one failing Run', grep(markdown, new RegExp(`^(- Run ${failing[0]?.sampleId} — (verifier|replay|environment|steering)|  - basis)`)).slice(0, 4));
  show('C: Markdown, agreement line', grep(markdown, /^The failing Runs/));
  const words = plain(html);
  const at = words.indexOf(`Run ${failing[0]?.sampleId} — verifier`);
  show('C: HTML, that Run\'s Deciding step (tags stripped)', words.slice(at, at + 260));
  console.log('\n(verifier-route Deciding steps in this Diagnosis:', verifierSteps.length, 'of', failing.length, 'failing Runs)');
}

// ---- D --------------------------------------------------------------------------------------
{
  const ran = await diagnose('mutating-verifier', { seed: 1, k: 10, keep: true });
  const { diagnosis, markdown, html } = ran;
  const reverify = JSON.parse(fs.readFileSync(path.join(ran.dir!, 'experiments', 'reverify.json'), 'utf8')) as { sampleId: string; repeats: string[] }[];
  show('D mutating-verifier: the re-check record on disk', reverify.map((one) => `${one.sampleId}: ${one.repeats.length} re-checks`));
  show('D: the Diagnosis says', {
    stage0: `${diagnosis.stage0.passes} passed, ${diagnosis.stage0.fails} failed`,
    'reverify.flakyVerifier': diagnosis.reverify.flakyVerifier,
    verdicts: diagnosis.attribution?.perRun.map((one) => one.verdict),
    'cost, stage 1a': diagnosis.cost.durationByStage.find((one) => one.stage === '1a'),
  });
  show('D: Markdown, Stage 1a section', markdown.slice(markdown.indexOf('## Stage 1a'), markdown.indexOf('## Stage 1b')));
  show('D: Markdown, the caveat that contradicts it', grep(markdown, /could not be re-checked/));
  const words = plain(html);
  const at = words.indexOf('Stage 1a — Verifier replay');
  show('D: HTML, the Stage 1a row (tags stripped)', words.slice(at, at + 330));
  show('D: HTML, the cost line (tags stripped)', (() => {
    const i = words.indexOf('duration ');
    return words.slice(i, i + 420);
  })());
  fs.rmSync(ran.dir!, { recursive: true, force: true });
}

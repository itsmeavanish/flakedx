// End-to-end runner for the review's demonstrations: the real `runDiagnose` over a fixture
// Task under tasks/, with its Policy Model (no provider, no network, no key), a seeded rng and
// virtual time. Prints what the Diagnosis and its two reports say.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng, createVirtualTime, type Services } from '../../../src/core/index.ts';
import { runDiagnose, type Diagnosis, type DiagnoseOptions } from '../../../src/diagnose/index.ts';
import { diagnosisToHtml, diagnosisToMarkdown } from '../../../src/report/index.ts';

export const TASKS = fileURLToPath(new URL('./tasks/', import.meta.url));

export function taskDir(name: string): string {
  return path.join(TASKS, name);
}

/** Real time through the injected services: the clock advances as the sleeper really waits. */
export function services(seed: number): Services {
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

export interface Ask {
  readonly seed?: number;
  readonly k?: number;
  readonly maxStage?: DiagnoseOptions['maxStage'];
  readonly scriptedReplays?: number;
  readonly probeFailingReps?: number;
  readonly probeOtherReps?: number;
  readonly probeOtherKeys?: number;
  readonly maxRequests?: number | null;
  /** Keep the Diagnosis directory and return its path in `dir`. */
  readonly keep?: boolean;
}

export interface Ran {
  readonly diagnosis: Diagnosis;
  readonly markdown: string;
  readonly html: string;
  readonly dir: string | null;
}

/** Runs one Diagnosis of a fixture Task to the stage asked for; the directory is removed unless `keep`. */
export async function diagnose(name: string, ask: Ask = {}): Promise<Ran> {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-review-'));
  try {
    const outcome = await runDiagnose({
      taskDir: taskDir(name),
      services: services(ask.seed ?? 1),
      outDir: out,
      k: ask.k ?? 10,
      maxStage: ask.maxStage,
      scriptedReplays: ask.scriptedReplays,
      probeFailingReps: ask.probeFailingReps,
      probeOtherReps: ask.probeOtherReps,
      probeOtherKeys: ask.probeOtherKeys,
      maxRequests: ask.maxRequests,
    });
    if (ask.keep === true) {
      return { diagnosis: outcome.diagnosis, markdown: diagnosisToMarkdown(outcome.diagnosis), html: diagnosisToHtml(outcome.diagnosis), dir: outcome.diagnosisDir };
    }
    fs.rmSync(out, { recursive: true, force: true });
    return { diagnosis: outcome.diagnosis, markdown: diagnosisToMarkdown(outcome.diagnosis), html: diagnosisToHtml(outcome.diagnosis), dir: null };
  } catch (error) {
    fs.rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

/** The lines of a report that match `pattern`. */
export function grep(text: string, pattern: RegExp): string[] {
  return text.split('\n').filter((line) => pattern.test(line));
}

/** Markup stripped, whitespace collapsed: the HTML's words. */
export function plain(html: string): string {
  return html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** What each Run did, in order: outcome, how it stopped, and its Steps' Actions. */
export function runsOf(diagnosis: Diagnosis): string {
  return diagnosis.runs
    .map((run) => {
      const steps = run.steps.map((one) => (one.actions.length > 0 ? one.actions.map((a) => a.name).join('+') : one.isError ? 'MALFORMED' : 'reply'));
      return `${run.sampleId} ${run.outcome} (${run.stopped}): ${steps.join(' > ')}`;
    })
    .join('\n');
}

/** The verdicts and Deciding steps, compactly. */
export function decisionOf(diagnosis: Diagnosis): string {
  const attribution = diagnosis.attribution;
  if (attribution === null) return 'attribution: null';
  const verdicts = attribution.perRun.map((one) => `  ${one.sampleId}: ${one.verdict ?? 'no verdict'}`).join('\n');
  const steps = diagnosis.decidingSteps
    .map((one) => {
      const evidence = one.evidence;
      const detail =
        evidence.kind === 'verifier'
          ? `repeats ${evidence.repeats.join(',')}`
          : evidence.kind === 'steered'
            ? `Step ${evidence.step} ${evidence.tool}; failing next ${JSON.stringify(evidence.failingNextAction)}; passing next ${evidence.passingNextActions.map((one) => JSON.stringify(one.nextAction)).join(' / ')}`
            : evidence.kind === 'none'
              ? `${evidence.route}: ${evidence.note}`
              : `${evidence.kind}: Steps ${evidence.steps.map((s) => s.step).join(',')} (${evidence.passingReplays} passing, ${evidence.failingReplays} failing replays)`;
      return `  ${one.sampleId} [${one.kind}] ${detail}`;
    })
    .join('\n');
  return `attribution: ${attribution.value} ${JSON.stringify(attribution.counts)}\n${verdicts}\ndeciding steps:\n${steps}`;
}

export function show(label: string, value: unknown): void {
  console.log(`\n=== ${label}`);
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

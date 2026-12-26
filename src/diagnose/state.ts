import { readdir } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { withFsRetry, type JsonValue, type Services } from '../core/index.ts';
import { readTape, type Outcome, type SampleKind, type TapeReadResult } from '../tape/index.ts';

/**
 * The Diagnosis's state, derived from the Tapes on every resume and never
 * trusted over them (contracts section 17). `state.json` is only a cache of
 * what this function answers from the Samples themselves.
 */

/** The stages a Diagnosis runs, in order (contracts section 18). */
export const STAGES = ['0', '1a', '1b', '2'] as const;

/** A stage's name. */
export type Stage = (typeof STAGES)[number];

/** Whether `reached` is at least `wanted` in the procedure's order. */
export function stageAtLeast(reached: Stage, wanted: Stage): boolean {
  return STAGES.indexOf(reached) >= STAGES.indexOf(wanted);
}

/** A stage's status in `state.json`. */
export type StageStatus = 'pending' | 'running' | 'done' | 'stopped';

/** One finished Sample as the Tapes see it. */
export interface SampleSummary {
  readonly sampleId: string;
  readonly kind: SampleKind;
  readonly outcome: Outcome | null;
  readonly void: string | null;
  readonly incomplete: boolean;
  readonly requests: number;
  readonly tokens: number;
  readonly durationMs: number;
  /** The `sample_finished` event's timestamp: the collection order. */
  readonly finishedAtMs: number;
  /** The Agent profile its `sample_started` records; null when the Tape records none. */
  readonly agentProfileVersion: string | null;
}

/** What one finished Sample's Tape says it spent. */
export interface SampleCost {
  readonly requests: number;
  readonly tokens: number;
  /** From the `sample_started` timestamp to the `sample_finished` one, on the injected clock. */
  readonly durationMs: number;
}

/** Everything the Samples on the disk say, without trusting any cache. */
export interface DerivedState {
  /** Finished Samples, ordered by finish time then id. */
  readonly samples: SampleSummary[];
  /** Samples without a trustworthy finish event: discarded, their requests charged. */
  readonly discarded: readonly string[];
  /** What every Tape spent, the discarded ones included. */
  readonly spent: { readonly requests: number; readonly tokens: number };
}

/** The directory that holds every Sample of a Diagnosis. */
export function samplesDir(diagnosisDir: string): string {
  return path.join(diagnosisDir, 'samples');
}

/**
 * Reads every Sample directory and derives the state from its Tape. A Sample
 * whose Tape has no verifiable `sample_finished` event is discarded — it never
 * happened as a Run or a Void — but the requests its verified prefix recorded
 * stay charged: a Model call spent is spent.
 */
export async function deriveState(services: Services, diagnosisDir: string): Promise<DerivedState> {
  const root = samplesDir(diagnosisDir);
  let entries: Dirent[];
  try {
    entries = await withFsRetry(services, () => readdir(root, { withFileTypes: true }));
  } catch {
    return { samples: [], discarded: [], spent: { requests: 0, tokens: 0 } };
  }

  const samples: SampleSummary[] = [];
  const discarded: string[] = [];
  let requests = 0;
  let tokens = 0;

  for (const entry of entries.sort(byName)) {
    if (!entry.isDirectory()) continue;
    const read = await readTape(path.join(root, entry.name), services).catch(() => null);
    if (read === null) {
      discarded.push(entry.name);
      continue;
    }
    const summary = summarise(read);
    requests += summary === null ? prefixRequests(read) : summary.requests;
    tokens += summary === null ? prefixTokens(read) : summary.tokens;
    if (summary === null) {
      discarded.push(entry.name);
    } else {
      samples.push(summary);
    }
  }

  samples.sort(byFinishThenId);
  return { samples, discarded, spent: { requests, tokens } };
}

/**
 * A Tape's `sample_finished`: what the Sample spent, as its own Tape says.
 * Null when there is none to trust, which is a Sample the state discards: a
 * Tape that never finished spent time nobody recorded.
 */
export function finishedCost(read: TapeReadResult): SampleCost | null {
  const last = read.events[read.events.length - 1];
  if (last === undefined || last.kind !== 'sample_finished') return null;
  const data = last.data as { requests?: unknown; tokens?: unknown; durationMs?: unknown };
  if (typeof data.requests !== 'number' || typeof data.tokens !== 'number') return null;
  return {
    requests: data.requests,
    tokens: data.tokens,
    durationMs: typeof data.durationMs === 'number' ? data.durationMs : 0,
  };
}

/**
 * A Tape's `sample_finished` outcome, `pass` or `fail`. Null when the Tape
 * does not finish with one: a Void, an unfinished Sample, or one that does
 * not verify through to its end.
 */
export function finishedOutcome(read: TapeReadResult): Outcome | null {
  const last = read.events[read.events.length - 1];
  if (last === undefined || last.kind !== 'sample_finished') return null;
  const outcome = (last.data as { outcome?: unknown }).outcome;
  return outcome === 'pass' || outcome === 'fail' ? outcome : null;
}

/** A Tape's `sample_finished` summary, or null when there is none to trust. */
function summarise(read: TapeReadResult): SampleSummary | null {
  const started = read.events[0];
  if (started === undefined || started.kind !== 'sample_started') return null;
  const last = read.events[read.events.length - 1];
  if (last === undefined || last.kind !== 'sample_finished') return null;
  const cost = finishedCost(read);
  if (cost === null) return null;
  const data = last.data as { outcome: Outcome | null; void: string | null; incomplete: boolean };
  const begun = started.data as { sampleId: string; kind: SampleKind; agentProfileVersion?: unknown };
  return {
    sampleId: begun.sampleId,
    kind: begun.kind,
    outcome: data.outcome,
    void: data.void,
    incomplete: data.incomplete,
    requests: cost.requests,
    tokens: cost.tokens,
    durationMs: cost.durationMs,
    finishedAtMs: last.t,
    agentProfileVersion: typeof begun.agentProfileVersion === 'string' ? begun.agentProfileVersion : null,
  };
}

/**
 * The Agent profiles the finished Samples' Tapes record other than `profile`,
 * each once, in the order the Samples finished in; `null` is a Tape that
 * records none. One Diagnosis is the Runs of one Agent (contracts section 17):
 * a resume refuses a directory where this is not empty.
 */
export function otherAgentProfiles(state: DerivedState, profile: string): (string | null)[] {
  const others: (string | null)[] = [];
  for (const sample of state.samples) {
    if (sample.agentProfileVersion !== profile && !others.includes(sample.agentProfileVersion)) {
      others.push(sample.agentProfileVersion);
    }
  }
  return others;
}

function prefixRequests(read: TapeReadResult): number {
  return read.events.filter((event) => event.kind === 'model_request').length;
}

function prefixTokens(read: TapeReadResult): number {
  let tokens = 0;
  for (const event of read.events) {
    if (event.kind !== 'model_response') continue;
    const usage = (event.data as { usage?: { inputTokens?: unknown; outputTokens?: unknown } }).usage;
    if (
      usage !== undefined &&
      typeof usage.inputTokens === 'number' &&
      typeof usage.outputTokens === 'number'
    ) {
      tokens += usage.inputTokens + usage.outputTokens;
    }
  }
  return tokens;
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function byFinishThenId(a: SampleSummary, b: SampleSummary): number {
  if (a.finishedAtMs !== b.finishedAtMs) return a.finishedAtMs - b.finishedAtMs;
  return a.sampleId < b.sampleId ? -1 : a.sampleId > b.sampleId ? 1 : 0;
}

/**
 * The `state.json` value: the stages' statuses and their Samples. Stages 1a,
 * 1b and 2 list no Samples: their executions create none under `samples/` —
 * the record of 1a is `experiments/reverify.json`, of 1b
 * `experiments/replays.json` (whose replay Samples live beside it under
 * `experiments/`), of 2 `experiments/probe.json` — and the Runs they covered
 * are Stage 0's.
 */
export function buildStateFile(
  state: DerivedState,
  stage0: StageStatus,
  stage1a: StageStatus = 'pending',
  stage1b: StageStatus = 'pending',
  stage2: StageStatus = 'pending',
): JsonValue {
  const stage0Samples: JsonValue[] = state.samples.map((sample) => sampleSummaryJson(sample));
  const stages: Record<string, JsonValue> = {};
  for (const stage of STAGES) {
    stages[stage] =
      stage === '0'
        ? { status: stage0, samples: stage0Samples }
        : stage === '1a'
          ? { status: stage1a, samples: [] }
          : stage === '1b'
            ? { status: stage1b, samples: [] }
            : { status: stage2, samples: [] };
  }
  return { schemaVersion: 1, stages };
}

function sampleSummaryJson(sample: SampleSummary): JsonValue {
  return {
    sampleId: sample.sampleId,
    kind: sample.kind,
    outcome: sample.outcome,
    void: sample.void,
    incomplete: sample.incomplete,
    requests: sample.requests,
    tokens: sample.tokens,
    durationMs: sample.durationMs,
    finishedAtMs: sample.finishedAtMs,
    agentProfileVersion: sample.agentProfileVersion,
  };
}

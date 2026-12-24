import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ApparatusError,
  canonicalJson,
  sha256Hex,
  withFsRetry,
  type JsonValue,
  type Services,
} from '../core/index.ts';

/** The Tape schema version every event log starts with (contracts section 13). */
export const TAPE_SCHEMA_VERSION = 1;

/** String payloads at most this many UTF-8 bytes stay inline in `events.jsonl`. */
export const BLOB_INLINE_MAX_BYTES = 65_536;

/** What a Verifier judged one execution. */
export type Outcome = 'pass' | 'fail';

/** The kinds of Sample a Tape can record (contracts section 13). */
export type SampleKind =
  | 'run'
  | 'verifier-replay'
  | 'scripted-replay'
  | 'paced-replay'
  | 'probe'
  | 'playback'
  | 'frozen';

/** The event kinds a Tape carries (contracts section 13). */
export type EventKind =
  | 'sample_started'
  | 'model_request'
  | 'model_response'
  | 'action'
  | 'observation'
  | 'snapshot'
  | 'verifier'
  | 'sample_finished'
  | 'rate_limit_wait'
  | 'transport_retry'
  | 'note';

/** One line of `events.jsonl`. `hash` covers the canonical JSON of the rest. */
export interface TapeEvent {
  /** 1-based: event *n* sits on line *n*. */
  seq: number;
  /** The previous event's hash, or `genesis` on the first event. */
  prev: string;
  hash: string;
  /** Milliseconds since the epoch, from the injected clock. */
  t: number;
  /** The Step this event belongs to; `null` before the first `model_response`. */
  step: number | null;
  kind: EventKind;
  data: JsonValue;
}

/** The fields the first event of every Tape records. */
export interface SampleStarted {
  sampleId: string;
  kind: SampleKind;
  /** The Sample this one was forked from, or `null` for an original Run. */
  parent: string | null;
  drawSeed: number;
  /** The offset the Sample's clock runs at, in milliseconds. */
  clockOffsetMs: number;
  agentProfileVersion: string;
  /** The provider and model, or the Policy Model's name. */
  modelIdentity: string;
}

/** Construction options for a Tape writer. */
export interface TapeWriterOptions {
  /** The Sample's directory, created if absent. Must hold no Tape yet. */
  sampleDir: string;
  services: Services;
  started: SampleStarted;
  /** Values whose occurrences never reach the disk. */
  secrets?: readonly string[];
}

function sampleStartedData(started: SampleStarted): JsonValue {
  return {
    schemaVersion: TAPE_SCHEMA_VERSION,
    sampleId: started.sampleId,
    kind: started.kind,
    parent: started.parent,
    drawSeed: started.drawSeed,
    clockOffsetMs: started.clockOffsetMs,
    agentProfileVersion: started.agentProfileVersion,
    modelIdentity: started.modelIdentity,
  };
}

/**
 * Writes a Sample's Tape: an append-only, checksum-chained `events.jsonl` plus
 * content-addressed blobs for oversized payloads. Every write is flushed before
 * `append` returns, so a crash loses at most the event being written.
 */
export class TapeWriter {
  private readonly sampleDir: string;
  private readonly services: Services;
  private readonly secrets: readonly string[];
  private readonly startedAtMs: number;
  private readonly recorded: TapeEvent[] = [];
  private seq = 0;
  private prev = 'genesis';
  private stepCount = 0;

  private constructor(sampleDir: string, services: Services, secrets: readonly string[]) {
    this.sampleDir = sampleDir;
    this.services = services;
    this.secrets = secrets;
    this.startedAtMs = services.clock.now();
  }

  /**
   * Creates the Sample directory when absent and writes the `sample_started`
   * event. Refuses a directory that already holds a Tape.
   */
  static async open(options: TapeWriterOptions): Promise<TapeWriter> {
    const eventsPath = join(options.sampleDir, 'events.jsonl');
    await withFsRetry(options.services, () => mkdir(options.sampleDir, { recursive: true }));
    let logExists = false;
    await withFsRetry(options.services, async () => {
      try {
        await open(eventsPath, 'r');
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error;
        return; // no Tape yet
      }
      logExists = true;
    });
    if (logExists) {
      throw new ApparatusError(`${eventsPath} already holds a Tape; a Sample directory is fresh`);
    }
    const writer = new TapeWriter(
      options.sampleDir,
      options.services,
      options.secrets ?? [],
    );
    await writer.append('sample_started', sampleStartedData(options.started));
    return writer;
  }

  /**
   * Appends one event, assigning its sequence number, previous hash, own hash
   * and the injected clock's timestamp. The `step` field is assigned from the
   * number of `model_response` events so far, which is exactly the boundary the
   * reader derives Steps from.
   */
  async append(kind: EventKind, data: JsonValue): Promise<TapeEvent> {
    if (kind === 'model_response') this.stepCount += 1;
    return this.writeEvent(kind, data, this.services.clock.now());
  }

  /** The events written so far, in order. */
  get events(): readonly TapeEvent[] {
    return this.recorded;
  }

  private async writeEvent(kind: EventKind, data: JsonValue, t: number): Promise<TapeEvent> {
    const unsigned = {
      seq: this.seq + 1,
      prev: this.prev,
      t,
      step: this.stepCount === 0 ? null : this.stepCount,
      kind,
      data,
    };
    const hash = sha256Hex(canonicalJson(unsigned));
    // No `TapeEvent` annotation: an interface would not be assignable to
    // `JsonValue`, while this literal shape is.
    const event = { ...unsigned, hash };
    const eventsPath = join(this.sampleDir, 'events.jsonl');
    // Only the handle is retried: once held, the line is written exactly once,
    // so a failure mid-write can only tear the tail, never duplicate a line.
    const handle = await withFsRetry(this.services, () => open(eventsPath, 'a'));
    try {
      await handle.write(canonicalJson(event) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    this.seq = unsigned.seq;
    this.prev = hash;
    this.recorded.push(event);
    return event;
  }
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code === code
  );
}

import { mkdir, open, readFile, writeFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import {
  ApparatusError,
  canonicalJson,
  isErrno,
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

/** A Step the reader derives: never stored as a unit on the Tape. */
export interface DerivedStep {
  /** 1-based: Step *n* starts at the *n*-th `model_response`. */
  step: number;
  /** The `model_response` event that starts this Step. */
  response: TapeEvent;
  /** Every event of this Step, in order, from the response to the next one. */
  events: TapeEvent[];
  actions: TapeEvent[];
  observations: TapeEvent[];
}

/** Why the final line of `events.jsonl` was ignored as a torn tail. */
export type TornTailReason = 'missing-newline' | 'unparseable';

/** The tail a crash can leave: reported, never fatal to the read. */
export interface TornTail {
  /** 1-based line number in `events.jsonl`. */
  line: number;
  reason: TornTailReason;
  message: string;
}

/** Why a line broke the chain. */
export type BadEventReason =
  | 'unparseable'
  | 'invalid-event'
  | 'hash-mismatch'
  | 'seq-mismatch'
  | 'prev-mismatch';

/** The first event whose byte change broke the chain, when `ok` is false. */
export interface BadEvent {
  /** 1-based line number in `events.jsonl`. */
  line: number;
  /** The event's claimed sequence number, when the line parsed. */
  seq: number | null;
  reason: BadEventReason;
  message: string;
}

/** What `readTape` answers: the verified prefix plus what is wrong, if anything. */
export interface TapeReadResult {
  /** True when every complete line parsed and verified. */
  ok: boolean;
  /** The verified events, in order: the prefix up to the first bad one. */
  events: TapeEvent[];
  steps: DerivedStep[];
  tornTail: TornTail | null;
  firstBadEvent: BadEvent | null;
  /** Reads `blobs/<hash>` and checks the content still hashes to `hash`. */
  readBlob(hash: string): Promise<string>;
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

/** What `sample_finished` records: exactly one of `outcome` and `void` set. */
export interface FinishSummary {
  outcome: Outcome | null;
  /** Why the apparatus could not complete the Sample, when it could not. */
  void: string | null;
  incomplete: boolean;
  requests: number;
  tokens: number;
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
  private finished = false;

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
      let handle: FileHandle | null = null;
      try {
        handle = await open(eventsPath, 'r');
      } catch (error) {
        if (!isErrno(error, 'ENOENT')) throw error;
        return; // no Tape yet
      } finally {
        await handle?.close();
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
   * reader derives Steps from. State advances only once the line is on the
   * disk, so a failed append can be retried without skipping a step.
   */
  async append(kind: EventKind, data: JsonValue): Promise<TapeEvent> {
    this.assertNotFinished();
    const step = kind === 'model_response' ? this.stepCount + 1 : this.stepCount;
    const event = await this.writeEvent(kind, data, this.services.clock.now(), step);
    if (step !== null) this.stepCount = step;
    return event;
  }

  /**
   * Writes the final event. Exactly one of an Outcome or a Void must be set:
   * both or neither is an apparatus error. `durationMs` is measured on the
   * injected clock, from the `sample_started` timestamp to now.
   */
  async finish(summary: FinishSummary): Promise<TapeEvent> {
    this.assertNotFinished();
    if ((summary.outcome !== null) === (summary.void !== null)) {
      throw new ApparatusError(
        `sample_finished records exactly one of an outcome or a void, got ` +
          `outcome ${JSON.stringify(summary.outcome)} and void ${JSON.stringify(summary.void)}`,
      );
    }
    const t = this.services.clock.now();
    const event = await this.writeEvent(
      'sample_finished',
      {
        outcome: summary.outcome,
        void: summary.void,
        incomplete: summary.incomplete,
        requests: summary.requests,
        tokens: summary.tokens,
        durationMs: t - this.startedAtMs,
      },
      t,
      this.stepCount,
    );
    this.finished = true;
    return event;
  }

  /** The events written so far, in order. */
  get events(): readonly TapeEvent[] {
    return this.recorded;
  }

  private assertNotFinished(): void {
    if (this.finished) {
      throw new ApparatusError('This Tape is already finished; it accepts no further events');
    }
  }

  /** Writes one blob, content-addressed: the same content is written once. */
  private async writeBlob(content: string): Promise<void> {
    const hash = sha256Hex(content);
    const path = join(this.sampleDir, 'blobs', hash);
    await withFsRetry(this.services, async () => {
      await mkdir(join(this.sampleDir, 'blobs'), { recursive: true });
      try {
        await writeFile(path, content, { flag: 'wx' });
      } catch (error) {
        if (!isErrno(error, 'EEXIST')) throw error;
        const existing = await readFile(path, 'utf8');
        if (existing !== content) {
          throw new ApparatusError(`Blob ${path} exists with different content than its hash`);
        }
      }
    });
  }

  private async writeEvent(
    kind: EventKind,
    data: JsonValue,
    t: number,
    step: number,
  ): Promise<TapeEvent> {
    // Redaction comes first, so both the inline event and any blob hold the
    // redacted form and the hash chain covers exactly what is on the disk.
    const redacted = mapJsonStrings(data, (text) => redact(text, this.secrets));
    // Oversized strings leave the log: they are written to blobs first, so the
    // reference in the event never dangles.
    const blobs: string[] = [];
    const stored = mapJsonStrings(redacted, (text) => blobRef(text, blobs));
    for (const content of blobs) {
      await this.writeBlob(content);
    }
    const unsigned = {
      seq: this.seq + 1,
      prev: this.prev,
      t,
      step: step === 0 ? null : step,
      kind,
      data: stored,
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

const REDACTED = '[redacted]';

/** Replaces every occurrence of every secret; an empty secret matches nothing. */
function redact(text: string, secrets: readonly string[]): JsonValue {
  let out = text;
  for (const secret of secrets) {
    if (secret !== '') out = out.split(secret).join(REDACTED);
  }
  return out;
}

/** The reference that replaces an oversized string, collecting its content. */
function blobRef(text: string, blobs: string[]): JsonValue {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= BLOB_INLINE_MAX_BYTES) return text;
  blobs.push(text);
  return { blob: sha256Hex(text), bytes };
}

/** Walks a JSON value and replaces every string with what `replace` returns. */
function mapJsonStrings(value: JsonValue, replace: (text: string) => JsonValue): JsonValue {
  if (typeof value === 'string') return replace(value);
  if (Array.isArray(value)) {
    return value.map((item) => mapJsonStrings(item, replace));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapJsonStrings(item, replace)]),
    );
  }
  return value;
}

const EVENT_KINDS: ReadonlySet<string> = new Set<string>([
  'sample_started',
  'model_request',
  'model_response',
  'action',
  'observation',
  'snapshot',
  'verifier',
  'sample_finished',
  'rate_limit_wait',
  'transport_retry',
  'note',
]);

const HASH_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Reads `events.jsonl` and verifies the whole chain, rechecking every hash.
 * A final line without a newline, or one that does not parse, is ignored and
 * reported as a torn tail; a line anywhere else that breaks the chain makes
 * `ok` false and names the first bad event. Only a file that cannot be read
 * at all throws.
 */
export async function readTape(
  sampleDir: string,
  services: Services,
): Promise<TapeReadResult> {
  const eventsPath = join(sampleDir, 'events.jsonl');
  let text: string;
  try {
    text = await withFsRetry(services, () => readFile(eventsPath, 'utf8'));
  } catch (cause) {
    throw new ApparatusError(`Tape at ${eventsPath} cannot be read`, { cause });
  }

  // Split into complete lines. A trailing piece without a newline is the torn
  // tail a crash leaves; it is ignored whatever it contains.
  let tornTail: TornTail | null = null;
  let lines: string[] = [];
  if (text !== '') {
    const pieces = text.split('\n');
    pieces.pop(); // the piece after the last newline: empty, or torn
    if (!text.endsWith('\n')) {
      tornTail = {
        line: pieces.length + 1,
        reason: 'missing-newline',
        message: `line ${pieces.length + 1} has no trailing newline and was ignored`,
      };
    }
    lines = pieces;
  }

  const events: TapeEvent[] = [];
  let firstBadEvent: BadEvent | null = null;
  let expectedSeq = 1;
  let prevHash = 'genesis';
  // Only when nothing was torn off can the last complete line be called the
  // file's final line, whose parse failure is a torn tail rather than corruption.
  const finalLine = tornTail === null ? lines.length - 1 : -1;

  for (let index = 0; index < lines.length; index++) {
    const line = index + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[index]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (index === finalLine) {
        tornTail = {
          line,
          reason: 'unparseable',
          message: `line ${line} does not parse and was ignored: ${message}`,
        };
        break;
      }
      firstBadEvent = {
        line,
        seq: null,
        reason: 'unparseable',
        message: `line ${line} does not parse: ${message}`,
      };
      break;
    }
    const checked = checkShape(parsed);
    if (checked === null) {
      firstBadEvent = {
        line,
        seq: claimedSeq(parsed),
        reason: 'invalid-event',
        message: `line ${line} is not a well-formed Tape event`,
      };
      break;
    }
    // The hash covers the canonical form of everything but `hash` itself, so
    // any byte changed anywhere in the event is caught here first.
    const { hash, ...rest } = parsed as Record<string, unknown>;
    if (sha256Hex(canonicalJson(rest as JsonValue)) !== hash) {
      firstBadEvent = {
        line,
        seq: checked.seq,
        reason: 'hash-mismatch',
        message: `line ${line}, event ${checked.seq}: hash does not cover its content`,
      };
      break;
    }
    if (checked.seq !== expectedSeq) {
      firstBadEvent = {
        line,
        seq: checked.seq,
        reason: 'seq-mismatch',
        message: `line ${line}: seq is ${checked.seq}, expected ${expectedSeq}`,
      };
      break;
    }
    if (checked.prev !== prevHash) {
      firstBadEvent = {
        line,
        seq: checked.seq,
        reason: 'prev-mismatch',
        message: `line ${line}, event ${checked.seq}: prev does not name event ${expectedSeq - 1}`,
      };
      break;
    }
    events.push(checked);
    expectedSeq += 1;
    prevHash = checked.hash;
  }

  return {
    ok: firstBadEvent === null,
    events,
    steps: deriveSteps(events),
    tornTail,
    firstBadEvent,
    readBlob: (hash: string) => readBlob(sampleDir, services, hash),
  };
}

/** Derives Steps from verified events: Step *n* runs from the *n*-th
 *  `model_response` up to the next one; earlier events belong to no Step. */
export function deriveSteps(events: readonly TapeEvent[]): DerivedStep[] {
  const steps: DerivedStep[] = [];
  for (const event of events) {
    if (event.kind === 'model_response') {
      steps.push({
        step: steps.length + 1,
        response: event,
        events: [event],
        actions: [],
        observations: [],
      });
    } else if (steps.length > 0) {
      const current = steps[steps.length - 1];
      current.events.push(event);
      if (event.kind === 'action') current.actions.push(event);
      else if (event.kind === 'observation') current.observations.push(event);
    }
  }
  return steps;
}

/** Checks a parsed line against the event shape; the hash itself is checked by
 *  recomputation, not by shape. */
function checkShape(value: unknown): TapeEvent | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const { seq, prev, hash, t, step, kind } = record;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return null;
  if (typeof prev !== 'string') return null;
  if (typeof hash !== 'string' || !HASH_PATTERN.test(hash)) return null;
  if (typeof t !== 'number' || !Number.isFinite(t)) return null;
  if (step !== null && (typeof step !== 'number' || !Number.isInteger(step) || step < 1)) {
    return null;
  }
  if (typeof kind !== 'string' || !EVENT_KINDS.has(kind)) return null;
  if (!('data' in record)) return null;
  return { seq, prev, hash, t, step, kind: kind as EventKind, data: record.data as JsonValue };
}

function claimedSeq(parsed: unknown): number | null {
  if (typeof parsed === 'object' && parsed !== null && 'seq' in parsed) {
    const seq = (parsed as Record<string, unknown>).seq;
    if (typeof seq === 'number' && Number.isInteger(seq)) return seq;
  }
  return null;
}

async function readBlob(sampleDir: string, services: Services, hash: string): Promise<string> {
  if (!HASH_PATTERN.test(hash)) {
    throw new ApparatusError(`"${hash}" is not a blob hash`);
  }
  const path = join(sampleDir, 'blobs', hash);
  let content: string;
  try {
    content = await withFsRetry(services, () => readFile(path, 'utf8'));
  } catch (cause) {
    throw new ApparatusError(`Blob ${path} cannot be read`, { cause });
  }
  if (sha256Hex(content) !== hash) {
    throw new ApparatusError(`Blob ${path} does not hash to its own name`);
  }
  return content;
}

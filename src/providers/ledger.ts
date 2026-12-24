import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { ApparatusError, isPlainObject, withFsRetry, type Services } from '../core/index.ts';

/**
 * The daily request ledger (contracts section 11): `~/.flakedx/ledger.json`,
 * keyed by provider, model and UTC date, written atomically (a temp file,
 * then a rename, through `withFsRetry`) after every call. A resumed or new
 * Diagnosis reads it first, so a restarted process knows what today's
 * allowance has already spent. The file is the state: every `count` and
 * `charge` reads it, so two Diagnoses on one machine cannot lose each
 * other's charges.
 *
 * A ledger from another day is not an error: its counts are stale and read as
 * zero, and the next charge prunes it — the allowance is daily, and
 * yesterday's spending is noise. A ledger that cannot be parsed is an
 * apparatus error, never a silent reset: resetting the daily count is how an
 * allowance gets overspent.
 */

/** The ledger file's schema version. */
export const LEDGER_SCHEMA_VERSION = 1;

/** The shape of `~/.flakedx/ledger.json`. */
export interface LedgerFile {
  schemaVersion: number;
  /** The UTC date the counts belong to, `YYYY-MM-DD`. */
  date: string;
  /** provider → model → requests charged today. */
  counts: Record<string, Record<string, number>>;
}

/** Where the ledger lives: `<home>/.flakedx/ledger.json`. */
export function defaultLedgerPath(): string {
  return path.join(homedir(), '.flakedx', 'ledger.json');
}

/** Options for opening the ledger; `path` overrides the default for tests. */
export interface DailyLedgerOptions {
  readonly path?: string;
}

/** The daily ledger's public surface. */
export class DailyLedger {
  private readonly services: Services;
  private readonly filePath: string;

  private constructor(services: Services, filePath: string) {
    this.services = services;
    this.filePath = filePath;
  }

  /**
   * Opens the ledger at `options.path`, or the default, reading the file
   * first — the point a resumed or new Diagnosis learns today's spending
   * from (contracts section 11), and where a corrupt file is refused before
   * any request is spent on it. No file is created until the first charge.
   */
  static async open(services: Services, options?: DailyLedgerOptions): Promise<DailyLedger> {
    const ledger = new DailyLedger(services, options?.path ?? defaultLedgerPath());
    await ledger.readToday();
    return ledger;
  }

  /** Requests charged today for this provider and model, from the file as it sits. */
  async count(provider: string, model: string): Promise<number> {
    const file = await this.readToday();
    return file.counts[provider]?.[model] ?? 0;
  }

  /** Charges one request and writes the file atomically. */
  async charge(provider: string, model: string): Promise<void> {
    const file = await this.readToday();
    const byModel = { ...file.counts[provider] };
    byModel[model] = (byModel[model] ?? 0) + 1;
    await this.write({
      schemaVersion: LEDGER_SCHEMA_VERSION,
      date: utcDate(this.services.clock.now()),
      counts: { ...file.counts, [provider]: byModel },
    });
  }

  /** The file as today's ledger: missing means empty, stale means empty. */
  private async readToday(): Promise<LedgerFile> {
    const today = utcDate(this.services.clock.now());
    let text: string;
    try {
      text = await withFsRetry(this.services, () => readFile(this.filePath, 'utf8'));
    } catch (cause) {
      if (isErrno(cause, 'ENOENT')) return emptyLedger(today);
      throw cause;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (cause) {
      throw new ApparatusError(`ledger ${this.filePath} does not parse and was not reset`, {
        cause,
      });
    }
    if (!isLedgerFile(parsed) || parsed.schemaVersion !== LEDGER_SCHEMA_VERSION) {
      throw new ApparatusError(`ledger ${this.filePath} is not a ledger file the apparatus wrote`);
    }
    // Another day's counts are stale, not wrong: read as zero, pruned on write.
    if (parsed.date !== today) return emptyLedger(today);
    return parsed;
  }

  /** Temp file, then rename, through `withFsRetry` (contracts section 2). */
  private async write(file: LedgerFile): Promise<void> {
    const dir = path.dirname(this.filePath);
    const temp = `${this.filePath}.${this.services.rng.int(2 ** 32).toString(16)}.tmp`;
    await withFsRetry(this.services, async () => {
      await mkdir(dir, { recursive: true });
      await writeFile(temp, JSON.stringify(file, null, 2), 'utf8');
    });
    try {
      await withFsRetry(this.services, () => rename(temp, this.filePath));
    } catch (cause) {
      // Leave no temp file behind when the rename itself failed.
      await withFsRetry(this.services, () => rm(temp)).catch(() => undefined);
      throw cause;
    }
  }
}

function emptyLedger(date: string): LedgerFile {
  return { schemaVersion: LEDGER_SCHEMA_VERSION, date, counts: {} };
}

function isLedgerFile(value: unknown): value is LedgerFile {
  return (
    isPlainObject(value) &&
    typeof value['schemaVersion'] === 'number' &&
    typeof value['date'] === 'string' &&
    isPlainObject(value['counts'])
  );
}

/** The UTC date of a moment on the injected clock, `YYYY-MM-DD`. */
export function utcDate(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * How long until the daily allowance returns: the milliseconds from `now`
 * until the next UTC midnight. A DailyLimitError carries this as its wait.
 */
export function msUntilUtcMidnight(now: number): number {
  const midnight = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate() + 1,
  );
  return midnight - now;
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof (error as { code: unknown }).code === 'string' &&
    (error as { code: string }).code === code
  );
}

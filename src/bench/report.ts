import type { Services } from '../core/index.ts';
import { readJsonFile } from '../diagnose/index.ts';
import { parseResult } from './results.ts';
import type { BenchResult } from './types.ts';

/**
 * What `bench report` reads (contracts section 20): the result files it was
 * given, each parsed strictly, and nothing else. Two things it will not pool,
 * and says so instead of scoring: a live result file, which this version does
 * not score (ticket 16 builds `bench live`), and the same Task twice, which
 * would count its replicates two times over.
 */

/** Either the result files, parsed, or the one reason nothing was scored. */
export type ReportReading =
  | { readonly ok: true; readonly results: readonly BenchResult[] }
  | { readonly ok: false; readonly reason: string };

/** Reads every result file in order. A file that cannot be read, or that is not the shape, throws naming it. */
export async function readReport(files: readonly string[], services: Services): Promise<ReportReading> {
  const results: BenchResult[] = [];
  const seen = new Map<string, string>();
  for (const file of files) {
    const result = parseResult(await readJsonFile(file, services), file);
    if (result.mode !== 'offline') {
      return {
        ok: false,
        reason: `${file} is a live result file; this version scores offline files only (ticket 16 builds bench live)`,
      };
    }
    const earlier = seen.get(result.taskId);
    if (earlier !== undefined) {
      return {
        ok: false,
        reason: `${file} and ${earlier} are both result files of Task ${result.taskId}; one Task cannot be pooled twice`,
      };
    }
    seen.set(result.taskId, file);
    results.push(result);
  }
  return { ok: true, results };
}

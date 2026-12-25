import type { Services } from '../core/index.ts';
import { readJsonFile } from '../diagnose/index.ts';
import { parseResult } from './results.ts';
import type { BenchResult } from './types.ts';

/**
 * What `bench report` reads (contracts section 20): the result files it was
 * given, each parsed strictly, and nothing else. Two things it will not pool,
 * and says so instead of scoring: a live result file beside an offline one,
 * which measure different things and are each scored under their own label
 * (ticket 16), and the same Task twice, which would count its replicates two
 * times over.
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
    const first = results[0];
    if (first !== undefined && first.mode !== result.mode) {
      // Whichever order they come in, each file is named as what it is.
      const [later, earlier] = result.mode === 'live' ? ['a live result file', 'an offline one'] : ['an offline result file', 'a live one'];
      return {
        ok: false,
        reason:
          `${file} is ${later} and ${files[0]} ${earlier}; ` +
          'a live result and a simulation measure different things and are not pooled in one table',
      };
    }
    const earlierFile = seen.get(result.taskId);
    if (earlierFile !== undefined) {
      return {
        ok: false,
        reason: `${file} and ${earlierFile} are both result files of Task ${result.taskId}; one Task cannot be pooled twice`,
      };
    }
    seen.set(result.taskId, file);
    results.push(result);
  }
  return { ok: true, results };
}

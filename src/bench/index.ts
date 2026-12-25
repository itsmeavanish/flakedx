/**
 * The bench module's public surface (contracts section 23, `bench`): loading
 * seeded Tasks, the offline benchmark, and scoring.
 */

export {
  BENCH_SCHEMA_VERSION,
  LIVE_LABEL,
  LIVE_NOTE,
  RESULT_FILE,
  SIMULATION_LABEL,
  SIMULATION_NOTE,
} from './types.ts';
export type { BenchCost, BenchReplicate, BenchResult, BenchScored } from './types.ts';
export {
  aggregateResults,
  factsOf,
  proportion,
  sameStep,
  scoreDiagnosis,
  scoreTotals,
} from './score.ts';
export type {
  BenchAggregate,
  ConfusionMatrix,
  DecidingCounts,
  DiagnosisFacts,
  Proportion,
  ScoreInput,
  Tally,
  TaskTally,
} from './score.ts';
export { liveResult, loadResult, offlineResult, parseResult, saveResult, taskResultDir } from './results.ts';
export type { LiveResultParts, OfflineResultParts } from './results.ts';
export { scoreMarkdown, scoreTable } from './table.ts';
export { DEFAULT_TASKS_DIR, discoverTasks } from './discover.ts';
export type { DiscoveredTask } from './discover.ts';
export {
  DEFAULT_ASK,
  DEFAULT_BENCH_OUT_DIR,
  DEFAULT_LIVE_K,
  DEFAULT_LIVE_OUT_DIR,
  DEFAULT_REPLICATES,
  runLiveBenchmark,
  runOfflineBenchmark,
} from './offline.ts';
export type {
  BenchTaskOutcome,
  LiveAsk,
  LiveBenchOptions,
  OfflineBenchOptions,
  OfflineBenchOutcome,
  ReplicateAsk,
  SkippedTask,
} from './offline.ts';
export { readReport } from './report.ts';
export type { ReportReading } from './report.ts';

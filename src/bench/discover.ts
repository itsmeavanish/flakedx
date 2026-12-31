import { readdir, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { ApparatusError, ConfigurationError, withFsRetry, type Services } from '../core/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';

/**
 * Finding the seeded Tasks (contracts section 22, as built in ticket 15): by
 * walking the directory, never from a list. A Task is a directory holding
 * `flakedx.task.json`; once one is found the walk does not descend into it,
 * because what is inside is the Task's own content. For the benchmark a Task
 * is seeded when its manifest holds both an `expected` Diagnosis to check the
 * procedure against and an Agent to run it with: a `policy`, a Policy Model,
 * or an `agent`, an external Agent that decides from its draw seed (contracts
 * section 24.10). Any other Task found is reported with the reason and is
 * never run: `live-tasks/` is never walked because it is not under `tasks/`,
 * and a Task of its kind found anywhere is not seeded.
 */

/** Where the seeded Tasks live when `--tasks` is not given. */
export const DEFAULT_TASKS_DIR = 'tasks';

/** The file whose presence makes a directory a Task (contracts section 5). */
const MANIFEST = 'flakedx.task.json';

/** A Task found under the directory, loaded when its manifest could be read. */
export interface DiscoveredTask {
  /** The Task's directory, absolute. */
  readonly dir: string;
  /** The loaded Task; null when its manifest could not be read or validated. */
  readonly loaded: LoadedTask | null;
  /** Whether the benchmark can run it offline and score it. */
  readonly seeded: boolean;
  /** Why it is not seeded, in words; null when it is. */
  readonly reason: string | null;
}

/**
 * Every Task under `tasksDir`, depth first with each directory's entries by
 * name. A directory that is not there is a configuration failure naming it;
 * an empty one holds no Task.
 */
export async function discoverTasks(tasksDir: string, services: Services): Promise<DiscoveredTask[]> {
  const root = path.resolve(tasksDir);
  const isDirectory = await withFsRetry(services, () => stat(root)).then(
    (one) => one.isDirectory(),
    () => false,
  );
  if (!isDirectory) {
    throw new ConfigurationError(`the Tasks directory must be a directory: ${root}`);
  }
  const found: DiscoveredTask[] = [];
  await walk(services, root, found);
  return found;
}

async function walk(services: Services, dir: string, found: DiscoveredTask[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await withFsRetry(services, () => readdir(dir, { withFileTypes: true }));
  } catch (cause) {
    throw new ApparatusError(`${dir} cannot be read`, { cause });
  }
  if (entries.some((entry) => entry.isFile() && entry.name === MANIFEST)) {
    found.push(await classify(dir, services));
    return;
  }
  for (const entry of entries.sort(byName)) {
    // A symbolic link is not `isDirectory()`, so it is not followed.
    if (!entry.isDirectory() || entry.name === 'node_modules') continue;
    await walk(services, path.join(dir, entry.name), found);
  }
}

/** Loads the Task and decides whether the benchmark can run it offline and score it. */
async function classify(dir: string, services: Services): Promise<DiscoveredTask> {
  let loaded: LoadedTask;
  try {
    loaded = await loadTask(dir, services);
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return { dir, loaded: null, seeded: false, reason: error.message };
    }
    throw error;
  }
  const { expected, policy, agent } = loaded.manifest;
  if (expected === null) {
    return { dir, loaded, seeded: false, reason: 'declares no expected Diagnosis, so it cannot be scored' };
  }
  if (policy === null && agent === null) {
    return { dir, loaded, seeded: false, reason: 'declares no Policy Model, so it cannot run offline' };
  }
  return { dir, loaded, seeded: true, reason: null };
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

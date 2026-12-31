import fs from 'node:fs';
import path from 'node:path';
import { ConfigurationError, withFsRetry, type Services } from '../core/index.ts';
import { computeTaskHash } from './content-hash.ts';
import { parseManifest, type TaskManifest } from './manifest.ts';

export { resolveTaskDirIn } from './argv.ts';
export type {
  AgentToolMode,
  Attribution,
  TaskAgent,
  TaskAgentTool,
  TaskCommand,
  TaskDecidingStep,
  TaskExpected,
  TaskManifest,
  TaskToolRunner,
  TaskVerifier,
  TaskVia,
  WorkspaceToolName,
} from './manifest.ts';

/** A Task directory after its manifest was read, validated and hashed. */
export interface LoadedTask {
  readonly dir: string;
  readonly manifest: TaskManifest;
  readonly contentHash: string;
}

/**
 * Loads `flakedx.task.json` from `dir`, validates every field (naming the
 * field and the file on any problem), checks that the paths it names exist,
 * and computes the Task content hash over all files except `ignore` entries.
 */
export async function loadTask(dir: string, services: Services): Promise<LoadedTask> {
  const absDir = path.resolve(dir);
  const manifestPath = path.join(absDir, 'flakedx.task.json');
  const text = await withFsRetry(services, () => readManifest(manifestPath));
  const manifest = parseManifest(manifestPath, text);
  checkManifestPaths(manifestPath, absDir, manifest);
  return { dir: absDir, manifest, contentHash: computeTaskHash(absDir, manifest.ignore) };
}

function readManifest(manifestPath: string): string {
  try {
    return fs.readFileSync(manifestPath, 'utf8');
  } catch (cause) {
    if (isEnoent(cause)) {
      throw new ConfigurationError(`task manifest not found: ${manifestPath}`, { cause });
    }
    throw cause;
  }
}

/** The manifest names three optional-to-it paths; each must exist where it says. */
function checkManifestPaths(manifestPath: string, taskDir: string, manifest: TaskManifest): void {
  const workspace = resolveIn(taskDir, manifest.workspace);
  if (!isDirectory(workspace)) {
    throw new ConfigurationError(`${manifestPath}: field "workspace": not a directory: ${workspace}`);
  }
  if (manifest.taskTools !== null) {
    const taskTools = resolveIn(taskDir, manifest.taskTools);
    if (!isDirectory(taskTools)) {
      throw new ConfigurationError(`${manifestPath}: field "taskTools": not a directory: ${taskTools}`);
    }
  }
  if (manifest.policy !== null) {
    const policy = resolveIn(taskDir, manifest.policy);
    if (!isFile(policy)) {
      throw new ConfigurationError(`${manifestPath}: field "policy": not a file: ${policy}`);
    }
  }
}

/** Resolves a `/`-separated relative manifest path inside the task directory. */
function resolveIn(taskDir: string, relative: string): string {
  return path.resolve(taskDir, ...relative.split('/'));
}

function isDirectory(abs: string): boolean {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

function isFile(abs: string): boolean {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function isEnoent(cause: unknown): boolean {
  return (
    typeof cause === 'object' && cause !== null && 'code' in cause && (cause as { code?: unknown }).code === 'ENOENT'
  );
}

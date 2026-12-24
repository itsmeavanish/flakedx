import fs from 'node:fs';
import path from 'node:path';
import { ApparatusError, withFsRetry, type Services } from '../core/index.ts';
import { confine } from '../sandbox/index.ts';
import type { WorkspaceToolName } from '../task/index.ts';
import { capForModel } from './text-cap.ts';
import type { Tool, ToolResult } from './create.ts';

/** The four built-in workspace tools of contracts section 6. */
const WORKSPACE_TOOLS: Record<WorkspaceToolName, { description: string; required: readonly string[] }> = {
  read_file: {
    description: 'Read one text file from the workspace.',
    required: ['path'],
  },
  write_file: {
    description: 'Write one text file, creating missing parent directories.',
    required: ['path', 'content'],
  },
  list_dir: {
    description: 'List one directory of the workspace: entries one per line, sorted, directories suffixed "/". Use "." for the workspace root.',
    required: ['path'],
  },
  delete_file: {
    description: 'Delete one file from the workspace.',
    required: ['path'],
  },
};

/** Filesystem errors that mean the Model asked for what the workspace cannot give. */
const MODEL_FACING_CODES = new Set(['ENOENT', 'EISDIR', 'ENOTDIR', 'EEXIST', 'ENOTEMPTY', 'EINVAL', 'ENAMETOOLONG']);

/**
 * Builds one workspace tool bound to `sandbox`. Every path the Model names is
 * confined first; a refusal, a missing file, a directory where a file was
 * asked for — all are error Observations, the Model's mistake. Only a sandbox
 * that cannot be read or written at all throws.
 */
export function workspaceTool(name: WorkspaceToolName, sandbox: string, services: Services): Tool {
  const spec = WORKSPACE_TOOLS[name];
  return {
    declaration: {
      name,
      description: spec.description,
      parameters: {
        type: 'object',
        properties:
          name === 'write_file'
            ? {
                path: { type: 'string', description: 'A path relative to the workspace root' },
                content: { type: 'string', description: 'The full text to write' },
              }
            : { path: { type: 'string', description: 'A path relative to the workspace root' } },
        required: name === 'write_file' ? ['path', 'content'] : ['path'],
        additionalProperties: false,
      },
    },
    invoke: async (args): Promise<ToolResult> => {
      const problem = checkArgs(name, args, spec.required);
      if (problem !== null) return cap(error(problem));
      const confined = confine(sandbox, args['path'] as string);
      if (!confined.ok) return cap(error(confined.reason));
      try {
        return cap(await operate(name, confined.path, args['path'] as string, args, services));
      } catch (cause) {
        throwAsApparatus(cause);
        return cap(error(`the workspace refused: ${(cause as Error).message}`));
      }
    },
  };
}

/** What one tool actually does to the sandbox. */
async function operate(
  name: WorkspaceToolName,
  abs: string,
  relativePath: string,
  args: Record<string, unknown>,
  services: Services,
): Promise<ToolResult> {
  switch (name) {
    case 'read_file':
      return readFile(abs, relativePath, services);
    case 'write_file':
      return writeFile(abs, relativePath, args['content'] as string, services);
    case 'list_dir':
      return listDir(abs, relativePath);
    case 'delete_file':
      return deleteFile(abs, relativePath, services);
  }
}

async function readFile(abs: string, relativePath: string, services: Services): Promise<ToolResult> {
  const stats = statOrNull(abs);
  if (stats === null) return error(`no such file: "${relativePath}"`);
  if (!stats.isFile()) return error(`"${relativePath}" is not a file`);
  return ok(await withFsRetry(services, () => fs.readFileSync(abs, 'utf8')));
}

async function writeFile(abs: string, relativePath: string, content: string, services: Services): Promise<ToolResult> {
  const stats = statOrNull(abs);
  if (stats !== null && stats.isDirectory()) return error(`"${relativePath}" is a directory, not a file path`);
  await withFsRetry(services, () => fs.mkdirSync(path.dirname(abs), { recursive: true }));
  await withFsRetry(services, () => fs.writeFileSync(abs, content));
  return ok(`wrote ${Buffer.byteLength(content, 'utf8')} bytes to ${relativePath}`);
}

function listDir(abs: string, relativePath: string): ToolResult {
  const stats = statOrNull(abs);
  if (stats === null) return error(`no such directory: "${relativePath}"`);
  if (!stats.isDirectory()) return error(`"${relativePath}" is not a directory`);
  const lines = fs
    .readdirSync(abs)
    .map((entry) => (fs.lstatSync(path.join(abs, entry)).isDirectory() ? `${entry}/` : entry))
    .sort(byByteOrder);
  return ok(lines.join('\n'));
}

async function deleteFile(abs: string, relativePath: string, services: Services): Promise<ToolResult> {
  const stats = statOrNull(abs);
  if (stats === null) return error(`no such file: "${relativePath}"`);
  if (stats.isDirectory()) return error(`"${relativePath}" is a directory, not a file`);
  try {
    // The read-only attribute would make the delete fail; clear it first.
    fs.chmodSync(abs, 0o666);
  } catch {
    // Nothing to clear on every filesystem; unlink says if it matters.
  }
  await withFsRetry(services, () => fs.unlinkSync(abs));
  return ok(`deleted ${relativePath}`);
}

/** Every argument is a string; missing or extra keys are the Model's mistake. */
function checkArgs(name: string, args: Record<string, unknown>, required: readonly string[]): string | null {
  for (const key of required) {
    if (typeof args[key] !== 'string' || (args[key] as string) === '') {
      return `${name} requires a string "${key}"`;
    }
  }
  for (const key of Object.keys(args)) {
    if (!required.includes(key)) return `${name} does not take "${key}"`;
  }
  return null;
}

const ok = (text: string): ToolResult => ({ text, isError: false });
const error = (reason: string): ToolResult => ({ text: reason, isError: true });
/** The one place a workspace tool's text is capped for the Model. */
const cap = (result: ToolResult): ToolResult => ({ text: capForModel(result.text), isError: result.isError });

/** `null` when nothing is there; any other filesystem problem is thrown. */
function statOrNull(abs: string): fs.Stats | null {
  try {
    return fs.statSync(abs);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw cause;
  }
}

/**
 * The single classification point: a filesystem error that is not the Model's
 * mistake — a sandbox that cannot be read or written — is an apparatus error
 * and may throw. Model-facing codes fall through to the caller's Observation.
 */
function throwAsApparatus(cause: unknown): void {
  const code = (cause as NodeJS.ErrnoException | null)?.code;
  if (code === undefined || !MODEL_FACING_CODES.has(code)) {
    throw new ApparatusError(`the sandbox could not be used: ${String(cause)}`, { cause });
  }
}

/** Compares strings by UTF-8 byte order, the order canonical listings use. */
function byByteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

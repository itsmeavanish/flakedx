import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigurationError, type Clock, type Rng, type Services } from '../core/index.ts';
import type { JsonValue } from '../core/index.ts';
import { childEnvironment } from './child-env.ts';
import { planChild } from './child-plan.ts';
import { runChild, type ChildResult } from './child.ts';
import type { Tool, ToolResult } from './create.ts';
import { byByteOrder } from './order.ts';

/** `^[a-z][a-z0-9_]{0,39}$`, the shape of every tool name the Model can call. */
const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** A task tool's definition, as its `.mts` file default-exports (contracts section 8). */
export interface TaskToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly kind: 'opaque';
  readonly retryable: boolean;
  /** The JSON Schema of the tool's arguments. */
  readonly parameters: JsonValue;
  readonly invoke: (args: Record<string, unknown>, ctx: TaskToolContext) => Promise<{ text: string; isError?: boolean }>;
}

/** What a task tool's `invoke` receives. */
export interface TaskToolContext {
  readonly sandboxPath: string;
  /** Forked under the tool's own name, so repetitions re-roll. */
  readonly rng: Rng;
  readonly clock: Clock;
  /** Runs a child under the same contract a named command runs. */
  run(argv: readonly string[], options: { timeoutMs: number }): Promise<ChildResult>;
}

/**
 * Loads every `.mts` file of the manifest's `taskTools` directory, by file URL,
 * in file-name order. Each is validated like the manifest is: strictly, with
 * every error naming the file and the field. Other files in the directory are
 * ignored. A directory that cannot be read or a file that cannot load is a
 * configuration error — the Task is trusted exactly as much as its author, but
 * it must at least be well-formed.
 */
export async function loadTaskTools(taskDir: string, relative: string): Promise<TaskToolDefinition[]> {
  const dir = path.resolve(taskDir, ...relative.split('/'));
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    throw new ConfigurationError(`the task tools directory could not be read: ${dir} (${code})`, { cause });
  }

  const definitions: TaskToolDefinition[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.mts')).sort(byByteOrder)) {
    const abs = path.join(dir, name);
    if (!fs.statSync(abs).isFile()) continue;
    definitions.push(await loadOne(abs));
  }
  return definitions;
}

/** Loads and validates one task tool file. */
async function loadOne(abs: string): Promise<TaskToolDefinition> {
  const module: unknown = await import(pathToFileURL(abs).href).catch(
    (cause: unknown) => {
      throw new ConfigurationError(`${abs}: the task tool could not be loaded: ${(cause as Error).message}`, { cause });
    },
  );
  const definition = (module as { default?: unknown }).default;
  if (!isPlainObject(definition)) {
    throw new ConfigurationError(`${abs}: the task tool must default-export an object`);
  }
  const fields = new Set(Object.keys(definition));
  for (const allowed of ['name', 'description', 'kind', 'retryable', 'parameters', 'invoke']) fields.delete(allowed);
  if (fields.size > 0) {
    throw new ConfigurationError(`${abs}: unknown field "${[...fields][0]}"`);
  }

  const name = stringField(abs, definition, 'name');
  if (!TOOL_NAME.test(name)) {
    throw new ConfigurationError(`${abs}: field "name" must match ${TOOL_NAME}, got "${name}"`);
  }
  const description = stringField(abs, definition, 'description');
  if (definition['kind'] !== 'opaque') {
    throw new ConfigurationError(`${abs}: field "kind" must be "opaque", got ${JSON.stringify(definition['kind'])}`);
  }
  const retryable =
    definition['retryable'] === undefined ? false : booleanField(abs, definition, 'retryable');
  if (!isPlainObject(definition['parameters'])) {
    throw new ConfigurationError(`${abs}: field "parameters" must be a JSON Schema object`);
  }
  if (typeof definition['invoke'] !== 'function') {
    throw new ConfigurationError(`${abs}: field "invoke" must be a function`);
  }
  return {
    name,
    description,
    kind: 'opaque',
    retryable,
    parameters: definition['parameters'] as JsonValue,
    invoke: definition['invoke'] as TaskToolDefinition['invoke'],
  };
}

/** One loaded task tool bound to its Sample. */
export function taskTool(
  definition: TaskToolDefinition,
  deps: {
    rng: Rng;
    sandbox: string;
    taskDir: string;
    clockOffsetMs: number;
    services: Services;
    seeds: Rng;
  },
): Tool {
  const ctx: TaskToolContext = {
    sandboxPath: deps.sandbox,
    rng: deps.rng,
    clock: deps.services.clock,
    run: (argv, options) => {
      const plan = planChild(argv, {
        sandbox: deps.sandbox,
        pathEnv: process.env['PATH'] ?? '',
        platform: process.platform,
        comspec: process.env['ComSpec'] ?? 'cmd.exe',
        context: `task tool "${definition.name}"`,
      });
      const seed = deps.seeds.int(2 ** 32);
      return runChild(deps.services, {
        plan,
        cwd: deps.sandbox,
        env: childEnvironment(process.env, {
          seed,
          clockOffsetMs: deps.clockOffsetMs,
          workspace: deps.sandbox,
          taskDir: deps.taskDir,
        }),
        timeoutMs: options.timeoutMs,
      });
    },
  };
  return {
    declaration: {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    },
    retryable: definition.retryable,
    invoke: async (args): Promise<ToolResult> => {
      try {
        const out = await definition.invoke(args, ctx);
        if (!isPlainObject(out) || typeof out['text'] !== 'string') {
          return { text: `task tool "${definition.name}" returned an invalid result`, isError: true };
        }
        return { text: out['text'], isError: out['isError'] === true };
      } catch (cause) {
        return { text: `task tool "${definition.name}" failed: ${(cause as Error).message}`, isError: true };
      }
    },
  };
}

function stringField(abs: string, definition: Record<string, unknown>, key: string): string {
  const value = definition[key];
  if (typeof value !== 'string' || value === '') {
    throw new ConfigurationError(`${abs}: field "${key}" must be a non-empty string`);
  }
  return value;
}

function booleanField(abs: string, definition: Record<string, unknown>, key: string): boolean {
  const value = definition[key];
  if (typeof value !== 'boolean') {
    throw new ConfigurationError(`${abs}: field "${key}" must be a boolean`);
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

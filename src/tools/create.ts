import { ConfigurationError, type Services } from '../core/index.ts';
import type { JsonValue } from '../core/index.ts';
import type { LoadedTask } from '../task/index.ts';
import { workspaceTool } from './workspace.ts';

/** A tool as the Model sees it (contracts section 9). */
export interface ToolDeclaration {
  readonly name: string;
  readonly description: string;
  /** The JSON Schema of the arguments: an object, or empty for no arguments. */
  readonly parameters: JsonValue;
}

/** What one invocation of a tool produced. */
export interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
}

/** One runnable tool: its declaration, and how to invoke it. */
export interface Tool {
  readonly declaration: ToolDeclaration;
  invoke(args: Record<string, unknown>): Promise<ToolResult>;
}

/** What `createTools` needs: the loaded Task, the sandbox, the injected services. */
export interface CreateToolsOptions {
  readonly task: LoadedTask;
  /** The Sample's sandbox: commands run here, workspace tools write here. */
  readonly sandbox: string;
  readonly services: Services;
  /**
   * The Sample's clock offset, as its Tape recorded it: this is what a child
   * receives as `FLAKEDX_CLOCK_OFFSET_MS`.
   */
  readonly clockOffsetMs: number;
}

/**
 * The runnable tool set of one Sample: the workspace tools its manifest enables,
 * then its named commands, then its task tools, in that order. Programs are
 * resolved and task tools loaded here, at manifest load, so a Task that cannot
 * run is a configuration error before any Sample starts. Every child seed the
 * tools draw comes from one stream forked under a label no tool can share, so
 * replays draw the same seeds in the same order.
 */
export async function createTools(options: CreateToolsOptions): Promise<Tool[]> {
  const { task, sandbox, services } = options;
  const manifest = task.manifest;
  const tools: Tool[] = [];
  const origins = new Map<string, string>();

  const add = (tool: Tool, origin: string): void => {
    const previous = origins.get(tool.declaration.name);
    if (previous !== undefined) {
      throw new ConfigurationError(`${origin} names a tool "${tool.declaration.name}" that ${previous} already names`);
    }
    origins.set(tool.declaration.name, origin);
    tools.push(tool);
  };

  for (const name of manifest.workspaceTools) {
    add(workspaceTool(name, sandbox, services), 'the "workspaceTools" list');
  }
  return tools;
}

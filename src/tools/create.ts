import { ConfigurationError, type Services } from '../core/index.ts';
import type { JsonValue } from '../core/index.ts';
import { resolveTaskDirIn, type LoadedTask } from '../task/index.ts';
import { hostPlanOptions, planChild } from './child-plan.ts';
import { namedCommandTool } from './commands.ts';
import { proxiedTool } from './proxied.ts';
import { loadTaskTools, taskTool } from './task-tools.ts';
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
  /**
   * The manifest's or the task tool's own marker: whether a re-roll of this
   * opaque tool counts as the same question. Carried for the Tape and the
   * experiments; the tools module itself does not act on it.
   */
  readonly retryable?: boolean;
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
  const { task, sandbox, services, clockOffsetMs } = options;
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

  // One stream for every child seed the Sample draws, forked under a label no
  // tool or command can share (their names allow no "-"), so replays reproduce
  // the same seeds in the same order whatever the agent's own draws do.
  const seeds = services.rng.fork('flakedx-child-seeds');

  for (const name of manifest.workspaceTools) {
    add(workspaceTool(name, sandbox, services), 'the "workspaceTools" list');
  }
  for (const command of manifest.commands) {
    const plan = planChild(command.argv, hostPlanOptions(sandbox, `command "${command.name}"`));
    add(
      namedCommandTool(command, { plan, sandbox, taskDir: task.dir, clockOffsetMs, services, seeds }),
      `the command "${command.name}"`,
    );
  }

  if (manifest.taskTools !== null) {
    for (const definition of await loadTaskTools(task.dir, manifest.taskTools)) {
      // Each Sample gives each tool its own stream, forked under the tool's
      // name, so repetitions re-roll and siblings never drift apart.
      const rng = services.rng.fork(definition.name);
      add(
        taskTool(definition, { rng, sandbox, taskDir: task.dir, clockOffsetMs, services, seeds }),
        `the task tool "${definition.name}"`,
      );
    }
  }
  // An external Agent's proxied tools (contracts section 24.2): one runnable
  // tool each, every one through the same runner. The runner's program is
  // resolved here, before the Sample's first request, as a command's is.
  const runner = manifest.agent?.toolRunner ?? null;
  if (manifest.agent !== null && runner !== null) {
    const plan = planChild(
      resolveTaskDirIn(runner.argv, task.dir),
      hostPlanOptions(sandbox, 'the tool runner "agent.toolRunner"'),
    );
    for (const tool of manifest.agent.tools) {
      if (tool.mode !== 'proxied') continue;
      add(
        proxiedTool(tool, { plan, defaultTimeoutMs: runner.timeoutMs, sandbox, taskDir: task.dir, clockOffsetMs, services, seeds, envNames: runner.env }),
        `the agent tool "${tool.name}"`,
      );
    }
  }
  return tools;
}

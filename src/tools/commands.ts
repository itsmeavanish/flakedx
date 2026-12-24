import { ConfigurationError, type Rng, type Services } from '../core/index.ts';
import type { TaskCommand } from '../task/index.ts';
import { childEnvironment } from './child-env.ts';
import type { ChildPlan } from './child-plan.ts';
import { childObservation, isChildError } from './observation.ts';
import { runChild } from './child.ts';
import type { Tool, ToolResult } from './create.ts';

/** What a named command needs beyond its manifest entry. */
export interface NamedCommandDeps {
  /** Resolved at manifest load, so a missing program fails before any Sample. */
  readonly plan: ChildPlan;
  readonly sandbox: string;
  readonly taskDir: string;
  readonly clockOffsetMs: number;
  readonly services: Services;
  /** The one stream every child seed is drawn from, one fresh draw per invocation. */
  readonly seeds: Rng;
}

/**
 * One named command as the Model sees it: a zero-argument opaque tool carrying
 * the manifest's description (contracts sections 5 and 7). The Model chooses
 * *that* the command runs, never what it contains; any arguments it sends
 * anyway are an error Observation. A nonzero exit or a timeout is an error
 * Observation too — the command misbehaved, not the apparatus.
 */
export function namedCommandTool(command: TaskCommand, deps: NamedCommandDeps): Tool {
  return {
    declaration: {
      name: command.name,
      description: command.description,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    retryable: command.retryable,
    invoke: async (args): Promise<ToolResult> => {
      if (Object.keys(args).length > 0) {
        return { text: `${command.name} takes no arguments`, isError: true };
      }
      const seed = deps.seeds.int(2 ** 32);
      const env = childEnvironment(process.env, {
        seed,
        clockOffsetMs: deps.clockOffsetMs,
        workspace: deps.sandbox,
        taskDir: deps.taskDir,
      });
      try {
        const result = await runChild(
          deps.services,
          { plan: deps.plan, cwd: deps.sandbox, env, timeoutMs: command.timeoutMs },
        );
        return { text: childObservation(result), isError: isChildError(result) };
      } catch (cause) {
        // A start failure the load-time resolution could not see: honest, but
        // not worth killing a whole Sample over — the Model hears about it.
        if (cause instanceof ConfigurationError) {
          return { text: `${command.name} could not be started: ${cause.message}`, isError: true };
        }
        throw cause;
      }
    },
  };
}

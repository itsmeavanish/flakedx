import { ConfigurationError } from '../core/index.ts';
import type { TaskCommand } from '../task/index.ts';
import type { ChildPlan } from './child-plan.ts';
import { launchChild, type ChildLaunch } from './launch.ts';
import { childObservation, isChildError } from './observation.ts';
import type { Tool, ToolResult } from './create.ts';

/** What a named command needs beyond its manifest entry. */
export interface NamedCommandDeps extends ChildLaunch {
  /** Resolved at manifest load, so a missing program fails before any Sample. */
  readonly plan: ChildPlan;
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
      try {
        const result = await launchChild(deps, deps.plan, command.timeoutMs);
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

import type { Rng, Services } from '../core/index.ts';
import { childEnvironment } from './child-env.ts';
import type { ChildPlan } from './child-plan.ts';
import { runChild, type ChildResult } from './child.ts';

/**
 * What every child launch needs beyond its plan: the injected services, the
 * one stream every child seed is drawn from, and the variables the child
 * contract pins. A named command, a task tool's `ctx.run` and a Verifier all
 * launch through this one shape.
 */
export interface ChildLaunch {
  readonly services: Services;
  readonly seeds: Rng;
  readonly sandbox: string;
  readonly taskDir: string;
  readonly clockOffsetMs: number;
}

/**
 * Draws one fresh child seed from the pool and runs one child under the whole
 * section-7 contract: working directory the sandbox, allowlisted environment
 * plus the four `FLAKEDX_*` variables, timeout from the manifest.
 */
export function launchChild(launch: ChildLaunch, plan: ChildPlan, timeoutMs: number): Promise<ChildResult> {
  const seed = launch.seeds.int(2 ** 32);
  const env = childEnvironment(process.env, {
    seed,
    clockOffsetMs: launch.clockOffsetMs,
    workspace: launch.sandbox,
    taskDir: launch.taskDir,
  });
  return runChild(launch.services, { plan, cwd: launch.sandbox, env, timeoutMs });
}

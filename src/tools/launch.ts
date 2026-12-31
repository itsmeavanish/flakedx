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
  /**
   * Names of the parent's variables the child receives beside the allowlist:
   * a declared exception to contracts section 7, for an external Agent's
   * provider key and a proxied tool's credential (section 24.1). A name whose
   * variable is unset passes nothing.
   */
  readonly envNames?: readonly string[];
}

/**
 * Draws one fresh child seed from the pool and runs one child under the whole
 * section-7 contract: working directory the sandbox, allowlisted environment
 * plus the four `FLAKEDX_*` variables, timeout from the manifest.
 */
export function launchChild(launch: ChildLaunch, plan: ChildPlan, timeoutMs: number): Promise<ChildResult> {
  const seed = launch.seeds.int(2 ** 32);
  return runChild(launch.services, {
    plan,
    cwd: launch.sandbox,
    env: childEnvironmentFor(launch, seed),
    timeoutMs,
  });
}

/**
 * The environment one child of this Sample receives (contracts sections 7 and
 * 24.5): the operating-system allowlist, the four `FLAKEDX_*` variables, the
 * variables `envNames` names when the parent has them, and then `extra`, which
 * names the channel and the Tool runner's files.
 */
export function childEnvironmentFor(
  launch: ChildLaunch,
  seed: number,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env = childEnvironment(process.env, {
    seed,
    clockOffsetMs: launch.clockOffsetMs,
    workspace: launch.sandbox,
    taskDir: launch.taskDir,
  });
  for (const name of launch.envNames ?? []) {
    const value = process.env[name];
    if (value !== undefined && value !== '') env[name] = value;
  }
  return { ...env, ...extra };
}

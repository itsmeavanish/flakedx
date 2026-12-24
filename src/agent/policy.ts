import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConfigurationError, type Clock, type Rng } from '../core/index.ts';
import type { TaskManifest } from '../task/index.ts';
import type { ModelPort } from './model.ts';

/**
 * The Policy Model of contracts section 19: a Task author's statement of how
 * a Model behaves in that class, loaded from the manifest's `policy` file and
 * created by its factory once per Sample. It is the offline benchmark's Model
 * and never touches a network.
 */

/** What a policy's factory receives: the Sample's own randomness and time. */
export interface PolicyContext {
  /** Forked under the Sample's own stream, so policies re-roll per Sample. */
  readonly rng: Rng;
  readonly clock: Clock;
  /** The draw seed this Sample runs on, also recorded on the Tape. */
  readonly drawSeed: number;
}

/**
 * Loads the manifest's policy file by file URL and calls its factory once with
 * the Sample's `ctx`. Strict, like every Task-authored file: a file that cannot
 * load, a default export that is not a factory, or a factory result that is
 * not a well-formed ModelPort is a `ConfigurationError` naming the file and
 * the field.
 */
export async function loadPolicyModel(
  taskDir: string,
  manifest: TaskManifest,
  ctx: PolicyContext,
): Promise<ModelPort> {
  if (manifest.policy === null) {
    throw new ConfigurationError(
      'the manifest declares no policy, so no Model can be made for this Sample',
    );
  }
  const rel = manifest.policy;
  const abs = path.resolve(taskDir, ...rel.split('/'));
  const module: unknown = await import(pathToFileURL(abs).href).catch((cause: unknown) => {
    throw new ConfigurationError(
      `${rel}: the policy could not be loaded: ${(cause as Error).message}`,
      { cause },
    );
  });
  const factory = (module as { default?: unknown }).default;
  if (typeof factory !== 'function') {
    throw new ConfigurationError(`${rel}: the policy must default-export a factory (ctx) => ModelPort`);
  }
  return checkPort((factory as (context: PolicyContext) => unknown)(ctx), rel);
}

/** Validates a factory's result against the ModelPort shape, naming fields. */
function checkPort(created: unknown, rel: string): ModelPort {
  if (!isPlainObject(created)) {
    throw new ConfigurationError(`${rel}: the policy factory must return a ModelPort object`);
  }
  for (const field of Object.keys(created)) {
    if (field !== 'meta' && field !== 'complete') {
      throw new ConfigurationError(`${rel}: unknown field "${field}" on the ModelPort`);
    }
  }
  if (typeof created['complete'] !== 'function') {
    throw new ConfigurationError(`${rel}: field "complete" must be a function`);
  }
  const meta = created['meta'];
  if (!isPlainObject(meta)) {
    throw new ConfigurationError(`${rel}: field "meta" must be an object`);
  }
  for (const name of ['provider', 'model'] as const) {
    if (typeof meta[name] !== 'string' || meta[name] === '') {
      throw new ConfigurationError(`${rel}: field "meta.${name}" must be a non-empty string`);
    }
  }
  const sampling = meta['sampling'];
  if (!isPlainObject(sampling)) {
    throw new ConfigurationError(`${rel}: field "meta.sampling" must be an object`);
  }
  const temperature = sampling['temperature'];
  if (temperature !== null && (typeof temperature !== 'number' || !Number.isFinite(temperature))) {
    throw new ConfigurationError(`${rel}: field "meta.sampling.temperature" must be a number or null`);
  }
  const maxOutputTokens = sampling['maxOutputTokens'];
  if (typeof maxOutputTokens !== 'number' || !Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) {
    throw new ConfigurationError(`${rel}: field "meta.sampling.maxOutputTokens" must be a positive integer`);
  }
  const reasoningEffort = sampling['reasoningEffort'];
  if (reasoningEffort !== null && reasoningEffort !== 'low' && reasoningEffort !== 'medium') {
    throw new ConfigurationError(`${rel}: field "meta.sampling.reasoningEffort" must be "low", "medium" or null`);
  }
  return created as unknown as ModelPort;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

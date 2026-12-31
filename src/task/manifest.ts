import path from 'node:path';
import { ConfigurationError, isPlainObject, type JsonValue } from '../core/index.ts';

/** The Attribution values of contracts section 18, as `expected.attribution` may spell them. */
export type Attribution =
  | 'not-flaky'
  | 'systematic'
  | 'environment-direct'
  | 'environment-indirect'
  | 'model'
  | 'mixed'
  | 'undetermined';

/** The built-in workspace tools of contracts section 6. */
export type WorkspaceToolName = 'read_file' | 'write_file' | 'list_dir' | 'delete_file';

/** `^[a-z0-9][a-z0-9-]{1,63}$`: the task id (contracts section 5). */
const TASK_ID = /^[a-z0-9][a-z0-9-]{1,63}$/;

/** `^[a-z][a-z0-9_]{0,39}$`: a command name (contracts section 5), and a tool's. */
const COMMAND_NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** `^[A-Z_][A-Z0-9_]*$`: the name of a parent variable an Agent's process may receive (contracts section 24.1). */
const ENVIRONMENT_NAME = /^[A-Z_][A-Z0-9_]*$/;

export interface TaskCommand {
  readonly name: string;
  readonly description: string;
  readonly argv: readonly string[];
  readonly timeoutMs: number;
  readonly retryable: boolean;
}

export interface TaskVerifier {
  readonly argv: readonly string[];
  readonly timeoutMs: number;
}

/** An Action identity for scoring: which tool, and which call of that tool. */
export interface TaskDecidingStep {
  readonly tool: string;
  readonly occurrence: number;
}

export interface TaskExpected {
  readonly attribution: Attribution;
  readonly decidingStep: TaskDecidingStep | null;
  /**
   * The route the expected Attribution is decided by (contracts section 5):
   * `verifier` a verdict that did not reproduce, `replay` Actions that passed
   * when re-issued, `steered` an answer that steered the Model. Null when the
   * Task does not say.
   */
  readonly via: TaskVia | null;
}

/** The routes an expected Environment attribution can be decided by. */
export type TaskVia = 'verifier' | 'replay' | 'steered';

/** How an external Agent's tool is invoked (contracts section 24.2). */
export type AgentToolMode = 'proxied' | 'observed';

/** One tool of an external Agent, as the manifest declares it (contracts section 24.1). */
export interface TaskAgentTool {
  /** The name on the Tape, matching the tool-name pattern. */
  readonly name: string;
  /** The name the Agent knows the tool by. */
  readonly original: string;
  readonly mode: AgentToolMode;
  readonly description: string;
  /** The JSON Schema of the arguments: an object. */
  readonly parameters: JsonValue;
  /** For a proxied tool, its own timeout; null takes the runner's. */
  readonly timeoutMs: number | null;
  /** The marker of contracts section 8. */
  readonly retryable: boolean;
}

/** The command by which FlakeDx invokes one proxied tool (contracts section 24.5). */
export interface TaskToolRunner {
  readonly argv: readonly string[];
  readonly timeoutMs: number;
  /** Parent variables the runner's process receives, beside the allowlist. */
  readonly env: readonly string[];
}

/** An external Agent a Task names instead of a Policy Model (contracts section 24.1). */
export interface TaskAgent {
  readonly kind: 'external';
  readonly argv: readonly string[];
  /** The author's fingerprint of the Agent, recorded on every Tape as its profile. */
  readonly profile: string;
  /** The whole Agent run's timeout. */
  readonly timeoutMs: number;
  /** Parent variables the Agent's process receives, beside the allowlist. */
  readonly env: readonly string[];
  /** Present exactly when a tool is proxied. */
  readonly toolRunner: TaskToolRunner | null;
  readonly tools: readonly TaskAgentTool[];
}

/** The manifest of contracts section 5, after validation. */
export interface TaskManifest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly title: string;
  readonly instruction: string;
  readonly workspace: string;
  readonly ignore: readonly string[];
  readonly maxSteps: number;
  readonly workspaceTools: readonly WorkspaceToolName[];
  readonly commands: readonly TaskCommand[];
  readonly taskTools: string | null;
  readonly verifier: TaskVerifier;
  readonly drawSeed: number;
  readonly volatileFields: readonly string[];
  readonly expected: TaskExpected | null;
  readonly policy: string | null;
  /** The external Agent this Task names, or null when the Task has a Policy Model (contracts section 24.1). */
  readonly agent: TaskAgent | null;
}

/**
 * Parses and validates the manifest text. Pure: whether the paths it names
 * exist is checked by the caller, against the task directory. Every failure
 * is a `ConfigurationError` whose message names the field and the file.
 *
 * Each helper takes the `key` to read and the `field` to name in an error,
 * because inside a nested object the two differ: the key is `name`, the
 * field is `commands[0].name`.
 */
export function parseManifest(manifestPath: string, text: string): TaskManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new ConfigurationError(
      `${manifestPath}: not valid JSON (${cause instanceof Error ? cause.message : cause})`,
      { cause },
    );
  }
  if (!isPlainObject(value)) {
    throw fieldError(manifestPath, 'the manifest', 'a JSON object', shown(value));
  }
  rejectUnknown(manifestPath, '', value, TOP_LEVEL_FIELDS);
  if (value.policy !== undefined && value.agent !== undefined) {
    throw new ConfigurationError(`${manifestPath}: a Task has "policy" or "agent", never both`);
  }
  return {
    schemaVersion: schemaVersion(manifestPath, value),
    id: patternString(manifestPath, value, 'id', TASK_ID),
    title: nonEmptyString(manifestPath, value, 'title'),
    instruction: nonEmptyString(manifestPath, value, 'instruction'),
    workspace: requiredRelativePath(manifestPath, value, 'workspace'),
    ignore: optionalListOf(manifestPath, value, 'ignore', relativeEntry),
    maxSteps: integerAtLeast(manifestPath, value, 'maxSteps', 1),
    workspaceTools: workspaceTools(manifestPath, value),
    commands: commands(manifestPath, value),
    taskTools: optionalRelativePath(manifestPath, value, 'taskTools'),
    verifier: verifier(manifestPath, value),
    drawSeed: drawSeed(manifestPath, value),
    volatileFields: uniqueNonEmpty(manifestPath, value, 'volatileFields'),
    expected: expected(manifestPath, value),
    policy: optionalRelativePath(manifestPath, value, 'policy', '.mts'),
    agent: agent(manifestPath, value),
  };
}

function schemaVersion(manifestPath: string, value: Record<string, unknown>): 1 {
  const version = requireField(manifestPath, value, 'schemaVersion');
  if (version !== 1) throw fieldError(manifestPath, 'schemaVersion', '1', shown(version));
  return 1;
}

function workspaceTools(manifestPath: string, value: Record<string, unknown>): WorkspaceToolName[] {
  const tools = listOf(manifestPath, value, 'workspaceTools', oneOfThe(WORKSPACE_TOOLS));
  const duplicated = duplicatedIn(tools);
  if (duplicated !== undefined) {
    throw new ConfigurationError(`${manifestPath}: field "workspaceTools" lists "${duplicated}" twice`);
  }
  return tools as WorkspaceToolName[];
}

function commands(manifestPath: string, value: Record<string, unknown>): TaskCommand[] {
  const list = requireField(manifestPath, value, 'commands');
  if (!Array.isArray(list)) throw fieldError(manifestPath, 'commands', 'an array', shown(list));
  const commands = list.map((entry, index) => {
    const field = `commands[${index}]`;
    if (!isPlainObject(entry)) throw fieldError(manifestPath, field, 'an object', shown(entry));
    rejectUnknown(manifestPath, field, entry, COMMAND_FIELDS);
    return {
      name: patternString(manifestPath, entry, 'name', COMMAND_NAME, `${field}.name`),
      description: nonEmptyString(manifestPath, entry, 'description', `${field}.description`),
      argv: argvField(manifestPath, entry, 'argv', `${field}.argv`),
      timeoutMs: integerAtLeast(manifestPath, entry, 'timeoutMs', 1, `${field}.timeoutMs`),
      retryable: entry.retryable === undefined ? false : booleanField(manifestPath, entry, 'retryable', `${field}.retryable`),
    } satisfies TaskCommand;
  });
  const duplicated = duplicatedIn(commands.map((command) => command.name));
  if (duplicated !== undefined) {
    throw new ConfigurationError(`${manifestPath}: field "commands" lists the name "${duplicated}" twice`);
  }
  return commands;
}

function verifier(manifestPath: string, value: Record<string, unknown>): TaskVerifier {
  const entry = requireField(manifestPath, value, 'verifier');
  if (!isPlainObject(entry)) throw fieldError(manifestPath, 'verifier', 'an object', shown(entry));
  rejectUnknown(manifestPath, 'verifier', entry, VERIFIER_FIELDS);
  return {
    argv: argvField(manifestPath, entry, 'argv', 'verifier.argv'),
    timeoutMs: integerAtLeast(manifestPath, entry, 'timeoutMs', 1, 'verifier.timeoutMs'),
  };
}

function drawSeed(manifestPath: string, value: Record<string, unknown>): number {
  const seed = requireField(manifestPath, value, 'drawSeed');
  if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) {
    throw fieldError(manifestPath, 'drawSeed', 'an integer in [0, 2^32)', shown(seed));
  }
  return seed;
}

/**
 * The `agent` block (contracts section 24.1): an external Agent in place of
 * the reference one. Every default is filled here, so nothing downstream
 * reads a missing field: an original name is the tool's own, a description is
 * its name, parameters are an empty object schema, a timeout is the runner's.
 */
function agent(manifestPath: string, value: Record<string, unknown>): TaskAgent | null {
  if (value.agent === undefined) return null;
  if (!isPlainObject(value.agent)) throw fieldError(manifestPath, 'agent', 'an object', shown(value.agent));
  const block = value.agent;
  const field = (key: string): string => `agent.${key}`;
  rejectUnknown(manifestPath, 'agent', block, AGENT_FIELDS);
  if (block.kind !== 'external') {
    throw fieldError(manifestPath, field('kind'), '"external"', shown(block.kind));
  }
  const tools = agentTools(manifestPath, block);
  const runner = toolRunner(manifestPath, block, tools.some((tool) => tool.mode === 'proxied'));
  return {
    kind: 'external',
    argv: argvField(manifestPath, block, 'argv', field('argv')),
    profile: nonEmptyString(manifestPath, block, 'profile', field('profile')),
    timeoutMs: integerAtLeast(manifestPath, block, 'timeoutMs', 1, field('timeoutMs')),
    env: variableNames(manifestPath, block, 'env'),
    toolRunner: runner,
    tools,
  };
}

/** The Agent's tools, each validated and defaulted; names and original names unique, no name a workspace tool's. */
function agentTools(manifestPath: string, block: Record<string, unknown>): TaskAgentTool[] {
  if (block.tools === undefined) return [];
  const list = requireField(manifestPath, block, 'tools', 'agent.tools');
  if (!Array.isArray(list)) throw fieldError(manifestPath, 'agent.tools', 'an array', shown(list));
  const tools = list.map((entry, index) => {
    const field = `agent.tools[${index}]`;
    if (!isPlainObject(entry)) throw fieldError(manifestPath, field, 'an object', shown(entry));
    rejectUnknown(manifestPath, field, entry, AGENT_TOOL_FIELDS);
    const name = patternString(manifestPath, entry, 'name', COMMAND_NAME, `${field}.name`);
    if ((WORKSPACE_TOOLS as readonly string[]).includes(name)) {
      throw new ConfigurationError(
        `${manifestPath}: field "${field}.name" must not be a workspace tool's name, got "${name}"`,
      );
    }
    const mode = requireField(manifestPath, entry, 'mode', `${field}.mode`);
    if (mode !== 'proxied' && mode !== 'observed') {
      throw fieldError(manifestPath, `${field}.mode`, 'one of "proxied", "observed"', shown(mode));
    }
    return {
      name,
      original: entry.original === undefined ? name : nonEmptyString(manifestPath, entry, 'original', `${field}.original`),
      mode,
      description: entry.description === undefined ? name : nonEmptyString(manifestPath, entry, 'description', `${field}.description`),
      parameters: entry.parameters === undefined ? { type: 'object' } : objectField(manifestPath, entry, 'parameters', `${field}.parameters`),
      timeoutMs: entry.timeoutMs === undefined ? null : integerAtLeast(manifestPath, entry, 'timeoutMs', 1, `${field}.timeoutMs`),
      retryable: entry.retryable === undefined ? false : booleanField(manifestPath, entry, 'retryable', `${field}.retryable`),
    } satisfies TaskAgentTool;
  });
  const byName = duplicatedIn(tools.map((tool) => tool.name));
  if (byName !== undefined) {
    throw new ConfigurationError(`${manifestPath}: field "agent.tools" gives the name "${byName}" to two tools`);
  }
  const byOriginal = duplicatedIn(tools.map((tool) => tool.original));
  if (byOriginal !== undefined) {
    throw new ConfigurationError(`${manifestPath}: field "agent.tools" gives the original name "${byOriginal}" to two tools`);
  }
  return tools;
}

/** The Tool runner: required exactly when a tool is proxied (contracts section 24.1). */
function toolRunner(manifestPath: string, block: Record<string, unknown>, anyProxied: boolean): TaskToolRunner | null {
  if (block.toolRunner === undefined) {
    if (anyProxied) {
      throw new ConfigurationError(
        `${manifestPath}: field "agent.toolRunner" is missing: a proxied tool is invoked through the runner`,
      );
    }
    return null;
  }
  const entry = block.toolRunner;
  if (!isPlainObject(entry)) throw fieldError(manifestPath, 'agent.toolRunner', 'an object', shown(entry));
  rejectUnknown(manifestPath, 'agent.toolRunner', entry, TOOL_RUNNER_FIELDS);
  if (!anyProxied) {
    throw new ConfigurationError(
      `${manifestPath}: field "agent.toolRunner" names a runner, and no tool of "agent.tools" is proxied`,
    );
  }
  return {
    argv: argvField(manifestPath, entry, 'argv', 'agent.toolRunner.argv'),
    timeoutMs: integerAtLeast(manifestPath, entry, 'timeoutMs', 1, 'agent.toolRunner.timeoutMs'),
    env: variableNames(manifestPath, entry, 'env', 'agent.toolRunner'),
  };
}

/** An optional list of parent variable names, each well-formed and listed once. */
function variableNames(manifestPath: string, value: Record<string, unknown>, key: string, prefix = 'agent'): string[] {
  if (value[key] === undefined) return [];
  const field = `${prefix}.${key}`;
  const list = listOf(manifestPath, value, key, environmentName, field);
  const duplicated = duplicatedIn(list);
  if (duplicated !== undefined) {
    throw new ConfigurationError(`${manifestPath}: field "${field}" lists "${duplicated}" twice`);
  }
  return list;
}

const environmentName: EntryCheck = (manifestPath, field, entry) => {
  if (typeof entry !== 'string' || !ENVIRONMENT_NAME.test(entry)) {
    throw fieldError(manifestPath, field, 'an environment variable name (upper case, digits and underscores)', shown(entry));
  }
  return entry;
};

/** An optional field that must be a plain object when present: a JSON Schema object. */
function objectField(manifestPath: string, value: Record<string, unknown>, key: string, field: string): JsonValue {
  const entry = requireField(manifestPath, value, key, field);
  if (!isPlainObject(entry)) throw fieldError(manifestPath, field, 'an object', shown(entry));
  // Checked to be a plain object; what it holds is between the Model and the tool.
  return entry as unknown as JsonValue;
}

function expected(manifestPath: string, value: Record<string, unknown>): TaskExpected | null {
  if (value.expected === undefined) return null;
  if (!isPlainObject(value.expected)) throw fieldError(manifestPath, 'expected', 'an object', shown(value.expected));
  rejectUnknown(manifestPath, 'expected', value.expected, EXPECTED_FIELDS);
  const entry = value.expected;
  if (entry.attribution === undefined) {
    throw new ConfigurationError(`${manifestPath}: field "expected.attribution" is missing`);
  }
  return {
    attribution: oneOfThe(ATTRIBUTIONS)(manifestPath, 'expected.attribution', entry.attribution) as Attribution,
    decidingStep: decidingStep(manifestPath, entry),
    via:
      entry.via === undefined
        ? null
        : (oneOfThe(VIA_ROUTES)(manifestPath, 'expected.via', entry.via) as TaskVia),
  };
}

function decidingStep(manifestPath: string, value: Record<string, unknown>): TaskDecidingStep | null {
  if (value.decidingStep === undefined) {
    throw new ConfigurationError(`${manifestPath}: field "expected.decidingStep" is missing`);
  }
  if (value.decidingStep === null) return null;
  if (!isPlainObject(value.decidingStep)) {
    throw fieldError(manifestPath, 'expected.decidingStep', 'null or an object', shown(value.decidingStep));
  }
  const step = value.decidingStep;
  rejectUnknown(manifestPath, 'expected.decidingStep', step, DECIDING_STEP_FIELDS);
  return {
    tool: nonEmptyString(manifestPath, step, 'tool', 'expected.decidingStep.tool'),
    occurrence: integerAtLeast(manifestPath, step, 'occurrence', 1, 'expected.decidingStep.occurrence'),
  };
}

function argvField(
  manifestPath: string,
  value: Record<string, unknown>,
  key: string,
  field: string,
): string[] {
  const argv = requireField(manifestPath, value, key, field);
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((item) => typeof item !== 'string')) {
    throw fieldError(manifestPath, field, 'a non-empty array of strings', shown(argv));
  }
  return argv;
}

function patternString(
  manifestPath: string,
  value: Record<string, unknown>,
  key: string,
  pattern: RegExp,
  field = key,
): string {
  const text = requireField(manifestPath, value, key, field);
  if (typeof text !== 'string' || !pattern.test(text)) {
    throw fieldError(manifestPath, field, `a string matching ${pattern}`, shown(text));
  }
  return text;
}

function nonEmptyString(manifestPath: string, value: Record<string, unknown>, key: string, field = key): string {
  const text = requireField(manifestPath, value, key, field);
  if (typeof text !== 'string' || text === '') {
    throw fieldError(manifestPath, field, 'a non-empty string', shown(text));
  }
  return text;
}

function booleanField(manifestPath: string, value: Record<string, unknown>, key: string, field: string): boolean {
  const flag = requireField(manifestPath, value, key, field);
  if (typeof flag !== 'boolean') throw fieldError(manifestPath, field, 'a boolean', shown(flag));
  return flag;
}

function integerAtLeast(
  manifestPath: string,
  value: Record<string, unknown>,
  key: string,
  minimum: number,
  field = key,
): number {
  const number = requireField(manifestPath, value, key, field);
  if (typeof number !== 'number' || !Number.isInteger(number) || number < minimum) {
    throw fieldError(manifestPath, field, `an integer >= ${minimum}`, shown(number));
  }
  return number;
}

function listOf<T extends string>(
  manifestPath: string,
  value: Record<string, unknown>,
  key: string,
  checkEntry: EntryCheck,
  field = key,
): T[] {
  const list = requireField(manifestPath, value, key, field);
  if (!Array.isArray(list)) throw fieldError(manifestPath, field, 'an array', shown(list));
  return list.map((entry, index) => checkEntry(manifestPath, `${field}[${index}]`, entry)) as T[];
}

function optionalListOf(
  manifestPath: string,
  value: Record<string, unknown>,
  key: string,
  checkEntry: EntryCheck,
): string[] {
  if (value[key] === undefined) return [];
  return listOf(manifestPath, value, key, checkEntry);
}

function uniqueNonEmpty(manifestPath: string, value: Record<string, unknown>, key: string): string[] {
  const list = optionalListOf(manifestPath, value, key, nonEmptyEntry);
  const duplicated = duplicatedIn(list);
  if (duplicated !== undefined) {
    throw new ConfigurationError(`${manifestPath}: field "${key}" lists "${duplicated}" twice`);
  }
  return list;
}

type EntryCheck = (manifestPath: string, field: string, entry: unknown) => string;

const nonEmptyEntry: EntryCheck = (manifestPath, field, entry) => {
  if (typeof entry !== 'string' || entry === '') {
    throw fieldError(manifestPath, field, 'a non-empty string', shown(entry));
  }
  return entry;
};

const oneOfThe =
  (allowed: readonly string[]): EntryCheck =>
  (manifestPath, field, entry) => {
    if (typeof entry !== 'string' || !allowed.includes(entry)) {
      throw fieldError(manifestPath, field, `one of ${allowed.map((item) => `"${item}"`).join(', ')}`, shown(entry));
    }
    return entry;
  };

/** A path field that must be present: the workspace. */
function requiredRelativePath(manifestPath: string, value: Record<string, unknown>, key: string): string {
  return relativeEntry(manifestPath, key, requireField(manifestPath, value, key));
}

/** A path field that may be absent: `taskTools` and `policy`. */
function optionalRelativePath(
  manifestPath: string,
  value: Record<string, unknown>,
  key: string,
  extension?: string,
): string | null {
  if (value[key] === undefined) return null;
  const entry = value[key];
  if (typeof entry !== 'string') throw fieldError(manifestPath, key, 'a string', shown(entry));
  const normalised = relativeEntry(manifestPath, key, entry);
  if (extension !== undefined && !normalised.endsWith(extension)) {
    throw fieldError(manifestPath, key, `a path ending in ${extension}`, shown(entry));
  }
  return normalised;
}

/** One entry of `ignore`, or the `workspace` path: relative, no colon, no `..` segment. */
function relativeEntry(manifestPath: string, field: string, entry: unknown): string {
  if (typeof entry !== 'string' || entry === '') {
    throw fieldError(manifestPath, field, 'a non-empty relative path', shown(entry));
  }
  if (entry.startsWith('/') || entry.startsWith('\\') || path.isAbsolute(entry)) {
    throw fieldError(manifestPath, field, 'a relative path', shown(entry));
  }
  if (entry.includes(':')) {
    throw fieldError(manifestPath, field, 'a path without ":"', shown(entry));
  }
  const segments = entry.split(/[\\/]/).filter((segment) => segment !== '.' && segment !== '');
  if (segments.length === 0 || segments.some((segment) => segment === '..')) {
    throw fieldError(manifestPath, field, 'a path inside the task directory', shown(entry));
  }
  return segments.join('/');
}

function requireField(
  manifestPath: string,
  value: Record<string, unknown>,
  key: string,
  field = key,
): unknown {
  if (value[key] === undefined) {
    throw new ConfigurationError(`${manifestPath}: field "${field}" is missing`);
  }
  return value[key];
}

function rejectUnknown(
  manifestPath: string,
  prefix: string,
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      const field = prefix === '' ? key : `${prefix}.${key}`;
      throw new ConfigurationError(`${manifestPath}: unknown field "${field}"`);
    }
  }
}

function duplicatedIn(values: string[]): string | undefined {
  return values.find((value, index) => values.indexOf(value) !== index);
}

function fieldError(manifestPath: string, field: string, expected: string, got: string): ConfigurationError {
  return new ConfigurationError(`${manifestPath}: field "${field}" must be ${expected}, got ${got}`);
}

function shown(value: unknown): string {
  const text = typeof value === 'string' ? JSON.stringify(value) : String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

const WORKSPACE_TOOLS: readonly string[] = ['read_file', 'write_file', 'list_dir', 'delete_file'];

const ATTRIBUTIONS: readonly string[] = [
  'not-flaky',
  'systematic',
  'environment-direct',
  'environment-indirect',
  'model',
  'mixed',
  'undetermined',
];

const TOP_LEVEL_FIELDS = new Set([
  'schemaVersion',
  'id',
  'title',
  'instruction',
  'workspace',
  'ignore',
  'maxSteps',
  'workspaceTools',
  'commands',
  'taskTools',
  'verifier',
  'drawSeed',
  'volatileFields',
  'expected',
  'policy',
  'agent',
]);

const AGENT_FIELDS = new Set(['kind', 'argv', 'profile', 'timeoutMs', 'env', 'toolRunner', 'tools']);
const AGENT_TOOL_FIELDS = new Set(['name', 'original', 'mode', 'description', 'parameters', 'timeoutMs', 'retryable']);
const TOOL_RUNNER_FIELDS = new Set(['argv', 'timeoutMs', 'env']);

const COMMAND_FIELDS = new Set(['name', 'description', 'argv', 'timeoutMs', 'retryable']);
const VERIFIER_FIELDS = new Set(['argv', 'timeoutMs']);
const EXPECTED_FIELDS = new Set(['attribution', 'decidingStep', 'via']);

/** The values `expected.via` accepts, the three routes to an Environment verdict. */
const VIA_ROUTES: readonly string[] = ['verifier', 'replay', 'steered'];
const DECIDING_STEP_FIELDS = new Set(['tool', 'occurrence']);

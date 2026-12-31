import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { sha256Hex, withFsRetry, type Services } from '../core/index.ts';
import type { TaskAgentTool } from '../task/index.ts';
import type { ChildPlan } from './child-plan.ts';
import { runChild } from './child.ts';
import { childEnvironmentFor, type ChildLaunch } from './launch.ts';
import { childObservation, isChildError } from './observation.ts';
import type { Tool, ToolResult } from './create.ts';

/** What one proxied tool needs: the runner's launch plan and timeout, and the launch every child shares. */
export interface ProxiedToolDeps extends ChildLaunch {
  /** Resolved before any Sample starts, so a runner that cannot start is found early. */
  readonly plan: ChildPlan;
  /** The runner's own timeout: the default of every proxied tool's (contracts section 24.1). */
  readonly defaultTimeoutMs: number;
}

/** The variable that names the tool (contracts section 24.5). */
export const TOOL_NAME_VARIABLE = 'FLAKEDX_TOOL_NAME';
/** The variable that names the file holding the call's arguments. */
export const TOOL_ARGS_VARIABLE = 'FLAKEDX_TOOL_ARGS';
/** The variable that names the file the runner writes its result to. */
export const TOOL_RESULT_VARIABLE = 'FLAKEDX_TOOL_RESULT';

/**
 * A proxied tool of an external Agent (contracts sections 24.2 and 24.5): a
 * `Tool` of the Sample's tool set like a named command, whose invocation runs
 * the Tool runner as a child. Because it is a `Tool`, a Scripted replay and a
 * Probe invoke it through the code they already have, with no Model involved.
 *
 * The call's arguments go through a file and never on the command line: they
 * are Model-supplied text. The result comes back through a file and not
 * stdout: a child's stdout is capped at 16,000 characters and encoded in the
 * platform's own code page, and a tool's answer is neither.
 */
export function proxiedTool(tool: TaskAgentTool, deps: ProxiedToolDeps): Tool {
  const timeoutMs = tool.timeoutMs ?? deps.defaultTimeoutMs;
  return {
    declaration: { name: tool.name, description: tool.description, parameters: tool.parameters },
    retryable: tool.retryable,
    invoke: async (args): Promise<ToolResult> => {
      // One fresh seed per invocation, from the stream a named command draws
      // from, so a replay re-rolls exactly what a Run rolled.
      const seed = deps.seeds.int(2 ** 32);
      // The directory is derived, not drawn: unique for this sandbox and this
      // seed, under the short root, and gone when the call is over.
      const callDir = path.join(os.tmpdir(), 'fdx', 'tool', sha256Hex(`${deps.sandbox}\n${seed}`).slice(0, 24));
      const argsFile = path.join(callDir, 'args.json');
      const resultFile = path.join(callDir, 'result.json');
      await withFsRetry(deps.services, () => mkdir(callDir, { recursive: true }));
      try {
        await withFsRetry(deps.services, () => writeFile(argsFile, `${JSON.stringify(args)}\n`, 'utf8'));
        const result = await runChild(deps.services, {
          plan: deps.plan,
          cwd: deps.sandbox,
          env: childEnvironmentFor(deps, seed, {
            [TOOL_NAME_VARIABLE]: tool.name,
            [TOOL_ARGS_VARIABLE]: argsFile,
            [TOOL_RESULT_VARIABLE]: resultFile,
          }),
          timeoutMs,
        });
        if (isChildError(result)) return { text: childObservation(result), isError: true };
        const parsed = await readResult(deps.services, resultFile);
        if (parsed === null) {
          return {
            text:
              `the runner for tool "${tool.name}" ended without writing a result to its result file\n` +
              childObservation(result),
            isError: true,
          };
        }
        return parsed;
      } finally {
        await rm(callDir, { recursive: true, force: true });
      }
    },
  };
}

/**
 * The runner's result: one JSON object, `text` a string, `isError` optional.
 * Null when the file is absent, unreadable, or anything else: the Observation
 * then says so, rather than guessing.
 */
async function readResult(services: Services, resultFile: string): Promise<ToolResult | null> {
  let text: string;
  try {
    text = await withFsRetry(services, () => fs.promises.readFile(resultFile, 'utf8'));
  } catch {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.text !== 'string') return null;
  if (record.isError !== undefined && typeof record.isError !== 'boolean') return null;
  return { text: record.text, isError: record.isError === true };
}

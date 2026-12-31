/**
 * The one placeholder a manifest's `agent.argv` and `agent.toolRunner.argv`
 * may carry (contracts section 24.1): the Task's own directory, absolute. An
 * Agent's code lives beside the workspace it works on, not inside it, and its
 * working directory must be the sandbox; so the manifest names the directory
 * and FlakeDx fills it in. No other text is touched: argv is the manifest's,
 * never a Model's.
 */
export function resolveTaskDirIn(argv: readonly string[], taskDir: string): string[] {
  return argv.map((argument) => argument.replaceAll('${FLAKEDX_TASK_DIR}', taskDir));
}

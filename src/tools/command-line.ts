/**
 * The `cmd.exe /d /s /c` command line for a `.cmd` or `.bat` program
 * (contracts section 7). Built only from the manifest's own argv: no
 * Model-supplied text can ever reach it, because a named command takes no
 * arguments.
 *
 * Verified against a real `cmd.exe /d /s /c` run: with `/s`, cmd strips the one
 * outer pair of quotes and executes what remains, so the line is every argument
 * quoted, joined with spaces, wrapped in exactly one more pair. An argument's
 * own quotes are doubled, the batch-file convention. An argument ending in a
 * backslash is left alone: manifest argv are trusted, and backslash games help
 * only the executable-and-batch misparse case, not the batch itself.
 */
export function buildCommandLine(argv: readonly string[]): string {
  return `"${argv.map(quoteCmdArgument).join(' ')}"`;
}

/** One argument of a `cmd.exe` command line: always quoted, quotes doubled. */
function quoteCmdArgument(argument: string): string {
  if (argument === '') return '""';
  return `"${argument.replace(/"/g, '""')}"`;
}

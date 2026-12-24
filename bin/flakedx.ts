#!/usr/bin/env node
// The FlakeDx command line's entry point (contracts section 20). Node 25 loads
// this .ts file directly; the exit code is set, not passed to process.exit,
// so pending socket teardown finishes first.
const { runCli } = await import('../src/cli/index.ts');
process.exitCode = await runCli(process.argv.slice(2));

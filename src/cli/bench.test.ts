import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import {
  LIVE_LABEL,
  LIVE_NOTE,
  SIMULATION_LABEL,
  liveResult,
  offlineResult,
  saveResult,
  type BenchReplicate,
  type BenchResult,
} from '../bench/index.ts';
import { parseArgs, USAGE } from './args.ts';
import { runCli } from './index.ts';

// The three `bench` commands through the command line (contracts section 20):
// the grammar as a pure function, then the dispatch in process, then the bin
// entry spawned the way a user runs it. `bench live` against a provider is
// spawned in `spawn.test.ts`, where the stubbed provider lives.

type T = import('node:test').TestContext;

const BIN = path.resolve(import.meta.dirname, '../../bin/flakedx.ts');
const STEP = { tool: 'build_report', occurrence: 1 } as const;

function fakeIo(): { out: string[]; err: string[]; io: import('./index.ts').CliIo } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (line) => out.push(line), err: (line) => err.push(line) } };
}

function makeDir(t: T, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function virtualServices(): Services {
  const time = createVirtualTime();
  return { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
}

/** A Task whose policy writes one file and finishes, and whose Verifier always passes: not-flaky on every draw. */
function writePassingTask(dir: string, id: string): string {
  fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), 'process.exit(0);\n');
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      title: `Task ${id}`,
      instruction: 'Write done.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 4,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      expected: { attribution: 'not-flaky', decidingStep: null },
      policy: './policy.mts',
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'policy.mts'),
    [
      'export default () => {',
      '  let call = 0;',
      '  return {',
      "    meta: { provider: 'policy', model: 'fixture-policy',",
      '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '    complete: async () => {',
      '      call += 1;',
      '      if (call === 1) {',
      '        return {',
      "          decision: { text: 'Writing done.txt.', actions: [{ id: 'c-1', name: 'write_file', args: { path: 'done.txt', content: 'x' } }], malformed: null },",
      '          raw: null,',
      '          usage: { inputTokens: 10, outputTokens: 5 },',
      "          stopReason: 'tool_calls',",
      '        };',
      '      }',
      "      return { decision: { text: 'Done.', actions: [], malformed: null }, raw: null, usage: { inputTokens: 10, outputTokens: 5 }, stopReason: 'end' };",
      '    },',
      '  };',
      '};',
    ].join('\n'),
  );
  return dir;
}

/** A result file on disk for `taskId`, from replicates; answers the file's path. */
async function writeResultFile(
  outDir: string,
  taskId: string,
  expected: BenchReplicate['expected'],
  decidingStep: BenchReplicate['decidingExpected'],
  overrides: readonly Partial<BenchReplicate>[],
): Promise<string> {
  const replicates: BenchReplicate[] = overrides.map((one, index) => ({
    diagnosisId: `d-${String(index + 1).padStart(12, '0')}`,
    attribution: expected,
    expected,
    correct: true,
    decidingExpected: decidingStep,
    decidingActual: decidingStep,
    decidingRank: decidingStep === null ? null : 1,
    cost: { requests: 20, tokens: 300, durationMs: 1000 },
    complete: true,
    stopped: null,
    decidingNamed: decidingStep !== null,
    voids: 0,
    ...one,
  }));
  const result: BenchResult = offlineResult(
    {
      taskId,
      // A well-formed stand-in: 64 hex characters.
      taskHash: '0123456789abcdef'.repeat(4),
      config: {
        k: 10, maxStage: '2', provider: null, model: null, maxRequests: null,
        scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30,
      },
      replicates,
    },
    '0.1.0',
  );
  return saveResult(virtualServices(), outDir, result);
}

/** A live result file on disk for `taskId`: what `bench live` writes, one scored and correct replicate. */
async function writeLiveResultFile(
  outDir: string,
  taskId: string,
  expected: BenchReplicate['expected'],
  decidingStep: BenchReplicate['decidingExpected'],
): Promise<string> {
  const result: BenchResult = liveResult(
    {
      taskId,
      taskHash: '0123456789abcdef'.repeat(4),
      config: {
        k: 8, maxStage: '2', provider: 'groq', model: 'openai/gpt-oss-20b', maxRequests: 60,
        scriptedReplays: 12, probeFailingReps: 20, probeOtherReps: 5, probeOtherKeys: 30,
      },
      provider: 'groq',
      model: 'openai/gpt-oss-20b',
      replicates: [
        {
          diagnosisId: 'd-000000000001',
          attribution: expected,
          expected,
          correct: true,
          decidingExpected: decidingStep,
          decidingActual: decidingStep,
          decidingRank: decidingStep === null ? null : 1,
          cost: { requests: 9, tokens: 4100, durationMs: 52_000 },
          complete: true,
          stopped: null,
          decidingNamed: decidingStep !== null,
          voids: 1,
        },
      ],
    },
    '0.1.0',
  );
  return saveResult(virtualServices(), outDir, result);
}

// ---- the grammar --------------------------------------------------------------

test('bench offline parses its three flags, each optional', () => {
  assert.deepEqual(parseArgs(['bench', 'offline', '--tasks', 'seeded', '--replicates', '30', '--out', 'bench-runs']), {
    kind: 'bench-offline',
    tasksDir: 'seeded',
    replicates: 30,
    outDir: 'bench-runs',
  });
  assert.deepEqual(parseArgs(['bench', 'offline']), { kind: 'bench-offline', tasksDir: undefined, replicates: undefined, outDir: undefined });
});

test('bench report takes one or more result files, and --markdown or nothing', () => {
  assert.deepEqual(parseArgs(['bench', 'report', 'a.json']), { kind: 'bench-report', files: ['a.json'], markdown: undefined });
  assert.deepEqual(parseArgs(['bench', 'report', 'a.json', 'b.json', '--markdown']), {
    kind: 'bench-report',
    files: ['a.json', 'b.json'],
    markdown: true,
  });
  // The flag may come anywhere.
  assert.deepEqual(parseArgs(['bench', 'report', '--markdown', 'a.json']), { kind: 'bench-report', files: ['a.json'], markdown: true });
});

test('usage errors name the mistake: the subcommand, a flag, a value, a count', () => {
  const cases: [string[], RegExp][] = [
    [['bench'], /bench needs a subcommand: offline, live or report/],
    [['bench', 'wat'], /unknown bench subcommand "wat"/],
    [['bench', 'offline', 'tasks'], /unexpected argument "tasks": bench offline takes no positional argument/],
    [['bench', 'offline', '--tasks'], /--tasks needs a value/],
    [['bench', 'offline', '--replicates', '0'], /--replicates must be an integer of at least 1, got "0"/],
    [['bench', 'offline', '--replicates', 'x'], /--replicates must be an integer of at least 1, got "x"/],
    [['bench', 'offline', '--replicates', '-3'], /--replicates must be an integer of at least 1, got "-3"/],
    [['bench', 'offline', '--markdown'], /unknown flag "--markdown" for bench offline/],
    [['bench', 'offline', '--k', '4'], /unknown flag "--k" for bench offline/],
    [['bench', 'offline', '--provider', 'groq'], /unknown flag "--provider" for bench offline/],
    [['bench', 'live'], /bench live needs at least one Task directory/],
    [['bench', 'live', '--k', '8'], /bench live needs at least one Task directory/],
    [['bench', 'live', 'tasks/x', '--k', '0'], /--k must be an integer of at least 1, got "0"/],
    [['bench', 'live', 'tasks/x', '--max-requests', 'x'], /--max-requests must be an integer of at least 1, got "x"/],
    [['bench', 'live', 'tasks/x', '--replicates', '2'], /unknown flag "--replicates" for bench live/],
    [['bench', 'live', 'tasks/x', '--markdown'], /unknown flag "--markdown" for bench live/],
    [['bench', 'live', 'tasks/x', '--provider'], /--provider needs a value/],
    [['bench', 'report'], /bench report needs at least one result file/],
    [['bench', 'report', 'a.json', '--out', 'x'], /unknown flag "--out" for bench report/],
  ];
  for (const [argv, pattern] of cases) {
    const parsed = parseArgs(argv);
    assert.equal(parsed.kind, 'usage-error', argv.join(' '));
    assert.match((parsed as { message: string }).message, pattern);
  }
});

test('bench live parses its Task directories and its five flags; only the directories are required', () => {
  assert.deepEqual(
    parseArgs([
      'bench', 'live', 'live-tasks/control', 'tasks/flaky-verifier-a',
      '--provider', 'groq', '--model', 'openai/gpt-oss-20b', '--k', '8', '--max-requests', '60', '--out', 'runs/bench/live',
    ]),
    {
      kind: 'bench-live',
      taskDirs: ['live-tasks/control', 'tasks/flaky-verifier-a'],
      provider: 'groq',
      model: 'openai/gpt-oss-20b',
      k: 8,
      maxRequests: 60,
      outDir: 'runs/bench/live',
      baseUrl: undefined,
      ledgerPath: undefined,
    },
  );
  // A flag may come before the directories it belongs beside, and each may be left out.
  assert.deepEqual(parseArgs(['bench', 'live', '--k', '4', 'a']), {
    kind: 'bench-live',
    taskDirs: ['a'],
    provider: undefined,
    model: undefined,
    k: 4,
    maxRequests: undefined,
    outDir: undefined,
    baseUrl: undefined,
    ledgerPath: undefined,
  });
});

test('the usage prints the three bench commands beside diagnose and show', () => {
  assert.match(USAGE, /flakedx bench offline \[--tasks DIR\] \[--replicates N\] \[--out DIR\]/);
  assert.match(USAGE, /flakedx bench live <task-dir>\.\.\. \[--provider NAME\] \[--model ID\] \[--k N\] \[--max-requests N\] \[--out DIR\]/);
  assert.match(USAGE, /flakedx bench report <result-file>\.\.\. \[--markdown\]/);
  // What the earlier tests pinned still holds.
  assert.ok(USAGE.startsWith('usage: flakedx diagnose'));
  assert.match(USAGE, /flakedx show <diagnosis-dir>/);
});

// ---- bench report, in process --------------------------------------------------

test('bench report prints the score table from result files alone, and exits 0', async (t) => {
  const out = makeDir(t, 'fdx-cli-report-');
  const alpha = await writeResultFile(out, 'alpha', 'environment-direct', STEP, [
    {},
    { diagnosisId: 'd-000000000002' },
    // Every Run passed on this draw: honestly not-flaky, where Environment (direct) was expected.
    { diagnosisId: 'd-000000000003', attribution: 'not-flaky', correct: false, decidingActual: null, decidingRank: null, decidingNamed: false },
  ]);
  const beta = await writeResultFile(out, 'beta', 'model', null, [{}]);

  const { out: lines, err, io } = fakeIo();
  assert.equal(await runCli(['bench', 'report', alpha, beta], io), 0);
  assert.deepEqual(err, []);
  assert.equal(lines[0], 'FlakeDx offline benchmark: score table');
  assert.equal(lines[1], "What this is: simulation against each Task's Policy Model.");
  assert.ok(lines[2]?.includes('It is NOT an accuracy on real Models.'));
  assert.ok(lines.includes('Per Task (2 Tasks; 4 replicates, 4 scored, 0 not scored)'));
  assert.ok(lines.includes('    Attribution correct: 2 of 3 scored (66.67%; 95% Wilson 20.77% to 93.85%)'));
  assert.ok(lines.includes('    expected environment-direct, read as not-flaky: 1 of 3 (33.33%; 95% Wilson 6.15% to 79.23%)'));
  // The last line is a line of the table, not a blank one.
  assert.equal(lines.at(-1), 'Not scored: 0 of 4 replicates');
});

test('bench report --markdown prints the same table as Markdown', async (t) => {
  const out = makeDir(t, 'fdx-cli-report-md-');
  const file = await writeResultFile(out, 'alpha', 'environment-direct', STEP, [{}]);
  const { out: lines, io } = fakeIo();
  assert.equal(await runCli(['bench', 'report', file, '--markdown'], io), 0);
  assert.equal(lines[0], '# FlakeDx offline benchmark: score table');
  assert.ok(lines.includes("**What this is: simulation against each Task's Policy Model.**"));
  assert.ok(lines.includes('| alpha | environment-direct | build_report (call 1) | 1 | 1 | 1 of 1 scored (100.00%; 95% Wilson 20.65% to 100.00%) | 1 | 1 | 0 | 0 | 0 | 20 | 300 | 1.0 s |'));
});

test('bench report exits 1, scoring nothing, for files it must not pool', async (t) => {
  const out = makeDir(t, 'fdx-cli-report-refuse-');
  const alpha = await writeResultFile(out, 'alpha', 'environment-direct', STEP, [{}]);
  const beta = await writeResultFile(out, 'beta', 'environment-direct', STEP, [{}]);

  // The same Task twice, from two files: a copy of alpha's.
  const copy = path.join(out, 'again', 'result.json');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(alpha, copy);
  const twice = fakeIo();
  assert.equal(await runCli(['bench', 'report', alpha, beta, copy], twice.io), 1);
  assert.deepEqual(twice.out, [], 'nothing is scored');
  assert.equal(
    twice.err[0],
    `flakedx: ${copy} and ${alpha} are both result files of Task alpha; one Task cannot be pooled twice`,
  );

  // A live result file beside an offline one: they measure different things, and each is named as what it is.
  const liveFile = await writeLiveResultFile(out, 'control-live-a', 'model', null);
  const refused = fakeIo();
  assert.equal(await runCli(['bench', 'report', beta, liveFile], refused.io), 1);
  assert.deepEqual(refused.out, [], 'nothing is scored');
  assert.equal(
    refused.err[0],
    `flakedx: ${liveFile} is a live result file and ${beta} an offline one; ` +
      'a live result and a simulation measure different things and are not pooled in one table',
  );
  const otherWay = fakeIo();
  assert.equal(await runCli(['bench', 'report', liveFile, beta], otherWay.io), 1);
  assert.equal(
    otherWay.err[0],
    `flakedx: ${beta} is an offline result file and ${liveFile} a live one; ` +
      'a live result and a simulation measure different things and are not pooled in one table',
  );
});

test('bench report scores live result files under the live label, in text and as Markdown', async (t) => {
  const out = makeDir(t, 'fdx-cli-report-live-');
  const live = await writeLiveResultFile(out, 'control-live-a', 'model', null);
  const { out: lines, err, io } = fakeIo();
  assert.equal(await runCli(['bench', 'report', live], io), 0);
  assert.deepEqual(err, []);
  // The live label is the first thing said, and the offline words are nowhere on the page.
  assert.equal(lines[0], 'FlakeDx live benchmark: score table');
  assert.equal(lines[1], `What this is: ${LIVE_LABEL}.`);
  assert.equal(lines[2], LIVE_NOTE);
  assert.ok(lines.includes('Each replicate is one Diagnosis against groq/openai/gpt-oss-20b at k = 8, max-stage 2 (12 scripted replays per failing Run; 20 and 5 Probe repetitions; 30 other keys at most), with a cap of 60 requests.'));
  assert.ok(lines.includes('    Cost: 9 Model requests, 4100 tokens, 52.0 s across Samples; 1 Voids replaced'));
  assert.equal(lines.at(-1), 'Not scored: 0 of 1 replicate');
  assert.equal(lines.join('\n').includes(SIMULATION_LABEL), false);

  const { out: markdown, io: markdownIo } = fakeIo();
  assert.equal(await runCli(['bench', 'report', live, '--markdown'], markdownIo), 0);
  assert.equal(markdown[0], '# FlakeDx live benchmark: score table');
  assert.ok(markdown.includes(`**What this is: ${LIVE_LABEL}.**`));
  assert.equal(markdown.join('\n').includes(SIMULATION_LABEL), false);
});

test('bench report exits 2 for a file it cannot read or that is not the shape, naming it', async (t) => {
  const out = makeDir(t, 'fdx-cli-report-bad-');
  const missing = fakeIo();
  assert.equal(await runCli(['bench', 'report', path.join(out, 'nope.json')], missing.io), 2);
  assert.match(missing.err[0] ?? '', /cannot be read/);

  const broken = path.join(out, 'broken.json');
  fs.writeFileSync(broken, JSON.stringify({ schemaVersion: 1, taskId: 'x' }));
  const malformed = fakeIo();
  assert.equal(await runCli(['bench', 'report', broken], malformed.io), 2);
  assert.match(malformed.err[0] ?? '', /flakedx: configuration:/);
  // The first field the reader finds missing, named with the file.
  assert.ok((malformed.err[0] ?? '').includes(`${broken}: field "mode" is missing`), malformed.err[0]);
});

// ---- bench offline, in process and spawned -------------------------------------

test('bench offline runs every seeded Task under --tasks into --out, says what it is first, and exits 0; again, it runs nothing', async (t) => {
  const tasks = makeDir(t, 'fdx-cli-offline-tasks-');
  const out = makeDir(t, 'fdx-cli-offline-out-');
  writePassingTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  const first = fakeIo();
  assert.equal(await runCli(['bench', 'offline', '--tasks', tasks, '--replicates', '1', '--out', out], first.io), 0);
  // The first line is the label and the statement, before any number.
  assert.equal(
    first.out[0],
    "simulation against each Task's Policy Model: it measures the procedure against each Task's stated model of behaviour and is NOT an accuracy on real Models.",
  );
  assert.deepEqual(first.err, []);
  const resultFile = path.join(out, 'seeded-a', 'result.json');
  assert.ok(fs.existsSync(resultFile));
  assert.equal(fs.readdirSync(path.join(out, 'seeded-a')).filter((one) => /^d-[0-9a-f]{12}$/.test(one)).length, 1, 'one replicate, one Diagnosis directory');
  assert.equal(first.out.at(-1), `score with: flakedx bench report ${resultFile}`);
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as { replicates: { complete: boolean; correct: boolean }[] };
  assert.deepEqual(result.replicates.map((one) => [one.complete, one.correct]), [[true, true]]);

  // The same ask again: nothing left to run.
  const again = fakeIo();
  assert.equal(await runCli(['bench', 'offline', '--tasks', tasks, '--replicates', '1', '--out', out], again.io), 0);
  assert.ok(again.out.includes('seeded-a: 1 of 1 replicates already there; none to run'));
  assert.equal(fs.readdirSync(path.join(out, 'seeded-a')).filter((one) => /^d-[0-9a-f]{12}$/.test(one)).length, 1);
});

test('bench offline exits 2 with no seeded Task under --tasks, and 1 for a count that is not one', async (t) => {
  const tasks = makeDir(t, 'fdx-cli-offline-none-');
  const out = makeDir(t, 'fdx-cli-offline-none-out-');
  fs.mkdirSync(path.join(tasks, 'not-seeded', 'workspace'), { recursive: true });
  fs.writeFileSync(
    path.join(tasks, 'not-seeded', 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1, id: 'not-seeded', title: 't', instruction: 'i', workspace: './workspace', ignore: [],
      maxSteps: 2, workspaceTools: [], commands: [], verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 1000 }, drawSeed: 1,
    }),
  );
  const none = fakeIo();
  assert.equal(await runCli(['bench', 'offline', '--tasks', tasks, '--out', out], none.io), 2);
  assert.match(none.err[0] ?? '', /no seeded Task under/);
  assert.deepEqual(fs.readdirSync(out), []);

  const usage = fakeIo();
  assert.equal(await runCli(['bench', 'offline', '--tasks', tasks, '--out', out, '--replicates', '0'], usage.io), 1);
  assert.match(usage.err[0] ?? '', /--replicates must be an integer of at least 1/);
});

/** Runs the bin entry the way a user does and answers what it printed and how it exited. */
function spawnCli(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill(), 60_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('the bin entry: bench offline then bench report, as a user runs them', async (t) => {
  const tasks = makeDir(t, 'fdx-cli-spawn-tasks-');
  const out = makeDir(t, 'fdx-cli-spawn-out-');
  writePassingTask(path.join(tasks, 'seeded-a'), 'seeded-a');
  const run = await spawnCli(['bench', 'offline', '--tasks', tasks, '--replicates', '1', '--out', out]);
  assert.equal(run.code, 0, `stderr: ${run.stderr}\nstdout: ${run.stdout}`);
  assert.ok(run.stdout.startsWith("simulation against each Task's Policy Model:"));
  const resultFile = path.join(out, 'seeded-a', 'result.json');

  const table = await spawnCli(['bench', 'report', resultFile]);
  assert.equal(table.code, 0, `stderr: ${table.stderr}`);
  assert.ok(table.stdout.startsWith("FlakeDx offline benchmark: score table\nWhat this is: simulation against each Task's Policy Model.\n"));
  assert.ok(table.stdout.includes('Not scored: 0 of 1 replicate'));

  const markdown = await spawnCli(['bench', 'report', resultFile, '--markdown']);
  assert.equal(markdown.code, 0);
  assert.ok(markdown.stdout.startsWith('# FlakeDx offline benchmark: score table\n'));

  // A live benchmark names its Tasks: with none, it is a usage error and nothing runs.
  const live = await spawnCli(['bench', 'live']);
  assert.equal(live.code, 1);
  assert.match(live.stderr, /bench live needs at least one Task directory/);
  assert.match(live.stderr, /flakedx bench live <task-dir>\.\.\./);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { LIVE_LABEL, LIVE_NOTE, SIMULATION_LABEL } from '../bench/index.ts';
import { diagnosisToHtml } from '../report/index.ts';
import type { Diagnosis } from '../diagnose/index.ts';

type T = import('node:test').TestContext;

// The CLI as a user runs it: the bin entry spawned as a child process, against
// a temp Task driven by its Policy Model — and once against a stubbed provider
// over a local HTTP server, which is the live path's shape without the network.

const BIN = path.resolve(import.meta.dirname, '../../bin/flakedx.ts');
const SEEDED_TASK = path.resolve(import.meta.dirname, '../../tasks/flaky-verifier-a');
const INTERMITTENT_TASK = path.resolve(import.meta.dirname, '../../tasks/intermittent-tool-a');
const CONTROL_TASK = path.resolve(import.meta.dirname, '../../tasks/model-stochastic-a');

interface Spawned {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<Spawned> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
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

/** A temp Task; `expected` is given for a Task a live benchmark may score (`bench live` reads the expectation and never the policy). */
function makeTaskDir(t: T, voiding = false, expected?: { attribution: string; decidingStep: null }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-spawn-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: voiding ? 'voiding-task' : 'spawn-test',
      title: 'Spawn test task',
      instruction: 'Write done.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 4,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(0)'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      policy: './policy.mts',
      ...(expected === undefined ? {} : { expected }),
    }),
  );
  const policy = voiding
    ? [
        'export default () => ({',
        "  meta: { provider: 'policy', model: 'voiding-policy',",
        '    sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
        '  complete: async () => {',
        "    const error = new Error('cut off');",
        "    (error as { voidReason?: unknown }).voidReason = 'length';",
        '    throw error;',
        '  },',
        '});',
      ]
    : [
        'export default () => {',
        '  let call = 0;',
        '  return {',
        "    meta: { provider: 'policy', model: 'spawn-policy',",
        '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
        '    complete: async () => {',
        '      call += 1;',
        '      if (call === 1) {',
        '        return {',
        '          decision: {',
        "            text: 'Writing done.txt.',",
        "            actions: [{ id: 'c-1', name: 'write_file', args: { path: 'done.txt', content: 'x' } }],",
        '            malformed: null,',
        '          },',
        '          raw: null,',
        '          usage: { inputTokens: 10, outputTokens: 5 },',
        "          stopReason: 'tool_calls',",
        '        };',
        '      }',
        '      return {',
        "        decision: { text: 'Done.', actions: [], malformed: null },",
        '        raw: null,',
        '        usage: { inputTokens: 10, outputTokens: 5 },',
        "        stopReason: 'end',",
        '      };',
        '    },',
        '  };',
        '};',
      ];
  fs.writeFileSync(path.join(dir, 'policy.mts'), policy.join('\n'));
  return dir;
}

function makeOutDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-spawn-out-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the CLI collects k Runs through the Policy Model and exits 0', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const run = await runCli(['diagnose', taskDir, '--k', '2', '--out', outDir]);

  assert.equal(run.code, 0, `stderr: ${run.stderr}`);
  const diagnosisDirs = fs.readdirSync(outDir);
  assert.equal(diagnosisDirs.length, 1);
  const dir = path.join(outDir, diagnosisDirs[0] as string);
  for (const name of ['request.json', 'diagnosis.json', 'state.json', 'report.md', 'report.html', 'samples', 'experiments']) {
    assert.ok(fs.existsSync(path.join(dir, name)), name);
  }
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 2);
  // Progress on stdout: kind, outcome, requests.
  const sampleLines = run.stdout.split('\n').filter((line) => line.startsWith('sample '));
  assert.equal(sampleLines.length, 2);
  for (const line of sampleLines) assert.match(line, /sample s-[0-9a-f]{12} \(run\): pass, requests 2/);

  // The page is beside the Markdown report and is the Diagnosis rendered.
  const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as Diagnosis;
  assert.equal(fs.readFileSync(path.join(dir, 'report.html'), 'utf8'), diagnosisToHtml(diagnosis));

  // `flakedx show` as a user runs it, told not to open: the three paths, and
  // nothing else. (Opening itself is checked by hand: a test must not pop a
  // browser onto the machine it runs on.)
  const shown = await runCli(['show', dir, '--no-open']);
  assert.equal(shown.code, 0, `stderr: ${shown.stderr}`);
  assert.deepEqual(shown.stdout.trim().split('\n'), [
    path.join(dir, 'diagnosis.json'),
    path.join(dir, 'report.md'),
    path.join(dir, 'report.html'),
  ]);
  assert.equal(shown.stderr, '');
});

test('the CLI accepts --max-stage 1a on the seeded Task and writes the experiment record', async (t) => {
  const outDir = makeOutDir(t);
  // The CLI runs on the system's own rng, so the outcomes are whatever they
  // are; what is pinned is the grammar, the artifacts and their shape. With
  // the seeded Verifier failing correct work 30% of the time, k = 4 makes the
  // mixed draw (and so stage 1a) the likely branch, about 3 runs in 4.
  const run = await runCli(['diagnose', SEEDED_TASK, '--k', '4', '--max-stage', '1a', '--out', outDir]);

  assert.equal(run.code, 0, `stderr: ${run.stderr}`);
  const dir = path.join(outDir, fs.readdirSync(outDir)[0] as string);
  const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as {
    completeness: { reachedStage: string };
    stage0: { passes: number; fails: number };
    runs: Array<{ sampleId: string; outcome: string }>;
    reverify: { flakyVerifier: boolean; unstableRuns: string[] };
  };
  const n = diagnosis.stage0.passes + diagnosis.stage0.fails;
  assert.equal(n, 4);
  const runIds = diagnosis.runs.map((entry) => entry.sampleId);
  // A not-flaky draw stops at stage 0; a mixed or all-fail draw reaches 1a.
  if (diagnosis.stage0.fails > 0) {
    assert.equal(diagnosis.completeness.reachedStage, '1a');
    const record = JSON.parse(
      fs.readFileSync(path.join(dir, 'experiments', 'reverify.json'), 'utf8'),
    ) as Array<{ sampleId: string; repeats: string[]; unstable: boolean }>;
    assert.equal(record.length, 4);
    assert.deepEqual(
      record.map((entry) => entry.sampleId),
      runIds,
    );
    for (const entry of record) assert.equal(entry.repeats.length, 5);
    for (const sampleId of diagnosis.reverify.unstableRuns) {
      assert.ok(runIds.includes(sampleId), 'unstable Runs are actual Runs');
    }
    assert.match(run.stdout, /stage 1a: the Verifier is (flaky|stable)/);
  } else {
    assert.equal(diagnosis.completeness.reachedStage, '0');
    assert.equal(fs.existsSync(path.join(dir, 'experiments', 'reverify.json')), false);
  }
});

test('the CLI accepts --max-stage 1b: every failing Run is replayed twelve times and the bound is printed', async (t) => {
  // A deterministic all-fail Task: the policy writes done.txt correctly, but
  // the Verifier always refuses it, so whatever the system rng draws, both
  // Runs fail, no re-issued Action can change that, and the record shows the
  // default twelve replays per failing Run.
  const taskDir = makeTaskDir(t);
  const manifestPath = path.join(taskDir, 'flakedx.task.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  const verifier = manifest['verifier'] as Record<string, unknown>;
  verifier['argv'] = [process.execPath, '-e', 'process.exit(1)'];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  const outDir = makeOutDir(t);
  const run = await runCli(['diagnose', taskDir, '--k', '2', '--max-stage', '1b', '--out', outDir]);

  assert.equal(run.code, 0, `stderr: ${run.stderr}`);
  const dir = path.join(outDir, fs.readdirSync(outDir)[0] as string);
  const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as {
    completeness: { complete: boolean; reachedStage: string; reason: string | null };
    stage0: { fails: number };
    replays: { count: number; entries: Array<{ passes: number; anyPass: boolean }> } | null;
  };
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '1b', reason: null });
  assert.equal(diagnosis.stage0.fails, 2);
  assert.equal(diagnosis.replays?.count, 12);
  for (const entry of diagnosis.replays?.entries ?? []) {
    assert.equal(entry.passes, 0);
    assert.equal(entry.anyPass, false);
  }
  const record = JSON.parse(fs.readFileSync(path.join(dir, 'experiments', 'replays.json'), 'utf8')) as Array<{
    samples: string[];
    anyPass: boolean;
  }>;
  assert.equal(record.length, 2);
  for (const entry of record) {
    assert.equal(entry.samples.length, 12);
    assert.equal(entry.anyPass, false);
  }
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /0 of 12 replays passed/);
  assert.match(markdown, /replay pass rate is at most 0\.2209 \(95%, one-sided\)/);
  assert.match(run.stdout, /stage 1b: replaying the recorded Actions of 2 failing Run\(s\) 12 times each/);
});

test('three consecutive Voids abort the CLI with exit 2', async (t) => {
  const taskDir = makeTaskDir(t, true);
  const outDir = makeOutDir(t);
  const run = await runCli(['diagnose', taskDir, '--k', '2', '--out', outDir]);

  assert.equal(run.code, 2);
  assert.match(run.stdout, /three consecutive Voids aborted the collection/);
  const diagnosis = JSON.parse(
    fs.readFileSync(path.join(outDir, fs.readdirSync(outDir)[0] as string, 'diagnosis.json'), 'utf8'),
  ) as { completeness: { reason: string } };
  assert.equal(diagnosis.completeness.reason, 'three consecutive Voids');
});

test('a budget stop exits 3 and the resume finishes the Diagnosis without repeating a Sample', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const stopped = await runCli([
    'diagnose', taskDir, '--k', '3', '--max-requests', '2', '--out', outDir,
  ]);
  assert.equal(stopped.code, 3);
  assert.match(stopped.stdout, /resume with:/);
  const dir = path.join(outDir, fs.readdirSync(outDir)[0] as string);
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 1);

  // A live lock from "another process": the resume is refused with exit 2.
  fs.writeFileSync(path.join(dir, 'lock'), JSON.stringify({ pid: process.pid, startedMs: Date.now() }));
  const refused = await runCli(['diagnose', taskDir, '--resume', dir, '--k', '3', '--max-requests', '20']);
  assert.equal(refused.code, 2);
  assert.match(refused.stderr, /held by another FlakeDx process/);

  const resumed = await runCli([
    'diagnose', taskDir, '--resume', dir, '--k', '3', '--max-requests', '20', '--force',
  ]);
  assert.equal(resumed.code, 0, `stderr: ${resumed.stderr}`);
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 3);
});

test('the live path: --provider groq against a stubbed base URL, end to end', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const ledgerPath = path.join(outDir, 'ledger.json');

  // One real HTTP server answering the one completion this Diagnosis needs:
  // a final answer with no tool calls, so the Agent finishes in one request.
  const bodies: string[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk;
    });
    req.on('end', () => {
      bodies.push(body);
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'chatcmpl-stub',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Nothing to do; the workspace is already correct.' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 40, completion_tokens: 8, total_tokens: 48 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');

  const run = await runCli(
    [
      'diagnose', taskDir, '--k', '1',
      '--provider', 'groq',
      '--model', 'stub/model',
      '--base-url', `http://127.0.0.1:${address.port}`,
      '--ledger-path', ledgerPath,
      '--out', path.join(outDir, 'runs'),
    ],
    { GROQ_API_KEY: 'stub-key-not-real' },
  );

  assert.equal(run.code, 0, `stderr: ${run.stderr}\nstdout: ${run.stdout}`);
  assert.equal(bodies.length, 1, 'exactly one request on the wire');
  // The request really was an OpenAI-compatible tool-calling completion.
  const sent = JSON.parse(bodies[0] as string) as { model?: string; tools?: unknown[] };
  assert.equal(sent.model, 'stub/model');
  assert.ok(Array.isArray(sent.tools) && sent.tools.length > 0);
  assert.match(run.stdout, /sample s-[0-9a-f]{12} \(run\): pass, requests 1/);

  // The Tape records the provider's identity, and the ledger the charge.
  const dir = path.join(outDir, 'runs', fs.readdirSync(path.join(outDir, 'runs'))[0] as string);
  const sampleDir = path.join(dir, 'samples', fs.readdirSync(path.join(dir, 'samples'))[0] as string);
  const firstLine = fs.readFileSync(path.join(sampleDir, 'events.jsonl'), 'utf8').split('\n')[0] as string;
  assert.equal((JSON.parse(firstLine) as { data: { modelIdentity: string } }).data.modelIdentity, 'groq/stub/model');
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as { counts: Record<string, Record<string, number>> };
  assert.equal(ledger.counts['groq']?.['stub/model'], 1);
  // The key never reached the Tape.
  assert.equal(fs.readFileSync(path.join(sampleDir, 'events.jsonl'), 'utf8').includes('stub-key-not-real'), false);
});

test('a budget stop on the provider path discards the Sample in flight and exits 3', async (t) => {
  const taskDir = makeTaskDir(t);
  const outDir = makeOutDir(t);
  const server: Server = createServer((_req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        choices: [{ index: 0, message: { role: 'assistant', content: 'Done at once.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');

  const run = await runCli(
    [
      'diagnose', taskDir, '--k', '2', '--max-requests', '1',
      '--provider', 'groq', '--model', 'stub/model',
      '--base-url', `http://127.0.0.1:${address.port}`,
      '--ledger-path', path.join(outDir, 'ledger.json'),
      '--out', path.join(outDir, 'runs'),
    ],
    { GROQ_API_KEY: 'stub-key-not-real' },
  );

  assert.equal(run.code, 3);
  assert.match(run.stdout, /request budget exhausted at 1 of 2 Runs/);
  const dir = path.join(outDir, 'runs', fs.readdirSync(path.join(outDir, 'runs'))[0] as string);
  const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as {
    completeness: { reason: string };
    stage0: { passes: number };
  };
  assert.equal(diagnosis.completeness.reason, 'budget');
  assert.equal(diagnosis.stage0.passes, 1);
});

test('the live benchmark: bench live against a stubbed base URL, again, then bench report of what it wrote', async (t) => {
  const taskDir = makeTaskDir(t, false, { attribution: 'not-flaky', decidingStep: null });
  const outDir = makeOutDir(t);
  const ledgerPath = path.join(outDir, 'ledger.json');
  // Every Run is one request: a final answer with no tool calls, and the Verifier passes.
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: 'Done at once.' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');

  const live = [
    'bench', 'live', taskDir, '--model', 'stub/model', '--k', '2', '--max-requests', '6',
    '--base-url', `http://127.0.0.1:${address.port}`,
    '--ledger-path', ledgerPath,
    '--out', path.join(outDir, 'bench'),
  ];
  const run = await runCli(live, { GROQ_API_KEY: 'stub-key-not-real' });
  assert.equal(run.code, 0, `stderr: ${run.stderr}\nstdout: ${run.stdout}`);
  // The label is the first line, before any number; the offline words are nowhere.
  assert.ok(run.stdout.startsWith(`${LIVE_LABEL}. ${LIVE_NOTE}\n`), run.stdout);
  assert.equal(run.stdout.includes(SIMULATION_LABEL), false);
  const resultFile = path.join(outDir, 'bench', 'spawn-test', 'result.json');
  assert.equal(run.stdout.split('\n').at(-2), `score with: flakedx bench report ${resultFile}`, run.stdout);
  const result = JSON.parse(fs.readFileSync(resultFile, 'utf8')) as {
    mode: string; provider: string; model: string; label: string;
    replicates: { complete: boolean; correct: boolean; cost: { requests: number } }[];
  };
  assert.deepEqual([result.mode, result.provider, result.model, result.label], ['live', 'groq', 'stub/model', LIVE_LABEL]);
  assert.deepEqual(result.replicates.map((one) => [one.complete, one.correct, one.cost.requests]), [[true, true, 2]]);

  // The same command again: nothing left to run, and nothing spent.
  const again = await runCli(live, { GROQ_API_KEY: 'stub-key-not-real' });
  assert.equal(again.code, 0, `stderr: ${again.stderr}`);
  assert.ok(again.stdout.includes('spawn-test: 1 of 1 replicates already there; none to run'), again.stdout);
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as { counts: Record<string, Record<string, number>> };
  assert.equal(ledger.counts['groq']?.['stub/model'], 2, 'two charges, both from the first run');

  // The table is scored from the file alone, and says it is live.
  const table = await runCli(['bench', 'report', resultFile]);
  assert.equal(table.code, 0, `stderr: ${table.stderr}`);
  assert.ok(table.stdout.startsWith(`FlakeDx live benchmark: score table\nWhat this is: ${LIVE_LABEL}.\n`), table.stdout);
  assert.ok(table.stdout.includes('against groq/stub/model at k = 2'), table.stdout);
  assert.equal(table.stdout.includes(SIMULATION_LABEL), false);
});

/** A Task whose every Run fails deterministically: the Verifier always says
 *  no, whatever the policy writes. Stage 2 runs on it (fails > 0), and its
 *  only tool is a workspace tool, so the probe finds no keys. */
function makeFailingTaskDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-spawn-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'spawn-fail-test',
      title: 'Spawn failing test task',
      instruction: 'Write done.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 4,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: [process.execPath, '-e', 'process.exit(1)'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      policy: './policy.mts',
    }),
  );
  fs.writeFileSync(path.join(dir, 'policy.mts'), [
    'export default () => {',
    '  let call = 0;',
    '  return {',
    "    meta: { provider: 'policy', model: 'spawn-fail-policy',",
    '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
    '    complete: async () => {',
    '      call += 1;',
    '      if (call === 1) {',
    '        return {',
    '          decision: {',
    "            text: 'Writing done.txt.',",
    "            actions: [{ id: 'c-1', name: 'write_file', args: { path: 'done.txt', content: 'x' } }],",
    '            malformed: null,',
    '          },',
    '          raw: null,',
    '          usage: { inputTokens: 10, outputTokens: 5 },',
    "          stopReason: 'tool_calls',",
    '        };',
    '      }',
    '      return {',
    "        decision: { text: 'Done.', actions: [], malformed: null },",
    '        raw: null,',
    '        usage: { inputTokens: 10, outputTokens: 5 },',
    "        stopReason: 'end',",
    '      };',
    '    },',
    '  };',
    '};',
  ].join('\n'));
  return dir;
}

test('the default ask reaches stage 2 and a full Diagnosis: no --max-stage flag, exit 0, every stage decided', async (t) => {
  const taskDir = makeFailingTaskDir(t);
  const outDir = makeOutDir(t);
  const run = await runCli(['diagnose', taskDir, '--k', '2', '--out', outDir]);

  assert.equal(run.code, 0, `stderr: ${run.stderr}`);
  const dir = path.join(outDir, fs.readdirSync(outDir)[0] as string);
  const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as {
    completeness: { complete: boolean; reachedStage: string };
    probe: { keys: number } | null;
    attribution: { value: string; perRun: { verdict: string }[] };
  };
  // The default max-stage is 2 now that stage 2 exists (contracts section 20).
  assert.equal(diagnosis.completeness.complete, true);
  assert.equal(diagnosis.completeness.reachedStage, '2');
  // The only tool is a workspace tool: no keys, honestly counted as none.
  assert.ok(diagnosis.probe !== null);
  assert.equal(diagnosis.probe.keys, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'experiments', 'probe.json'), 'utf8')), []);
  // Every Run failed, the Verifier's verdict reproduces, no replay passes and
  // nothing steered: a systematic failure, the procedure's own word for it.
  // The unseen pass rate's bound is failureBound(0, 2).
  assert.equal(diagnosis.attribution.value, 'systematic');
  assert.deepEqual(diagnosis.attribution.perRun.map((one) => one.verdict), ['model', 'model']);
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /All 2 Runs failed\. Systematic: no failing Run has an Environment verdict, and the unseen pass rate is at most 0\.7764 \(95%, one-sided\)\./);
  assert.match(markdown, /## Stage 2 — Probe/);
  assert.match(
    markdown,
    /Of 0 Request key\(s\): 0 stable, 0 cosmetic, 0 semantic, 0 intermittent, 0 unprobed\./,
  );
  assert.match(run.stdout, /stage 2: 0 Request key\(s\) classified/);
  // The cost line says what it counts, stage by stage: two Runs, their ten
  // re-checks, the two failing Runs' twenty-four replays, and the Probe's
  // nothing, since this Task has no opaque tool.
  assert.match(
    markdown,
    /- duration: \d+ ms across all Samples: stage 0's 2 Runs \(\d+ ms\), stage 1a's 10 Verifier re-checks \(\d+ ms\), stage 1b's 24 Scripted replays \(\d+ ms\), stage 2's 0 live probes \(0 ms\)\n/,
  );
  assert.match(run.stdout, /attribution: systematic \(0 environment-direct, 0 environment-indirect, 2 model of 2 failing Run\(s\)\)/);
});

test('the default ask on intermittent-tool-a: a full Diagnosis with the command\u2019s call as the Deciding step', async (t) => {
  // The CLI runs on the system's own rng. With the command failing about 30%
  // of the time, k = 4 draws at least one failing Run about 3 times in 4; a
  // draw without one is honestly not-flaky and stops at Stage 0.
  const outDir = makeOutDir(t);
  const run = await runCli(['diagnose', INTERMITTENT_TASK, '--k', '4', '--out', outDir]);

  assert.equal(run.code, 0, `stderr: ${run.stderr}`);
  const dir = path.join(outDir, fs.readdirSync(outDir)[0] as string);
  const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as {
    completeness: { complete: boolean; reachedStage: string };
    stage0: { passes: number; fails: number };
    attribution: { value: string; perRun: { sampleId: string; verdict: string }[] };
    decidingSteps: { sampleId: string; kind: string; actions: { tool: string; occurrence: number }[] }[];
  };
  if (diagnosis.stage0.fails === 0) {
    assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '0', reason: null });
    assert.equal(diagnosis.attribution.value, 'not-flaky');
    return;
  }
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  // A failing Run's Actions are sufficient to pass: its twelve replays pass,
  // the earliest separating Step is the build's own call, and the Runs agree.
  assert.equal(diagnosis.attribution.value, 'environment-direct');
  const failing = diagnosis.attribution.perRun.map((one) => one.sampleId);
  assert.equal(diagnosis.attribution.perRun.length, diagnosis.stage0.fails);
  for (const sampleId of failing) {
    assert.deepEqual(
      diagnosis.decidingSteps.filter((entry) => entry.sampleId === sampleId && entry.actions.length > 0).map((entry) => entry.actions),
      [[{ tool: 'build_report', occurrence: 1 }]],
      `Run ${sampleId}'s Deciding step is the command's call`,
    );
  }
  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /## Verdicts\n\nAttribution: Environment \(direct\) — \d of \d failing Runs?\./);
  assert.match(markdown, /## Deciding steps\n\n- Run s-[0-9a-f]{12} — replay: Step 1 — build_report \(call 1\)\./);
  assert.match(markdown, /The failing Runs agree on the Deciding step: build_report \(call 1\)\./);
});

test('the default ask on model-stochastic-a: the control through the CLI, with the default Detection limit and no provider key in reach', async (t) => {
  // The CLI runs on the system's own rng. The Model is wrong on three draw
  // seeds in ten, so k = 8 draws at least one failing Run about 17 times in
  // 18; a draw without one is honestly not-flaky and stops at Stage 0. No
  // provider is named, so the Task's own Policy Model answers, and no key the
  // parent holds is passed where a live path could find one.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/API_KEY|SECRET|TOKEN/.test(name)) delete env[name];
  }
  const outDir = makeOutDir(t);
  const run = await runCli(['diagnose', CONTROL_TASK, '--k', '8', '--out', outDir], env);

  assert.equal(run.code, 0, `stderr: ${run.stderr}`);
  const dir = path.join(outDir, fs.readdirSync(outDir)[0] as string);
  const diagnosis = JSON.parse(fs.readFileSync(path.join(dir, 'diagnosis.json'), 'utf8')) as {
    completeness: { complete: boolean; reachedStage: string; reason: string | null };
    stage0: { passes: number; fails: number };
    reverify: { flakyVerifier: boolean; unstableRuns: string[] };
    probe: { keys: number };
    attribution: {
      value: string;
      counts: Record<string, number>;
      perRun: { sampleId: string; verdict: string; trials: Record<string, number>; detectionLimit: { trials: number; at50: number; at95: number }; caveats: string[] }[];
    };
    decidingSteps: { kind: string; actions: unknown[] }[];
    cost: { requests: number };
  };
  // The recorded ask is the default one, on the Task's own Policy Model.
  const request = JSON.parse(fs.readFileSync(path.join(dir, 'request.json'), 'utf8')) as { config: Record<string, unknown> };
  assert.deepEqual(request.config, {
    k: 8,
    maxStage: '2',
    provider: null,
    model: null,
    maxRequests: null,
    scriptedReplays: 12,
    probeFailingReps: 20,
    probeOtherReps: 5,
    probeOtherKeys: 30,
  });
  assert.match(run.stdout, /collecting 8 valid Runs of model-stochastic-a \(policy Model\)/);
  assert.equal(diagnosis.stage0.passes + diagnosis.stage0.fails, 8);
  const fails = diagnosis.stage0.fails;
  if (fails === 0) {
    assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '0', reason: null });
    assert.equal(diagnosis.attribution.value, 'not-flaky');
    return;
  }

  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  // Never Environment, whatever the draw: every failing Run is Model, and
  // the Attribution is Model unless every Run failed.
  assert.deepEqual(diagnosis.reverify, { flakyVerifier: false, unstableRuns: [], notRechecked: [] });
  assert.equal(diagnosis.probe.keys, 0);
  assert.equal(diagnosis.attribution.perRun.length, fails);
  for (const one of diagnosis.attribution.perRun) {
    assert.equal(one.verdict, 'model', `Run ${one.sampleId}`);
    // At the default twelve replays, the limit is the contract's for 12 trials.
    assert.deepEqual(one.trials, { replays: 12, liveProbes: 0, recordedAnswers: 0 });
    assert.deepEqual(
      [one.detectionLimit.trials, one.detectionLimit.at50.toFixed(4), one.detectionLimit.at95.toFixed(4)],
      [12, '0.0561', '0.2209'],
    );
    assert.deepEqual(one.caveats, []);
  }
  assert.equal(diagnosis.attribution.value, fails === 8 ? 'systematic' : 'model');
  assert.deepEqual(diagnosis.attribution.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: fails });
  assert.deepEqual(
    diagnosis.decidingSteps.map((entry) => [entry.kind, entry.actions]),
    diagnosis.attribution.perRun.map(() => ['none', []]),
  );
  // Eight Runs of three Model calls: nothing after Stage 0 cost a request.
  assert.equal(diagnosis.cost.requests, 24);

  const markdown = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  assert.match(markdown, /A Model verdict names what varies; it does not assign blame\./);
  for (const one of diagnosis.attribution.perRun) {
    assert.ok(markdown.includes(`- Run ${one.sampleId} — model\n`));
  }
  assert.match(
    markdown,
    / {2}- Detection limit over 12 trials \(12 replays, 0 live probes, 0 recorded answers at the Request keys on this Run's path that were not a replay's\): a misbehaviour rate of 0\.0561 would still be missed half the time; a rate of 0\.2209 would be missed about once in 20 diagnoses\./,
  );
  assert.match(
    markdown,
    /No opaque tool was asked in any Run or replay, so there was no question to put to the Environment again\. Nothing was probed\./,
  );
  assert.match(markdown, /## Caveats\n\n- Timing is untested: the replays ran back to back, without the Model's original pauses/);
  assert.match(run.stdout, /stage 1a: the Verifier is stable; 0 of 8 Runs unstable/);
  assert.match(run.stdout, /stage 2: 0 Request key\(s\) classified; 0 material on failing paths, 0 unprobed/);
  assert.match(
    run.stdout,
    new RegExp(
      `attribution: ${fails === 8 ? 'systematic' : 'model'} \\(0 environment-direct, 0 environment-indirect, ${fails} model of ${fails} failing Run\\(s\\)\\)`,
    ),
  );
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

type T = import('node:test').TestContext;

// The CLI as a user runs it: the bin entry spawned as a child process, against
// a temp Task driven by its Policy Model — and once against a stubbed provider
// over a local HTTP server, which is the live path's shape without the network.

const BIN = path.resolve(import.meta.dirname, '../../bin/flakedx.ts');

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

function makeTaskDir(t: T, voiding = false): string {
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
  for (const name of ['request.json', 'diagnosis.json', 'state.json', 'report.md', 'samples', 'experiments']) {
    assert.ok(fs.existsSync(path.join(dir, name)), name);
  }
  assert.equal(fs.readdirSync(path.join(dir, 'samples')).length, 2);
  // Progress on stdout: kind, outcome, requests.
  const sampleLines = run.stdout.split('\n').filter((line) => line.startsWith('sample '));
  assert.equal(sampleLines.length, 2);
  for (const line of sampleLines) assert.match(line, /sample s-[0-9a-f]{12} \(run\): pass, requests 2/);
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

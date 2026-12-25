import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, USAGE } from './args.ts';

// The grammar (contracts section 20) as a pure function.

test('the diagnose grammar parses every flag', () => {
  const parsed = parseArgs([
    'diagnose', 'tasks/word', '--k', '8', '--max-stage', '0', '--provider', 'groq',
    '--model', 'openai/gpt-oss-20b', '--max-requests', '20', '--out', 'runs-today',
    '--resume', 'runs/d-abc', '--force',
  ]);
  assert.deepEqual(parsed, {
    kind: 'diagnose',
    taskDir: 'tasks/word',
    k: 8,
    maxStage: '0',
    provider: 'groq',
    model: 'openai/gpt-oss-20b',
    maxRequests: 20,
    outDir: 'runs-today',
    resumeDir: 'runs/d-abc',
    force: true,
    baseUrl: undefined,
    ledgerPath: undefined,
  });
});

test('every flag is optional, and a bare diagnose carries only the task', () => {
  assert.deepEqual(parseArgs(['diagnose', 'tasks/word']), {
    kind: 'diagnose',
    taskDir: 'tasks/word',
    k: undefined,
    maxStage: undefined,
    provider: undefined,
    model: undefined,
    maxRequests: undefined,
    outDir: undefined,
    resumeDir: undefined,
    force: undefined,
    baseUrl: undefined,
    ledgerPath: undefined,
  });
});

test('show takes one directory, and --no-open and nothing else', () => {
  assert.deepEqual(parseArgs(['show', 'runs/d-abc']), { kind: 'show', diagnosisDir: 'runs/d-abc', open: true });
  assert.deepEqual(parseArgs(['show', 'runs/d-abc', '--no-open']), { kind: 'show', diagnosisDir: 'runs/d-abc', open: false });
  // Flags belong to their command: --no-open is show's alone, --force diagnose's alone.
  assert.equal(parseArgs(['show', 'runs/d-abc', '--force']).kind, 'usage-error');
  assert.equal(parseArgs(['show', 'runs/d-abc', '--k', '3']).kind, 'usage-error');
  // A standing flag said twice is said once.
  assert.deepEqual(parseArgs(['show', 'runs/d-abc', '--no-open', '--no-open']), { kind: 'show', diagnosisDir: 'runs/d-abc', open: false });
  assert.equal(parseArgs(['diagnose', 'a', '--no-open']).kind, 'usage-error');
  assert.match((parseArgs(['diagnose', 'a', '--no-open']) as { message: string }).message, /unknown flag "--no-open"/);
  assert.equal(parseArgs(['show']).kind, 'usage-error');
  assert.match(USAGE, /flakedx show <diagnosis-dir> \[--no-open\]/);
});

test('usage errors name the mistake and the usage follows', () => {
  assert.deepEqual(parseArgs([]), { kind: 'usage-error', message: 'a command is required' });
  const cases: [string[], RegExp][] = [
    [['frobnicate'], /unknown command "frobnicate"/],
    [['diagnose'], /diagnose needs a task directory/],
    [['diagnose', 'a', 'b'], /unexpected argument "b"/],
    [['diagnose', 'a', '--wat'], /unknown flag "--wat"/],
    [['diagnose', 'a', '--k'], /--k needs a value/],
    [['diagnose', 'a', '--k', 'x'], /--k must be an integer of at least 1/],
    [['diagnose', 'a', '--k', '0'], /--k must be an integer of at least 1/],
    [['diagnose', 'a', '--max-requests', '-3'], /--max-requests must be an integer/],
    [['diagnose', 'a', '--max-stage', '3'], /--max-stage must be one of 0, 1a, 1b, 2/],
  ];
  for (const [argv, pattern] of cases) {
    const parsed = parseArgs(argv);
    assert.equal(parsed.kind, 'usage-error', argv.join(' '));
    assert.match((parsed as { message: string }).message, pattern);
  }
  assert.match(USAGE, /flakedx diagnose <task-dir>/);
  assert.match(USAGE, /flakedx show <diagnosis-dir>/);
});

test('the max-stage values the grammar accepts', () => {
  for (const stage of ['0', '1a', '1b', '2']) {
    assert.equal(parseArgs(['diagnose', 'a', '--max-stage', stage]).kind, 'diagnose');
  }
});

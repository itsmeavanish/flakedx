import { test } from 'node:test';
import assert from 'node:assert/strict';
import { childEnvironment } from './index.ts';

/** A parent environment holding exactly the allowlisted variables plus junk. */
function parentWithJunk(): Record<string, string | undefined> {
  return {
    PATH: 'C:\\bin;C:\\Windows\\System32',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    SystemRoot: 'C:\\Windows',
    windir: 'C:\\Windows',
    COMSPEC: 'C:\\Windows\\system32\\cmd.exe',
    TEMP: 'C:\\Users\\appdata\\local\\temp',
    TMP: 'C:\\Users\\appdata\\local\\temp',
    HOME: 'C:\\Users\\dev',
    USERPROFILE: 'C:\\Users\\dev',
    LANG: 'en_US.UTF-8',
    // Everything below is junk a child must never see.
    GROQ_API_KEY: 'gsk_planted_fake_key_000',
    OPENAI_API_KEY: 'sk-planted-fake-key-000',
    FLAKEDX_SECRET: 'planted',
    PROMPT: '$P$G',
    TERM: 'xterm',
    CI: 'true',
  };
}

test('a child sees only the allowlisted OS variables and the four FLAKEDX_* variables', () => {
  const env = childEnvironment(parentWithJunk(), {
    seed: 2026,
    clockOffsetMs: 0,
    workspace: 'C:\\sb',
    taskDir: 'C:\\tasks\\demo',
  });

  assert.deepEqual(Object.keys(env).sort(), [
    'COMSPEC',
    'FLAKEDX_CLOCK_OFFSET_MS',
    'FLAKEDX_SEED',
    'FLAKEDX_TASK_DIR',
    'FLAKEDX_WORKSPACE',
    'HOME',
    'LANG',
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'windir',
  ]);
  assert.equal(env['FLAKEDX_SEED'], '2026');
  assert.equal(env['FLAKEDX_CLOCK_OFFSET_MS'], '0');
  assert.equal(env['FLAKEDX_WORKSPACE'], 'C:\\sb');
  assert.equal(env['FLAKEDX_TASK_DIR'], 'C:\\tasks\\demo');
});

test('a planted API key never reaches the child environment', () => {
  const env = childEnvironment(parentWithJunk(), {
    seed: 1,
    clockOffsetMs: 0,
    workspace: 'C:\\sb',
    taskDir: 'C:\\tasks\\demo',
  });
  const text = JSON.stringify(env);
  assert.ok(!text.includes('gsk_planted_fake_key_000'));
  assert.ok(!text.includes('sk-planted-fake-key-000'));
  assert.ok(!('GROQ_API_KEY' in env));
});

test('each home variable crosses only when the parent has it', () => {
  const parent = parentWithJunk();
  delete (parent as Record<string, string | undefined>).HOME;
  const withoutHome = childEnvironment(parent, {
    seed: 1,
    clockOffsetMs: 7,
    workspace: '/sb',
    taskDir: '/tasks/demo',
  });
  assert.equal(withoutHome['USERPROFILE'], 'C:\\Users\\dev');
  assert.ok(!('HOME' in withoutHome));

  const parentNoLang = parentWithJunk();
  delete (parentNoLang as Record<string, string | undefined>).LANG;
  const withoutLang = childEnvironment(parentNoLang, {
    seed: 1,
    clockOffsetMs: 7,
    workspace: '/sb',
    taskDir: '/tasks/demo',
  });
  assert.ok(!('LANG' in withoutLang));
  assert.equal(withoutLang['FLAKEDX_CLOCK_OFFSET_MS'], '7');
});

test('a parent variable set to the empty string stays out of the child environment', () => {
  const parent = parentWithJunk();
  parent.LANG = '';
  const env = childEnvironment(parent, {
    seed: 3,
    clockOffsetMs: 0,
    workspace: '/sb',
    taskDir: '/tasks/demo',
  });
  assert.ok(!('LANG' in env));
});

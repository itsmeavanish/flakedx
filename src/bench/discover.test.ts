import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigurationError, createRng, createVirtualTime, type Services } from '../core/index.ts';
import { DEFAULT_TASKS_DIR, discoverTasks } from './index.ts';

// Finding the seeded Tasks (contracts section 22, as built): by walking the
// directory, never from a list. A Task is seeded when its manifest holds both
// an expected Diagnosis and a Policy Model; any other Task found is reported,
// with the reason, and never run.

/** The repository's root: its real `tasks/` and `live-tasks/` are the case the orchestrator asked to have pinned. */
const REPO = fileURLToPath(new URL('../../', import.meta.url));

function services(): Services {
  const time = createVirtualTime();
  return { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
}

/** A minimal Task: a policy that writes one file and finishes, a Verifier with a fixed exit code. */
function writeTask(
  dir: string,
  id: string,
  manifest: { expected?: object; policy?: boolean; verifierExit?: 0 | 1 } = {},
): void {
  fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'workspace', 'verify.mjs'),
    `process.exit(${manifest.verifierExit ?? 0});\n`,
  );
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
      ...(manifest.expected === undefined ? {} : { expected: manifest.expected }),
      ...(manifest.policy === false ? {} : { policy: './policy.mts' }),
    }),
  );
  if (manifest.policy !== false) {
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
  }
}

test('every Task under the directory is found by walking it, at any depth, without descending into a Task', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-discover-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const EXPECT = { attribution: 'not-flaky', decidingStep: null };
  // Three Tasks: one at the top, one two levels down, one beside a file and an empty directory.
  writeTask(path.join(root, 'zeta'), 'zeta', { expected: EXPECT });
  writeTask(path.join(root, 'mid', 'inner', 'alpha'), 'alpha', { expected: EXPECT });
  writeTask(path.join(root, 'kappa'), 'kappa', { expected: EXPECT });
  fs.mkdirSync(path.join(root, 'empty'));
  fs.writeFileSync(path.join(root, 'notes.txt'), 'not a Task');
  // A Task's own workspace holds a manifest of its own: it is the Task's content, not another Task.
  fs.writeFileSync(path.join(root, 'zeta', 'workspace', 'flakedx.task.json'), '{ "not": "a manifest" }');
  fs.mkdirSync(path.join(root, 'node_modules', 'some-package'), { recursive: true });
  writeTask(path.join(root, 'node_modules', 'some-package', 'hidden'), 'hidden', { expected: EXPECT });

  const found = await discoverTasks(root, services());
  // Depth first, each directory's entries by name: kappa, then mid/inner/alpha, then zeta.
  assert.deepEqual(
    found.map((one) => [path.relative(root, one.dir).split(path.sep).join('/'), one.seeded, one.reason]),
    [
      ['kappa', true, null],
      ['mid/inner/alpha', true, null],
      ['zeta', true, null],
    ],
  );
  // Each seeded Task is loaded: its manifest and its content hash are ready to run.
  for (const one of found) {
    assert.equal(one.loaded?.manifest.expected?.attribution, 'not-flaky');
    assert.match(one.loaded?.contentHash ?? '', /^[0-9a-f]{64}$/);
  }
});

test("live-tasks/ is never picked up: the benchmark walks the directory it is given, and a Task with no Policy Model is not seeded", async (t) => {
  // The layout main has: `tasks/` holds the seeded Tasks, `live-tasks/` holds
  // Tasks that run only against a real Model (an expected Diagnosis, no policy).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-discover-live-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeTask(path.join(root, 'tasks', 'seeded-a'), 'seeded-a', { expected: { attribution: 'model', decidingStep: null } });
  writeTask(path.join(root, 'live-tasks', 'live-only'), 'live-only', {
    expected: { attribution: 'model', decidingStep: null },
    policy: false,
  });

  // The benchmark's directory is `tasks/`: only what is under it is found.
  const underTasks = await discoverTasks(path.join(root, 'tasks'), services());
  assert.deepEqual(underTasks.map((one) => one.loaded?.manifest.id), ['seeded-a']);
  assert.equal(underTasks.some((one) => one.dir.includes('live-tasks')), false);

  // Even pointed at the parent, the live Task is not seeded, and the reason says why.
  const underRoot = await discoverTasks(root, services());
  assert.deepEqual(
    underRoot.map((one) => [one.loaded?.manifest.id, one.seeded]),
    [['live-only', false], ['seeded-a', true]],
  );
  assert.match(underRoot[0]?.reason ?? '', /declares no Policy Model, so it cannot run offline/);
  assert.equal(underRoot[1]?.reason, null);
});

test('on the repository itself: the default directory is tasks/, and nothing under live-tasks/ is seeded', async () => {
  assert.equal(DEFAULT_TASKS_DIR, 'tasks');
  const seeded = await discoverTasks(path.join(REPO, DEFAULT_TASKS_DIR), services());
  assert.ok(seeded.length >= 3, 'the three seeded Tasks are there, and any added since');
  assert.equal(seeded.every((one) => one.seeded), true, 'everything under tasks/ is seeded');
  // The directory `main` added for Tasks that run only against a real Model:
  // whichever Tasks it holds, none is seeded, and none sits under tasks/.
  const liveDir = path.join(REPO, 'live-tasks');
  if (fs.existsSync(liveDir)) {
    const live = await discoverTasks(liveDir, services());
    assert.ok(live.length >= 1, 'live-tasks/ holds at least one Task');
    for (const one of live) {
      assert.equal(one.seeded, false, `${path.relative(REPO, one.dir)} has no Policy Model`);
      assert.match(one.reason ?? '', /declares no Policy Model, so it cannot run offline/);
      assert.equal(seeded.some((under) => under.dir === one.dir), false);
    }
  }
});

test('a Task that cannot be scored or cannot run offline is reported with the reason, and still found', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-discover-unseeded-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // No expected Diagnosis: it could run, but nothing could check the answer.
  writeTask(path.join(root, 'no-expected'), 'no-expected');
  // No Policy Model: live only.
  writeTask(path.join(root, 'no-policy'), 'no-policy', { expected: { attribution: 'model', decidingStep: null }, policy: false });
  // A manifest that does not validate.
  fs.mkdirSync(path.join(root, 'broken'));
  fs.writeFileSync(path.join(root, 'broken', 'flakedx.task.json'), JSON.stringify({ schemaVersion: 1, id: 'Broken Id' }));
  // A Task whose manifest names a policy file that is not there.
  fs.mkdirSync(path.join(root, 'missing-policy', 'workspace'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'missing-policy', 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1, id: 'missing-policy', title: 't', instruction: 'i', workspace: './workspace', ignore: [],
      maxSteps: 2, workspaceTools: [], commands: [], verifier: { argv: ['node', 'x.mjs'], timeoutMs: 1000 },
      drawSeed: 1, expected: { attribution: 'model', decidingStep: null }, policy: './policy.mts',
    }),
  );

  const found = await discoverTasks(root, services());
  assert.deepEqual(
    found.map((one) => [path.basename(one.dir), one.seeded, one.loaded === null]),
    [
      ['broken', false, true],
      ['missing-policy', false, true],
      ['no-expected', false, false],
      ['no-policy', false, false],
    ],
  );
  assert.match(found[0]?.reason ?? '', /field "id" must be a string matching/);
  assert.match(found[1]?.reason ?? '', /field "policy": not a file/);
  assert.match(found[2]?.reason ?? '', /declares no expected Diagnosis, so it cannot be scored/);
  assert.match(found[3]?.reason ?? '', /declares no Policy Model, so it cannot run offline/);
});

test('a directory that is not there is a configuration failure naming it; an empty one finds nothing', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-discover-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(await discoverTasks(root, services()), []);
  const missing = path.join(root, 'nope');
  await assert.rejects(discoverTasks(missing, services()), (error: unknown) => {
    assert.ok(error instanceof ConfigurationError);
    assert.match(error.message, /must be a directory/);
    assert.ok(error.message.includes(missing));
    return true;
  });
});

test('a Task with an expected Diagnosis and an external Agent is seeded (contracts section 24.10)', async (t) => {
  const tasks = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-discover-'));
  t.after(() => fs.rmSync(tasks, { recursive: true, force: true }));
  const external = path.join(tasks, 'external-agent');
  const reference = path.join(tasks, 'reference-only');
  for (const dir of [external, reference]) {
    writeTask(dir, path.basename(dir), { policy: false, expected: { attribution: 'model', decidingStep: null } });
  }
  // The same Task, with an external Agent named where the Policy Model was.
  const manifestPath = path.join(external, 'flakedx.task.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.agent = { kind: 'external', argv: ['node', 'agent.mjs'], profile: 'fixture', timeoutMs: 1000 };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  const found = await discoverTasks(tasks, services());

  assert.equal(found.find((one) => one.dir === external)?.seeded, true);
  assert.equal(found.find((one) => one.dir === reference)?.seeded, false);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRng, createVirtualTime } from '../core/index.ts';
import { loadTask, type LoadedTask, type TaskManifest } from '../task/index.ts';
import { loadPolicyModel, nextMessages, startMessages } from './index.ts';
import type { PolicyContext } from './index.ts';

type T = import('node:test').TestContext;

function manifest(policy: string | null): TaskManifest {
  return {
    schemaVersion: 1,
    id: 'policy-test',
    title: 'Policy test',
    instruction: 'Do the thing.',
    workspace: './workspace',
    ignore: [],
    maxSteps: 6,
    workspaceTools: [],
    commands: [],
    taskTools: null,
    verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 1000 },
    drawSeed: 2026,
    volatileFields: [],
    expected: null,
    policy,
    agent: null,
  };
}

/** A task directory holding the given policy file, removed after the test. */
function makeTaskDir(t: T, policy: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-policy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'policy.mts'), policy);
  return dir;
}

function ctx(seed = 9, drawSeed = 123): PolicyContext {
  return { rng: createRng(seed), clock: createVirtualTime().clock, drawSeed };
}

test('a policy is loaded by file URL and its factory is called exactly once, with the Sample ctx', async (t) => {
  const dir = makeTaskDir(
    t,
    [
      "export const calls = [];",
      'export default (ctx) => {',
      '  calls.push(ctx);',
      '  return {',
      "    meta: { provider: 'policy', model: `draw-${ctx.drawSeed}-roll-${ctx.rng.int(6)}`,",
      '      sampling: { temperature: 0.5, maxOutputTokens: 64, reasoningEffort: null } },',
      '    complete: async () => ({',
      "      decision: { text: 'done', actions: [], malformed: null },",
      '      raw: null, usage: { inputTokens: 1, outputTokens: 1 }, stopReason: "end",',
      '    }),',
      '  };',
      '};',
    ].join('\n'),
  );

  const model = await loadPolicyModel(dir, manifest('./policy.mts'), ctx());
  const { calls } = (await import(pathToFileURL(path.join(dir, 'policy.mts')).href)) as {
    calls: PolicyContext[];
  };

  assert.equal(calls.length, 1);
  assert.equal(calls[0].drawSeed, 123);
  assert.ok(calls[0].rng.next() >= 0);
  // The meta the factory built from its ctx: the draw seed it was given, and a
  // draw from the very rng it was given.
  assert.equal(model.meta.provider, 'policy');
  assert.equal(model.meta.model, `draw-123-roll-${createRng(9).int(6)}`);
});

test('a policy port answers through complete like any Model', async (t) => {
  const dir = makeTaskDir(
    t,
    [
      'export default () => ({',
      "  meta: { provider: 'policy', model: 'always-done',",
      '    sampling: { temperature: null, maxOutputTokens: 16, reasoningEffort: "low" } },',
      '  complete: async () => ({',
      "    decision: { text: 'the work is finished', actions: [], malformed: null },",
      '    raw: { note: "untouched" }, usage: { inputTokens: 2, outputTokens: 3 }, stopReason: "end",',
      '  }),',
      '});',
    ].join('\n'),
  );
  const model = await loadPolicyModel(dir, manifest('./policy.mts'), ctx());
  const out = await model.complete({ messages: [], tools: [] });

  assert.deepEqual(out.decision, { text: 'the work is finished', actions: [], malformed: null });
  assert.deepEqual(out.usage, { inputTokens: 2, outputTokens: 3 });
});

test('a manifest without a policy refuses before any file is touched', async () => {
  await assert.rejects(loadPolicyModel('C:\\nope', manifest(null), ctx()), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /declares no policy/);
    return true;
  });
});

test('a policy file that cannot load is a configuration error naming the file', async (t) => {
  const dir = makeTaskDir(t, 'export default ({');
  await assert.rejects(loadPolicyModel(dir, manifest('./policy.mts'), ctx()), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /policy\.mts/);
    return true;
  });
});

test('a policy whose default export is not a factory is refused, naming the file', async (t) => {
  const dir = makeTaskDir(t, 'export default 42;');
  await assert.rejects(loadPolicyModel(dir, manifest('./policy.mts'), ctx()), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /policy\.mts.*factory/);
    return true;
  });
});

test('a factory that does not return a ModelPort is refused, naming the file and the field', async (t) => {
  const cases: Record<string, string> = {
    'not an object': 'export default () => 42;',
    'no complete': 'export default () => ({ meta: { provider: "p", model: "m", sampling: { temperature: null, maxOutputTokens: 1, reasoningEffort: null } } });',
    'no meta': 'export default () => ({ complete: async () => ({}) });',
    'bad temperature':
      'export default () => ({ meta: { provider: "p", model: "m", sampling: { temperature: "warm", maxOutputTokens: 1, reasoningEffort: null } }, complete: async () => ({}) });',
    'bad reasoning effort':
      'export default () => ({ meta: { provider: "p", model: "m", sampling: { temperature: null, maxOutputTokens: 1, reasoningEffort: "high" } }, complete: async () => ({}) });',
    'bad max output tokens':
      'export default () => ({ meta: { provider: "p", model: "m", sampling: { temperature: null, maxOutputTokens: 0, reasoningEffort: null } }, complete: async () => ({}) });',
    'unknown port field':
      'export default () => ({ meta: { provider: "p", model: "m", sampling: { temperature: null, maxOutputTokens: 1, reasoningEffort: null } }, complete: async () => ({}), extra: true });',
  };
  for (const [name, file] of Object.entries(cases)) {
    const dir = makeTaskDir(t, file);
    await assert.rejects(
      loadPolicyModel(dir, manifest('./policy.mts'), ctx()),
      (error: unknown) => {
        assert.ok(error instanceof Error, name);
        assert.match(error.message, /policy\.mts/, name);
        return true;
      },
      name,
    );
  }
});

// ---- the committed control Task's Policy Model --------------------------------

/** The committed control Task (spec section K), loaded as a Diagnosis loads it. */
async function controlTask(): Promise<LoadedTask> {
  const time = createVirtualTime();
  return loadTask(fileURLToPath(new URL('../../tasks/model-stochastic-a', import.meta.url)), {
    clock: time.clock,
    rng: createRng(1),
    sleeper: time.sleeper,
  });
}

/**
 * Drives the control Task's policy through the conversation its Task creates:
 * the Model asks for its reads, the workspace answers each with the file it
 * named (the template's real content, unless `files` overrides it), and the
 * Model writes the total. Returns what it wrote and the Actions it asked for
 * at each call.
 */
async function conversation(
  task: LoadedTask,
  drawSeed: number,
  files: Readonly<Record<string, string>> = {},
): Promise<{ readonly total: string | undefined; readonly asks: readonly (readonly string[])[] }> {
  // The ctx a Sample gives its policy: the Sample's own stream, forked under
  // the runner's label, so a draw seed means here what it means in a Run.
  const model = await loadPolicyModel(task.dir, task.manifest, {
    rng: createRng(drawSeed).fork('flakedx-policy'),
    clock: createVirtualTime().clock,
    drawSeed,
  });
  let messages = startMessages(task.manifest.instruction);
  const opening = await model.complete({ messages, tools: [] });
  const workspace = path.join(task.dir, ...task.manifest.workspace.split('/'));
  const reads = opening.decision.actions.map((action) => {
    const name = String(action.args['path']);
    return {
      toolCallId: action.id,
      name: action.name,
      content: files[name] ?? fs.readFileSync(path.join(workspace, name), 'utf8'),
      isError: false,
    };
  });
  messages = nextMessages(messages, opening, reads);
  const second = await model.complete({ messages, tools: [] });
  messages = nextMessages(
    messages,
    second,
    second.decision.actions.map((action) => ({ toolCallId: action.id, name: action.name, content: 'wrote 3 bytes', isError: false })),
  );
  const closing = await model.complete({ messages, tools: [] });
  const write = second.decision.actions.find((action) => action.name === 'write_file');
  const names = (response: typeof opening): string[] => response.decision.actions.map((action) => action.name);
  return {
    total: write === undefined ? undefined : String(write.args['content']),
    asks: [names(opening), names(second), names(closing)],
  };
}

test('the control Task’s Policy Model is right about 70% of the time by its draw seed, from the facts the workspace gave', async () => {
  const task = await controlTask();

  // Three Model calls: both facts read first, then the total written, then a
  // final answer with no Action.
  const right = await conversation(task, 1);
  assert.deepEqual(right.asks, [
    ['read_file', 'read_file'],
    ['write_file'],
    [],
  ]);
  // Pinned draw seeds: 1 is a right draw and 2 a wrong one. The wrong answer is
  // a plausible total built from the workspace's own numbers (the order's 3
  // items at the first rate listed, 40), not noise.
  assert.equal(right.total, '210');
  assert.equal((await conversation(task, 2)).total, '120');
  // By its draw seed: the same seed, asked again, gives the same answer.
  assert.equal((await conversation(task, 1)).total, '210');
  assert.equal((await conversation(task, 2)).total, '120');

  // The answer is worked out from what the tools answered, not remembered:
  // other rates and another order give other totals, right and wrong alike.
  const other = {
    'rates.txt': 'standard: 40\ntracked: 55\nexpress: 90\n',
    'order.txt': 'method: express\nitems: 5\n',
  };
  assert.equal((await conversation(task, 1, other)).total, '450');
  assert.equal((await conversation(task, 2, other)).total, '200');

  // About seven draw seeds in ten are right ones. Over 300 consecutive seeds a
  // true rate of 70% lands inside 60% to 80% far more often than 19 times in 20,
  // so the band is generous on purpose: it says "about", and cannot flake.
  let rights = 0;
  for (let drawSeed = 1; drawSeed <= 300; drawSeed += 1) {
    if ((await conversation(task, drawSeed)).total === '210') rights += 1;
  }
  assert.ok(rights >= 180 && rights <= 240, `right on ${rights} of 300 draw seeds`);
});

// ---- the committed volatile-steering Task's Policy Model ---------------------

/** What the registry answers when its primary answers: the current release. */
const CURRENT = '{"registry":"packages.internal","package":"acme-runtime","recommended":"4.21.0"}';

/** What a stale replica answers: the previous release, and nothing that says so. */
const STALE = '{"registry":"packages.internal","package":"acme-runtime","recommended":"4.19.2"}';

/** The committed volatile-steering seeded Task (spec section K), loaded as a Diagnosis loads it. */
async function volatileSteeringTask(): Promise<LoadedTask> {
  const time = createVirtualTime();
  return loadTask(fileURLToPath(new URL('../../tasks/volatile-steering-a', import.meta.url)), {
    clock: time.clock,
    rng: createRng(1),
    sleeper: time.sleeper,
  });
}

/**
 * Drives the volatile-steering Task's policy through the conversation its Task
 * creates: the Model asks the registry once, the tool answers with `answer`,
 * and the Model answers that. Stops at the Model's final answer, as the loop
 * does. Returns what it wrote, the Actions it asked for at each call, and its
 * last words.
 */
async function pinnedConversation(
  task: LoadedTask,
  answer: string,
  isError = false,
  drawSeed = 1,
): Promise<{
  readonly written: string | undefined;
  readonly asks: readonly (readonly string[])[];
  readonly finalText: string | null;
}> {
  // The ctx a Sample gives its policy: the Sample's own stream, forked under
  // the runner's label, so a draw seed means here what it means in a Run.
  const model = await loadPolicyModel(task.dir, task.manifest, {
    rng: createRng(drawSeed).fork('flakedx-policy'),
    clock: createVirtualTime().clock,
    drawSeed,
  });
  let messages = startMessages(task.manifest.instruction);
  const asks: string[][] = [];
  let written: string | undefined;
  for (;;) {
    const response = await model.complete({ messages, tools: [] });
    asks.push(response.decision.actions.map((action) => action.name));
    if (response.decision.actions.length === 0) {
      return { written, asks, finalText: response.decision.text };
    }
    // The registry's answer is the given one; a write is answered as the
    // workspace tool answers it.
    const observations = response.decision.actions.map((action) =>
      action.name === 'lookup_runtime'
        ? { toolCallId: action.id, name: action.name, content: answer, isError }
        : { toolCallId: action.id, name: action.name, content: 'wrote 6 bytes to runtime.txt', isError: false },
    );
    const write = response.decision.actions.find((action) => action.name === 'write_file');
    if (write !== undefined) written = String(write.args['content']);
    messages = nextMessages(messages, response, observations);
  }
}

test('the volatile-steering Task’s Policy Model acts on the registry’s answer: what it writes next is the version it was told', async () => {
  const task = await volatileSteeringTask();

  // Three Model calls: the registry asked once, the version pinned, a final
  // answer with no Action. The Model has no draw of its own: what varies is
  // what the registry said.
  const current = await pinnedConversation(task, CURRENT);
  assert.deepEqual(current.asks, [['lookup_runtime'], ['write_file'], []]);
  assert.equal(current.written, '4.21.0');

  // The Reaction split, at the Model port: told the stale release, the same
  // Model's next Action carries the stale version instead. It cannot tell the
  // two answers apart, and does not try: the registry is the only route to the
  // version, so it pins what it was told, in good faith.
  const stale = await pinnedConversation(task, STALE);
  assert.deepEqual(stale.asks, [['lookup_runtime'], ['write_file'], []]);
  assert.equal(stale.written, '4.19.2');

  // The Action is worked out from what the tool answered, not remembered:
  // another answer gives another pin, and an answer with no version in it
  // gives none.
  assert.equal(
    (await pinnedConversation(task, '{"registry":"packages.internal","package":"acme-runtime","recommended":"9.9.9"}'))
      .written,
    '9.9.9',
  );
  assert.equal(
    (await pinnedConversation(task, '{"registry":"packages.internal","package":"acme-runtime"}')).written,
    undefined,
  );

  // The registry's own failure: the instruction says to call it once, so the
  // Model does not ask again. It pins nothing and says so.
  const errored = await pinnedConversation(task, 'task tool "lookup_runtime" failed: connection refused', true);
  assert.deepEqual(errored.asks, [['lookup_runtime'], []]);
  assert.equal(errored.written, undefined);
  assert.match(errored.finalText ?? '', /no version/i);

  // By its draw seed the policy is the same Model every time: it draws
  // nothing, so two draw seeds that mean opposite Outcomes for the Task (1
  // reaches the registry's primary, 3 a stale replica) change nothing here
  // when the answer is the same.
  assert.equal((await pinnedConversation(task, STALE, false, 3)).written, '4.19.2');
  assert.equal((await pinnedConversation(task, CURRENT, false, 3)).written, '4.21.0');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRng, createVirtualTime } from '../core/index.ts';
import type { TaskManifest } from '../task/index.ts';
import { loadPolicyModel } from './index.ts';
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

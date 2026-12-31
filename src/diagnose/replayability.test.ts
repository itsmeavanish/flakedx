import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonValue } from '../core/index.ts';
import { replayabilityOf } from '../experiments/index.ts';
import type { LoadedTask, TaskAgentTool, TaskManifest } from '../task/index.ts';
import type { EventKind, TapeEvent, TapeReadResult } from '../tape/index.ts';
import { decideProcedure } from './index.ts';
import type { DiagnosisRun } from './types.ts';

// Replayability (contracts section 24.7) and the procedure's withheld Model
// verdict, as pure functions: nothing here runs anything.

const PROXIED: TaskAgentTool = {
  name: 'echo',
  original: 'echo',
  mode: 'proxied',
  description: 'echo',
  parameters: { type: 'object' },
  timeoutMs: null,
  retryable: false,
};
const OBSERVED: TaskAgentTool = { ...PROXIED, name: 'read_notes', original: 'read_notes', mode: 'observed' };

/** A Task that names an external Agent with the given tools, or the reference Agent when `external` is false. */
function taskWith(tools: readonly TaskAgentTool[], external = true): LoadedTask {
  const manifest = { agent: null } as unknown as TaskManifest;
  if (external) {
    (manifest as { agent: unknown }).agent = { tools };
  }
  return { dir: '', manifest, contentHash: '' };
}

type Item = [kind: EventKind, data?: Record<string, unknown>];

/** A Tape's events from a shorthand listing, read as verified. */
function tapeOf(items: readonly Item[]): TapeReadResult {
  const events: TapeEvent[] = items.map(([kind, data = {}], index) => ({
    seq: index + 1,
    prev: 'genesis',
    hash: `${index}`,
    t: 0,
    step: 1,
    kind,
    data: data as unknown as JsonValue,
  }));
  return { ok: true, events, steps: [], tornTail: null, firstBadEvent: null, readBlob: () => Promise.resolve('') };
}

const snapshot = (digest: string): Item => ['snapshot', { digest, files: [] }];
const action = (name: string): Item => ['action', { toolCallId: 'c', name, args: {} }];
const observation = (): Item => ['observation', { toolCallId: 'c', content: 'ok', isError: false }];

test('the reference Agent’s Runs are always replayable: its Workspace tools are Actions, and are replayed', async () => {
  const read = tapeOf([snapshot('S0'), ['note', { undeclared: { name: 'x' } }], snapshot('S1')]);
  assert.deepEqual(await replayabilityOf(read, taskWith([OBSERVED], false)), { replayable: true });
});

test('a Run whose workspace never changed outside a proxied tool is replayable', async () => {
  const task = taskWith([PROXIED]);
  const clean = tapeOf([snapshot('S0'), action('echo'), snapshot('S0'), snapshot('S1'), observation(), snapshot('S1')]);
  assert.deepEqual(await replayabilityOf(clean, task), { replayable: true });
  const twice = tapeOf([
    snapshot('S0'),
    action('echo'),
    snapshot('S0'),
    snapshot('S1'),
    observation(),
    action('echo'),
    snapshot('S1'),
    snapshot('S1'),
    observation(),
    snapshot('S1'),
  ]);
  assert.deepEqual(await replayabilityOf(twice, task), { replayable: true });
  const idle = tapeOf([snapshot('S0'), snapshot('S0')]);
  assert.deepEqual(await replayabilityOf(idle, task), { replayable: true });
});

test('an observed tool on the path makes a Run not replayable, and says which tool', async () => {
  const read = tapeOf([snapshot('S0'), action('read_notes'), snapshot('S0'), snapshot('S0'), observation(), snapshot('S0')]);
  const verdict = await replayabilityOf(read, taskWith([PROXIED, OBSERVED]));
  assert.equal(verdict.replayable, false);
  if (!verdict.replayable) assert.match(verdict.reason, /observed tool "read_notes"/);
});

test('an undeclared tool call makes a Run not replayable, whatever else it did', async () => {
  const read = tapeOf([snapshot('S0'), ['note', { undeclared: { name: 'scrape_web' } }], snapshot('S0')]);
  const verdict = await replayabilityOf(read, taskWith([PROXIED]));
  assert.equal(verdict.replayable, false);
  if (!verdict.replayable) assert.match(verdict.reason, /tool "scrape_web", which the Task does not declare/);
});

test('a change to the workspace outside a proxied tool’s bracket makes a Run not replayable, wherever it falls', async () => {
  const task = taskWith([PROXIED]);
  const reason = /changed the workspace outside its proxied tools/;
  const cases: readonly [string, readonly Item[]][] = [
    ['between the start and the first call', [snapshot('S0'), snapshot('S1'), action('echo'), snapshot('S1'), snapshot('S1'), observation(), snapshot('S1')]],
    ['between two calls', [snapshot('S0'), action('echo'), snapshot('S0'), snapshot('S1'), observation(), snapshot('S2'), action('echo'), snapshot('S2'), snapshot('S2'), observation(), snapshot('S2')]],
    ['after the last call', [snapshot('S0'), action('echo'), snapshot('S0'), snapshot('S1'), observation(), snapshot('S2')]],
    ['with no call at all', [snapshot('S0'), snapshot('S1')]],
  ];
  for (const [where, items] of cases) {
    const verdict = await replayabilityOf(tapeOf(items), task);
    assert.equal(verdict.replayable, false, where);
    if (!verdict.replayable) assert.match(verdict.reason, reason, where);
  }
});

// ---- the procedure -------------------------------------------------------------

const FAILING: DiagnosisRun = { sampleId: 's-fail00000001', outcome: 'fail', verdict: null, steps: [], stopped: 'final' };
const REASON = 'its Run called the observed tool "read_notes", which FlakeDx cannot invoke again';

function inputWith(over: Partial<Parameters<typeof decideProcedure>[0]> = {}): Parameters<typeof decideProcedure>[0] {
  return {
    runs: [FAILING],
    reverify: [{ sampleId: FAILING.sampleId, originalOutcome: 'fail', repeats: ['fail', 'fail', 'fail', 'fail', 'fail'], unstable: false, durationMs: 0 }],
    replays: [{ parentSampleId: FAILING.sampleId, mode: 'flat', samples: [], anyPass: false, replayable: false, notReplayed: REASON }],
    probe: { entries: [], problems: [] },
    config: {
      k: 1,
      maxStage: '2',
      provider: null,
      model: null,
      maxRequests: null,
      scriptedReplays: 2,
      probeFailingReps: 2,
      probeOtherReps: 1,
      probeOtherKeys: 30,
    },
    completeness: { complete: true, reachedStage: '2', reason: null },
    volatileFields: [],
    ...over,
  };
}

test('a Run that was not replayed gets no Model verdict, and its basis and caveat say why', () => {
  const result = decideProcedure(inputWith());
  const one = result.attribution?.perRun[0];
  assert.equal(result.attribution?.value, 'undetermined');
  assert.equal(one?.verdict, null);
  assert.ok(one?.basis.includes(`the Run's Actions were not re-issued: ${REASON}`));
  assert.ok(one?.basis.includes('no Model verdict: the replay route was never tested, so the Environment was not shown not to differ'));
  assert.deepEqual(one?.caveats, [`its Actions were not re-issued: ${REASON}`]);
});

test('a Verifier verdict that did not reproduce still decides a Run that was not replayed, with the caveat beside it', () => {
  const result = decideProcedure(
    inputWith({
      reverify: [{ sampleId: FAILING.sampleId, originalOutcome: 'fail', repeats: ['pass', 'pass', 'fail', 'pass', 'fail'], unstable: true, durationMs: 0 }],
    }),
  );
  const one = result.attribution?.perRun[0];
  assert.equal(result.attribution?.value, 'environment-direct');
  assert.equal(one?.verdict, 'environment-direct');
  assert.deepEqual(one?.caveats, [`its Actions were not re-issued: ${REASON}`]);
  assert.equal(result.decidingSteps[0]?.kind, 'verifier');
});

test('the caveat names the Agent under diagnosis, and what it leaves untested', () => {
  const reference = decideProcedure(inputWith({ replays: null, probe: null }));
  assert.ok(reference.caveats.includes("Results describe FlakeDx's reference Agent (profile a2), not any other agent."));

  const external = decideProcedure(
    inputWith({
      replays: null,
      probe: null,
      agent: { kind: 'external', profile: 'myagent 0.3.0 / langgraph 1.3.6' },
      runs: [{ ...FAILING, serializedCalls: 2 }, { ...FAILING, sampleId: 's-pass00000002', outcome: 'pass', undeclaredCalls: 1 }],
    }),
  );
  assert.ok(
    external.caveats.includes(
      'Results describe the external Agent "myagent 0.3.0 / langgraph 1.3.6", as the Task declared it, not FlakeDx\'s reference Agent. ' +
        '"Model" here includes the Agent\'s own orchestration: anything its code decided between Model decisions is not a Factor this procedure names.',
    ),
  );
  assert.ok(external.caveats.includes('The Agent issued 2 calls while another was open; the SDK executed them one at a time, so the Agent\'s own timing between its calls is untested.'));
  assert.ok(external.caveats.includes('The Agent made 1 tool call to tools the Task does not declare; nothing about it is recorded, and a Run that made one was not replayed.'));
});

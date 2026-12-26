import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, newSampleId, type Services } from '../core/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { AGENT_PROFILE_VERSION, runSample } from '../agent/index.ts';
import type { ModelPort } from '../agent/index.ts';
import { deriveState, type DerivedState, otherAgentProfiles, type SampleSummary } from './index.ts';

type T = import('node:test').TestContext;

// deriveState is the resume path's whole truth: everything it answers comes
// from the Tapes on the disk, never from a cached file. These tests build real
// Sample directories with the real runner, then break them the way crashes do.

/** Real time that flows through the injected services (children are real). */
function realTimeServices(seed: number): Services {
  const time = createVirtualTime();
  return {
    clock: time.clock,
    rng: createRng(seed),
    sleeper: {
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            time.clock.advance(ms);
            resolve();
          }, ms);
        }),
    },
  };
}

function virtualServices(): Services {
  const time = createVirtualTime();
  return { clock: time.clock, sleeper: time.sleeper, rng: createRng(1) };
}

async function makeTask(t: T): Promise<LoadedTask> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-state-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'state-test',
      title: 'State test task',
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
  fs.writeFileSync(
    path.join(dir, 'policy.mts'),
    [
      'export default (ctx) => ({',
      "  meta: { provider: 'policy', model: 'state-test-policy',",
      '    sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
      '  complete: async () => ({',
      '    decision: {',
      "      text: 'Writing done.txt.',",
      "      actions: [{ id: 'c-1', name: 'write_file', args: { path: 'done.txt', content: 'x' } }],",
      '      malformed: null,',
      '    },',
      "    raw: null,",
      '    usage: { inputTokens: 10, outputTokens: 5 },',
      "    stopReason: 'tool_calls',",
      '  }),',
      '});',
    ].join('\n'),
  );
  return loadTask(dir, virtualServices());
}

/** A Model that always voids the Sample, like a provider response cut off. */
function voidingModel(reason: string): ModelPort {
  const error = new Error(`voided for ${reason}`);
  (error as { voidReason?: unknown }).voidReason = reason;
  return {
    meta: { provider: 'scripted', model: 'voiding', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async () => {
      throw error;
    },
  };
}

/** A Model whose failure is nobody's Void: the Sample stays unfinished. */
function failingModel(): ModelPort {
  return {
    meta: { provider: 'scripted', model: 'failing', sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },
    complete: async () => {
      throw new Error('the port itself broke');
    },
  };
}

function makeDiagnosisDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-state-diag-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'samples'));
  return dir;
}

/** Runs one Sample into `<diagnosisDir>/samples/<id>`, drawing the id first. */
async function runOne(
  task: LoadedTask,
  diagnosisDir: string,
  services: Services,
  model?: ModelPort,
): Promise<string> {
  const sampleId = newSampleId(services.rng);
  await runSample({
    task,
    sampleId,
    sampleDir: path.join(diagnosisDir, 'samples', sampleId),
    services,
    model,
  });
  return sampleId;
}

test('finished Samples are summarised, and one without a finish event is discarded with its requests charged', async (t) => {
  const task = await makeTask(t);
  const dir = makeDiagnosisDir(t);
  const good1 = await runOne(task, dir, realTimeServices(21));
  const voided = await runOne(task, dir, realTimeServices(22), voidingModel('length'));
  const good2 = await runOne(task, dir, realTimeServices(23));

  // A Sample a crash leaves unfinished: the Model fails mid-flight with no Void.
  const tornServices = realTimeServices(24);
  const tornId = newSampleId(tornServices.rng);
  await assert.rejects(
    runSample({
      task,
      sampleId: tornId,
      sampleDir: path.join(dir, 'samples', tornId),
      services: tornServices,
      model: failingModel(),
    }),
  );

  const state = await deriveState(virtualServices(), dir);
  // Finish order: the Void never ran a Verifier, so its clock (advanced only
  // by real child polls) stayed at zero and it finished first; the two
  // verified Samples' relative order depends on real child durations, so only
  // the Void's lead and the set are asserted.
  assert.equal(state.samples[0]?.sampleId, voided);
  assert.deepEqual(
    [...state.samples.map((sample) => sample.sampleId)].sort(),
    [good1, voided, good2].sort(),
  );
  const voidSample = state.samples.find((sample) => sample.sampleId === voided);
  assert.equal(voidSample?.outcome, null);
  assert.equal(voidSample?.void, 'length');
  assert.equal(voidSample?.kind, 'run');
  const runSampleSummary = state.samples.find((sample) => sample.sampleId === good1);
  assert.equal(runSampleSummary?.outcome, 'pass');
  assert.equal(runSampleSummary?.void, null);
  assert.equal(runSampleSummary?.requests, 4);
  assert.equal(typeof runSampleSummary?.durationMs, 'number');
  // Each summary carries the Agent profile its Tape records: what a resume checks.
  assert.equal(runSampleSummary?.agentProfileVersion, AGENT_PROFILE_VERSION);
  assert.equal(voidSample?.agentProfileVersion, AGENT_PROFILE_VERSION);
  // The unfinished Sample counts nowhere but its charge.
  assert.deepEqual(state.discarded, [tornId]);
  // Spent covers every Tape: 4 + 1 + 4 finished, plus the unfinished one's first call.
  assert.equal(state.spent.requests, 10);
  assert.equal(state.spent.tokens, 60 + 0 + 60 + 0);
});

test('the profiles other than the running one are named once each, in finish order, a Tape that records none among them', () => {
  // One Diagnosis is of one Agent: this is the list a resume refuses on.
  const sample = (sampleId: string, agentProfileVersion: string | null): SampleSummary => ({
    sampleId,
    kind: 'run',
    outcome: 'pass',
    void: null,
    incomplete: false,
    requests: 1,
    tokens: 0,
    durationMs: 0,
    finishedAtMs: 0,
    agentProfileVersion,
  });
  const state = (samples: SampleSummary[]): DerivedState => ({ samples, discarded: [], spent: { requests: 0, tokens: 0 } });

  assert.deepEqual(otherAgentProfiles(state([]), 'a2'), []);
  assert.deepEqual(otherAgentProfiles(state([sample('s-a', 'a2'), sample('s-b', 'a2')]), 'a2'), []);
  assert.deepEqual(
    otherAgentProfiles(
      state([sample('s-a', 'a2'), sample('s-b', 'a1'), sample('s-c', 'a1'), sample('s-d', 'a0'), sample('s-e', null)]),
      'a2',
    ),
    ['a1', 'a0', null],
  );
});

test('a Tape that fails verification is discarded, its verified prefix still charged', async (t) => {
  const task = await makeTask(t);
  const dir = makeDiagnosisDir(t);
  const good = await runOne(task, dir, realTimeServices(31));
  const tampered = await runOne(task, dir, realTimeServices(32));
  const logPath = path.join(dir, 'samples', tampered, 'events.jsonl');
  const text = fs.readFileSync(logPath, 'utf8');
  // Change a byte inside the first Observation (event 6): the instruction and
  // the request that carry "done.txt" earlier stay honest, the chain breaks at
  // the observation, and the prefix before it keeps its one spent request.
  const patched = text.replace('wrote 1 bytes to done.txt', 'wrote 9 bytes to done.txt');
  if (patched === text) {
    assert.fail('the tampering found no text to change; the fixture drifted');
  }
  fs.writeFileSync(logPath, patched);

  const state = await deriveState(virtualServices(), dir);
  assert.deepEqual(state.discarded, [tampered]);
  assert.deepEqual(state.samples.map((sample) => sample.sampleId), [good]);
  // The tampered Tape's verified prefix still spent its requests.
  assert.equal(state.spent.requests, 5);
});

test('a Sample directory with no Tape at all is discarded and charges nothing', async (t) => {
  const dir = makeDiagnosisDir(t);
  fs.mkdirSync(path.join(dir, 'samples', 's-000000000000'));
  const state = await deriveState(virtualServices(), dir);
  assert.deepEqual(state.samples, []);
  assert.deepEqual(state.discarded, ['s-000000000000']);
  assert.equal(state.spent.requests, 0);
});

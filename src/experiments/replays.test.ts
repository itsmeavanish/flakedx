import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, newSampleId, type Services } from '../core/index.ts';
import { runSample, type SampleResult } from '../agent/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { readTape } from '../tape/index.ts';
import { replayFailingRuns, REPLAY_SEED_LABEL, SCRIPTED_REPLAYS } from './index.ts';

type T = import('node:test').TestContext;

// Stage 1b's experiment (spec sections H and J, contracts sections 13 and 17):
// a failing Run's recorded Actions are re-issued in order on a fresh sandbox
// with a fresh draw seed, with the Environment live and no Model involved.
// Nothing here calls a network; the Tasks run their own Policy Models, and
// every draw is seeded.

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

/** The seeded flakiness, drawn only from the child contract's seed. */
const BUILD_REPORT = [
  'import { writeFileSync } from "node:fs";',
  'const seed = Number(process.env.FLAKEDX_SEED ?? "0");',
  'if (seed % 10 < 3) {',
  '  console.error("build failed: the report compiler timed out");',
  '  process.exit(1);',
  '}',
  'writeFileSync("report.txt", "quarterly revenue: 42 units\\n");',
  'process.exit(0);',
].join('\n');

/** Requires exactly what only build_report produces. */
const REPORT_VERIFIER = [
  'import { readFileSync } from "node:fs";',
  'let ok = false;',
  'try { ok = readFileSync("report.txt", "utf8").trim() === "quarterly revenue: 42 units"; } catch { ok = false; }',
  'process.exit(ok ? 0 : 1);',
].join('\n');

/** Requires the word kumquat, deterministically. */
const ANSWER_VERIFIER = [
  'import { readFileSync } from "node:fs";',
  'let ok = false;',
  'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
  'process.exit(ok ? 0 : 1);',
].join('\n');

/** The manifest both fixtures share, over their own workspace files. */
function manifest(id: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    id,
    title: `${id} test task`,
    instruction: 'Produce the required file, then finish.',
    workspace: './workspace',
    ignore: [],
    maxSteps: 2,
    workspaceTools: id === 'replay-deterministic' ? ['write_file'] : [],
    commands:
      id === 'replay-deterministic'
        ? []
        : [
            {
              name: 'build_report',
              description: 'Builds the required report.txt in the workspace.',
              argv: ['node', 'build_report.mjs'],
              timeoutMs: 20_000,
            },
          ],
    verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
    drawSeed: 20261225,
    policy: './policy.mts',
  });
}

/** A Task whose build command fails 30% of the time and whose policy gives up. */
async function makeIntermittentTask(t: T): Promise<LoadedTask> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-replays-task-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(path.join(dir, 'flakedx.task.json'), manifest('replay-intermittent'));
  fs.writeFileSync(path.join(dir, 'workspace', 'build_report.mjs'), BUILD_REPORT);
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), REPORT_VERIFIER);
  fs.writeFileSync(path.join(dir, 'policy.mts'), giveUpPolicy());
  return loadTask(dir, realTimeServices(1));
}

/**
 * A Task with a deterministic environment: the policy writes answer.txt with a
 * word its own rng picks (wrong half the time, fixed per draw seed), and the
 * Verifier judges deterministically. A failing Run's recorded Action wrote the
 * wrong word, and no re-issue of it can change that.
 */
async function makeDeterministicTask(t: T): Promise<LoadedTask> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-replays-det-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(path.join(dir, 'flakedx.task.json'), manifest('replay-deterministic'));
  fs.writeFileSync(path.join(dir, 'workspace', 'verify.mjs'), ANSWER_VERIFIER);
  fs.writeFileSync(path.join(dir, 'policy.mts'), stochasticPolicy());
  return loadTask(dir, realTimeServices(1));
}

function giveUpPolicy(): string {
  return [
    'export default () => {',
    '  let call = 0;',
    '  return {',
    "    meta: { provider: 'policy', model: 'give-up-policy',",
    '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
    '    complete: async (request) => {',
    '      call += 1;',
    '      if (call === 1) {',
    '        return {',
    '          decision: {',
    "            text: 'Building.',",
    "            actions: [{ id: 'c-1', name: 'build_report', args: {} }],",
    '            malformed: null,',
    '          },',
    '          raw: null,',
    '          usage: { inputTokens: 10, outputTokens: 5 },',
    "          stopReason: 'tool_calls',",
    '        };',
    '      }',
    "      const last = request.messages[request.messages.length - 1];",
    "      const failed = last !== undefined && last.role === 'tool' && last.isError === true;",
    '      return {',
    '        decision: {',
    "          text: failed ? 'The build failed. Giving up.' : 'The report is built.',",
    '          actions: [],',
    '          malformed: null,',
    '        },',
    '        raw: null,',
    '        usage: { inputTokens: 10, outputTokens: 5 },',
    "        stopReason: 'end',",
    '      };',
    '    },',
    '  };',
    '};',
  ].join('\n');
}

function stochasticPolicy(): string {
  return [
    'export default (ctx) => {',
    '  let call = 0;',
    '  const wrong = ctx.rng.int(2) === 1;',
    '  return {',
    "    meta: { provider: 'policy', model: 'stochastic-policy',",
    '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
    '    complete: async () => {',
    '      call += 1;',
    '      if (call === 1) {',
    '        return {',
    '          decision: {',
    "            text: 'Writing answer.txt.',",
    "            actions: [{ id: 'c-1', name: 'write_file',",
    `              args: { path: 'answer.txt', content: wrong ? 'wrong' : 'kumquat' } }],`,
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
  ].join('\n');
}

/** One Run, with a pinned draw seed, into `<samplesRoot>/<id>`. */
async function runWithSeed(
  task: LoadedTask,
  samplesRoot: string,
  sampleId: string,
  drawSeed: number,
): Promise<SampleResult> {
  const result = await runSample({
    task,
    sampleId,
    sampleDir: path.join(samplesRoot, sampleId),
    services: realTimeServices(100),
    drawSeed,
  });
  assert.ok(result.outcome !== null, 'the fixture Runs must finish');
  return result;
}

function makeDir(t: T, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * The replay outcomes the seed pools promise: one pool forked under the stable
 * label, then per replay the Sample id first and the draw seed second (the
 * pinned order), each replay's luck drawn by the child seed the Sample's own
 * stream forks. This recomputation is independent of the code under test; it
 * pins the contract.
 */
function expectedReplayOutcomes(
  rootSeed: number,
  failingRunCount: number,
  replays: number,
): { sampleIds: string[][]; outcomes: string[][] } {
  const pool = createRng(rootSeed).fork(REPLAY_SEED_LABEL);
  const sampleIds: string[][] = [];
  const outcomes: string[][] = [];
  for (let run = 0; run < failingRunCount; run += 1) {
    const ids: string[] = [];
    const luck: string[] = [];
    for (let replay = 0; replay < replays; replay += 1) {
      ids.push(newSampleId(pool));
      const drawSeed = pool.int(2 ** 32);
      const childSeed = createRng(drawSeed).fork('flakedx-child-seeds').int(2 ** 32);
      luck.push(childSeed % 10 < 3 ? 'fail' : 'pass');
    }
    sampleIds.push(ids);
    outcomes.push(luck);
  }
  return { sampleIds, outcomes };
}

/** The `action` events of a Tape, as { name, args } pairs, blobs resolved. */
async function tapeActions(sampleDir: string): Promise<Array<{ name: unknown; args: unknown }>> {
  const read = await readTape(sampleDir, realTimeServices(1));
  assert.ok(read.ok, `the Tape at ${sampleDir} must verify`);
  const actions: Array<{ name: unknown; args: unknown }> = [];
  for (const event of read.events) {
    if (event.kind !== 'action') continue;
    const data = event.data as { name?: unknown; args?: unknown };
    actions.push({ name: data.name, args: await resolve(data.args, read.readBlob) });
  }
  return actions;
}

/** Replaces `{ blob, bytes }` references with the content they name. */
async function resolve(
  value: unknown,
  readBlob: (hash: string) => Promise<string>,
): Promise<unknown> {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await resolve(item, readBlob));
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as { blob?: unknown; bytes?: unknown };
    if (typeof record.blob === 'string' && typeof record.bytes === 'number') {
      return readBlob(record.blob);
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) out[key] = await resolve(item, readBlob);
    return out;
  }
  return value;
}

test("a failing Run's recorded Actions are re-issued in order, on fresh sandboxes, with no Model call", async (t) => {
  const task = await makeIntermittentTask(t);
  const samplesRoot = makeDir(t, 'fdx-replays-samples-');
  const replaysDir = makeDir(t, 'fdx-replays-out-');
  // drawSeed 1 and 2 build fine; 0 and 3 draw the failing child seed.
  const ids = ['s-rep000000001', 's-rep000000002', 's-rep000000003', 's-rep000000004'];
  const results = [
    await runWithSeed(task, samplesRoot, ids[0], 1),
    await runWithSeed(task, samplesRoot, ids[1], 0),
    await runWithSeed(task, samplesRoot, ids[2], 3),
    await runWithSeed(task, samplesRoot, ids[3], 2),
  ];
  assert.deepEqual(
    results.map((result) => result.outcome),
    ['pass', 'fail', 'fail', 'pass'],
  );

  const rootSeed = 9;
  const result = await replayFailingRuns({
    task,
    services: realTimeServices(rootSeed),
    runs: [{ sampleId: ids[1] }, { sampleId: ids[2] }],
    samplesDir: samplesRoot,
    replaysDir,
    replays: 3,
  });

  // The record (contracts section 17): one entry per failing Run, flat mode.
  assert.equal(result.entries.length, 2);
  const expected = expectedReplayOutcomes(rootSeed, 2, 3);
  for (const [index, entry] of result.entries.entries()) {
    assert.equal(entry.parentSampleId, ids[index + 1]);
    assert.equal(entry.mode, 'flat');
    assert.equal(entry.samples.length, 3);
    assert.deepEqual(
      entry.samples.map((sample) => sample.sampleId),
      expected.sampleIds[index],
    );
    assert.deepEqual(
      entry.samples.map((sample) => sample.outcome),
      expected.outcomes[index],
    );
    assert.equal(entry.anyPass, expected.outcomes[index].includes('pass'));
  }

  const parentActions = await tapeActions(path.join(samplesRoot, ids[1]));
  assert.equal(parentActions.length, 1);
  for (const [index, entry] of result.entries.entries()) {
    for (let replay = 1; replay <= 3; replay += 1) {
      const sampleId = entry.samples[replay - 1].sampleId;
      const replayDir = path.join(replaysDir, entry.parentSampleId, String(replay));
      // The replay is a Sample of its own: a Tape beside its kept sandbox.
      const read = await readTape(replayDir, realTimeServices(1));
      assert.ok(read.ok, `the replay Tape of ${sampleId} must verify`);
      const started = read.events[0].data as {
        kind: string;
        parent: string;
        drawSeed: number;
        modelIdentity: string;
      };
      assert.equal(started.kind, 'scripted-replay');
      assert.equal(started.parent, entry.parentSampleId);
      assert.equal(started.drawSeed, drawSeedOf(rootSeed, index, replay - 1));
      // No Model was consulted: not one request event on any replay Tape.
      assert.equal(read.events.some((event) => event.kind === 'model_request' || event.kind === 'model_response'), false);
      const finished = read.events[read.events.length - 1].data as { outcome: string; requests: number };
      assert.equal(finished.requests, 0);
      assert.equal(finished.outcome, entry.samples[replay - 1].outcome);

      // The Actions were re-issued exactly as recorded, in order.
      assert.deepEqual(await tapeActions(replayDir), parentActions);

      // The sandbox is fresh per replay, from the Task's template again: a
      // passing one holds what the command wrote, a failing one holds nothing.
      const sandbox = path.join(replayDir, 'fdx', sampleId);
      if (entry.samples[replay - 1].outcome === 'pass') {
        assert.equal(fs.readFileSync(path.join(sandbox, 'report.txt'), 'utf8'), 'quarterly revenue: 42 units\n');
      } else {
        assert.equal(fs.existsSync(path.join(sandbox, 'report.txt')), false);
      }
    }
  }
});

/** The draw seed the pool hands replay `index` of a failing Run, in order. */
function drawSeedOf(rootSeed: number, run: number, replay: number): number {
  const pool = createRng(rootSeed).fork(REPLAY_SEED_LABEL);
  for (let i = 0; i < run * 3 + replay; i += 1) {
    newSampleId(pool);
    pool.int(2 ** 32);
  }
  newSampleId(pool);
  return pool.int(2 ** 32);
}

test('a deterministic environment: no replay changes the Outcome, and the workspace tool executes for real', async (t) => {
  const task = await makeDeterministicTask(t);
  const samplesRoot = makeDir(t, 'fdx-replays-samples-');
  const replaysDir = makeDir(t, 'fdx-replays-out-');
  // The policy's own rng fork picks the word; find one draw seed per outcome.
  let passSeed = -1;
  let failSeed = -1;
  for (let seed = 0; passSeed === -1 || failSeed === -1; seed += 1) {
    const wrong = createRng(seed).fork('flakedx-policy').int(2) === 1;
    if (wrong && failSeed === -1) failSeed = seed;
    if (!wrong && passSeed === -1) passSeed = seed;
  }
  const good = await runWithSeed(task, samplesRoot, 's-det000000001', passSeed);
  const bad = await runWithSeed(task, samplesRoot, 's-det000000002', failSeed);
  assert.equal(good.outcome, 'pass');
  assert.equal(bad.outcome, 'fail');

  const result = await replayFailingRuns({
    task,
    services: realTimeServices(3),
    runs: [{ sampleId: 's-det000000002' }],
    samplesDir: samplesRoot,
    replaysDir,
    replays: 2,
  });

  const entry = result.entries[0];
  assert.equal(entry.parentSampleId, 's-det000000002');
  assert.deepEqual(
    entry.samples.map((sample) => sample.outcome),
    ['fail', 'fail'],
  );
  assert.equal(entry.anyPass, false);
  // The recorded Action really re-executed against the sandbox: the wrong word
  // is on the replay's disk, exactly as the parent wrote it.
  const parentActions = await tapeActions(path.join(samplesRoot, 's-det000000002'));
  assert.deepEqual(parentActions, [
    { name: 'write_file', args: { path: 'answer.txt', content: 'wrong' } },
  ]);
  for (let replay = 1; replay <= 2; replay += 1) {
    const sampleId = entry.samples[replay - 1].sampleId;
    const sandbox = path.join(replaysDir, entry.parentSampleId, String(replay), 'fdx', sampleId);
    assert.equal(fs.readFileSync(path.join(sandbox, 'answer.txt'), 'utf8'), 'wrong');
  }
});

test('twelve replays run per failing Run by default; the count is checked, and a bad Tape aborts', async (t) => {
  const task = await makeIntermittentTask(t);
  const samplesRoot = makeDir(t, 'fdx-replays-samples-');
  const replaysDir = makeDir(t, 'fdx-replays-out-');
  await runWithSeed(task, samplesRoot, 's-def000000001', 0);

  const result = await replayFailingRuns({
    task,
    services: realTimeServices(4),
    runs: [{ sampleId: 's-def000000001' }],
    samplesDir: samplesRoot,
    replaysDir,
  });
  assert.equal(result.entries[0].samples.length, SCRIPTED_REPLAYS);
  assert.equal(SCRIPTED_REPLAYS, 12);

  await assert.rejects(
    replayFailingRuns({
      task,
      services: realTimeServices(4),
      runs: [{ sampleId: 's-def000000001' }],
      samplesDir: samplesRoot,
      replaysDir,
      replays: 0,
    }),
    /replays must be an integer of at least 1/,
  );

  // A Tape that does not verify cannot have its Actions re-issued.
  fs.appendFileSync(path.join(samplesRoot, 's-def000000001', 'events.jsonl'), '{}\n');
  await assert.rejects(
    replayFailingRuns({
      task,
      services: realTimeServices(4),
      runs: [{ sampleId: 's-def000000001' }],
      samplesDir: samplesRoot,
      replaysDir: path.join(replaysDir, 'again'),
    }),
    /does not verify; its Actions cannot be re-issued/,
  );
});

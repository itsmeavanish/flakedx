import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { runSample, type SampleResult } from '../agent/index.ts';
import { loadTask, type LoadedTask } from '../task/index.ts';
import { probeRequests, replayFailingRuns, type ProbeEntry } from './index.ts';

type T = import('node:test').TestContext;

// Stage 2's experiment (spec sections H and J, contracts section 17), driven
// directly over real Tapes the way `replays.test.ts` drives Stage 1b: Tasks
// run their own Policy Models, children are real, every draw is seeded, and
// nothing calls a network.

/** Real time that flows through the injected services (children are real). */
function servicesAt(seed: number): Services {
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

/**
 * Real time through the injected services, with the clock and every wait
 * exposed to the test: the clock moves only when a wait is served, and each
 * wait is recorded, so a duration the code reports can be checked against the
 * clock it was measured on.
 */
function timedServices(seed: number): { services: Services; now: () => number; waits: number[] } {
  const time = createVirtualTime();
  const waits: number[] = [];
  return {
    now: () => time.clock.now(),
    waits,
    services: {
      clock: time.clock,
      rng: createRng(seed),
      sleeper: {
        sleep: (ms) =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              waits.push(ms);
              time.clock.advance(ms);
              resolve();
            }, ms);
          }),
      },
    },
  };
}

/** The seeded flakiness: fails when the child seed is a failing one. */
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

/** A command that answers the same words every time and touches nothing. */
const STEADY_COMMAND = [
  'console.log("the index has 7 entries");',
  'process.exit(0);',
].join('\n');

/**
 * A command that deletes a file the template shipped: the pre-state then
 * survives nowhere, because a kept sandbox holds the Sample's final state.
 */
const DELETING_COMMAND = [
  'import { unlinkSync } from "node:fs";',
  'unlinkSync("data.txt");',
  'process.exit(0);',
].join('\n');

/** Requires exactly what only build_report produces. */
const REPORT_VERIFIER = [
  'import { readFileSync } from "node:fs";',
  'let ok = false;',
  'try { ok = readFileSync("report.txt", "utf8").trim() === "quarterly revenue: 42 units"; } catch { ok = false; }',
  'process.exit(ok ? 0 : 1);',
].join('\n');

/** What a synthetic Task may declare beyond one command. */
interface TaskExtras {
  readonly volatileFields?: readonly string[];
  /** Task tool files, as `taskTools: "./tools"` names them. */
  readonly taskTools?: Record<string, string>;
}

/** Writes a Task directory: manifest, workspace files, one-tool policy. */
function makeTask(
  t: T,
  id: string,
  workspaceFiles: Record<string, string>,
  command: { name: string; argv: string[] } | null,
  extras: TaskExtras = {},
): Promise<LoadedTask> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `fdx-probe-${id}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id,
      title: `${id} probe test task`,
      instruction: 'Run the tool, then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 2,
      workspaceTools: [],
      commands:
        command === null
          ? []
          : [{ name: command.name, description: 'The task command.', argv: command.argv, timeoutMs: 20_000 }],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 20261225,
      ...(extras.volatileFields === undefined ? {} : { volatileFields: extras.volatileFields }),
      ...(extras.taskTools === undefined ? {} : { taskTools: './tools' }),
      policy: './policy.mts',
    }),
  );
  const files: Record<string, string> = { ...workspaceFiles, 'verify.mjs': REPORT_VERIFIER };
  for (const name of Object.keys(files)) {
    fs.writeFileSync(path.join(dir, 'workspace', name), files[name]);
  }
  if (extras.taskTools !== undefined) {
    fs.mkdirSync(path.join(dir, 'tools'));
    for (const [name, text] of Object.entries(extras.taskTools)) {
      fs.writeFileSync(path.join(dir, 'tools', name), text);
    }
  }
  const policyTool = Object.keys(extras.taskTools ?? {})[0];
  const namedTool = command !== null ? command.name : (policyTool ?? '').replace(/\.mts$/, '');
  assert.ok(namedTool !== '', 'the Task must name one tool its policy calls');
  fs.writeFileSync(path.join(dir, 'policy.mts'), singleCommandPolicy(namedTool));
  return loadTask(dir, servicesAt(1));
}

/** A policy that runs the named command once, then ends either way. */
function singleCommandPolicy(commandName: string): string {
  return [
    'export default () => {',
    '  let call = 0;',
    '  return {',
    "    meta: { provider: 'policy', model: 'probe-test-policy',",
    '      sampling: { temperature: null, maxOutputTokens: 256, reasoningEffort: null } },',
    '    complete: async (request) => {',
    '      call += 1;',
    '      if (call === 1) {',
    '        return {',
    '          decision: {',
    "            text: 'Running.',",
    `            actions: [{ id: 'c-1', name: '${commandName}', args: {} }],`,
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
    "        decision: { text: failed ? 'The command failed. Giving up.' : 'Done.', actions: [], malformed: null },",
    '        raw: null,',
    '        usage: { inputTokens: 10, outputTokens: 5 },',
    "        stopReason: 'end',",
    '      };',
    '    },',
    '  };',
    '};',
  ].join('\n');
}

/** One Run with a pinned draw seed, into `<samplesRoot>/<id>`. */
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
    services: servicesAt(100),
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

test('the failing command key pools its recorded error with every success and is intermittent', async (t) => {
  const task = await makeTask(t, 'probe-intermittent', { 'build_report.mjs': BUILD_REPORT }, {
    name: 'build_report',
    argv: ['node', 'build_report.mjs'],
  });
  const samplesRoot = makeDir(t, 'fdx-probe-samples-');
  // Draw seeds pinned by the child-seed pool: 3 fails the build, 1 and 2 pass.
  const failing = await runWithSeed(task, samplesRoot, 's-probeaaaaaa01', 3);
  const passing1 = await runWithSeed(task, samplesRoot, 's-probeaaaaaa02', 1);
  const passing2 = await runWithSeed(task, samplesRoot, 's-probeaaaaaa03', 2);
  assert.equal(failing.outcome, 'fail');
  assert.equal(passing1.outcome, 'pass');
  assert.equal(passing2.outcome, 'pass');

  const probeRoot = makeDir(t, 'fdx-probe-run-');
  const timed = timedServices(7);
  const begunAt = timed.now();
  const result = await probeRequests({
    task,
    services: timed.services,
    runs: [
      { sampleId: 's-probeaaaaaa01', outcome: 'fail' },
      { sampleId: 's-probeaaaaaa02', outcome: 'pass' },
      { sampleId: 's-probeaaaaaa03', outcome: 'pass' },
    ],
    replays: [],
    samplesDir: samplesRoot,
    replaysDir: path.join(probeRoot, 'replays'),
    probeDir: path.join(probeRoot, 'probe'),
    probeFailingReps: 3,
    probeOtherReps: 2,
    probeOtherKeys: 30,
  });

  assert.deepEqual(result.problems, []);
  assert.equal(result.entries.length, 1);
  const entry = result.entries[0] as ProbeEntry;
  assert.equal(entry.tool, 'build_report');
  assert.deepEqual(entry.args, {});
  assert.equal(entry.onFailingPaths, true);
  // The key says how long its live repetitions took: whole milliseconds on
  // the injected clock, and more than none, since three commands really ran.
  assert.ok(Number.isInteger(entry.durationMs), 'an integer number of milliseconds');
  assert.ok(entry.durationMs > 0, 'three live repetitions took time on the clock');
  // That time is the clock's own, all of it: across the stage the clock moved
  // by what the entries add up to. A filesystem retry would also move it, and
  // one outside a repetition is not any repetition's; none is expected, and
  // the sum may fall short by no more than what the retries waited.
  const total = result.entries.reduce((sum, one) => sum + one.durationMs, 0);
  const advance = timed.now() - begunAt;
  const poll = Math.min(...timed.waits);
  const retried = timed.waits.filter((ms) => ms > poll).reduce((sum, ms) => sum + ms, 0);
  assert.ok(total <= advance, `the repetitions took ${total} ms of the stage's ${advance} ms`);
  assert.ok(total + retried >= advance, `the stage's ${advance} ms are the repetitions' ${total} ms and at most ${retried} ms of retries`);
  // The three Runs asked the same question in the same state: one key, three
  // recorded answers, one of them the error the failing Run saw.
  assert.equal(entry.recorded.length, 3);
  assert.equal(entry.recorded.filter((one) => one.isError).length, 1);
  assert.equal(entry.recorded.filter((one) => !one.isError).length, 2);
  assert.ok(entry.recorded.every((one) => one.step === 1), 'the Runs asked in their first Step');
  // The failing Run's answer left the workspace untouched, so its recorded
  // post-state is the pre-state every repetition restores.
  const errorAnswer = entry.recorded.find((one) => one.isError);
  assert.ok(errorAnswer !== undefined);
  // Three live repetitions, each with its own restored sandbox.
  assert.equal(entry.live.length, 3);
  for (let n = 1; n <= 3; n += 1) {
    const sandbox = path.join(probeRoot, 'probe', entry.requestKey, String(n));
    assert.ok(fs.statSync(sandbox).isDirectory(), `repetition ${n} has its own sandbox`);
    assert.ok(fs.existsSync(path.join(sandbox, 'build_report.mjs')), 'the pre-state was restored into it');
  }
  // The recorded error and the pooled successes decide it together.
  assert.equal(entry.classification, 'intermittent');
  assert.match(entry.requestKey, /^[0-9a-f]{64}$/);
  assert.match(entry.questionKey, /^[0-9a-f]{64}$/);
  assert.notEqual(entry.requestKey, entry.questionKey);
});

test('the walk pools the scripted replays answers with the Runs', async (t) => {
  const task = await makeTask(t, 'probe-replays', { 'build_report.mjs': BUILD_REPORT }, {
    name: 'build_report',
    argv: ['node', 'build_report.mjs'],
  });
  const samplesRoot = makeDir(t, 'fdx-probe-samples-');
  const failing = await runWithSeed(task, samplesRoot, 's-probebbbbbb01', 3);
  const passing = await runWithSeed(task, samplesRoot, 's-probebbbbbb02', 1);
  assert.equal(failing.outcome, 'fail');
  assert.equal(passing.outcome, 'pass');

  const probeRoot = makeDir(t, 'fdx-probe-run-');
  const replaysDir = path.join(probeRoot, 'replays');
  const replays = await replayFailingRuns({
    task,
    services: servicesAt(9),
    runs: [{ sampleId: 's-probebbbbbb01' }],
    samplesDir: samplesRoot,
    replaysDir,
    replays: 2,
  });

  const result = await probeRequests({
    task,
    services: servicesAt(10),
    runs: [
      { sampleId: 's-probebbbbbb01', outcome: 'fail' },
      { sampleId: 's-probebbbbbb02', outcome: 'pass' },
    ],
    replays: replays.entries.map((one) => ({
      parentSampleId: one.parentSampleId,
      samples: one.samples.map((sample) => ({ sampleId: sample.sampleId })),
    })),
    samplesDir: samplesRoot,
    replaysDir,
    probeDir: path.join(probeRoot, 'probe'),
    probeFailingReps: 2,
  });

  assert.equal(result.entries.length, 1);
  const entry = result.entries[0] as ProbeEntry;
  // The two Runs' answers plus the two replays' answers, pooled under one key:
  // the replays re-issued the same question in the same fresh-sandbox state.
  assert.equal(entry.recorded.length, 4);
  assert.equal(entry.recorded.filter((one) => one.step === null).length, 2);
  assert.equal(entry.recorded.filter((one) => one.step === 1).length, 2);
  assert.equal(entry.classification, 'intermittent');
});

test('a key beyond the cap is unprobed and keeps its recorded answers', async (t) => {
  const task = await makeTask(t, 'probe-cap', { 'build_report.mjs': BUILD_REPORT }, {
    name: 'build_report',
    argv: ['node', 'build_report.mjs'],
  });
  const samplesRoot = makeDir(t, 'fdx-probe-samples-');
  for (const [id, seed] of [
    ['s-probecccccc01', 1],
    ['s-probecccccc02', 2],
  ] as const) {
    assert.equal((await runWithSeed(task, samplesRoot, id, seed)).outcome, 'pass');
  }

  const probeRoot = makeDir(t, 'fdx-probe-run-');
  const result = await probeRequests({
    task,
    services: servicesAt(11),
    runs: [
      { sampleId: 's-probecccccc01', outcome: 'pass' },
      { sampleId: 's-probecccccc02', outcome: 'pass' },
    ],
    replays: [],
    samplesDir: samplesRoot,
    replaysDir: path.join(probeRoot, 'replays'),
    probeDir: path.join(probeRoot, 'probe'),
    probeOtherKeys: 0,
  });

  assert.equal(result.entries.length, 1);
  const entry = result.entries[0] as ProbeEntry;
  assert.equal(entry.onFailingPaths, false);
  assert.equal(entry.classification, 'unprobed');
  assert.equal(entry.live.length, 0);
  assert.equal(entry.recorded.length, 2);
  // A key the cap left out was never executed, so it is timed at nothing.
  assert.equal(entry.durationMs, 0);
  // Nothing was probed: the probe directory holds no sandbox at all.
  assert.equal(fs.existsSync(path.join(probeRoot, 'probe')), false);
});

test('a deterministic command is stable: same question, same answer, same state', async (t) => {
  const task = await makeTask(t, 'probe-steady', { 'steady.mjs': STEADY_COMMAND }, {
    name: 'steady_report',
    argv: ['node', 'steady.mjs'],
  });
  const samplesRoot = makeDir(t, 'fdx-probe-samples-');
  for (const [id, seed] of [
    ['s-probedddddd01', 1],
    ['s-probedddddd02', 2],
  ] as const) {
    const run = await runWithSeed(task, samplesRoot, id, seed);
    // The fixture Verifier wants report.txt, which nothing writes: the Runs
    // fail, which is fine — the Probe studies the command, not the verdict.
    assert.equal(run.outcome, 'fail');
  }

  const probeRoot = makeDir(t, 'fdx-probe-run-');
  const result = await probeRequests({
    task,
    services: servicesAt(12),
    runs: [
      { sampleId: 's-probedddddd01', outcome: 'fail' },
      { sampleId: 's-probedddddd02', outcome: 'fail' },
    ],
    replays: [],
    samplesDir: samplesRoot,
    replaysDir: path.join(probeRoot, 'replays'),
    probeDir: path.join(probeRoot, 'probe'),
    probeFailingReps: 3,
  });

  assert.equal(result.entries.length, 1);
  const entry = result.entries[0] as ProbeEntry;
  assert.equal(entry.recorded.length, 2);
  assert.equal(entry.live.length, 3);
  // Every answer agrees: the same text, the same untouched state.
  assert.equal(entry.classification, 'stable');
});

test('a pre-state whose bytes survive nowhere is unprobed, and a problem says why', async (t) => {
  const task = await makeTask(
    t,
    'probe-deleting',
    { 'clean.mjs': DELETING_COMMAND, 'data.txt': 'template data\n' },
    { name: 'clean_workspace', argv: ['node', 'clean.mjs'] },
  );
  const samplesRoot = makeDir(t, 'fdx-probe-samples-');
  for (const [id, seed] of [
    ['s-probeeeeeee01', 1],
    ['s-probeeeeeee02', 2],
  ] as const) {
    const run = await runWithSeed(task, samplesRoot, id, seed);
    assert.equal(run.outcome, 'fail'); // no report.txt, as above
  }

  const probeRoot = makeDir(t, 'fdx-probe-run-');
  const result = await probeRequests({
    task,
    services: servicesAt(13),
    runs: [
      { sampleId: 's-probeeeeeee01', outcome: 'fail' },
      { sampleId: 's-probeeeeeee02', outcome: 'fail' },
    ],
    replays: [],
    samplesDir: samplesRoot,
    replaysDir: path.join(probeRoot, 'replays'),
    probeDir: path.join(probeRoot, 'probe'),
    probeFailingReps: 2,
  });

  assert.equal(result.entries.length, 1);
  const entry = result.entries[0] as ProbeEntry;
  // The command deleted a template file: the pre-state named it, the kept
  // sandboxes no longer hold it, and the honest record is unprobed.
  assert.equal(entry.classification, 'unprobed');
  assert.equal(entry.live.length, 0);
  assert.equal(entry.recorded.length, 2);
  // Nothing could be restored, so nothing ran and nothing is timed.
  assert.equal(entry.durationMs, 0);
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0]?.requestKey, entry.requestKey);
  assert.match(result.problems[0]?.reason ?? '', /could not be reconstructed/);
});

/** Prints a timestamp and a declared-volatile field, both driven by the seed. */
const STAMP_COMMAND = [
  'const seed = Number(process.env.FLAKEDX_SEED ?? "0");',
  'console.log("built at 2026-12-25T10:00:" + String(seed % 60).padStart(2, "0") + "Z");',
  'console.log(JSON.stringify({ builtAtMs: seed % 100000, status: "ok" }));',
  'process.exit(0);',
].join('\n');

/** A task tool whose answer re-rolls with every draw seed (contracts section 8). */
const DRAW_VALUE_TOOL = [
  'export default {',
  "  name: 'draw_value',",
  "  description: 'Draws a value from the task rng.',",
  "  kind: 'opaque',",
  '  parameters: { type: "object", properties: {}, additionalProperties: false },',
  '  invoke: async (_args, ctx) => ({ text: JSON.stringify({ value: ctx.rng.int(1000) }) }),',
  '};',
].join('\n');

test('a timestamp-printing command with a declared volatile field is cosmetic', async (t) => {
  const task = await makeTask(
    t,
    'probe-cosmetic',
    { 'print_stamp.mjs': STAMP_COMMAND },
    { name: 'print_stamp', argv: ['node', 'print_stamp.mjs'] },
    { volatileFields: ['builtAtMs'] },
  );
  const samplesRoot = makeDir(t, 'fdx-probe-samples-');
  // Pinned by the child-seed pool: seeds 1, 2 and 4 print seconds 08, 27 and
  // 57 with builtAtMs 99828, 67487 and 32517 — three materially equal answers
  // that differ cosmetically. The Runs fail (nothing writes report.txt),
  // which puts the key on a failing path.
  for (const [id, seed] of [
    ['s-probeffffff01', 1],
    ['s-probeffffff02', 2],
    ['s-probeffffff03', 4],
  ] as const) {
    assert.equal((await runWithSeed(task, samplesRoot, id, seed)).outcome, 'fail');
  }

  const probeRoot = makeDir(t, 'fdx-probe-run-');
  const result = await probeRequests({
    task,
    services: servicesAt(14),
    runs: [
      { sampleId: 's-probeffffff01', outcome: 'fail' },
      { sampleId: 's-probeffffff02', outcome: 'fail' },
      { sampleId: 's-probeffffff03', outcome: 'fail' },
    ],
    replays: [],
    samplesDir: samplesRoot,
    replaysDir: path.join(probeRoot, 'replays'),
    probeDir: path.join(probeRoot, 'probe'),
    probeFailingReps: 3,
  });

  assert.deepEqual(result.problems, []);
  assert.equal(result.entries.length, 1);
  const entry = result.entries[0] as ProbeEntry;
  assert.equal(entry.tool, 'print_stamp');
  // The command touched nothing: every answer left the state as it found it.
  assert.equal(new Set(entry.recorded.map((one) => one.stateDigest)).size, 1);
  assert.equal(entry.classification, 'cosmetic');
});

test('a task tool that answers differently per draw is semantic', async (t) => {
  const task = await makeTask(
    t,
    'probe-semantic',
    {},
    null,
    { taskTools: { 'draw_value.mts': DRAW_VALUE_TOOL } },
  );
  const samplesRoot = makeDir(t, 'fdx-probe-samples-');
  // Pinned by the tool's own forked rng: seeds 1 and 2 draw 421 and 270.
  for (const [id, seed] of [
    ['s-probegggggg01', 1],
    ['s-probegggggg02', 2],
  ] as const) {
    assert.equal((await runWithSeed(task, samplesRoot, id, seed)).outcome, 'fail');
  }

  const probeRoot = makeDir(t, 'fdx-probe-run-');
  const result = await probeRequests({
    task,
    services: servicesAt(15),
    runs: [
      { sampleId: 's-probegggggg01', outcome: 'fail' },
      { sampleId: 's-probegggggg02', outcome: 'fail' },
    ],
    replays: [],
    samplesDir: samplesRoot,
    replaysDir: path.join(probeRoot, 'replays'),
    probeDir: path.join(probeRoot, 'probe'),
    probeFailingReps: 3,
  });

  assert.deepEqual(result.problems, []);
  assert.equal(result.entries.length, 1);
  const entry = result.entries[0] as ProbeEntry;
  assert.equal(entry.tool, 'draw_value');
  // The two recorded answers already carry different values no mask hides.
  assert.match(entry.recorded[0]?.text ?? '', /"value":421/);
  assert.match(entry.recorded[1]?.text ?? '', /"value":270/);
  assert.equal(entry.classification, 'semantic');
  // A task tool runs in this process and waits for nothing, so on this clock
  // its three repetitions took no time at all: zero is the honest duration.
  assert.equal(entry.durationMs, 0);
});

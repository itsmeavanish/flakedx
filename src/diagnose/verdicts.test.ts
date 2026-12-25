import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRng, createVirtualTime, type Services } from '../core/index.ts';
import { decidingStepsSummary, runDiagnose, type Diagnosis } from './index.ts';

type T = import('node:test').TestContext;

// The procedure end to end (spec section J): every stage runs for real on the
// committed seeded Tasks, the Tapes are read back, and the Diagnosis says what
// the Task's manifest declares it should. No network; every draw is seeded.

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

function seededTaskDir(name: string): string {
  return fileURLToPath(new URL(`../../tasks/${name}`, import.meta.url));
}

function makeOutDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-diag-verdicts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** What the manifest's `expected` declares the correct Diagnosis to be. */
interface Expected {
  readonly attribution: string;
  readonly decidingStep: { readonly tool: string; readonly occurrence: number } | null;
  readonly via: string | null;
}

function expectedOf(taskDir: string): Expected {
  const manifest = JSON.parse(fs.readFileSync(path.join(taskDir, 'flakedx.task.json'), 'utf8')) as {
    expected: Expected;
  };
  return manifest.expected;
}

test('flaky-verifier-a at the default ask: Environment (direct) by the Verifier, with no Deciding step', async (t) => {
  const taskDir = seededTaskDir('flaky-verifier-a');
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 4,
    scriptedReplays: 3,
    probeFailingReps: 2,
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  const expected = expectedOf(taskDir);
  assert.equal(expected.attribution, 'environment-direct');
  assert.equal(expected.decidingStep, null);
  assert.equal(diagnosis.attribution?.value, expected.attribution);
  // The pinned draw: 3 of 4 passed; the failing Run's verdict did not reproduce.
  assert.equal(diagnosis.stage0.fails, 1);
  const verdict = diagnosis.attribution?.perRun[0];
  assert.equal(verdict?.verdict, 'environment-direct');
  assert.match(verdict?.basis[0] ?? '', /^verifier verdict did not reproduce \(\d of 5 repeats differed\)$/);
  assert.match(verdict?.basis[1] ?? '', /^\d of 3 scripted replays (passed|failed)/);
  assert.equal(diagnosis.runs.find((run) => run.outcome === 'fail')?.verdict, 'environment-direct');
  assert.equal(diagnosis.runs.filter((run) => run.outcome === 'pass').every((run) => run.verdict === null), true);

  // The Verifier route names no Step, and no entry names one: nothing the
  // tools did differs between the Run and its passing replays (write_file
  // answered alike), so the replay route finds no Step either.
  assert.equal(diagnosis.decidingSteps[0]?.kind, 'verifier');
  assert.deepEqual(
    diagnosis.decidingSteps.map((entry) => [entry.sampleId, entry.kind, entry.actions]),
    [
      [verdict?.sampleId, 'verifier', []],
      [verdict?.sampleId, 'none', []],
    ],
  );
  assert.match(
    diagnosis.decidingSteps[1]?.evidence.kind === 'none' ? diagnosis.decidingSteps[1].evidence.note : '',
    /^\d of 3 replays passed, but no Step of the Run differs in every passing replay\.$/,
  );
  const summary = decidingStepsSummary(diagnosis.decidingSteps, [verdict?.sampleId ?? '']);
  assert.deepEqual(summary.perRun[0]?.actions, []);
  assert.equal(summary.agree, true);
});

test('intermittent-tool-a at the default ask: Environment (direct) by the replay, with the command\u2019s call as the Deciding step', async (t) => {
  const taskDir = seededTaskDir('intermittent-tool-a');
  const outDir = makeOutDir(t);
  const outcome = await runDiagnose({
    taskDir,
    outDir,
    k: 6,
    scriptedReplays: 3,
    probeFailingReps: 3,
    services: realTimeServices(1),
  });

  assert.equal(outcome.exitCode, 0);
  const diagnosis = outcome.diagnosis;
  assert.deepEqual(diagnosis.completeness, { complete: true, reachedStage: '2', reason: null });
  const expected = expectedOf(taskDir);
  assert.deepEqual(expected.decidingStep, { tool: 'build_report', occurrence: 1 });
  assert.equal(diagnosis.attribution?.value, 'environment-direct');
  assert.equal(diagnosis.stage0.fails, 2);
  const failing = diagnosis.runs.filter((run) => run.outcome === 'fail');
  assert.deepEqual(
    diagnosis.attribution?.perRun.map((one) => [one.sampleId, one.verdict]),
    failing.map((run) => [run.sampleId, 'environment-direct']),
  );
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.match(one.basis[0] ?? '', /^verifier verdict reproduced \(0 of 5 repeats differed\)$/);
    assert.match(one.basis[1] ?? '', /^[23] of 3 scripted replays passed$/);
  }

  // The Deciding step is identified by tool name and occurrence, never by
  // index: the earliest Step that differs in every passing replay and in no
  // failing replay is the build's own call.
  for (const run of failing) {
    const entries = diagnosis.decidingSteps.filter((entry) => entry.sampleId === run.sampleId);
    assert.equal(entries.length, 1, `one entry for Run ${run.sampleId}`);
    assert.equal(entries[0]?.kind, 'replay');
    assert.deepEqual(entries[0]?.actions, [{ tool: 'build_report', occurrence: 1 }]);
    assert.equal(entries[0]?.evidence.kind, 'replay');
    assert.equal(entries[0]?.evidence.kind === 'replay' && entries[0].evidence.steps[0]?.step, 1);
  }
  // Scoring needs nothing beyond the Diagnosis: the manifest's expected
  // Deciding step is the first Actions any entry names, and the Runs agree.
  const summary = decidingStepsSummary(
    diagnosis.decidingSteps,
    failing.map((run) => run.sampleId),
  );
  assert.equal(summary.agree, true);
  assert.deepEqual(summary.perRun[0]?.actions, [expected.decidingStep]);
});

test('the shorter asks apply the procedure to whatever ran, and say what did not', async (t) => {
  const taskDir = seededTaskDir('intermittent-tool-a');
  const results: Record<string, Diagnosis> = {};
  for (const maxStage of ['0', '1a', '1b'] as const) {
    const outcome = await runDiagnose({
      taskDir,
      outDir: makeOutDir(t),
      k: 6,
      maxStage,
      scriptedReplays: 3,
      probeFailingReps: 3,
      services: realTimeServices(1),
    });
    assert.equal(outcome.exitCode, 0, `--max-stage ${maxStage} reaches the stage it asked for`);
    results[maxStage] = outcome.diagnosis;
  }

  // Stage 0 alone decides nothing; the Verifier is stable, so stage 1a adds
  // no verdict either; the passing replays of stage 1b decide every Run.
  assert.equal(results['0']?.attribution?.value, 'undetermined');
  assert.equal(results['1a']?.attribution?.value, 'undetermined');
  assert.equal(results['1b']?.attribution?.value, 'environment-direct');
  assert.deepEqual(
    results['1b']?.decidingSteps.map((entry) => entry.kind),
    ['replay', 'replay'],
  );
  for (const [maxStage, caveat] of [
    ['0', 'Stages 1a (Verifier replay), 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.'],
    ['1a', 'Stages 1b (Scripted replay) and 2 (Probe) did not run: this Diagnosis was not asked to run them.'],
    ['1b', 'Stage 2 (Probe) did not run: this Diagnosis was not asked to run it.'],
  ] as const) {
    assert.equal(results[maxStage]?.caveats.includes(caveat), true, `--max-stage ${maxStage}: ${caveat}`);
  }
  assert.equal(results['0']?.runs.every((run) => run.verdict === null), true);
  assert.equal(results['1a']?.runs.every((run) => run.verdict === null), true);
});

/** A Task whose policy writes the right or the wrong word by its own draw seed, and whose Verifier judges deterministically: nothing in the Environment varies. */
function wordTaskDir(t: T): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-verdicts-words-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'workspace'));
  fs.writeFileSync(
    path.join(dir, 'workspace', 'verify.mjs'),
    [
      'import { readFileSync } from "node:fs";',
      'let ok = false;',
      'try { ok = readFileSync("answer.txt", "utf8").trim() === "kumquat"; } catch { ok = false; }',
      'process.exit(ok ? 0 : 1);',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(dir, 'flakedx.task.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'model-stochasticity-fixture',
      title: 'Model stochasticity, deterministic environment',
      instruction: 'Write answer.txt then finish.',
      workspace: './workspace',
      ignore: [],
      maxSteps: 2,
      workspaceTools: ['write_file'],
      commands: [],
      verifier: { argv: ['node', 'verify.mjs'], timeoutMs: 20_000 },
      drawSeed: 20261222,
      policy: './policy.mts',
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'policy.mts'),
    [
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
      "            actions: [{ id: 'c-1', name: 'write_file', args: { path: 'answer.txt', content: wrong ? 'wrong' : 'kumquat' } }],",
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
    ].join('\n'),
  );
  return dir;
}

test('a Task flaky purely because of the Model: Model, with its Detection limit and caveats; all-fail, systematic', async (t) => {
  const taskDir = wordTaskDir(t);
  // Seed 3, k = 4: the pinned draw is fail, fail, pass, pass.
  const flaky = await runDiagnose({
    taskDir,
    outDir: makeOutDir(t),
    k: 4,
    scriptedReplays: 3,
    probeFailingReps: 2,
    services: realTimeServices(3),
  });
  assert.equal(flaky.exitCode, 0);
  const diagnosis = flaky.diagnosis;
  assert.equal(diagnosis.completeness.reachedStage, '2');
  assert.equal(diagnosis.stage0.fails, 2);
  assert.equal(diagnosis.attribution?.value, 'model');
  assert.deepEqual(diagnosis.attribution?.counts, { 'environment-direct': 0, 'environment-indirect': 0, model: 2 });
  for (const one of diagnosis.attribution?.perRun ?? []) {
    assert.deepEqual(one.basis, [
      'verifier verdict reproduced (0 of 5 repeats differed)',
      '0 of 3 scripted replays passed; the replay pass rate is at most 0.6316 (95%, one-sided)',
      'no Request key on the path: no opaque tool was asked, so no answer could steer the Model',
    ]);
    // The only tool is a workspace tool, so no Request key sits on the path:
    // the trials are the replays alone.
    assert.equal(one.detectionLimit?.trials, 3);
    assert.deepEqual(one.trials, { replays: 3, liveProbes: 0, recordedAnswers: 0 });
    assert.deepEqual(one.caveats, []);
  }
  // The method's own limits, said once.
  assert.equal(
    diagnosis.caveats.includes(
      "Timing is untested: the replays ran back to back, without the Model's original pauses (Paced replay does not exist in this version).",
    ),
    true,
  );
  assert.equal(diagnosis.caveats.includes('State outside the sandbox and the time of day are never tested.'), true);
  assert.deepEqual(diagnosis.decidingSteps.map((entry) => [entry.kind, entry.actions]), [
    ['none', []],
    ['none', []],
  ]);
  // The Diagnosis's Detection limit is the weakest Model verdict's.
  assert.equal(diagnosis.detectionLimit?.trials, 3);

  // The same Task with a Verifier that always refuses: every Run fails, the
  // Verifier's verdict reproduces, no replay passes, nothing steers — so the
  // failure is systematic.
  const manifestPath = path.join(taskDir, 'flakedx.task.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { verifier: { argv: string[] } };
  manifest.verifier.argv = [process.execPath, '-e', 'process.exit(1)'];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const allFail = await runDiagnose({
    taskDir,
    outDir: makeOutDir(t),
    k: 2,
    maxStage: '2',
    scriptedReplays: 3,
    probeFailingReps: 2,
    services: realTimeServices(3),
  });
  assert.equal(allFail.exitCode, 0);
  assert.equal(allFail.diagnosis.stage0.fails, 2);
  assert.equal(allFail.diagnosis.attribution?.value, 'systematic');
  assert.deepEqual(allFail.diagnosis.attribution?.perRun.map((one) => one.verdict), ['model', 'model']);
});

// Edge cases from the brief, each on the real procedure.
import { decideProcedure } from '../../../src/diagnose/index.ts';
import { action, grep, inputOf, key, markdown, reply, run, show, step } from './kit.ts';

// zero passing Runs
{
  const runs = [run('s-f1', 'fail', [step(1, action('fetch', {}, { text: 'x' }))]), run('s-f2', 'fail', [step(1, action('fetch', {}, { text: 'x' }))])];
  const result = decideProcedure(inputOf({ runs, probe: { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] } }));
  const md = markdown(inputOf({ runs, probe: { entries: [key({ tool: 'fetch', classification: 'semantic' })], problems: [] } }));
  show('zero passing Runs', { value: result.attribution?.value, divergence: result.attribution?.perRun[0]?.divergence, caveat: result.caveats.find((one) => one.includes('volatile key')) });
  show('zero passing Runs: Markdown', grep(md, /^All 2 Runs|where it differed|Attribution:/));
}

// a Run with zero Steps
{
  const result = decideProcedure(inputOf({ runs: [run('s-p', 'pass', [reply(1, 'done')]), run('s-f', 'fail', [])] }));
  show('a failing Run with zero Steps', { verdict: result.attribution?.perRun[0]?.verdict, trials: result.attribution?.perRun[0]?.trials, basis: result.attribution?.perRun[0]?.basis.slice(2) });
  // ...and a replays entry with no replay at all
  try {
    decideProcedure(inputOf({ runs: [run('s-p', 'pass', [reply(1, 'done')]), run('s-f', 'fail', [])], replays: [{ parentSampleId: 's-f', mode: 'flat', anyPass: false, samples: [] }] }));
    show('a replays entry with no replay', 'decided without complaint');
  } catch (error) {
    show('a replays entry with no replay', `${(error as Error).constructor.name}: ${(error as Error).message}`);
  }
}

// two keys tying for earliest steered: two opaque calls in one Step, both steered
{
  const failing = run('s-f', 'fail', [step(1, action('alpha', {}, { text: 'a1' }), action('beta', {}, { text: 'b1', pre: '5'.repeat(64) })), step(2, action('write_file', { path: 'o', content: 'x' }, { text: 'ok', pre: null, post: null }))]);
  const passing = run('s-p', 'pass', [step(1, action('alpha', {}, { text: 'a2' }), action('beta', {}, { text: 'b2', pre: '5'.repeat(64) })), step(2, action('write_file', { path: 'o', content: 'y' }, { text: 'ok', pre: null, post: null }))]);
  const result = decideProcedure(inputOf({ runs: [passing, failing], probe: { entries: [key({ tool: 'alpha', classification: 'semantic' }), key({ tool: 'beta', classification: 'semantic', pre: '5'.repeat(64) })], problems: [] } }));
  show('two steered keys in one Step', { basis: result.attribution?.perRun[0]?.basis[2], named: result.decidingSteps[0]?.evidence.kind === 'steered' ? result.decidingSteps[0].evidence.tool : null, actions: result.decidingSteps[0]?.actions });
}

// a replay with a different number of answers than the Run has Actions
{
  const failing = run('s-f', 'fail', [step(1, action('run_tests', {}, { text: 'x' })), step(2, action('write_file', { path: 'o', content: 'x' }, { text: 'ok', pre: null, post: null }))]);
  try {
    decideProcedure(inputOf({ runs: [failing], replays: [{ parentSampleId: 's-f', mode: 'flat', anyPass: true, samples: [{ sampleId: 'r-1', outcome: 'pass', cost: { requests: 0, tokens: 0, durationMs: 1 }, answers: [{ ...failing.steps[0]!.actions[0]! }] }] }] }));
    show('a replay with one answer for two Actions', 'decided without complaint');
  } catch (error) {
    show('a replay with one answer for two Actions', `${(error as Error).constructor.name}: ${(error as Error).message}`);
  }
}

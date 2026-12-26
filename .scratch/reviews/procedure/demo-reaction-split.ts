// Demonstration A and B: the Reaction split.
//   A. The "next Action" is in the SAME Step as the call that asked the key, i.e. it was
//      requested in the same Model response, before the answer existed.
//   B. The failing Run was stopped at its Step limit after the call: it has no next Action
//      because the apparatus cut it off, not because the Model reacted.
import { decideProcedure } from '../../../src/diagnose/index.ts';
import { action, grep, html, inputOf, key, keyOf, malformed, markdown, reply, run, show, step, WROTE } from './kit.ts';

const CURRENT = 'the registry recommends 4.21.0';
const STALE = 'the registry recommends 4.19.2';
const semanticFetch = { entries: [key({ tool: 'lookup_runtime', classification: 'semantic' })], problems: [] };

// ---- A: one decision holds both the lookup and the write ------------------------------------
// Step 1 of each Run is ONE Model decision: [lookup_runtime, write_file]. The loop runs the
// Actions in order, so the write was requested before the lookup's Observation existed.
const sameStepFailing = run('s-f', 'fail', [
  step(
    1,
    action('lookup_runtime', {}, { text: STALE }),
    action('write_file', { path: 'runtime.txt', content: '4.19.2' }, { text: 'wrote 6 bytes to runtime.txt', pre: null, post: null }),
  ),
  reply(2, 'runtime.txt pins the version.'),
]);
const sameStepPassing = run('s-p', 'pass', [
  step(
    1,
    action('lookup_runtime', {}, { text: CURRENT }),
    action('write_file', { path: 'runtime.txt', content: '4.21.0' }, { text: 'wrote 6 bytes to runtime.txt', pre: null, post: null }),
  ),
  reply(2, 'runtime.txt pins the version.'),
]);
const a = decideProcedure(inputOf({ runs: [sameStepPassing, sameStepFailing], probe: semanticFetch }));
show('A: verdict, basis, caveats', a.attribution?.perRun[0]);
show('A: Deciding step', a.decidingSteps[0]);
const aMd = markdown(inputOf({ runs: [sameStepPassing, sameStepFailing], probe: semanticFetch }));
show('A: Markdown, Verdicts and Deciding steps', grep(aMd, /Run s-f|steered|Reaction split|Answer split|wrote 6|recommends/).join('\n'));

// Control: the SAME two Runs, but the write moved into its own Step (a later decision). The
// evidence is identical from here on, which is the point: the procedure cannot tell the two apart.
const laterStepFailing = run('s-f', 'fail', [
  step(1, action('lookup_runtime', {}, { text: STALE })),
  step(1, action('write_file', { path: 'runtime.txt', content: '4.19.2' }, { text: 'wrote 6 bytes to runtime.txt', pre: null, post: null })),
  reply(2, 'done'),
]);
const laterStepPassing = run('s-p', 'pass', [
  step(1, action('lookup_runtime', {}, { text: CURRENT })),
  step(2, action('write_file', { path: 'runtime.txt', content: '4.21.0' }, { text: 'wrote 6 bytes to runtime.txt', pre: null, post: null })),
  reply(3, 'done'),
]);
const control = decideProcedure(inputOf({ runs: [laterStepPassing, laterStepFailing], probe: semanticFetch }));
show('Control (write in a later Step): verdict', control.attribution?.perRun[0]?.verdict);

// ---- A2: the "reaction" does not even need to touch the workspace --------------------------
// Any Action placed after the key's call in the same decision counts, however unrelated.
const unrelated = decideProcedure(
  inputOf({
    runs: [
      run('s-p', 'pass', [step(1, action('lookup_runtime', {}, { text: CURRENT }), action('list_dir', { path: '.' }, { text: 'a\nb', pre: null, post: null }))]),
      run('s-f', 'fail', [step(1, action('lookup_runtime', {}, { text: STALE }), action('list_dir', { path: 'src' }, { text: 'x', pre: null, post: null }))]),
    ],
    probe: semanticFetch,
  }),
);
show('A2: an unrelated list_dir after the call, same decision', unrelated.attribution?.perRun[0]?.basis);

// ---- B: the Run stopped at its Step limit right after the call -----------------------------
// Failing Run: Step 1 asks the key; Step 2 is a malformed decision (no Action); the loop then
// hits maxSteps. The Model never took an Action after the answer, and never chose to stop.
const cutOff = run(
  's-f',
  'fail',
  [step(1, action('lookup_runtime', {}, { text: STALE })), malformed(2, 'malformed decision: action 1 (write_file): "path" is required')],
  'step-limit',
);
const actedNext = run('s-p', 'pass', [
  step(1, action('lookup_runtime', {}, { text: CURRENT })),
  step(2, action('write_file', { path: 'runtime.txt', content: '4.21.0' }, { text: 'wrote 6 bytes to runtime.txt', pre: null, post: null })),
  reply(3, 'done'),
]);
const bInput = inputOf({ runs: [actedNext, cutOff], probe: semanticFetch });
const b = decideProcedure(bInput);
show('B: the failing Run (stopped at its Step limit)', { stopped: bInput.runs[1]?.stopped, steps: bInput.runs[1]?.steps.map((one) => ({ step: one.step, actions: one.actions.map((a) => a.name), isError: one.isError })) });
show('B: verdict, basis', { verdict: b.attribution?.perRun[0]?.verdict, basis: b.attribution?.perRun[0]?.basis });
show('B: Deciding step evidence', b.decidingSteps[0]?.evidence);
const bMd = markdown(bInput);
show('B: Markdown', grep(bMd, /Run s-f|Reaction split|Run ended/).join('\n'));
const bHtml = html(bInput);
show('B: HTML (stripped) of the Reaction split', (bHtml.match(/The Reaction split[\s\S]*?<\/div>\s*<\/div>/) ?? [''])[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

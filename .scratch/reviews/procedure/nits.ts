// Small ones, each on the real code.
import { agreementText } from '../../../src/report/wording.ts';
import { decideProcedure } from '../../../src/diagnose/index.ts';
import { assemble, inputOf, key, run, show, step, writingRun } from './kit.ts';

// agreementText: one failing Run decided by the Verifier, two still without a verdict.
{
  const runs = [writingRun('s-p', 'pass'), writingRun('s-f1', 'fail'), writingRun('s-f2', 'fail'), writingRun('s-f3', 'fail')];
  const reverify = [
    { sampleId: 's-p', originalOutcome: 'pass' as const, repeats: ['pass' as const, 'pass' as const, 'pass' as const, 'pass' as const, 'pass' as const], unstable: false, durationMs: 50 },
    { sampleId: 's-f1', originalOutcome: 'fail' as const, repeats: ['fail' as const, 'pass' as const, 'fail' as const, 'pass' as const, 'fail' as const], unstable: true, durationMs: 50 },
    { sampleId: 's-f2', originalOutcome: 'fail' as const, repeats: [], unstable: false, durationMs: 0 },
    { sampleId: 's-f3', originalOutcome: 'fail' as const, repeats: [], unstable: false, durationMs: 0 },
  ];
  const input = inputOf({ runs, reverify, replays: null, probe: null, completeness: { complete: true, reachedStage: '1a', reason: null }, config: { ...inputOf({ runs }).config, maxStage: '1a' } });
  decideProcedure(input);
  const diagnosis = assemble(input);
  show('agreementText with two undecided Runs', agreementText(diagnosis));
}

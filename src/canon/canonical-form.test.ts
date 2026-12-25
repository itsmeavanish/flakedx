import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalForm, compareTexts, type TextComparison } from './index.ts';

/**
 * The canonical form (CONTEXT.md: a text with its volatile parts masked) and
 * the labelled corpus the spec demands for it (spec section J's testing
 * decisions): one pair for every built-in mask, for every declared-field case,
 * and the known gaps, named as gaps.
 */

type Label = 'equal' | 'cosmetic' | 'material';

/** One corpus entry: two answers to the same question, labelled by hand. */
interface CorpusEntry {
  readonly name: string;
  readonly a: string;
  readonly b: string;
  /** The names the Task declares volatile, when it declares any. */
  readonly fields?: readonly string[];
  readonly label: Label;
  /** Why the pair is labelled this way, when it is not obvious. */
  readonly note?: string;
}

const CORPUS: readonly CorpusEntry[] = [
  // ---- equal ---------------------------------------------------------------
  {
    name: 'byte-identical answers are equal',
    a: 'exit code 0\n--- stdout ---\nquarterly revenue: 42 units',
    b: 'exit code 0\n--- stdout ---\nquarterly revenue: 42 units',
    label: 'equal',
  },

  // ---- cosmetic: one pair for every built-in mask --------------------------
  {
    name: 'ISO 8601 timestamps are masked',
    a: 'build finished at 2026-12-25T10:00:00Z, exit 0',
    b: 'build finished at 2026-12-25T10:05:03.512+00:00, exit 0',
    label: 'cosmetic',
  },
  {
    name: 'durations with a unit are masked',
    a: 'compiled 42 modules in 342 ms',
    b: 'compiled 42 modules in 1.5 s',
    label: 'cosmetic',
  },
  {
    name: 'UUIDs are masked',
    a: 'request 3f2504e0-4f89-11d3-9a0c-0305e82c3301 accepted',
    b: 'request aa2504e0-4f89-41d3-8a0c-0305e82c3309 accepted',
    label: 'cosmetic',
  },
  {
    name: 'hex strings of 16 or more characters are masked',
    a: 'checksum a1b2c3d4e5f60718 matches the blob',
    b: 'checksum f1e2d3c4b5a60718 matches the blob',
    label: 'cosmetic',
  },
  {
    name: 'labelled process ids are masked',
    a: 'worker pid 4242 exited cleanly',
    b: 'worker pid 5151 exited cleanly',
    label: 'cosmetic',
  },
  {
    name: 'labelled ports are masked',
    a: 'listening on port 8080',
    b: 'listening on port 8081',
    label: 'cosmetic',
  },
  {
    name: 'absolute Windows paths are masked',
    a: 'wrote C:\\dev\\flakedx\\runs\\d-1\\out.txt',
    b: 'wrote C:\\dev\\flakedx\\runs\\d-2\\out.txt',
    label: 'cosmetic',
  },
  {
    name: 'absolute POSIX paths are masked',
    a: 'cached /tmp/fdx/s-abc123/report.txt',
    b: 'cached /tmp/fdx/s-def456/report.txt',
    label: 'cosmetic',
  },
  {
    name: 'memory figures with a unit are masked',
    a: 'heap used 128 MiB after gc',
    b: 'heap used 256 MiB after gc',
    label: 'cosmetic',
  },
  {
    name: 'runs of whitespace collapse',
    a: 'step 1 done\n\n\n   step 2 done',
    b: 'step 1 done\n  step 2 done',
    label: 'cosmetic',
  },

  // ---- cosmetic: the declared-field cases ----------------------------------
  {
    name: 'a declared field is masked in whole-text JSON, key order and all',
    a: '{"status":"ok","timestamp":"2026-12-25T10:00:00Z"}',
    b: '{"timestamp":"2026-12-25T18:22:45Z","status":"ok"}',
    fields: ['timestamp'],
    label: 'cosmetic',
  },
  {
    name: 'a declared field is masked line by line in a log',
    a: 'starting\n{"elapsedMs":342,"op":"fetch"}\ndone',
    b: 'starting\n{"elapsedMs":351,"op":"fetch"}\ndone',
    fields: ['elapsedMs'],
    label: 'cosmetic',
  },
  {
    name: 'a declared field is masked at any nesting depth',
    a: '{"meta":{"requestId":"req-1"},"status":"ok"}',
    b: '{"meta":{"requestId":"req-2"},"status":"ok"}',
    fields: ['requestId'],
    label: 'cosmetic',
  },
  {
    name: 'an undeclared timestamp still falls to the built-in mask',
    a: '{"status":"ok","at":"2026-12-25T10:00:00Z"}',
    b: '{"status":"ok","at":"2026-12-25T10:00:01Z"}',
    label: 'cosmetic',
  },

  // ---- material ------------------------------------------------------------
  {
    name: 'different content is material',
    a: 'report ready',
    b: 'report missing',
    label: 'material',
  },
  {
    name: 'plain numbers carry information',
    a: 'indexed 42 rows',
    b: 'indexed 43 rows',
    label: 'material',
  },
  {
    name: 'an error and a success differ materially',
    a: 'build failed: the template index timed out',
    b: 'build succeeded',
    label: 'material',
  },
  {
    name: 'relative paths are workspace information, not volatile',
    a: 'patched src/a.ts',
    b: 'patched src/b.ts',
    label: 'material',
    note: 'intended: only absolute paths are masked',
  },
  {
    name: 'case is information',
    a: 'Done',
    b: 'done',
    label: 'material',
    note: 'intended: the canonical form does not fold case',
  },
  {
    name: "a declared field's presence is information",
    a: '{"status":"ok"}',
    b: '{"status":"ok","timestamp":"2026-12-25T10:00:00Z"}',
    fields: ['timestamp'],
    label: 'material',
    note: 'the mask hides the value, not the fact the key was there',
  },
  {
    name: 'known gap: date-only strings are not masked',
    a: 'run on 2026-12-25',
    b: 'run on 2026-12-26',
    label: 'material',
    note: 'known gap: only full ISO 8601 timestamps (with a time) are masked',
  },
  {
    name: 'known gap: a long run of digits alone is not masked as hex',
    a: 'txn 1234567890123456 committed',
    b: 'txn 1234567890123457 committed',
    label: 'material',
    note: 'known gap: the hex mask requires at least one a-f character, so a purely numeric id survives',
  },
];

test('the labelled corpus classifies as labelled', () => {
  for (const entry of CORPUS) {
    const actual: TextComparison = compareTexts(entry.a, entry.b, entry.fields ?? []);
    assert.equal(actual, entry.label, entry.name);
  }
});

test('the corpus is symmetric: swapping the pair changes nothing', () => {
  for (const entry of CORPUS) {
    const forward = compareTexts(entry.a, entry.b, entry.fields ?? []);
    const backward = compareTexts(entry.b, entry.a, entry.fields ?? []);
    assert.equal(forward, backward, entry.name);
  }
});

test('the corpus pairs are never equal unless labelled equal', () => {
  for (const entry of CORPUS) {
    if (entry.label === 'equal') continue;
    assert.notEqual(entry.a, entry.b, entry.name);
  }
});

// ---- the masks, one by one --------------------------------------------------

test('each built-in mask replaces what it matches with its marker', () => {
  assert.equal(canonicalForm('built at 2026-12-25T10:00:00Z'), 'built at [timestamp]');
  assert.equal(canonicalForm('took 342 ms'), 'took [duration]');
  assert.equal(canonicalForm('took 2 min'), 'took [duration]');
  assert.equal(canonicalForm('id 3f2504e0-4f89-11d3-9a0c-0305e82c3301'), 'id [uuid]');
  assert.equal(canonicalForm('hash a1b2c3d4e5f60718 stored'), 'hash [hex] stored');
  assert.equal(canonicalForm('pid 4242 up'), 'pid [id] up');
  assert.equal(canonicalForm('bound to port 8080'), 'bound to port [id]');
  assert.equal(canonicalForm('wrote /tmp/fdx/out.txt'), 'wrote [path]');
  assert.equal(canonicalForm('wrote C:\\temp\\out.txt'), 'wrote [path]');
  assert.equal(canonicalForm('freed 64 MB'), 'freed [memory]');
});

test('masking happens once per occurrence, everywhere in the text', () => {
  assert.equal(
    canonicalForm('10:00:00Z then 2026-12-25T10:00:01Z again'),
    '10:00:00Z then [timestamp] again',
  );
  assert.equal(canonicalForm('pid 4242 and pid 4243'), 'pid [id] and pid [id]');
});

test('a declared field is masked in whole-text JSON and serialised canonically', () => {
  assert.equal(
    canonicalForm('{"b":2,"ts":"x","a":1}', ['ts']),
    '{"a":1,"b":2,"ts":"[volatile]"}',
  );
});

test('a declared field is masked line by line when the whole text is not JSON', () => {
  assert.equal(
    canonicalForm('log\n{"ts":"x","op":"y"}\ntail', ['ts']),
    'log {"op":"y","ts":"[volatile]"} tail',
  );
  // Only the JSON lines change; the others keep their content (their
  // whitespace still collapses, which is the rule, not the exception).
  assert.equal(canonicalForm('{"v":1}\nplain text', ['v']), '{"v":"[volatile]"} plain text');
});

test('JSON formatting differences are cosmetic with or without declared fields', () => {
  assert.equal(canonicalForm('{"a": 1,  "b": 2}'), '{"a":1,"b":2}');
  assert.equal(compareTexts('{"a":1,"b":2}', '{\n  "b": 2,\n  "a": 1\n}'), 'cosmetic');
});

test('a declared field is masked at the top level of a line of JSON', () => {
  assert.equal(canonicalForm('{"elapsedMs":342}', ['elapsedMs']), '{"elapsedMs":"[volatile]"}');
});

test('the canonical form of identical texts is identical', () => {
  assert.equal(canonicalForm('same words\nsame words'), canonicalForm('same words\nsame words'));
});

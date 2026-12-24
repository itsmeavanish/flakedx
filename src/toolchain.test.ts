import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

// The binding rules of contracts section 2, checked where they live so that a
// later ticket cannot loosen them without a test saying so.

test('fast-check is installed: integer addition commutes', () => {
  assert.ok(
    fc.assert(
      fc.property(fc.integer(), fc.integer(), (a, b) => a + b === b + a),
    ),
  );
});

test('package.json declares no runtime dependencies', () => {
  const manifest = JSON.parse(read('../package.json')) as Record<string, unknown>;
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(manifest[field], undefined, `"${field}" must be absent`);
  }
});

test('tsconfig.json keeps the options the contracts bind', () => {
  const { compilerOptions } = JSON.parse(read('../tsconfig.json')) as {
    compilerOptions: Record<string, unknown>;
  };
  const bound = [
    'strict',
    'erasableSyntaxOnly',
    'verbatimModuleSyntax',
    'allowImportingTsExtensions',
    'module',
    'moduleResolution',
    'noEmit',
  ];
  assert.deepEqual(
    Object.fromEntries(bound.map((option) => [option, compilerOptions[option]])),
    {
      strict: true,
      erasableSyntaxOnly: true,
      verbatimModuleSyntax: true,
      allowImportingTsExtensions: true,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      noEmit: true,
    },
  );
});

test('engines and .node-version both pin Node 25', () => {
  const manifest = JSON.parse(read('../package.json')) as { engines: unknown };
  assert.deepEqual(manifest.engines, { node: '25' });
  assert.equal(read('../.node-version').trim(), '25');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCommandLine } from './index.ts';

// The expected strings below were verified against a real `cmd.exe /d /s /c`
// run on Windows: `/s` strips the one outer pair of quotes, and the batch file
// then sees every argument quoted, with an argument's own quotes doubled.

test('every argument is quoted inside one outer pair that /s strips', () => {
  assert.equal(buildCommandLine(['npm', 'install']), '""npm" "install""');
  assert.equal(
    buildCommandLine(['fixture.cmd', 'hello world', 'plain']),
    '""fixture.cmd" "hello world" "plain""',
  );
});

test('a single argument still forms a well-shaped command line', () => {
  assert.equal(buildCommandLine(['fixture.cmd']), '""fixture.cmd""');
});

test('an empty argument becomes a quoted empty string', () => {
  assert.equal(buildCommandLine(['fixture.cmd', '', 'x']), '""fixture.cmd" "" "x""');
});

test('an argument containing quotes has them doubled', () => {
  assert.equal(buildCommandLine(['say', 'a "b" c']), '""say" "a ""b"" c""');
});

test('the command line is built only from the argv it is given', () => {
  const argv = ['npm', '--flag', 'value with spaces'];
  const line = buildCommandLine(argv);
  // Every original argument appears in order inside the line.
  let position = 0;
  for (const argument of argv) {
    const found = line.indexOf(argument, position);
    assert.ok(found > 0, `argument "${argument}" appears in order`);
    position = found;
  }
});

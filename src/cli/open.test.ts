import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, openerFor } from './index.ts';

// Opening the report is the one place the CLI reaches outside itself. Which
// program it asks is a pure decision by platform; the asking is a real
// spawn, never doubled: a program that is not there really fails, and on
// Windows the command line really reaches cmd.

test('each platform names its own opener, and Windows gets a command line that keeps the path whole', () => {
  // Windows: `start` through cmd, the empty title first because start takes
  // the first quoted word as a title, and the path always in double quotes
  // so a space or an ampersand in it cannot split the command line.
  assert.deepEqual(openerFor('win32', 'C:\\dev\\a & b\\runs\\d-1\\report.html'), {
    command: 'cmd.exe',
    args: ['/d', '/c', 'start', '""', '"C:\\dev\\a & b\\runs\\d-1\\report.html"'],
    verbatim: true,
  });
  assert.deepEqual(openerFor('win32', 'C:\\plain\\report.html'), {
    command: 'cmd.exe',
    args: ['/d', '/c', 'start', '""', '"C:\\plain\\report.html"'],
    verbatim: true,
  });
  assert.deepEqual(openerFor('darwin', '/tmp/a b/report.html'), {
    command: 'open',
    args: ['/tmp/a b/report.html'],
    verbatim: false,
  });
  for (const platform of ['linux', 'freebsd', 'openbsd', 'android', 'sunos', 'aix', 'netbsd', 'cygwin'] as const) {
    assert.deepEqual(openerFor(platform, '/tmp/a b/report.html'), { command: 'xdg-open', args: ['/tmp/a b/report.html'], verbatim: false }, platform);
  }
});

test('launching never throws: a program that is not there is reported, not raised', async () => {
  const result = await launch({ command: 'flakedx-no-such-opener-7f3a9c', args: [], verbatim: false });
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /ENOENT/);
});

test('launching reports an argument that cannot be given to a program, instead of throwing it', async () => {
  // A null byte is refused by spawn itself, before any program is involved.
  const result = await launch({ command: process.execPath, args: ['\u0000'], verbatim: false });
  assert.equal(result.ok, false);
  assert.match(result.reason ?? '', /null|ERR_INVALID_ARG_VALUE/);
});

test('launching reports a program that started, and does not wait for it to finish', async () => {
  const started = Date.now();
  const result = await launch({
    command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 4000)'],
    verbatim: false,
  });
  assert.deepEqual(result, { ok: true });
  assert.ok(Date.now() - started < 3000, 'resolved on launch, not on exit');
});

test('on Windows the command line openerFor writes reaches cmd whole: a path with spaces and an ampersand stays one path', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-open-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'out.txt');
  const tricky = 'C:\\dev\\a & b\\runs\\d-1\\report.html';
  // The real opener's command line, with `echo` standing in for `start` and
  // its output redirected to a file: what that file holds is the line cmd
  // was given. Were the path not quoted there, cmd would cut the line at the
  // ampersand, echo only what precedes it, and the file would never be written.
  const opener = openerFor('win32', tricky);
  assert.deepEqual(opener.args.slice(0, 4), ['/d', '/c', 'start', '""']);
  const quotedPath = opener.args[4]!;
  const result = await launch({ command: 'cmd.exe', args: ['/d', '/c', 'echo', '""', `${quotedPath} > "${out}"`], verbatim: true });
  assert.deepEqual(result, { ok: true });
  const deadline = Date.now() + 10_000;
  while (!fs.existsSync(out) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The empty title and the quoted path: cmd echoed the line it was given, whole.
  assert.equal(fs.readFileSync(out, 'utf8').trim(), `"" "${tricky}"`);
});

test('what the opener starts outlives the program that asked: a launcher that exits at once, as the CLI does, still gets the file opened', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdx-open-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opened = path.join(dir, 'opened.txt');
  // A launcher with the CLI's shape: it asks `launch` for the opener and then
  // exits without waiting, which is what bin/flakedx.ts does after `show`.
  // `start` stands the browser's place with a command that writes a file.
  const script = path.join(dir, 'launcher.mts');
  const module = pathToFileURL(fileURLToPath(new URL('./index.ts', import.meta.url))).href;
  fs.writeFileSync(
    script,
    `import { launch } from ${JSON.stringify(module)};\n` +
      `await launch(${JSON.stringify({
        command: 'cmd.exe',
        args: ['/d', '/c', 'start', '""', `cmd.exe /c "echo opened > "${opened}"`],
        verbatim: true,
      })});\n`,
  );
  const child = spawn(process.execPath, [script], { stdio: 'ignore' });
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
  assert.equal(code, 0, 'the launcher exited cleanly, at once');
  // The launcher is gone; what it started must still arrive.
  const deadline = Date.now() + 15_000;
  while (!fs.existsSync(opened) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(fs.existsSync(opened), 'the file `start` was asked to open was written after its launcher had exited');
});

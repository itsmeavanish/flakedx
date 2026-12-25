import { spawn } from 'node:child_process';

/**
 * Opening a file with whatever the platform opens it with by default. This
 * is the CLI's one reach outside itself, so it is split in two: which
 * program to ask is a pure decision by platform (`openerFor`), and asking it
 * (`launch`) never throws — whatever goes wrong comes back as the reason.
 */

/** How to start the platform's opener for one file. */
export interface Opener {
  readonly command: string;
  readonly args: readonly string[];
  /**
   * Windows only: the arguments are a command line already, quoted here
   * rather than by Node. `cmd` reads its command line again after the usual
   * quoting, so on Windows the line is written out by hand.
   */
  readonly verbatim: boolean;
}

/** The platform's default opener for a file, by platform name. */
export function openerFor(platform: NodeJS.Platform, file: string): Opener {
  if (platform === 'win32') {
    // `/d` skips cmd's AutoRun. The empty title comes first because `start`
    // takes the first quoted word as a window title. The path is always in
    // double quotes: inside them cmd reads a space, an ampersand, a caret or
    // a parenthesis as part of the path rather than as its own syntax.
    return { command: 'cmd.exe', args: ['/d', '/c', 'start', '""', `"${file}"`], verbatim: true };
  }
  if (platform === 'darwin') return { command: 'open', args: [file], verbatim: false };
  return { command: 'xdg-open', args: [file], verbatim: false };
}

/** Opens a file with whatever the platform opens it with by default. Never throws, and answers only whether the opener launched. */
export function openWithDefaultApp(file: string, platform: NodeJS.Platform = process.platform): Promise<LaunchResult> {
  return launch(openerFor(platform, file));
}

/** Whether a program was started, and if not, why not. */
export type LaunchResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/**
 * Starts a program and reports whether it launched. It never throws, and it
 * does not wait for the program to finish: an opener hands the file to
 * another program and exits, or shows a dialog and waits, and neither is
 * this process's to sit through.
 *
 * The program is detached, because this one is about to exit: the CLI prints
 * the report's path and is done, and on Windows a child that is not detached
 * is ended with it, before `start` has handed the file to anything.
 */
export function launch(opener: Opener): Promise<LaunchResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(opener.command, [...opener.args], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
        windowsVerbatimArguments: opener.verbatim,
        shell: false,
      });
    } catch (error) {
      resolve({ ok: false, reason: error instanceof Error ? error.message : String(error) });
      return;
    }
    // The listener stays on: an error after launch is kept from escaping as
    // an uncaught exception, which is the one thing this must never cause.
    child.once('error', (error) => resolve({ ok: false, reason: error.message }));
    child.once('spawn', () => {
      // Launched: this process need not stay alive for it.
      child.unref();
      resolve({ ok: true });
    });
  });
}

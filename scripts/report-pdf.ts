/**
 * Prints the written report to PDF through a headless browser:
 *
 *   npm run report:pdf
 *
 * It renders `docs/report/report.md` with the report module's document
 * renderer, writes the page to a temporary directory, and has Microsoft Edge
 * or Google Chrome print it to `docs/report/report.pdf`. Nothing is fetched:
 * the page is one file, an image in it must be a local file beside the report,
 * and the browser is pointed at a `file://` URL. It needs no dependency and no
 * network, only Node 25 and a Chromium browser already installed.
 *
 * The browser is the first of Edge and Chrome in their usual places, or the
 * executable the environment variable FLAKEDX_PDF_BROWSER names.
 *
 * Exit codes: 0 printed; 1 no browser was found; 2 the report could not be
 * read, it names an image that is not a local file, or the browser printed
 * nothing.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderDocument, type ImageResolver } from '../src/report/index.ts';

/** The repository root: the directory above `scripts/`. */
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const REPORT_DIR = path.join(ROOT, 'docs', 'report');
const SOURCE = path.join(REPORT_DIR, 'report.md');
const OUTPUT = path.join(REPORT_DIR, 'report.pdf');

/** A problem the script names and exits 2 on. */
class ReportError extends Error {}

function fail(message: string): never {
  throw new ReportError(message);
}

// An image is loaded, so it must be a file: a remote address is refused here, before any browser starts.
const resolveImage: ImageResolver = (url) => {
  const target = url.split('#')[0] ?? url;
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(target) || (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^file:/i.test(target))) {
    fail(`the report names an image that is not a local file: ${url}`);
  }
  let relative = target;
  try {
    relative = decodeURIComponent(target);
  } catch {
    // not per-cent encoded: taken as written
  }
  if (/^file:/i.test(relative)) return relative;
  return pathToFileURL(path.resolve(REPORT_DIR, relative)).href;
};

/** The browsers tried, in order, from the environment variables that say where a program lives. */
function candidates(): string[] {
  const named = process.env.FLAKEDX_PDF_BROWSER;
  const from = (variables: string[], ...parts: string[]): string[] =>
    variables.flatMap((variable) => {
      const base = process.env[variable];
      return base === undefined ? [] : [path.join(base, ...parts)];
    });
  const windows = (programFiles: string[]): string[] => {
    const edge = ['Microsoft', 'Edge', 'Application', 'msedge.exe'];
    const chrome = ['Google', 'Chrome', 'Application', 'chrome.exe'];
    return [
      ...from(programFiles, ...edge),
      ...from(programFiles, ...chrome),
      path.join(os.homedir(), 'AppData', 'Local', ...edge),
      path.join(os.homedir(), 'AppData', 'Local', ...chrome),
    ];
  };
  if (named !== undefined && named !== '') return [named];
  if (process.platform === 'win32') return windows(['ProgramFiles(x86)', 'ProgramFiles', 'ProgramW6432']);
  if (process.platform === 'darwin') {
    return [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ];
  }
  return ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];
}

/** The first candidate that exists. */
async function findBrowser(): Promise<string | null> {
  for (const candidate of candidates()) {
    try {
      const found = await stat(candidate);
      if (found.isFile()) return candidate;
    } catch {
      // not there: the next one
    }
  }
  return null;
}

/** What the browser wrote into the PDF about itself. */
function producerOf(pdf: string): string | null {
  return /\/Producer\s*\(([^)]*)\)/.exec(pdf)?.[1] ?? null;
}

/** How many page objects the PDF holds. */
function pagesOf(pdf: string): number {
  return (pdf.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
}

/** Prints one page with one browser and answers its exit code and the end of what it said on stderr. */
function print(browser: string, page: string, profile: string, output: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      // Without this the page carries its address and the date in a header, and the local path with it.
      '--no-pdf-header-footer',
      `--user-data-dir=${profile}`,
      `--print-to-pdf=${output}`,
      page,
    ];
    const child = spawn(browser, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      said = (said + chunk.toString('utf8')).slice(-2000);
    });
    child.once('error', (error) => {
      child.stderr?.destroy();
      reject(error);
    });
    child.once('exit', (code) => {
      // The browser's own helpers may still hold the other end of this pipe: close ours, so the script ends.
      child.stderr?.destroy();
      resolve({ code, stderr: said });
    });
  });
}

async function main(): Promise<number> {
  let markdown: string;
  try {
    markdown = await readFile(SOURCE, 'utf8');
  } catch (error) {
    fail(`cannot read ${SOURCE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const page = renderDocument(markdown, { resolveImage });
  const work = await mkdtemp(path.join(os.tmpdir(), 'flakedx-report-'));
  const html = path.join(work, 'report.html');
  const profile = path.join(work, 'profile');
  const words = (markdown.match(/\S+/g) ?? []).length;
  try {
    await writeFile(html, page.html, 'utf8');
    const browser = await findBrowser();
    if (browser === null) {
      console.error('report: no browser found. Set FLAKEDX_PDF_BROWSER to the executable path of Edge or Chrome.');
      return 1;
    }
    await rm(OUTPUT, { force: true });
    const printed = await print(browser, pathToFileURL(html).href, profile, OUTPUT);
    let pdf: Buffer;
    try {
      pdf = await readFile(OUTPUT);
    } catch {
      pdf = fail(`the browser printed nothing to ${OUTPUT} (exit ${printed.code ?? 'none'}). Its last words: ${printed.stderr.trim() || 'none'}`);
    }
    if (pdf.byteLength < 1000 || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
      fail(`what the browser wrote to ${OUTPUT} is not a PDF (${pdf.byteLength} bytes)`);
    }
    const text = pdf.toString('latin1');
    console.log(`report: ${path.relative(ROOT, SOURCE)} (${words} words, title: ${page.title ?? 'none'})`);
    console.log(`pdf: ${path.relative(ROOT, OUTPUT)} (${pdf.byteLength} bytes, ${pagesOf(text)} pages)`);
    console.log(`browser: ${browser} (${producerOf(text) ?? 'producer not stated'}; A4, no header or footer)`);
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {
      // a temporary directory the browser may still be holding: left for the system to clear
    });
  }
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  const what = error instanceof Error ? error.message : String(error);
  console.error(`report: ${error instanceof ReportError ? what : `unexpected failure: ${what}`}`);
  process.exitCode = 2;
}

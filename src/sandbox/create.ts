import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigurationError, withFsRetry, type Services } from '../core/index.ts';
import { collectFiles, ignoreMatcher, sandboxIdProblem } from './paths.ts';

export interface CreateSandboxOptions {
  /** The caller's id for this sandbox: a diagnosis id in production. */
  readonly id: string;
  /** The workspace template: copied for every Sample. */
  readonly templateDir: string;
  /** Manifest `ignore` entries: never copied. Defaults to none. */
  readonly ignore?: readonly string[];
  /** The short root's parent: the OS temp directory by default. */
  readonly tempDir?: string;
}

/**
 * Creates a fresh sandbox at `<tempDir>/fdx/<id>` (contracts section 2: the
 * OS temp directory, then `fdx`, then the caller's id) holding a copy of the
 * template without the ignored entries. Deterministic: the id comes from the
 * caller; no clock, no randomness. A sandbox id is single-use.
 */
export async function createSandbox(services: Services, options: CreateSandboxOptions): Promise<string> {
  const idProblem = sandboxIdProblem(options.id);
  if (idProblem !== null) {
    throw new ConfigurationError(`sandbox id ${idProblem}`);
  }
  const sandboxPath = path.join(options.tempDir ?? os.tmpdir(), 'fdx', options.id);
  if (!isDirectory(options.templateDir)) {
    throw new ConfigurationError(`workspace template is not a directory: ${options.templateDir}`);
  }
  if (fs.existsSync(sandboxPath)) {
    throw new ConfigurationError(`sandbox ${sandboxPath} already exists; a sandbox id is single-use`);
  }
  const files = templateFiles(options.templateDir, ignoreMatcher(options.ignore ?? []));
  await withFsRetry(services, () => fs.mkdirSync(sandboxPath, { recursive: true }));
  for (const file of files) {
    const destination = path.join(sandboxPath, ...file.rel.split('/'));
    await withFsRetry(services, () => fs.mkdirSync(path.dirname(destination), { recursive: true }));
    await withFsRetry(services, () => fs.writeFileSync(destination, fs.readFileSync(file.abs)));
  }
  return sandboxPath;
}

/** One file of the template that must be copied. */
interface TemplateFile {
  readonly rel: string;
  readonly abs: string;
}

/** Collects the template's files, skipping ignored entries and refusing links. */
function templateFiles(templateDir: string, ignored: (segments: readonly string[]) => boolean): TemplateFile[] {
  const entries = collectFiles(templateDir, ignored);
  const link = entries.find((entry) => entry.isLink);
  if (link !== undefined) {
    throw new ConfigurationError(
      `workspace template contains the symlink or junction ${link.abs}; links are never copied`,
    );
  }
  return entries.map((entry) => ({ rel: entry.rel, abs: entry.abs }));
}

function isDirectory(abs: string): boolean {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

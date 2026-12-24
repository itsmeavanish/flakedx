import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigurationError, withFsRetry, type Services } from '../core/index.ts';
import { byByteOrder, ignoreMatcher, sandboxIdProblem } from './paths.ts';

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
  const files: TemplateFile[] = [];
  const recurse = (absDir: string, prefix: string, segments: readonly string[]): void => {
    for (const name of fs.readdirSync(absDir).sort(byByteOrder)) {
      const childSegments = [...segments, name];
      if (ignored(childSegments)) continue;
      const abs = path.join(absDir, name);
      const stats = fs.lstatSync(abs);
      if (stats.isSymbolicLink()) {
        throw new ConfigurationError(
          `workspace template contains the symlink or junction ${abs}; links are never copied`,
        );
      }
      if (stats.isDirectory()) {
        recurse(abs, `${prefix}${name}/`, childSegments);
        continue;
      }
      files.push({ rel: `${prefix}${name}`, abs });
    }
  };
  recurse(templateDir, '', []);
  return files;
}

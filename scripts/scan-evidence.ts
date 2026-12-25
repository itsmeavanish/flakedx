/**
 * Scans directories of evidence for secrets, before they are committed:
 *
 *   node --env-file=.env scripts/scan-evidence.ts docs/evidence
 *
 * It looks for the values of the keys in the environment (GROQ_API_KEY and
 * the like) wherever they appear; for any token shaped like a provider key;
 * and for the account identifiers a provider's error body carries. A finding
 * names the file, the line and what matched — never the value.
 *
 * The known keys are read from the environment so that their exact values can
 * be searched for; `node --env-file=.env` loads `.env` for this one command.
 * The script prints no value and writes nothing.
 *
 * Exit codes: 0 clean, 1 at least one finding, 2 the arguments are wrong or a
 * file could not be read.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { scanText, type Finding } from '../src/evidence/index.ts';

/** The environment variables whose values are searched for by name. */
const KEY_VARIABLES = ['GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN'];

/** Directories that are never evidence. */
const SKIPPED = new Set(['node_modules', '.git']);

async function filesUnder(root: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    console.error(`cannot read ${root}: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const out: string[] = [];
  for (const entry of entries) {
    const at = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) out.push(...(await filesUnder(at)));
    } else if (entry.isFile()) {
      out.push(at);
    }
  }
  return out.sort();
}

const roots = process.argv.slice(2);
if (roots.length === 0) {
  console.error('usage: node --env-file=.env scripts/scan-evidence.ts <dir> [<dir>...]');
  process.exit(2);
}

const known = new Map<string, string>();
for (const name of KEY_VARIABLES) {
  const value = process.env[name];
  if (typeof value === 'string' && value !== '') known.set(name, value);
}

let files = 0;
let total = 0;
for (const root of roots) {
  for (const file of await filesUnder(root)) {
    files += 1;
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      console.error(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(2);
    }
    const findings: Finding[] = scanText(text, known);
    total += findings.length;
    for (const finding of findings) console.log(`${file}:${finding.line}: ${finding.what}`);
  }
}
console.log(
  `scanned ${files} file${files === 1 ? '' : 's'} under ${roots.length} director${roots.length === 1 ? 'y' : 'ies'}; ` +
    `${total} finding${total === 1 ? '' : 's'}; ${known.size} known key${known.size === 1 ? '' : 's'} searched for`,
);
process.exitCode = total === 0 ? 0 : 1;

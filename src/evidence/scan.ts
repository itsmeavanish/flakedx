/**
 * What one scan found: where, and what matched in words. Never the value.
 */
export interface Finding {
  /** `secret` for the value of a known key; `key-shape` for a token that looks like one; `identifier` for an account identifier that is not a credential but names one. */
  readonly kind: 'secret' | 'key-shape' | 'identifier';
  /** The 1-based line the finding sits on. */
  readonly line: number;
  /** What matched, in words. */
  readonly what: string;
}

/** A known secret is searched for only when it is long enough to be one. */
const MIN_SECRET_LENGTH = 8;

/** Token shapes by provider. Each matches one whole token. */
const SHAPES: readonly { readonly pattern: RegExp; readonly what: string }[] = [
  { pattern: /\bgsk_[A-Za-z0-9]{20,}/, what: 'a Groq key (gsk_…)' },
  { pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/, what: 'an OpenAI-style key (sk-…)' },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}/, what: 'a Google API key (AIza…)' },
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{30,}/, what: 'a GitHub token' },
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}/, what: 'a Slack token' },
  { pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/, what: 'a bearer token' },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, what: 'a private key block' },
];

/**
 * Identifiers that are not credentials but name an account. A provider's
 * error body carries them (a Groq 429 names the organisation), so evidence
 * copied verbatim can carry them too.
 */
const IDENTIFIERS: readonly { readonly pattern: RegExp; readonly what: string }[] = [
  { pattern: /\borg_[A-Za-z0-9]{16,}/, what: 'an organisation identifier (org_…)' },
];

/**
 * Scans one text for secrets: the values of the known secrets, wherever they
 * appear, then any token shaped like a provider key, then account
 * identifiers. Pure, and it never returns a value it matched: a finding names
 * the variable a value came from, or the shape, and the line.
 */
export function scanText(text: string, known: ReadonlyMap<string, string>): Finding[] {
  const secrets = [...known].filter(([, value]) => value.length >= MIN_SECRET_LENGTH);
  const findings: Finding[] = [];
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    // Where the known secrets sit on this line: a token that is one is reported
    // once, as the secret it is, and not again for looking like a key.
    const taken: [number, number][] = [];
    for (const [name, value] of secrets) {
      for (let at = line.indexOf(value); at !== -1; at = line.indexOf(value, at + value.length)) {
        findings.push({ kind: 'secret', line: index + 1, what: `the value of ${name}` });
        taken.push([at, at + value.length]);
      }
    }
    const overlaps = (start: number, end: number): boolean =>
      taken.some(([from, to]) => start < to && from < end);
    for (const { pattern, what } of SHAPES) {
      for (const match of line.matchAll(new RegExp(pattern.source, 'g'))) {
        if (overlaps(match.index, match.index + match[0].length)) continue;
        findings.push({ kind: 'key-shape', line: index + 1, what });
      }
    }
    for (const { pattern, what } of IDENTIFIERS) {
      for (let seen = countMatches(line, pattern); seen > 0; seen -= 1) {
        findings.push({ kind: 'identifier', line: index + 1, what });
      }
    }
  });
  return findings;
}

/** How many times a pattern matches a line. */
function countMatches(line: string, pattern: RegExp): number {
  return [...line.matchAll(new RegExp(pattern.source, 'g'))].length;
}

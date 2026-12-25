import { canonicalJson, isPlainObject, type JsonValue } from '../core/index.ts';

/**
 * The canonical form (CONTEXT.md): a text with its volatile parts masked, so
 * that two answers to the same question can be told apart by what they carry
 * rather than by how they spell it. Pure: text in, text out, no I/O, and no
 * imports beyond core.
 *
 * Three passes, in order:
 *
 * 1. JSON canonicalisation, whole text or line by line: a text that parses as
 *    JSON is re-serialised canonically, with the value of every key the Task
 *    declares in `volatileFields` masked first (contracts section 15: "the
 *    value of that key is masked whenever the text parses as JSON, whole or
 *    line by line"). This also makes JSON formatting differences — spacing,
 *    key order — cosmetic with or without declared fields.
 * 2. The built-in masks: ISO 8601 timestamps, durations with a unit, UUIDs,
 *    hex strings of 16 or more characters, labelled process ids and ports,
 *    absolute paths, memory figures with a unit.
 * 3. Runs of whitespace collapse to one space.
 *
 * The known gaps are listed in the corpus (`canonical-form.test.ts`):
 * date-only strings, purely numeric long ids, and case differences survive.
 */

/** What replaces a value the Task declared volatile. */
const VOLATILE_MASK = '[volatile]';

/** The canonical form of `text` under the Task's declared volatile fields. */
export function canonicalForm(text: string, volatileFields: readonly string[] = []): string {
  return collapseWhitespace(maskBuiltins(canonicaliseJson(text, volatileFields)));
}

/** How two answers to the same question compare (contracts section 15). */
export type TextComparison = 'equal' | 'cosmetic' | 'material';

/**
 * Two texts, compared: `equal` when they are the same bytes, `cosmetic` when
 * they differ but their canonical forms match (the difference carries no
 * information), `material` when the canonical forms differ.
 */
export function compareTexts(a: string, b: string, volatileFields: readonly string[] = []): TextComparison {
  if (a === b) return 'equal';
  return canonicalForm(a, volatileFields) === canonicalForm(b, volatileFields) ? 'cosmetic' : 'material';
}

// ---- pass 1: JSON canonicalisation and declared-field masking --------------

/** Canonicalises every piece of the text that parses as JSON. */
function canonicaliseJson(text: string, fields: readonly string[]): string {
  const whole = canonicalisePiece(text, fields);
  if (whole !== null) return whole;
  return text
    .split('\n')
    .map((line) => canonicalisePiece(line, fields) ?? line)
    .join('\n');
}

/** One piece of text: canonical JSON with masked fields, or null when it is
 *  not JSON (or not JSON the canonical serialiser accepts). */
function canonicalisePiece(text: string, fields: readonly string[]): string | null {
  if (text.trim() === '') return null;
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(text) as JsonValue;
  } catch {
    return null;
  }
  try {
    return canonicalJson(maskDeclaredFields(parsed, fields));
  } catch {
    // Parsed JSON the canonical serialiser refuses (an oversized float like
    // 1e400). The raw text stands; the built-in masks still apply to it.
    return null;
  }
}

/** Masks the value of every declared key, at every nesting depth. */
function maskDeclaredFields(value: JsonValue, fields: readonly string[]): JsonValue {
  if (Array.isArray(value)) {
    return value.map((item) => maskDeclaredFields(item, fields));
  }
  if (isPlainObject(value)) {
    const out: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = fields.includes(key) ? VOLATILE_MASK : maskDeclaredFields(item, fields);
    }
    return out;
  }
  return value;
}

// ---- pass 2: the built-in masks ---------------------------------------------

/** One mask: the pattern it matches and what each match becomes. */
interface Mask {
  readonly pattern: RegExp;
  /** The replacement every match becomes; when it is a function, the first
   *  capture group feeds it. */
  readonly replace: string | ((matched: string, group: string) => string);
}

const MASKS: readonly Mask[] = [
  // ISO 8601 timestamps with a time: date, T (or a space, the log form), a
  // clock, optional fraction, optional zone.
  {
    pattern:
      /\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:?\d{2})?/g,
    replace: '[timestamp]',
  },
  // UUIDs, before the hex mask, which could otherwise eat their tail groups.
  {
    pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    replace: '[uuid]',
  },
  // Durations with a unit. The label survives: "3 s" and "3 min" differ.
  {
    pattern:
      /\b\d+(?:\.\d+)?\s*(?:ns|µs|us|ms|s|sec(?:s)?|second(?:s)?|min(?:s)?|minute(?:s)?|h(?:r)?(?:s)?|hour(?:s)?)\b/g,
    replace: '[duration]',
  },
  // Memory figures with a unit.
  {
    pattern: /\b\d+(?:\.\d+)?\s*(?:KiB|MiB|GiB|TiB|kB|KB|MB|GB|TB|B|bytes)\b/g,
    replace: '[memory]',
  },
  // Labelled process ids and ports: the number goes, the label stays (folded
  // to lower case), so "pid 4" and "port 80" remain distinguishable while
  // "PID 4" and "pid 5" carry the same information.
  {
    pattern: /\b(pid|process id|tid|thread id|port)s?[\s:#=]*\d+\b/gi,
    replace: (_matched, label) => `${label.toLowerCase()} [id]`,
  },
  // Absolute paths: a Windows drive, a UNC share, or a POSIX root. A slash
  // preceded by a word character ("and/or", "3/4") or a colon ("https://")
  // is not the start of a path.
  {
    pattern: /(?<![\w])[A-Za-z]:[\\/][^\s`'"]*|(?<![\w:])\/[^\s`'"]+|(?<![\w])\\\\[^\s`'"]+/g,
    replace: '[path]',
  },
  // Hex strings of 16 or more characters, with at least one a-f character so
  // a purely numeric id is not swallowed. `0x` may introduce one.
  {
    pattern: /\b(?:0x)?(?=[0-9a-f]*[a-f])[0-9a-f]{16,}\b/gi,
    replace: '[hex]',
  },
];

/** Applies every built-in mask, in order. The two branches are the same call
 *  with narrowed types: `String.replace` takes a string or a function, never
 *  their union. */
function maskBuiltins(text: string): string {
  let out = text;
  for (const mask of MASKS) {
    out =
      typeof mask.replace === 'string'
        ? out.replace(mask.pattern, mask.replace)
        : out.replace(mask.pattern, mask.replace);
  }
  return out;
}

// ---- pass 3: whitespace ------------------------------------------------------

/** Every run of whitespace becomes one space; the ends are trimmed. */
function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

import { ApparatusError } from './errors.ts';

/** Any value that JSON can carry. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * The canonical form of a JSON value: keys in UTF-8 byte order, no whitespace.
 * Any value that is not JSON throws an `ApparatusError` naming its path.
 */
export function canonicalJson(value: JsonValue): string {
  const out: string[] = [];
  append(value, '$', out);
  return out.join('');
}

/** Appends the canonical text of `value` to `out`. `path` locates it, and names it in an error. */
function append(value: JsonValue, path: string, out: string[]): void {
  if (Array.isArray(value)) {
    out.push('[');
    value.forEach((item, index) => {
      if (index > 0) out.push(',');
      append(item, `${path}[${index}]`, out);
    });
    out.push(']');
    return;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .map(([key, item]) => ({ key, item, points: Array.from(key, codePoint) }))
      .sort((x, y) => comparePoints(x.points, y.points));
    out.push('{');
    entries.forEach((entry, index) => {
      if (index > 0) out.push(',');
      out.push(`${JSON.stringify(entry.key)}:`);
      append(entry.item, `${path}.${entry.key}`, out);
    });
    out.push('}');
    return;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw notJsonError(`the non-finite number ${value}`, path);
  }
  // The type rules the next case out; a cast or a stray `undefined` can still bring one here.
  if (value !== null && !isScalar(value)) {
    throw notJsonError(`a value of type ${typeof value}`, path);
  }
  out.push(JSON.stringify(value));
}

const isScalar = (value: unknown): boolean =>
  typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean';

const notJsonError = (what: string, path: string): ApparatusError =>
  new ApparatusError(`Canonical JSON cannot represent ${what}, found at ${path}`);

/**
 * UTF-8 byte order is code point order, and a surrogate pair is one code point
 * above every BMP unit. A lone surrogate keeps its code unit's value.
 * `Array.from` yields one code point per piece, so the lookup never misses.
 */
const codePoint = (piece: string): number => piece.codePointAt(0) ?? 0;

function comparePoints(a: number[], b: number[]): number {
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

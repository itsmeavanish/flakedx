/** Compares strings by UTF-8 byte order, the order canonical listings use. */
export function byByteOrder(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

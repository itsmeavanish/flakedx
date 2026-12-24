import { createHash } from 'node:crypto';

/** The SHA-256 of `data` as lowercase hex. Text is hashed as UTF-8. */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
